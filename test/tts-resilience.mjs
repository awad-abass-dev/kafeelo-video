// A paid job must come back with audio even when the site's free-tier TTS refuses a burst.
// This exercises the retry, the pacing and the fallback with a fake provider and a fake clock, so it
// runs offline in milliseconds and measures the waits rather than sleeping through them.
import assert from 'node:assert/strict';
import {speakAll, summaryLine, retryWait, isRetryable, describe, settings, DEFAULTS} from '../tts/speak.mjs';

let pass = 0; const fails = [];
const check = async (name, fn) => { try { await fn(); pass++; } catch (e) { fails.push(`${name}: ${e.message}`); } };
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); };

const plan = (n = 3) => ({title: 'ت', voice: 'eg', gender: 'female',
  scenes: Array.from({length: n}, (_, i) => ({type: i ? 'stat' : 'title', text: 'ن', voice: `سطر رقم ${i + 1}`}))});

// A clock that only moves when something waits, so pacing and backoff are exact and instant.
function clock() {
  let t = 0; const sleeps = [];
  return {sleeps, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; },
    advance: (ms) => { t += ms; }};
}

const httpError = (status, code = '', extra = {}) =>
  Object.assign(new Error(`tts endpoint ${status}: body`), {status, code, retryable: status === 429 || status >= 500}, extra);

// A provider script: each call pops the next behaviour, then repeats the last one.
function fake(script, log) {
  const calls = [];
  return {
    calls,
    fn: async (provider, text, outPath) => {
      calls.push({provider, text});
      const q = script[provider] || ['ok'];
      const step = q.length > 1 ? q.shift() : q[0];
      if (log) log.push(`${provider}:${step}`);
      if (step === 'ok') return outPath.replace(/\.mp3$/, '.wav');
      throw httpError(...step);
    },
  };
}

const settingsFast = {maxAttempts: 4, quotaAttempts: 6, baseMs: 10000, capMs: 60000, jitter: 0, minIntervalMs: 6000, fallbackAttempts: 2};

await check('the defaults pace calls and give the endpoint four tries', () => {
  const s = settings({});
  eq(s.maxAttempts, 4, 'attempts');
  eq(s.baseMs, 10000, 'base');
  eq(s.minIntervalMs, 6000, 'pace');
  eq(settings({TTS_MAX_ATTEMPTS: '2', TTS_MIN_INTERVAL_MS: '0'}).maxAttempts, 2, 'env override');
  eq(settings({TTS_MAX_ATTEMPTS: 'nonsense'}).maxAttempts, DEFAULTS.maxAttempts, 'a bad value keeps the default');
});

await check('a retryable refusal is a 429 or a 5xx, and a 400 is not', () => {
  eq(isRetryable(httpError(429, 'tts_429')), true, '429');
  eq(isRetryable(httpError(503)), true, '503');
  eq(isRetryable(httpError(400, 'bad_request')), false, '400');
  eq(isRetryable(Object.assign(new Error('x'), {retryable: false, status: 500})), false, 'an explicit no wins');
});

await check('backoff doubles from the base, honours Retry-After, and stops at the cap', () => {
  const cfg = {...settingsFast, jitter: 0};
  eq(retryWait(httpError(429), 1, cfg, () => 0.5), 10000, 'first wait');
  eq(retryWait(httpError(429), 2, cfg, () => 0.5), 20000, 'second wait');
  eq(retryWait(httpError(429), 5, cfg, () => 0.5), 60000, 'capped');
  eq(retryWait(httpError(429, 'tts_429', {retryAfterMs: 30000}), 1, cfg, () => 0.5), 30000, 'Retry-After wins');
});

await check('the log-safe description never carries the response body', () => {
  const e = Object.assign(new Error('tts endpoint 429: {"error":"tts_429","detail":"سطر من نص العميل"}'),
    {status: 429, code: 'tts_429'});
  eq(describe(e), 'http 429 tts_429', 'status and code only');
});

