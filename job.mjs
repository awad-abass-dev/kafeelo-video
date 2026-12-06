// Render worker for the Kafeelo bot. Mirrors the repo's own DB pattern: Supabase RPC with the
// publishable key, worker calls gated by a key stored in ya_private (k = 'video_worker').
// Commands: fetch <job_id> | deliver <job_id> | fail <job_id>
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {chargeUsage, chargeConfigured} from './credit.mjs';

const SB_URL = process.env.SB_URL || 'https://feiedpycjfeoczvqwoal.supabase.co';
const SB_KEY = process.env.SB_KEY || '';
const WORKER_KEY = process.env.VIDEO_WORKER_KEY || '';
const TG_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TG_API = process.env.TG_API_BASE || 'https://api.telegram.org';
const WA_TOKEN = process.env.WHATSAPP_TOKEN || '';
const WA_PHONE_ID = process.env.WHATSAPP_PHONE_ID || '';
const GRAPH = process.env.GRAPH_BASE || 'https://graph.facebook.com/v20.0';

// A missing secret must name itself, not surface as a vague failure three steps later.
const REQUIRED = {
  base: ['SB_KEY', 'VIDEO_WORKER_KEY'],
  telegram: ['TELEGRAM_BOT_TOKEN'],
  whatsapp: ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_ID'],
  billing: ['CREDIT_RPC', 'CREDIT_COST_PER_MINUTE'],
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

function checkConfig() {
  const rowsOut = [];
  for (const [group, names] of Object.entries(REQUIRED)) {
    if (group === 'billing') continue; // optional until the ledger signature is known
    for (const n of names) rowsOut.push([group, n, !!process.env[n]]);
  }
  for (const [g, n, ok] of rowsOut) console.log(`${ok ? 'ok     ' : 'MISSING'} ${g.padEnd(9)} ${n}`);
  console.log(`info    billing   charge ${chargeConfigured() ? 'enabled' : 'disabled (deliveries will log it)'}`);
  const bad = rowsOut.filter((r) => !r[2]).length;
  if (bad) { console.log(`\n${bad} missing`); process.exitCode = 78; return; }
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
    platform: job.platform || 'telegram',
    chat: String(job.chat || ''),
    voice: job.voice || 'eg',
    minutes: job.minutes ?? 3,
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
  // Write the destination before anything can fail, so a later fail() can still reach the customer.
  fs.writeFileSync('meta.json', JSON.stringify(metaFor(job)));
  if (!(await accountAllowed(job))) {
    await rpc('ya_video_fail', {p_key: WORKER_KEY, p_id: id, p_stage: 'unauthorized'});
    fs.writeFileSync('skip.txt', 'unauthorized');
    console.log(`job ${id} refused: chat ${job.chat} on ${job.platform} is not an active account`);
    return;
  }
  if (!job.scenes) throw new Error('job has no scene plan');
  fs.writeFileSync('scenes.json', JSON.stringify(job.scenes));
  fs.writeFileSync('minutes.txt', String(job.minutes ?? 3));
  console.log(`fetched job ${id}: ${job.platform}, ${job.minutes} min, voice ${job.voice}`);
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

async function deliver(id) {
  const job = await jobRow(id);
  const meta = metaFor(job);
  const limit = LIMITS[meta.platform];
  if (!limit) throw new Error(`platform ${meta.platform} has no delivery path`);
  requireEnv(meta.platform);

  // A previous attempt may have already sent the file. Never send it twice.
  const saved = readJson(RECEIPT);
  let receipt = saved && saved.job_id === id && saved.message_id ? saved : null;
  if (!receipt && job.message_id) receipt = {job_id: id, message_id: job.message_id};

  let sentNow = false;
  if (!receipt) {
    let size = fs.statSync('out.mp4').size;
    if (size > limit) { reencode(34); size = fs.statSync('out.mp4').size; }
    if (size > limit) throw new Error(`video still over the ${Math.round(limit / 1048576)} MB ${meta.platform} limit`);
    let messageId;
    try {
      messageId = await sendVideo(meta, 'فيديو جاهز من كافيلو 🎬');
    } catch (e) {
      // Only a size rejection is safe to retry. A timeout may have delivered already.
      if (!e.sizeError) throw e;
      reencode(36);
      messageId = await sendVideo(meta, 'فيديو جاهز من كافيلو 🎬');
    }
    receipt = {job_id: id, message_id: messageId, platform: meta.platform, bytes: fs.statSync('out.mp4').size};
    fs.writeFileSync(RECEIPT, JSON.stringify(receipt));
    sentNow = true;
  }

  // Billing runs once per real send, never on a retry of an already delivered job.
  if (sentNow) {
    const c = await chargeUsage({session: job.session, minutes: job.minutes, jobId: id, rpc});
    if (c.charged) console.log(`charged ${c.cost} credits for ${job.minutes} min`);
    else console.log(`credit charge skipped: ${c.reason}`);
  }

  await rpc('ya_video_done', {p_key: WORKER_KEY, p_id: id, p_message_id: receipt.message_id});
  console.log(`delivered on ${meta.platform}, message id ${receipt.message_id}`);
}

const MESSAGES = {
  plan: 'معلش، مقدرتش أجهز سيناريو الفيديو من الطلب ده. جرب توضّح المطلوب أكتر.',
  tts: 'معلش، تجهيز الصوت وقف ومقدرتش أكمّل الفيديو.',
  render: 'معلش، حصلت مشكلة أثناء تجهيز الفيديو ومقدرتش أكمّله.',
  deliver: 'الفيديو اتعمل، بس حصلت مشكلة وأنا ببعته. هراجع حالة الإرسال قبل ما يتعاد.',
  fetch: 'معلش، مقدرتش أحمّل بيانات طلب الفيديو.',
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

  await rpc('ya_video_fail', {p_key: WORKER_KEY, p_id: id, p_stage: stage});
  if (refused) { console.log(`job ${id} refused, no notice sent`); return; }
  if (!meta || !meta.chat) { console.error('customer not notified: no destination'); return; }
  try { await notifyCustomer(meta, MESSAGES[stage]); }
  catch (e) { console.error(`customer notice failed: ${e.message}`); }
  console.log(`job ${id} failed at ${stage}`);
}

const [cmd, id] = process.argv.slice(2);
if (cmd === 'check') {
  checkConfig();
} else if (!id || !['fetch', 'deliver', 'fail'].includes(cmd)) {
  console.error('usage: node job.mjs check | fetch|deliver|fail <job_id>');
  process.exit(64);
} else {
  try {
    await ({fetch: fetchJob, deliver, fail})[cmd](id);
  } catch (e) {
    // Never log provider bodies: this repo is public.
    console.error(e.message);
    process.exitCode = e.config ? 78 : 1;
  }
}
