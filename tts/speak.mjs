// Speech that survives a free-tier quota: the site's TTS route refuses a burst with tts_429, and a
// paid job must still come back with audio. So calls are paced, a refusal is retried with backoff,
// and once the endpoint has refused for good the rest of the video is spoken by the free fallback
// (edge-tts) rather than failing the customer's job. Every scene records which provider spoke it.
import {synth as defaultSynth} from './index.mjs';

const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));

export const DEFAULTS = {
  maxAttempts: 4,        // one try plus three retries on the endpoint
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
  let degraded = false;     // the endpoint refused for good: stop paying its wait on every scene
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

    if (!degraded) {
      for (let attempt = 1; attempt <= cfg.maxAttempts; attempt++) {
        if (lastCallAt !== null && paceMs > 0) {
          const wait = paceMs - (now() - lastCallAt);
          if (wait > 0) { row.waitedMs += wait; await sleep(wait); }
        }
        lastCallAt = now();
        row.attempts = attempt;
        try {
          row.file = await synthFn(provider, text, file, {voice, gender, style});
          row.provider = provider;
          lastErr = null;
          break;
        } catch (e) {
          lastErr = e;
          if (!isRetryable(e) || attempt === cfg.maxAttempts) break;
          const wait = retryWait(e, attempt, cfg, random);
          row.waitedMs += wait;
          log(`scene ${i + 1}: ${provider} ${describe(e)}, retry ${attempt}/${cfg.maxAttempts - 1} in ${(wait / 1000).toFixed(1)}s`);
          await sleep(wait);
        }
      }
      if (lastErr) {
        degraded = true;
        log(`scene ${i + 1}: ${provider} gave up (${describe(lastErr)}); ` +
          `${useFallback ? `falling back to ${fallback}` : 'no fallback available'} for this and the remaining scenes`);
      }
    }

    if (!row.provider) {
      if (!useFallback) throw new Error(`speech failed: ${describe(lastErr)}`);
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
