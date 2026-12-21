// Render worker for the Kafeelo bot. Mirrors the repo's own DB pattern: Supabase RPC with the
// publishable key, worker calls gated by a key stored in ya_private (k = 'video_worker').
// Commands: fetch <job_id> | deliver <job_id> | fail <job_id>
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';

const SB_URL = process.env.SB_URL || 'https://feiedpycjfeoczvqwoal.supabase.co';
const SB_KEY = process.env.SB_KEY || '';
const WORKER_KEY = process.env.VIDEO_WORKER_KEY || '';
const TG_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TG_API = process.env.TG_API_BASE || 'https://api.telegram.org';
const WA_TOKEN = process.env.WHATSAPP_TOKEN || '';
const WA_PHONE_ID = process.env.WHATSAPP_PHONE_ID || '';
const GRAPH = process.env.GRAPH_BASE || 'https://graph.facebook.com/v20.0';
// Refunds belong to the site: it holds the server credentials and the ledger. The worker only
// reports the outcome of a job it was given. Both are empty until that endpoint exists, and then
// the report is the only change needed here.
const SITE_HOOK_URL = process.env.SITE_HOOK_URL || '';
// Delivery through the product: it holds the channel tokens, the worker holds none. The site pulls
// the run artifact itself through the GitHub API, so the worker only names the run.
const SITE_DELIVER_URL = process.env.SITE_DELIVER_URL || '';
const RUN_ID = process.env.GITHUB_RUN_ID || '';
const ARTIFACT_ID = process.env.ARTIFACT_ID || '';
const SITE_HOOK_KEY = process.env.SITE_HOOK_KEY || '';

// A missing secret must name itself, not surface as a vague failure three steps later.
const REQUIRED = {
  base: ['SB_KEY', 'VIDEO_WORKER_KEY'],
  telegram: ['TELEGRAM_BOT_TOKEN'],
  whatsapp: ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_ID'],
};

function missingSecrets(platform) {
  const names = [...REQUIRED.base, ...(REQUIRED[platform] || [])];
  return names.filter((n) => !process.env[n]);
}

function requireEnv(platform) {
  const miss = missingSecrets(platform);
  if (miss.length) {
    const e = new Error(`missing secret(s): ${miss.join(', ')}`);
    e.config = true;
    throw e;
  }
}

// The site holds the channel tokens and posts the file itself, so a job on a channel the worker will
// never send on must not demand that channel's token. On 2026-12-07 this demand stopped two real
// Telegram jobs at the fetch step with "missing secret(s): TELEGRAM_BOT_TOKEN" while the site could
// deliver perfectly well. Only a direct send needs the token.
const siteDelivers = () => !!SITE_DELIVER_URL;

function requireEnvForJob(platform) {
  const channel = siteDelivers() ? [] : (REQUIRED[platform] || []);
  const miss = [...REQUIRED.base, ...channel].filter((n) => !process.env[n]);
  if (miss.length) {
    const e = new Error(`missing secret(s): ${miss.join(', ')}`);
    e.config = true;
    throw e;
  }
}

// The preflight cannot know a job's platform before it reads the row, so only the base secrets
// stop it here. A missing channel token stops the run at fetch, naming itself, and only for a job
// on that channel: a WhatsApp job must not be blocked by an absent Telegram token.
function checkConfig() {
  const rowsOut = [];
  for (const [group, names] of Object.entries(REQUIRED)) {
    for (const n of names) rowsOut.push([group, n, !!process.env[n]]);
  }
  for (const [g, n, ok] of rowsOut) console.log(`${ok ? 'ok     ' : 'MISSING'} ${g.padEnd(9)} ${n}`);
  const baseMissing = rowsOut.filter((r) => !r[2] && r[0] === 'base');
  const channelMissing = rowsOut.filter((r) => !r[2] && r[0] !== 'base');
  if (baseMissing.length) { console.log(`\n${baseMissing.length} missing (base)`); process.exitCode = 78; return; }
  if (channelMissing.length) {
    const what = `a ${channelMissing.map((r) => r[0]).join('/')} job would stop at fetch until ` +
      `${channelMissing.map((r) => r[1]).join(', ')} is set`;
    console.log(siteDelivers()
      ? `\nbase present; ${what} - not needed while SITE_DELIVER_URL is set, because the site posts the file`
      : `\nbase present; ${what}`);
    return;
  }
  console.log('\nall present');
}