await check('an endpoint that answers first time costs no wait and no fallback', async () => {
  const c = clock(); const f = fake({site: ['ok']});
  const r = await speakAll(plan(3), {provider: 'site', fallback: 'edge', synthFn: f.fn,
    sleep: c.sleep, now: c.now, settings: settingsFast});
  eq(r.counts, {site: 3}, 'all scenes on the site');
  eq(r.fellBack, 0, 'no fallback');
  eq(r.fallbackRate, 0, 'rate');
  eq(r.scenes.map((s) => s.attempts), [1, 1, 1], 'one call each');
  eq(f.calls.filter((x) => x.provider === 'site').length, 3, 'three site calls');
});

await check('a 429 is waited out and the scene still comes back on the site', async () => {
  const c = clock(); const f = fake({site: [[429, 'tts_429'], 'ok']});
  const log = [];
  const r = await speakAll(plan(1), {provider: 'site', fallback: 'edge', synthFn: f.fn,
    sleep: c.sleep, now: c.now, random: () => 0.5, settings: settingsFast, log: (l) => log.push(l)});
  eq(r.counts, {site: 1}, 'site recovered');
  eq(r.scenes[0].attempts, 2, 'two calls');
  eq(c.sleeps.includes(10000), true, `waited the base backoff, sleeps=${JSON.stringify(c.sleeps)}`);
  eq(log.some((l) => /retry 1\/5 in 10\.0s/.test(l)), true, 'the retry is logged, with the quota budget');
  eq(log.some((l) => /سطر/.test(l)), false, 'no scene text in the log');
});

await check('a refusal that will not clear before anything is spoken moves the whole video to one voice', async () => {
  const c = clock(); const f = fake({site: [[429, 'tts_429']], edge: ['ok']});
  const log = [];
  const r = await speakAll(plan(4), {provider: 'site', fallback: 'edge', synthFn: f.fn,
    sleep: c.sleep, now: c.now, random: () => 0.5, settings: settingsFast, log: (l) => log.push(l)});
  eq(r.counts, {edge: 4}, 'every scene spoken by the fallback');
  eq(r.fellBack, 4, 'counted');
  eq(r.fallbackRate, 1, 'rate');
  eq(f.calls.filter((x) => x.provider === 'site').length, 6, 'a quota is waited out six times, then left alone');
  eq(r.scenes[0].attempts, 7, 'six site tries plus one edge call');
  eq(r.scenes[1].attempts, 1, 'later scenes go straight to the fallback');
  eq(r.degradedAt, 0, 'degraded from the first scene');
  eq(log.filter((l) => /gave up/.test(l)).length, 1, 'said once');
});

await check('a scene that fails after the voice is in the file fails the job, and never changes the voice mid-video', async () => {
  const c = clock();
  // Scene 1 speaks on the site voice; every call after it is rate limited.
  const f = fake({site: ['ok', [429, 'tts_429']], edge: ['ok']});
  const log = [];
  const msg = await speakAll(plan(3), {provider: 'site', fallback: 'edge', synthFn: f.fn,
    sleep: c.sleep, now: c.now, random: () => 0.5, settings: settingsFast, log: (l) => log.push(l)})
    .then(() => 'no throw', (e) => e.message);
  eq(/speech failed on site after 6 attempt\(s\): http 429 tts_429/.test(msg), true, msg);
  eq(/change the voice mid-video/.test(msg), true, msg);
  eq(f.calls.filter((x) => x.provider === 'edge').length, 0, 'the fallback was never used');
  eq(log.some((l) => /moves to edge/.test(l)), false, 'no switch was announced');
});

