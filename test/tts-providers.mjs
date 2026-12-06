// The speech seam: a provider turns a scene's voice line into an audio file, and nothing else in the
// pipeline knows which engine made it. Edge stays the default and stays selectable; the site
// endpoint is exercised here against a local fake, so the day the site ships /api/video/tts the
// switch is one env var.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {synth, providerNames, voiceFor} from '../tts/index.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-seam-'));
const out = path.join(dir, 's0.mp3');
const WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(64)]);

let seen = null;
let mode = 'ok';
const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  seen = {url: req.url, key: req.headers['x-video-hook'], body: JSON.parse(Buffer.concat(chunks).toString() || '{}')};
  if (mode === 'ok') {
    res.writeHead(200, {'Content-Type': 'audio/wav'});
    return res.end(WAV);
  }
  res.writeHead(500, {'Content-Type': 'application/json'});
  res.end('{"ok":false,"error":"boom"}');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/api/video/tts`;

let pass = 0; const fails = [];
const check = async (name, fn) => { try { await fn(); pass++; } catch (e) { fails.push(`${name}: ${e.message}`); } };
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); };

await check('the provider list keeps edge and offers the site', () => {
  eq(providerNames(), ['edge', 'site', 'none'], 'providers');
  eq(voiceFor('eg', 'female'), 'ar-EG-SalmaNeural', 'egyptian female');
  eq(voiceFor('eg', 'male'), 'ar-EG-ShakirNeural', 'egyptian male');
});

await check('site provider sends the scene line and writes the returned audio', async () => {
  process.env.SITE_TTS_URL = url;
  process.env.SITE_HOOK_KEY = 'k-test';
  const file = await synth('site', 'المية سر الحياة', out, {voice: 'eg', gender: 'female', style: 'كلام طبيعي'});
  eq(seen.url, '/api/video/tts', 'path');
  eq(seen.key, 'k-test', 'auth header');
  eq(seen.body, {text: 'المية سر الحياة', voice: 'eg', gender: 'female', style: 'كلام طبيعي'}, 'body');
  eq(file, path.join(dir, 's0.wav'), 'wav keeps an honest extension');
  eq(fs.readFileSync(file).length, WAV.length, 'bytes written');
});

await check('site provider reports the endpoint status instead of a silent empty file', async () => {
  mode = 'fail';
  const msg = await synth('site', 'نص', path.join(dir, 's1.mp3'), {voice: 'eg'}).then(() => 'no throw', (e) => e.message);
  eq(msg, 'tts endpoint 500: {"ok":false,"error":"boom"}', 'error text');
  mode = 'ok';
});

await check('site provider names the missing url', async () => {
  delete process.env.SITE_TTS_URL;
  const msg = await synth('site', 'نص', out, {voice: 'eg'}).then(() => 'no throw', (e) => e.message);
  eq(msg, 'site tts not configured: SITE_TTS_URL is not set', 'error text');
});

await check('an unknown provider is named, with the ones that exist', async () => {
  const msg = await synth('gemini', 'نص', out, {voice: 'eg'}).then(() => 'no throw', (e) => e.message);
  eq(msg, 'unknown TTS_PROVIDER gemini (have edge, site, none)', 'error text');
});

await check('none still means on-screen text only', async () => {
  eq(await synth('none', 'نص', out, {voice: 'eg'}), null, 'returns null');
});

await check('build.mjs still defaults to edge and passes a style through', () => {
  const b = fs.readFileSync(path.resolve('build.mjs'), 'utf8');
  if (!b.includes("TTS_PROVIDER||'edge'")) throw new Error('edge is no longer the default provider');
  if (!b.includes('style:plan.style||process.env.TTS_STYLE')) throw new Error('style is not passed to the provider');
});

server.close();
if (fails.length) { console.error('FAIL\n' + fails.join('\n')); process.exit(1); }
console.log(`PASS ${pass} groups: provider list, site audio written, endpoint status surfaced, missing url named, unknown provider named, none, edge default`);