// Telegram bots may send up to 50 MB; WhatsApp Cloud API video is capped at 16 MB.
const LIMITS = {telegram: 50 * 1024 * 1024, whatsapp: 16 * 1024 * 1024};
const RECEIPT = 'delivery.json';

async function rpc(fn, args) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json'},
    body: JSON.stringify(args || {}),
    signal: AbortSignal.timeout(20000),
  });
  const text = await r.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = text; } }
  if (!r.ok) {
    const msg = (data && (data.message || data.hint || data.details)) || `rpc ${fn} HTTP ${r.status}`;
    throw new Error(String(msg).slice(0, 200));
  }
  return data;
}

// One POST per job outcome. No chat id, no phone, no text: the site already holds the row.
// A hook failure is logged and never fails the job, because the customer already has the video.
async function reportOutcome(payload) {
  if (!SITE_HOOK_URL || !SITE_HOOK_KEY) { console.log('site hook not configured; outcome not reported'); return false; }
  try {
    const r = await fetch(SITE_HOOK_URL, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'x-video-hook': SITE_HOOK_KEY},
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error('hook ' + r.status);
    console.log(`site hook: ${payload.outcome} reported`);
    return true;
  } catch (e) {
    console.error(`site hook failed: ${e.message}`);
    return false;
  }
}

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const rows = (v) => (Array.isArray(v) ? v : (v ? [v] : []));

async function jobRow(id) {
  const r = rows(await rpc('ya_video_get', {p_key: WORKER_KEY, p_id: id}));
  if (!r.length) throw new Error('job not found');
  return r[0];
}

function metaFor(job) {
  return {
    job_id: job.id,
    session: String(job.session || ''),
    platform: job.platform || 'telegram',
    chat: String(job.chat || ''),
    voice: job.voice || 'eg',
    minutes: job.minutes ?? 3,
    seconds: job.seconds ?? (job.minutes ?? 3) * 60,
  };
}

// Anyone holding the site's public key can create a job row, so before spending a render
// minute check that the chat really belongs to an active account. Unverifiable = not rendered.
async function accountAllowed(job) {
  const wa = job.platform === 'whatsapp';
  const fn = wa ? 'ya_gate2' : 'ya_gate_tg2';
  const args = wa ? {p_phone: String(job.chat || '').replace(/\D/g, '')} : {p_chat: String(job.chat || '')};
  try {
    const r = rows(await rpc(fn, args))[0];
    return !!(r && r.allowed === true);
  } catch {
    return false;
  }
}

async function fetchJob(id) {
  requireEnv();
  const job = await jobRow(id);
  // Now the platform is known. A missing token for THIS channel stops the run by name, but only when
  // the worker is the one that would post on it.
  requireEnvForJob(job.platform);
  // Write the destination before anything can fail, so a later fail() can still reach the customer.
  fs.writeFileSync('meta.json', JSON.stringify(metaFor(job)));
  // A dispatch that arrives twice must not render or send twice. The site retries a dispatch that
  // looks stuck, and the workflow serialises runs per job id, so a second run for a job that
  // already delivered is a no-op here. 'rendering' is not skipped: that is the recovery path for a
  // run that died halfway.
  if (job.message_id || ['done', 'delivered'].includes(String(job.status || ''))) {
    fs.writeFileSync('skip.txt', 'already-done');
    console.log(`job ${id} already delivered (status ${job.status}, message ${job.message_id || 'none'}); nothing to do`);
    return;
  }
  // A smoke row is the only thing the placeholder planner may touch.
  if (/^smoke:/.test(String(job.session || ''))) fs.writeFileSync('smoke.txt', '1');
  if (!(await accountAllowed(job))) {
    await rpc('ya_video_fail', {p_key: WORKER_KEY, p_id: id, p_stage: 'unauthorized'});
    fs.writeFileSync('skip.txt', 'unauthorized');
    console.log(`job ${id} refused: chat ${job.chat} on ${job.platform} is not an active account`);
    return;
  }
  // A row arrives with a topic, not a plan. If the site already stored a plan, use it; otherwise
  // the plan step writes it and stores it back, so a retry never plans twice.
  if (job.scenes) fs.writeFileSync('scenes.json', JSON.stringify(job.scenes));
  else fs.writeFileSync('topic.txt', String(job.topic || ''));
  fs.writeFileSync('voice.txt', String(job.voice || 'eg'));
  fs.writeFileSync('minutes.txt', String(job.minutes ?? 3));
  // The row carries the requested length in seconds; the planner needs it or a 10 second request
  // is planned as a whole minute.
  fs.writeFileSync('seconds.txt', String(job.seconds ?? (job.minutes ?? 3) * 60));
  console.log(`fetched job ${id}: ${job.platform}, ${job.seconds ?? (job.minutes ?? 3) * 60}s requested ` +
    `(row label ${job.minutes} min), voice ${job.voice}, ` +
    `plan ${job.scenes ? 'already stored' : 'to be written'}`);
}

