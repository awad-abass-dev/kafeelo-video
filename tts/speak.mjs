// Speech that survives a free-tier quota: the site's TTS route refuses a burst with tts_429, and a
// paid job must still come back with audio. So calls are paced and a refusal is waited out, with more
// patience for a quota than for a plain server fault.
//
// One voice per video. The fallback (edge-tts) is only used when nothing has been spoken yet, so the
// whole clip moves to it together; once the site voice is in the file, a scene that will not speak
// fails the job instead of swapping the speaker mid-clip. A delivered one-minute video had its last
// scene spoken by edge after the site rate limited (row e28aea86, 2026-12-08), which is worse for the
// customer than an honest failure and a refund.
import {synth as defaultSynth} from './index.mjs';

const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));

export const DEFAULTS = {
  maxAttempts: 4,        // one try plus three retries on the endpoint
  quotaAttempts: 6,      // a rate limit is waited out longer: one try plus five, up to ~2.5 minutes
  baseMs: 10000,         // first wait; doubles each retry
  capMs: 60000,
  jitter: 0.25,
  minIntervalMs: 6000,   // gap between calls to the endpoint, so a burst never leaves the runner
  paceProviders: ['site'], // only the endpoint that has a quota is paced; edge has none
  fallbackAttempts: 2,
};

const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : d;
};

// Env knobs, so the waits can be tuned from the workflow without a code change.
export function settings(env = process.env) {
  return {
    maxAttempts: Math.max(1, Math.round(num(env.TTS_MAX_ATTEMPTS, DEFAULTS.maxAttempts))),
    quotaAttempts: Math.max(1, Math.round(num(env.TTS_QUOTA_ATTEMPTS, DEFAULTS.quotaAttempts))),
    baseMs: num(env.TTS_BACKOFF_MS, DEFAULTS.baseMs),
    capMs: num(env.TTS_BACKOFF_MAX_MS, DEFAULTS.capMs),
    jitter: DEFAULTS.jitter,
    minIntervalMs: num(env.TTS_MIN_INTERVAL_MS, DEFAULTS.minIntervalMs),
    paceProviders: DEFAULTS.paceProviders,
    fallbackAttempts: Math.max(1, Math.round(num(env.TTS_FALLBACK_ATTEMPTS, DEFAULTS.fallbackAttempts))),
  };
}

// A refusal worth waiting out: a quota or a server fault. A 400 is a bad request and will fail the
// same way again, so it falls back immediately instead of burning the run's minutes.
// A quota refusal, which is worth waiting out longer than a server fault: the endpoint will usually
// take the same voice again after a pause.
export function isQuota(e) {
  if (!e) return false;
  return Number(e.status || 0) === 429 || String(e.code || '') === 'tts_429';
}

export function isRetryable(e) {
  if (!e) return false;
  if (e.retryable === true) return true;
  if (e.retryable === false) return false;
  const s = Number(e.status || 0);
  return s === 408 || s === 429 || s >= 500;
}

// Log-safe description of an error: status and code, never the response body, because the run log
// of a public repository is public and a body can echo the scene's text.
export function describe(e) {
  if (!e) return 'unknown error';
  const parts = [];
  if (e.status) parts.push(`http ${e.status}`);
  if (e.code) parts.push(String(e.code));
  if (!parts.length) return String(e.message || 'error').slice(0, 120);
  return parts.join(' ');
}

// Retry-After from the endpoint wins when it sends one; otherwise exponential backoff with jitter.
export function retryWait(e, attempt, cfg, random = Math.random) {
  const hinted = Number(e && e.retryAfterMs);
  if (Number.isFinite(hinted) && hinted > 0) return Math.min(hinted, cfg.capMs * 2);
  const raw = Math.min(cfg.capMs, cfg.baseMs * 2 ** (attempt - 1));
  const j = raw * (cfg.jitter || 0) * (random() * 2 - 1);
  return Math.max(0, Math.round(raw + j));
}

function tally(rows, provider, fallback, degradedAt) {
  const counts = {};
  for (const r of rows) counts[r.provider] = (counts[r.provider] || 0) + 1;
  const total = rows.length;
  const fellBack = rows.filter((r) => r.fellBack).length;
  return {total, counts, fellBack, fallbackRate: total ? fellBack / total : 0,
    primary: provider, fallback, degradedAt};
}

export function summaryLine(result) {
  const counts = Object.entries(result.counts).map(([k, v]) => `${k} ${v}/${result.total}`).join(', ');
  const pct = Math.round(result.fallbackRate * 100);
  return `speech: ${counts || 'no scenes'} (fallback ${result.fellBack}/${result.total} = ${pct}%)`;
}

