// One boundary for speech: a provider takes a scene's voice line and writes an audio file.
// The rest of the pipeline only ever reads that file's duration, so switching voice engines is a
// branch in this file, not a rewrite of build.mjs.
//
// TTS_PROVIDER = edge (default, free) | site (the Kafeelo site's /api/video/tts) | none
// Voice selection per request: "eg" -> Egyptian, "sd" -> nearest available (Standard Arabic; no free
// Sudanese voice exists).
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';

const VOICES = {
  eg: {female: 'ar-EG-SalmaNeural', male: 'ar-EG-ShakirNeural'},
  sd: {female: 'ar-SA-ZariyahNeural', male: 'ar-SA-HamedNeural'}, // fallback: standard Arabic, NOT Sudanese dialect
};

export function voiceFor(code, gender = 'female') {
  const v = VOICES[code] || VOICES.eg;
  return v[gender] || v.female;
}

const PROVIDERS = {
  // Microsoft's free Edge read-aloud voices, called from the runner. No key, no cost.
  edge: async ({text, outPath, voice, gender}) => {
    execFileSync('python3', ['-m', 'edge_tts', '--voice', voiceFor(voice, gender), '--text', text,
      '--write-media', outPath], {stdio: ['ignore', 'ignore', 'pipe']});
    return outPath;
  },

  // The site owns the model key, exactly like the plan step. Contract: POST SITE_TTS_URL with
  // {text, voice, gender, style} and x-video-hook auth; the response body is the audio bytes.
  site: async ({text, outPath, voice, gender, style}) => {
    const url = process.env.SITE_TTS_URL || '';
    if (!url) throw new Error('site tts not configured: SITE_TTS_URL is not set');
    const key = process.env.SITE_HOOK_KEY || process.env.VIDEO_WORKER_KEY || '';
    if (!key) throw new Error('site tts needs SITE_HOOK_KEY or VIDEO_WORKER_KEY');
    const r = await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'x-video-hook': key},
      body: JSON.stringify({text, voice, gender, style: style || ''}),
      signal: AbortSignal.timeout(60000),
    });
    if (!r.ok) {
      const detail = await r.text().catch(() => '');
      throw new Error(`tts endpoint ${r.status}: ${detail.slice(0, 200)}`);
    }
    const bytes = Buffer.from(await r.arrayBuffer());
    if (!bytes.length) throw new Error('tts endpoint returned no audio');
    // Keep the extension honest: a wav written to an .mp3 name can fail to decode in the browser.
    const type = (r.headers.get('content-type') || '').toLowerCase();
    const file = type.includes('wav') ? outPath.replace(/\.mp3$/, '.wav') : outPath;
    fs.writeFileSync(file, bytes);
    return file;
  },

  // On-screen text only, timed by reading speed in build.mjs.
  none: async () => null,
};

export const providerNames = () => Object.keys(PROVIDERS);

export async function synth(provider, text, outPath, {voice = 'eg', gender = 'female', style = ''} = {}) {
  const make = PROVIDERS[provider];
  if (!make) throw new Error(`unknown TTS_PROVIDER ${provider} (have ${providerNames().join(', ')})`);
  return make({text, outPath, voice, gender, style});
}