function reencode(crf = 33) {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', 'out.mp4', '-c:v', 'libx264', '-crf', String(crf),
    '-preset', 'veryfast', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', 'out.small.mp4']);
  fs.renameSync('out.small.mp4', 'out.mp4');
}

async function tgSendVideo(chat, caption) {
  const form = new FormData();
  form.append('chat_id', String(chat));
  form.append('supports_streaming', 'true');
  if (caption) form.append('caption', caption);
  form.append('video', new Blob([fs.readFileSync('out.mp4')], {type: 'video/mp4'}), 'kafeelo.mp4');
  const r = await fetch(`${TG_API}/bot${TG_TOKEN}/sendVideo`, {method: 'POST', body: form, signal: AbortSignal.timeout(300000)});
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok !== true) {
    const e = new Error(`telegram sendVideo rejected (${r.status})`);
    e.sizeError = r.status === 413 || /too big|too large|entity too large/i.test(j.description || '');
    throw e;
  }
  return String(j.result && j.result.message_id);
}

// WhatsApp Cloud API: upload the bytes first, then send a video message by media id.
async function waSendVideo(to, caption) {
  const up = new FormData();
  up.append('messaging_product', 'whatsapp');
  up.append('type', 'video/mp4');
  up.append('file', new Blob([fs.readFileSync('out.mp4')], {type: 'video/mp4'}), 'kafeelo.mp4');
  const ur = await fetch(`${GRAPH}/${WA_PHONE_ID}/media`, {
    method: 'POST', headers: {Authorization: `Bearer ${WA_TOKEN}`}, body: up, signal: AbortSignal.timeout(300000),
  });
  const uj = await ur.json().catch(() => ({}));
  if (!ur.ok || !uj.id) {
    const e = new Error(`whatsapp media upload rejected (${ur.status})`);
    e.sizeError = ur.status === 413 || /too large|file size/i.test(JSON.stringify(uj));
    throw e;
  }
  const r = await fetch(`${GRAPH}/${WA_PHONE_ID}/messages`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Authorization: `Bearer ${WA_TOKEN}`},
    body: JSON.stringify({messaging_product: 'whatsapp', to, type: 'video', video: {id: uj.id, caption: caption || ''}}),
    signal: AbortSignal.timeout(60000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(`whatsapp sendVideo rejected (${r.status})`);
  const id = j.messages && j.messages[0] && j.messages[0].id;
  if (!id) throw new Error('whatsapp response has no message id');
  return String(id);
}

async function sendVideo(meta, caption) {
  if (meta.platform === 'whatsapp') return waSendVideo(meta.chat, caption);
  return tgSendVideo(meta.chat, caption);
}

// Waits before each attempt at the site's deliver route. A 409 means the site is already sending
// this job, which is exactly what a retry overlapping the first attempt looks like, so it is waited
// out rather than treated as a refusal: on 2026-12-06 14:54 a single 409 {"error":"in_progress"}
// failed a run whose video was fine.
const DELIVER_WAITS = (process.env.SITE_DELIVER_RETRY_MS || '0,5000,15000')
  .split(',').map((n) => Number(n)).filter((n) => Number.isFinite(n) && n >= 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const retryableStatus = (s) => s === 408 || s === 409 || s === 429 || s >= 500;
// A 422 no_account is the site saying it cannot find the row's account yet. On 2026-12-08 four
// finished renders in a row died on it between 10:00 and 10:10 UTC, and the next job on the same
// commit delivered fine, so it is transient on the site's side and a finished video must not be
// thrown away over it. Same backoff as a 409, and the refusal is still fatal after the last try.
const noAccount = (status, text) => status === 422 && /"error"\s*:\s*"no_account"/.test(String(text || ''));
// The same for a 422 artifact_not_found. On 2026-12-08 rows 16beaa91 (14:31) and 6f9e065f (14:33)
// died on it seconds after the upload step printed "Finished uploading artifact content" and a
// download URL, on the very commit that had delivered fine at 14:20. The artifact existed; the site
// looked for it before GitHub indexed it. A finished render must not be thrown away over that.
const artifactMissing = (status, text) => status === 422 && /"error"\s*:\s*"artifact_not_found"/.test(String(text || ''));

const GH_TOKEN = process.env.GITHUB_TOKEN || '';
const GH_REPO = process.env.GITHUB_REPOSITORY || '';
const GH_API = process.env.GITHUB_API_URL || 'https://api.github.com';

// The id of the clip this run uploaded, resolved here rather than left to the site to guess. Waits a
// few seconds for GitHub to list it, because the upload step finishing is not the same moment the
// API will show it.
async function artifactIdForRun() {
  if (ARTIFACT_ID) return ARTIFACT_ID;
  if (!GH_TOKEN || !GH_REPO || !RUN_ID) return '';
  for (let attempt = 0; attempt < 6; attempt++) {
    if (attempt) await sleep(5000);
    try {
      const r = await fetch(`${GH_API}/repos/${GH_REPO}/actions/runs/${RUN_ID}/artifacts`, {
        headers: {Authorization: `Bearer ${GH_TOKEN}`, Accept: 'application/vnd.github+json'},
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) continue;
      const j = await r.json();
      const list = Array.isArray(j.artifacts) ? j.artifacts : [];
      const mine = list.find((a) => a && a.name === `clip-${RUN_ID}`) || list[0];
      if (mine && mine.id) return String(mine.id);
    } catch (e) { /* a slow API is not a failed delivery */ }
  }
  return '';
}

// The site downloads the asset and sends it on the row's own chat. The site keys the call on job_id,
// so a repeat is safe there; anything that is not a waitable status is a real refusal and stops.
async function sendViaSite(meta, bytes) {
  if (!RUN_ID && !ARTIFACT_ID) {
    throw new Error('SITE_DELIVER_URL is set but neither GITHUB_RUN_ID nor ARTIFACT_ID is available');
  }
  let artifact = await artifactIdForRun();
  if (artifact) console.log(`artifact ${artifact} for run ${RUN_ID}`);
  const body = () => JSON.stringify({id: meta.job_id, run_id: RUN_ID, artifact_id: artifact || ARTIFACT_ID,
    platform: meta.platform, minutes: meta.minutes, bytes});
  let lastErr;
  for (let attempt = 0; attempt < DELIVER_WAITS.length; attempt++) {
    if (DELIVER_WAITS[attempt]) await sleep(DELIVER_WAITS[attempt]);
    try {
      const r = await fetch(SITE_DELIVER_URL, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'x-video-worker': WORKER_KEY,
          Authorization: 'Bearer ' + WORKER_KEY},
        body: body(),
        signal: AbortSignal.timeout(120000),
      });
      const text = await r.text();
      if (r.ok) {
        // The site's own answer is the only evidence of what it did, so quote it here. It carries a
        // message id, never customer text, so it is safe in the run log of a public repo.
        console.log(`site deliver: ${r.status} ${text.slice(0, 200)}`);
        let j = null;
        try { j = JSON.parse(text); } catch { /* a plain 200 is enough */ }
        return (j && (j.message_id || j.id)) || 'site-delivered';
      }
      lastErr = new Error(`deliver endpoint ${r.status}: ${text.slice(0, 200)}`);
      if (artifactMissing(r.status, text) && !artifact) {
        // Nothing was sent, so look once more: the artifact may have been indexed since.
        artifact = await artifactIdForRun();
        if (artifact) console.log(`artifact ${artifact} appeared; retrying the deliver`);
      }
      if (!retryableStatus(r.status) && !noAccount(r.status, text) && !artifactMissing(r.status, text)) break;
      if (attempt < DELIVER_WAITS.length - 1) console.log(`${lastErr.message}; retrying in ${DELIVER_WAITS[attempt + 1]}ms`);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

async function deliver(id) {
  const job = await jobRow(id);
  const meta = metaFor(job);
  const limit = LIMITS[meta.platform];
  if (!limit) throw new Error(`platform ${meta.platform} has no delivery path`);
  requireEnvForJob(meta.platform);

  // A previous attempt may have already sent the file. Never send it twice.
  const saved = readJson(RECEIPT);
  let receipt = saved && saved.job_id === id && saved.message_id ? saved : null;
  if (!receipt && job.message_id) receipt = {job_id: id, message_id: job.message_id};

  if (!receipt) {
    let size = fs.statSync('out.mp4').size;
    if (size > limit) { reencode(34); size = fs.statSync('out.mp4').size; }
    if (size > limit) throw new Error(`video still over the ${Math.round(limit / 1048576)} MB ${meta.platform} limit`);
    let messageId;
    if (SITE_DELIVER_URL) {
      // No direct fallback after a failed call: if the site already sent it and the response was
      // lost, a fallback would send the same video to a real customer twice.
      messageId = await sendViaSite(meta, size);
    } else {
      try {
        messageId = await sendVideo(meta, 'فيديو جاهز من كافيلو 🎬');
      } catch (e) {
        // Only a size rejection is safe to retry. A timeout may have delivered already.
        if (!e.sizeError) throw e;
        reencode(36);
        messageId = await sendVideo(meta, 'فيديو جاهز من كافيلو 🎬');
      }
    }
    receipt = {job_id: id, message_id: messageId, platform: meta.platform, bytes: fs.statSync('out.mp4').size};
    fs.writeFileSync(RECEIPT, JSON.stringify(receipt));
  }

  await rpc('ya_video_done', {p_key: WORKER_KEY, p_id: id, p_message_id: receipt.message_id});
  console.log(`delivered on ${meta.platform}, message id ${receipt.message_id}`);
  await reportOutcome({job_id: id, outcome: 'delivered', stage: 'done', platform: meta.platform, minutes: meta.minutes});
}

const MESSAGES = {
  plan: 'معلش، مقدرتش أجهز سيناريو الفيديو من الطلب ده. جرب توضّح المطلوب أكتر.',
  tts: 'معلش، تجهيز الصوت وقف ومقدرتش أكمّل الفيديو.',
  render: 'معلش، حصلت مشكلة أثناء تجهيز الفيديو ومقدرتش أكمّله.',
  deliver: 'الفيديو اتعمل، بس حصلت مشكلة وأنا ببعته. هراجع حالة الإرسال قبل ما يتعاد.',
  fetch: 'معلش، مقدرتش أحمّل بيانات طلب الفيديو.',
  // A refusal about length is its own stage. Without an entry here it was coerced to 'default'
  // (row 2de8fa9a, 2026-12-08) and the row lost the reason it had been closed.
  length: 'معلش، مقدرتش أظبط طول الفيديو على الطول اللي طلبته، ومش هبعتهولك ناقص.',
  // Text that runs off the frame is a rendering fault, not a speech fault, and the customer should
  // not receive a clip with a cut-off line.
  layout: 'معلش، الفيديو طلع فيه نص خارج الإطار، ومش هبعتهولك كده.',
  default: 'معلش، حصلت مشكلة أثناء تجهيز الفيديو.',
};

async function notifyCustomer(meta, text) {
  if (meta.platform === 'whatsapp') {
    const r = await fetch(`${GRAPH}/${WA_PHONE_ID}/messages`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Authorization: `Bearer ${WA_TOKEN}`},
      body: JSON.stringify({messaging_product: 'whatsapp', to: meta.chat, type: 'text', text: {body: text}}),
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) throw new Error(`whatsapp notify failed (${r.status})`);
    return;
  }
  const r = await fetch(`${TG_API}/bot${TG_TOKEN}/sendMessage`, {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({chat_id: meta.chat, text}), signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`telegram notify failed (${r.status})`);
}

async function fail(id) {
  const saved = readJson(RECEIPT);
  const cached = readJson('meta.json');
  let job = null;
  try { job = await jobRow(id); } catch { /* the row may be unreachable; fall back to meta.json */ }
  const delivered = (saved && saved.job_id === id && saved.message_id) || (job && job.message_id);
  if (delivered) { console.log('delivery already confirmed; failure notice suppressed'); return; }

  const meta = job ? metaFor(job) : (cached && cached.job_id === id ? cached : null);
  let stage = process.env.STAGE || '';
  if (!stage) { try { stage = fs.readFileSync('stage.txt', 'utf8').trim(); } catch { /* no stage */ } }
  // A refused job has no verified customer, so it is closed without any message.
  const refused = stage === 'unauthorized';
  stage = Object.hasOwn(MESSAGES, stage) ? stage : 'default';

  // The site owns the row and the refund, so it closes the row from this report. ya_video_fail is
  // only the fallback that keeps a row from sticking at 'rendering' when the hook is unavailable;
  // it has no refund path, which is why it is not the first choice.
  // A reason for the row, so it does not close with an empty error. Numbers and stage names only.
  let reason = '';
  try { reason = fs.readFileSync('error.txt', 'utf8').trim().slice(0, 200); } catch { /* no reason written */ }
  const reported = await reportOutcome({job_id: id, outcome: 'failed', stage, error: reason,
    platform: meta ? meta.platform : null, minutes: meta ? meta.minutes : null});
  if (reported) {
    // The site owns the row, the refund and the customer message from here. A direct notice on top
    // of that either duplicates it or fails on a channel token the worker no longer needs to hold.
    console.log(`row ${id} left to the site to close, settle and tell the customer`);
  } else {
    await rpc('ya_video_fail', {p_key: WORKER_KEY, p_id: id, p_stage: stage});
    if (refused) { console.log(`job ${id} refused, no notice sent`); return; }
    if (!meta || !meta.chat) { console.error('customer not notified: no destination'); return; }
    const miss = missingSecrets(meta.platform);
    if (miss.length) { console.error(`customer not notified: ${miss.join(', ')} not set`); return; }
    try { await notifyCustomer(meta, MESSAGES[stage]); }
    catch (e) { console.error(`customer notice failed: ${e.message}`); }
  }
  console.log(`job ${id} failed at ${stage}`);
}

// Stores the plan the plan step wrote, so a retry reuses it instead of planning again.
async function storeScenes(id) {
  requireEnv();
  const plan = readJson('scenes.json');
  if (!plan) throw new Error('no scenes.json to store');
  await rpc('ya_video_set_scenes', {p_key: WORKER_KEY, p_id: id, p_scenes: plan});
  console.log(`plan stored on row ${id}: ${(plan.scenes || []).length} scenes`);
}

const [cmd, id] = process.argv.slice(2);
if (cmd === 'check') {
  checkConfig();
} else if (!id || !['fetch', 'deliver', 'fail', 'scenes'].includes(cmd)) {
  console.error('usage: node job.mjs check | fetch|deliver|fail|scenes <job_id>');
  process.exit(64);
} else {
  try {
    await ({fetch: fetchJob, deliver, fail, scenes: storeScenes})[cmd](id);
  } catch (e) {
    // Never log provider bodies: this repo is public.
    console.error(e.message);
    process.exitCode = e.config ? 78 : 1;
  }
}
