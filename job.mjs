// Job helper used by the render workflow. Commands: fetch <job_id> | deliver <job_id> | fail <job_id>
// DB is reached through a thin adapter so the real table/column names live in one place (below).
import fs from 'node:fs';

const DB_URL = process.env.DB_URL || '';
const DB_KEY = process.env.DB_KEY || '';
const TG_TOKEN = process.env.TG_TOKEN || '';
const TG_API = process.env.TG_API_BASE || 'https://api.telegram.org';
// --- adapter: change these 5 lines to match the real schema -----------------
const T = {
  table: process.env.DB_TABLE || 'video_jobs',
  idCol: 'id', statusCol: 'status', chatCol: 'chat_id', platformCol: 'platform',
  creditsRpc: process.env.DB_CREDITS_RPC || 'deduct_video_credits',
};
// ---------------------------------------------------------------------------

const headers = {apikey: DB_KEY, Authorization: `Bearer ${DB_KEY}`, 'Content-Type': 'application/json'};

async function db(path, init = {}) {
  const r = await fetch(`${DB_URL}/rest/v1/${path}`, {...init, headers: {...headers, ...(init.headers || {})}});
  const text = await r.text();
  if (!r.ok) throw new Error(`db ${r.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

async function fetchJob(id) {
  const rows = await db(`${T.table}?${T.idCol}=eq.${encodeURIComponent(id)}&select=*`);
  if (!rows || !rows.length) throw new Error(`job ${id} not found`);
  const job = rows[0];
  if (!job.scenes) throw new Error(`job ${id} has no scenes json`);
  fs.writeFileSync('scenes.json', JSON.stringify(job.scenes));
  fs.writeFileSync('minutes.txt', String(job.minutes ?? 3));
  fs.writeFileSync('meta.json', JSON.stringify({
    chat_id: job[T.chatCol], platform: job[T.platformCol] || 'telegram',
    topic: job.topic ?? '', job_id: id,
  }));
  console.log(`fetched job ${id}: ${job.scenes.scenes?.length ?? '?'} scenes, ${job.minutes ?? 3} min, ${job[T.platformCol] || 'telegram'}`);
  return job;
}

function setStatus(id, status, extra = {}) {
  return db(`${T.table}?${T.idCol}=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: {Prefer: 'return=minimal'},
    body: JSON.stringify({[T.statusCol]: status, ...extra}),
  });
}

async function tgSend(method, form) {
  const r = await fetch(`${TG_API}/bot${TG_TOKEN}/${method}`, {method: 'POST', body: form});
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(`telegram ${method} failed: ${r.status} ${JSON.stringify(j).slice(0, 300)}`);
  return j;
}

async function deliver(id) {
  const meta = JSON.parse(fs.readFileSync('meta.json', 'utf8'));
  const size = fs.statSync('out.mp4').size;
  console.log(`delivering ${size} bytes to ${meta.platform}`);
  if (size > 50 * 1024 * 1024) throw new Error(`out.mp4 is ${(size / 1048576).toFixed(1)} MB, over Telegram's 50 MB bot limit`);
  if (meta.platform !== 'telegram') throw new Error(`platform ${meta.platform} not wired yet`);

  const form = new FormData();
  form.append('chat_id', String(meta.chat_id));
  form.append('supports_streaming', 'true');
  form.append('caption', 'فيديو جاهز من كافيلو 🎬');
  form.append('video', new Blob([fs.readFileSync('out.mp4')], {type: 'video/mp4'}), 'kafeelo.mp4');
  const sent = await tgSend('sendVideo', form);
  const messageId = sent.result?.message_id;
  console.log(`telegram message_id=${messageId}`);

  // credits only after the file is actually delivered
  try {
    await db(`rpc/${T.creditsRpc}`, {method: 'POST', body: JSON.stringify({p_job_id: id})});
  } catch (e) {
    console.error(`credits rpc failed (video already sent): ${e.message}`);
  }
  await setStatus(id, 'done', {delivered_message_id: messageId ?? null});
  fs.writeFileSync('delivery.json', JSON.stringify({telegram_message_id: messageId, bytes: size}));
}

async function fail(id) {
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync('meta.json', 'utf8')); } catch {}
  console.log(`failing job ${id}`);
  if (meta.chat_id && TG_TOKEN && (meta.platform || 'telegram') === 'telegram') {
    const form = new FormData();
    form.append('chat_id', String(meta.chat_id));
    form.append('text', 'معلش، حصلت مشكلة وأنا بعمل الفيديو. جرب تبعته تاني بعد شوية، ومفيش كريدت اتخصم.');
    try { await tgSend('sendMessage', form); } catch (e) { console.error(`apology failed: ${e.message}`); }
  }
  await setStatus(id, 'failed', {error: (process.env.ERROR_SUMMARY || 'render failed').slice(0, 300)});
}

const [cmd, id] = process.argv.slice(2);
if (!cmd || !id) { console.error('usage: node job.mjs fetch|deliver|fail <job_id>'); process.exit(64); }
try {
  if (cmd === 'fetch') await fetchJob(id);
  else if (cmd === 'deliver') await deliver(id);
  else if (cmd === 'fail') await fail(id);
  else { console.error('unknown command ' + cmd); process.exit(64); }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
