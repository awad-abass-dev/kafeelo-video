// Vercel handler: POST /api/telegram
import {cfg} from './config.mjs';
import {createJob, setJobScenes} from './jobs.mjs';
import {dispatchRender} from './dispatch.mjs';
import {validatePlan} from '../schema.mjs';

const AR_DIGITS = {'٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9'};

export function parseRequest(text) {
  const norm = String(text || '').replace(/[٠-٩]/g, (d) => AR_DIGITS[d]);
  const m = /(\d+)\s*(دقيق|دقايق|دقيقة|min|minutes?)/i.exec(norm);
  const minutes = m ? Math.min(10, Math.max(1, parseInt(m[1], 10))) : 3;
  return {minutes, topic: String(text || '').trim().slice(0, 300)};
}

async function tg(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${cfg.telegramToken}/${method}`, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  });
  return r.json();
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  if (cfg.telegramSecret && req.headers['x-telegram-bot-api-secret-token'] !== cfg.telegramSecret) {
    return res.status(401).json({ok: false});
  }
  const msg = req.body?.message;
  if (!msg?.text) return res.status(200).json({ok: true});
  const chatId = msg.chat.id;
  const {minutes, topic} = parseRequest(msg.text);
  try {
    const job = await createJob({chatId, platform: 'telegram', topic, minutes, cost: 1});
    // the model step runs here in production; the stub keeps the path testable without a key
    const {makePlan} = await import('./plan.mjs');
    const plan = await makePlan(topic, minutes);
    const errs = validatePlan(plan, minutes);
    if (errs.length) throw new Error('bad plan: ' + errs.join('; '));
    await setJobScenes(job.id, plan);
    await dispatchRender(job.id);
    await tg('sendMessage', {chat_id: chatId, text: `تمام، بجهز فيديو ${minutes} دقايق. هبعتهولك هنا أول ما يخلص.`});
    return res.status(200).json({ok: true, job_id: job.id});
  } catch (e) {
    await tg('sendMessage', {chat_id: chatId, text: 'معلش، حصلت مشكلة. جرب تبعته تاني بعد شوية.'}).catch(() => {});
    return res.status(500).json({ok: false, error: String(e.message).slice(0, 300)});
  }
}
