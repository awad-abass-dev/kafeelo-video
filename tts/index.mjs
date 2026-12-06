// TTS_PROVIDER = edge | none | gemini. Switching to paid Gemini later = change this one env var.
// Voice selection per request: "eg" -> Egyptian, "sd" -> nearest available (Standard Arabic; no free Sudanese voice exists).
import {execFileSync} from 'node:child_process';
const VOICES = {
  eg: {female: 'ar-EG-SalmaNeural', male: 'ar-EG-ShakirNeural'},
  sd: {female: 'ar-SA-ZariyahNeural', male: 'ar-SA-HamedNeural'}, // fallback: standard Arabic, NOT Sudanese dialect
};
export function voiceFor(code, gender = 'female') {
  const v = VOICES[code] || VOICES.eg;
  return v[gender] || v.female;
}
export async function synth(provider, text, outPath, {voice = 'eg', gender = 'female'} = {}) {
  if (provider === 'none') return null;
  if (provider === 'edge') {
    execFileSync('python3', ['-m', 'edge_tts', '--voice', voiceFor(voice, gender), '--text', text, '--write-media', outPath], {stdio: ['ignore', 'ignore', 'pipe']});
    return outPath;
  }
  if (provider === 'gemini') {
    if (process.env.GEMINI_PAID !== '1') throw new Error('gemini disabled: customer text needs the paid tier (set GEMINI_PAID=1 once billing exists)');
    throw new Error('gemini provider not implemented/verified yet'); // TODO when card exists
  }
  throw new Error('unknown TTS_PROVIDER ' + provider);
}
