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
  if (mode === '429') {
    res.writeHead(429, {'Content-Type': 'application/json', 'Retry-After': '25'});
    return res.end('{"ok":false,"error":"tts_429","detail":"generate_content_free_tier_requests exceeded"}');
  }
  if (mode === 'json200') {
    res.writeHead(200, {'Content-Type': 'application/json'});
    return res.end('{"ok":false,"error":"tts_429"}');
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

await check('a 429 carries the status, the code and the wait the endpoint asked for', async () => {
  mode = '429';
  const e = await synth('site', 'نص', path.join(dir, 's2.mp3'), {voice: 'eg'}).then(() => null, (x) => x);
  eq(e && e.status, 429, 'status');
  eq(e && e.code, 'tts_429', 'code');
  eq(e && e.retryable, true, 'worth waiting out');
  eq(e && e.retryAfterMs, 25000, 'Retry-After in ms');
  eq(/generate_content_free_tier_requests/.test(e.message), true, 'the body is still in the message for a human');
  eq(seen.body.text, 'نص', 'the scene line was sent');
  mode = 'ok';
});

await check('a 200 carrying json is refused instead of written as a broken audio file', async () => {
  mode = 'json200';
  const e = await synth('site', 'نص', path.join(dir, 's3.mp3'), {voice: 'eg'}).then(() => null, (x) => x);
  eq(e && e.status, 200, 'status');
  eq(e && e.code, 'tts_429', 'code');
  eq(e && e.retryable, true, 'a quota answer in a 200 is still a wait');
  eq(fs.existsSync(path.join(dir, 's3.mp3')), false, 'nothing written');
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

await check('build.mjs defaults to the site voice, passes a style through, and speaks through the resilient seam', () => {
  const b = fs.readFileSync(path.resolve('build.mjs'), 'utf8');
  if (!b.includes("TTS_PROVIDER||'site'")) throw new Error('the site voice is no longer the default provider');
  if (b.includes("TTS_PROVIDER||'edge'")) throw new Error('edge is back as the default provider');
  if (!b.includes('style:plan.style||process.env.TTS_STYLE')) throw new Error('style is not passed to the provider');
  if (!b.includes('speakAll')) throw new Error('build.mjs no longer paces, retries and falls back');
  if (!b.includes("writeFileSync('speech.json'")) throw new Error('the per-scene provider record is not written');
});

server.close();
if (fails.length) { console.error('FAIL\n' + fails.join('\n')); process.exit(1); }
console.log(`PASS ${pass} groups: provider list, site audio written, endpoint status surfaced, 429 fields, json-in-200 refused, missing url named, unknown provider named, none, site default and resilient seam`);
