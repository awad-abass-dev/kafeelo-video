// Video requests: "يا كافيلو اعمل لي فيديو ٣ دقايق عن كذا".
// Deterministic on purpose: no model call, so a video request never depends on the model
// deciding to act, and never costs a token. Copy this file to lib/video.js in the kafeelo repo.
import { sbRpc } from './sb.js';
import { spendForVideo } from './credit.js';

const VID_RX = /(فيديو|فيديوهات|فيديوها|موشن\s*جرافيك|موشن جرافيك|ريلز|ريل|video|motion graphic)/i;
// A passing mention of a video is not a request, and a wrong match here costs the customer
// credits. So the word alone is not enough: there has to be an ask, or a subject ("فيديو عن").
const ASK_RX = /(اعمل|أعمل|اعملي|اعمله|اعملولي|عايز|عاوز|محتاج|محتاجه|ابعت|ابعته|ابعتلي|سو[ّي]|اصنع|حضّر|حضر|جهّز|جهز|ممكن\s*تعمل|ممكن\s*تعملي|make|create|generate|need a video|want a video)/i;
const SUBJECT_RX = /(فيديو|video|motion graphic|ريل)\s*(عن|على|about|for)/i;
const DUR_RX = /(\d+)\s*(دقيق|دقايق|دقيقة|دقايق|دقيقه|دقيقتين|ثاني|ثواني|ثانية|ثانيه|sec|second|min|minute)/i;
const AR_DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9' };

const toLatin = (s) => String(s || '').replace(/[٠-٩]/g, (d) => AR_DIGITS[d]);

// Arabic words for small durations, so "دقيقتين" or "نص دقيقة" are not read as the default.
const WORDS = [
  [/دقيقتين|دقيقتان/, 2], [/نص\s*دقيقة|نصف\s*دقيقة/, 1], [/دقيقة|دقيقه/, 1],
  [/تلات|ثلاث|٣/, 3], [/خمس/, 5], [/عشر/, 10],
];

// Returns {minutes, voice, topic} when this is a video request, otherwise null.
export function videoRequest(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > 1200) return null;
  if (!VID_RX.test(raw)) return null;
  const norm = toLatin(raw);
  if (!ASK_RX.test(norm) && !SUBJECT_RX.test(norm)) return null;
  let minutes = 0;
  const m = DUR_RX.exec(norm);
  if (m) {
    const n = parseInt(m[1], 10);
    if (Number.isFinite(n) && n > 0) {
      minutes = /ثاني|ثواني|sec/i.test(m[2]) ? Math.max(1, Math.round(n / 60)) : n;
    }
  }
  if (!minutes) {
    for (const [rx, v] of WORDS) { if (rx.test(norm)) { minutes = v; break; } }
  }
  if (!minutes) minutes = 3;
  minutes = Math.max(1, Math.min(10, minutes));
  // Sudanese when he asks for it, Egyptian otherwise.
  const voice = /(سوداني|سودانية|بالسوداني)/.test(norm) ? 'sd' : 'eg';
  const topic = raw.replace(/\s+/g, ' ').slice(0, 300);
  return { minutes, voice, topic };
}

export const videoQueuedText = (minutes) =>
  'تمام، بجهز فيديو ' + minutes + ' دقايق. هبعتهولك هنا أول ما يخلص.';

export const videoBusyText = () => 'عندك فيديو بيتجهز دلوقتي. استنى يخلص وأبعتهولك، وبعدها اطلب اللي بعده.';

export const videoLimitText = () => 'وصلت لحد الفيديوهات المسموح بيها في اليوم. جرّب تاني بكره.';

export const videoFailText = () => 'معلش، مش قادر أبدأ الفيديو دلوقتي. جرّب تاني بعد شوية.';

// Kicks the render worker. repository_dispatch is used because a fine-grained token needs
// the separate Actions permission for workflow_dispatch, and returns 403 without it.
async function dispatchRender(jobId) {
  const repo = process.env.VIDEO_REPO || 'awad-abass-dev/kafeelo-video';
  const token = process.env.VIDEO_GITHUB_TOKEN || '';
  if (!token) throw new Error('VIDEO_GITHUB_TOKEN missing');
  const r = await fetch('https://api.github.com/repos/' + repo + '/dispatches', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ event_type: 'render', client_payload: { job_id: jobId } }),
    signal: AbortSignal.timeout(15000),
  });
  if (r.status !== 204) throw new Error('dispatch ' + r.status);
}

// Creates the row, charges for it, then dispatches. The charge happens here, before any
// render minute is spent, so a customer with no balance is refused while it is still free.
// Returns {ok:true, id, minutes, charged, balance} or {ok:false, reason, need, balance, detail}.
export async function startVideo({ session, platform, chat, phone, minutes, voice, topic }) {
  let row;
  try {
    const out = await sbRpc('ya_video_new', {
      p_session: session || '', p_platform: platform, p_chat: String(chat),
      p_topic: topic, p_minutes: minutes, p_voice: voice || 'eg',
    });
    row = Array.isArray(out) ? out[0] : out;
  } catch (e) {
    const msg = String((e && e.message) || e);
    if (/busy/.test(msg)) return { ok: false, reason: 'busy' };
    if (/limit/.test(msg)) return { ok: false, reason: 'limit' };
    return { ok: false, reason: 'error' };
  }
  if (!row || !row.id) return { ok: false, reason: 'error' };

  // Charge against the job id, so the movement is traceable back to this video.
  const pay = await spendForVideo({ phone, channel: platform, ref: row.id });
  // The ledger's own error code for a short balance is not ours to guess: match it loosely.
  const short = /insufficient|not_enough|no_credit|balance|رصيد/i.test(String(pay.error || ''));
  if (!pay.ok) {
    // Close the row: a queued row would block this chat with "busy" forever.
    await sbRpc('ya_video_fail', {
      p_key: process.env.VIDEO_WORKER_KEY || '', p_id: row.id,
      p_stage: short ? 'credit' : 'billing',
    }).catch(() => {});
    return {
      ok: false,
      reason: short ? 'insufficient' : 'billing',
      need: pay.need, balance: pay.balance, detail: pay.error,
    };
  }

  try {
    await dispatchRender(row.id);
  } catch (e) {
    // Paid but nothing will render it. Mark it failed so the chat is not blocked; the charge
    // stands until a refund path exists (open item, see PATCH.md).
    await sbRpc('ya_video_fail', { p_key: process.env.VIDEO_WORKER_KEY || '', p_id: row.id, p_stage: 'dispatch' }).catch(() => {});
    return { ok: false, reason: 'dispatch', charged: pay.charged };
  }
  return { ok: true, id: row.id, minutes: row.minutes || minutes, charged: pay.charged, balance: pay.balance };
}
