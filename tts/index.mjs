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

// The refusal code the endpoint uses ("tts_429", "tts_upstream") without echoing prose.
function codeOf(detail) {
  try {
    const j = JSON.parse(detail);
    const c = (j && (j.error || j.code || j.reason)) || '';
    if (typeof c === 'string') return c.slice(0, 40);
  } catch { /* not json */ }
  const m = /"?(?:error|code)"?\s*[:=]\s*"([a-z0-9_]+)"/i.exec(detail || '');
  return m ? m[1] : '';
}

function endpointError(message, response, detail) {
  const e = new Error(message);
  e.status = response.status;
  e.code = codeOf(detail);
  e.retryable = response.status === 408 || response.status === 429 || response.status >= 500;
  // Retry-After in seconds, or retry_after in the body, either one is a wait the endpoint asked for.
  let wait = Number(response.headers.get('retry-after'));
  if (!Number.isFinite(wait) || wait <= 0) {
    try { wait = Number(JSON.parse(detail).retry_after); } catch { wait = 0; }
  }
  if (Number.isFinite(wait) && wait > 0) e.retryAfterMs = wait * 1000;
  return e;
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
  //
  // The route runs on a free tier, so a refusal is normal: tts_429 after a short burst of calls. The
  // error carries what the caller needs to decide whether waiting helps (status, code, Retry-After)
  // and never carries the scene's text, because the run log of this public repo is public.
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
    const type = (r.headers.get('content-type') || '').toLowerCase();
    if (!r.ok) {
      const detail = await r.text().catch(() => '');
      throw endpointError(`tts endpoint ${r.status}: ${detail.slice(0, 200)}`, r, detail);
    }
    // A 200 that carries JSON is an error the endpoint did not map to a status, not audio. Writing
    // it to disk would hand ffprobe a broken file and fail the job three steps later.
    if (type.includes('json')) {
      const detail = await r.text().catch(() => '');
      const e = endpointError(`tts endpoint 200 with a json body: ${detail.slice(0, 200)}`, r, detail);
      // A quota answer delivered inside a 200 is still a refusal worth waiting out.
      e.retryable = e.retryable || /429|quota|exceeded|rate.?limit/i.test(detail);
      throw e;
    }
    const bytes = Buffer.from(await r.arrayBuffer());
    if (!bytes.length) throw new Error('tts endpoint returned no audio');
    // Keep the extension honest: a wav written to an .mp3 name can fail to decode in the browser.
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