await check('a 400 falls back at once instead of burning the run on retries', async () => {
  const c = clock(); const f = fake({site: [[400, 'bad_request']], edge: ['ok']});
  const r = await speakAll(plan(2), {provider: 'site', fallback: 'edge', synthFn: f.fn,
    sleep: c.sleep, now: c.now, settings: settingsFast});
  eq(r.counts, {edge: 2}, 'fallback');
  eq(f.calls.filter((x) => x.provider === 'site').length, 1, 'no retry for a bad request');
  eq(c.sleeps, [], 'no wait at all');
});

await check('calls to the endpoint are paced, never fired as a burst', async () => {
  const c = clock(); const f = fake({site: ['ok']});
  await speakAll(plan(5), {provider: 'site', fallback: 'edge', synthFn: f.fn,
    sleep: c.sleep, now: c.now, settings: settingsFast});
  const paceWaits = c.sleeps.filter((ms) => ms === 6000);
  eq(paceWaits.length, 4, `four gaps between five calls, sleeps=${JSON.stringify(c.sleeps)}`);
});

await check('a free provider with no quota is never paced', async () => {
  const c = clock(); const f = fake({edge: ['ok']});
  await speakAll(plan(4), {provider: 'edge', fallback: 'edge', synthFn: f.fn,
    sleep: c.sleep, now: c.now, settings: settingsFast});
  eq(c.sleeps, [], `no wait on an unpaced provider, sleeps=${JSON.stringify(c.sleeps)}`);
});

await check('the fallback gets its own retry, and both engines failing is a loud error', async () => {
  const c = clock(); const f = fake({site: [[429, 'tts_429']], edge: [[503, 'upstream'], 'ok']});
  const r = await speakAll(plan(1), {provider: 'site', fallback: 'edge', synthFn: f.fn,
    sleep: c.sleep, now: c.now, settings: settingsFast});
  eq(r.counts, {edge: 1}, 'a second edge attempt saved the scene');

  const g = fake({site: [[429, 'tts_429']], edge: [[500, 'upstream']]});
  const msg = await speakAll(plan(1), {provider: 'site', fallback: 'edge', synthFn: g.fn,
    sleep: clock().sleep, now: clock().now, settings: settingsFast}).then(() => 'no throw', (e) => e.message);
  eq(/speech failed on site and edge: http 500 upstream/.test(msg), true, msg);
});

await check('no fallback configured means the primary error is reported, not swallowed', async () => {
  const c = clock(); const f = fake({site: [[429, 'tts_429']]});
  const msg = await speakAll(plan(1), {provider: 'site', fallback: 'site', synthFn: f.fn,
    sleep: c.sleep, now: c.now, settings: settingsFast}).then(() => 'no throw', (e) => e.message);
  eq(msg, 'speech failed on site after 6 attempt(s): http 429 tts_429', 'reported');
});

await check('the summary line makes the fallback rate readable at a glance', async () => {
  const c = clock(); const f = fake({site: ['ok'], edge: ['ok']});
  const r = await speakAll(plan(2), {provider: 'site', fallback: 'edge', synthFn: f.fn,
    sleep: c.sleep, now: c.now, settings: {...settingsFast, maxAttempts: 1}});
  eq(summaryLine(r), 'speech: site 2/2 (fallback 0/2 = 0%)', 'clean run');
  const g = fake({site: [[429, 'tts_429']], edge: ['ok']});
  const r2 = await speakAll(plan(2), {provider: 'site', fallback: 'edge', synthFn: g.fn,
    sleep: clock().sleep, now: clock().now, settings: {...settingsFast, maxAttempts: 1}});
  eq(summaryLine(r2), 'speech: edge 2/2 (fallback 2/2 = 100%)', 'fully fallen back');
});

if (fails.length) { console.error('FAIL\n' + fails.join('\n')); process.exit(1); }
console.log(`PASS ${pass} groups: defaults, retryable classification, backoff and Retry-After, log-safe errors, clean run, 429 recovered, sticky fallback, 400 no retry, pacing, unpaced free provider, fallback retry, no-fallback error, summary line`);