// plan.scenes[i].voice is spoken; the file each provider wrote is returned per scene.
export async function speakAll(plan, opts = {}) {
  const cfg = {...DEFAULTS, ...settings(opts.env), ...(opts.settings || {})};
  const provider = opts.provider || 'site';
  const fallback = opts.fallback || 'edge';
  const useFallback = !!fallback && fallback !== provider;
  const synthFn = opts.synthFn || defaultSynth;
  const log = opts.log || (() => {});
  const sleep = opts.sleep || sleepDefault;
  const now = opts.now || (() => Date.now());
  const random = opts.random || Math.random;
  const outPath = opts.outPath || ((i) => `public/s${i}.mp3`);
  // Scenes whose line did not change keep the audio already measured for them, so a length
  // adjustment only pays for the scenes it actually rewrote (site TTS is quota-limited).
  const reuse = opts.reuse || null;
  const voice = opts.voice ?? plan.voice ?? 'eg';
  const gender = opts.gender ?? plan.gender ?? 'female';
  const style = opts.style ?? '';
  const scenes = Array.isArray(plan.scenes) ? plan.scenes : [];
  // Pacing exists to keep a burst off a quota-limited endpoint. Free edge-tts has no quota, so a
  // default edge render must not spend six seconds a scene waiting for nothing.
  const paceMs = (cfg.paceProviders || DEFAULTS.paceProviders).includes(provider) ? cfg.minIntervalMs : 0;

  const results = [];
  let degraded = false;     // the primary refused before anything was spoken: the whole video moves
  let degradedBy = null;
  let lastCallAt = null;

  for (let i = 0; i < scenes.length; i++) {
    const kept = reuse && reuse[i];
    if (kept && kept.file) {
      results.push({index: i, provider: kept.provider || provider, attempts: 0, waitedMs: 0,
        fellBack: false, file: kept.file, reused: true});
      log(`scene ${i + 1}/${scenes.length}: kept ${kept.provider || provider} audio from the first pass`);
      continue;
    }
    const text = scenes[i].voice;
    const file = outPath(i);
    const started = now();
    const row = {index: i, provider: null, attempts: 0, waitedMs: 0, fellBack: false, file: null};
    let lastErr = null;
    const useNow = degraded ? fallback : provider;
    // A quota gets more patience than a server fault, and the budget is re-read after each refusal.
    const budget = () => (isQuota(lastErr) ? cfg.quotaAttempts : cfg.maxAttempts);

    for (let attempt = 1; attempt <= budget(); attempt++) {
      if (lastCallAt !== null && paceMs > 0 && useNow === provider) {
        const wait = paceMs - (now() - lastCallAt);
        if (wait > 0) { row.waitedMs += wait; await sleep(wait); }
      }
      lastCallAt = now();
      row.attempts = attempt;
      try {
        row.file = await synthFn(useNow, text, file, {voice, gender, style});
        row.provider = useNow;
        row.fellBack = degraded;
        if (degraded) row.reason = describe(degradedBy);
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        if (!isRetryable(e) || attempt >= budget()) break;
        const wait = retryWait(e, attempt, cfg, random);
        row.waitedMs += wait;
        log(`scene ${i + 1}: ${useNow} ${describe(e)}, retry ${attempt}/${budget() - 1} in ${(wait / 1000).toFixed(1)}s`);
        await sleep(wait);
      }
    }

    if (!row.file) {
      const spokenAlready = results.some((r) => r.file && r.provider === provider);
      if (degraded || spokenAlready || !useFallback) {
        throw new Error(`speech failed on ${useNow} after ${row.attempts} attempt(s): ${describe(lastErr)}` +
          (degraded || spokenAlready ? '; a fallback now would change the voice mid-video' : ''));
      }
      // Nothing has been spoken yet, so the whole video can move to the fallback and keep one voice.
      log(`scene ${i + 1}: ${provider} gave up (${describe(lastErr)}); the whole video moves to ${fallback} so it keeps one voice`);
      degraded = true;
      degradedBy = lastErr;
      for (let attempt = 1; attempt <= cfg.fallbackAttempts; attempt++) {
        row.attempts += 1;
        try {
          row.file = await synthFn(fallback, text, file, {voice, gender, style});
          row.provider = fallback;
          row.fellBack = true;
          row.reason = describe(lastErr);
          break;
        } catch (e) {
          lastErr = e;
          if (attempt === cfg.fallbackAttempts) {
            throw new Error(`speech failed on ${provider} and ${fallback}: ${describe(e)}`);
          }
          await sleep(retryWait(e, attempt, cfg, random));
        }
      }
    }

    row.ms = now() - started;
    results.push(row);
    log(`scene ${i + 1}/${scenes.length}: ${row.provider}${row.fellBack ? ' (fallback)' : ''}, ` +
      `${row.attempts} call${row.attempts === 1 ? '' : 's'}, ${(row.ms / 1000).toFixed(1)}s`);
  }

  return {scenes: results, ...tally(results, provider, fallback, degraded ? results.findIndex((r) => r.fellBack) : -1)};
}
