// Charging a video, at request time, through the ledger the live product already uses.
// Copy to lib/credit.js in the kafeelo repo.
//
// ya_spend(p_server, p_phone, p_action, p_model, p_channel, p_ref) returns jsonb:
//   {ok:false, error:'insufficient_credit', balance, need}  when the balance is short
//   {ok:true, charged, balance, action}                     when it charged
//
// The trap this file exists to close: when the ya_actions row for the action is missing or
// inactive, ya_spend still returns ok:true and charges NOTHING. So `charged > 0` is the only
// success signal. Anything else is a loud failure, never a free video.
import { sbRpc } from './sb.js';

export const videoAction = () => process.env.VIDEO_ACTION || 'video';
export const videoModel = () => process.env.VIDEO_MODEL || 'motion-v1';

export async function spendForVideo({ phone, channel, ref }) {
  const server = process.env.SERVER_TOKEN || '';
  if (!server) return { ok: false, error: 'no_server_token' };
  const p = String(phone || '').replace(/[^0-9]/g, '');
  if (!p) return { ok: false, error: 'no_phone' };

  let out;
  try {
    out = await sbRpc('ya_spend', {
      p_server: server,
      p_phone: p,
      p_action: videoAction(),
      p_model: videoModel(),
      p_channel: String(channel || ''),
      p_ref: String(ref || ''),
    });
  } catch (e) {
    return { ok: false, error: 'spend_failed', detail: String((e && e.message) || e).slice(0, 120) };
  }

  const r = Array.isArray(out) ? out[0] : out;
  if (!r || r.ok !== true) {
    return {
      ok: false,
      error: (r && r.error) || 'spend_refused',
      balance: r && r.balance,
      need: r && r.need,
    };
  }
  const charged = Number(r.charged || 0);
  if (!(charged > 0)) return { ok: false, error: 'action_not_charged', charged: 0, balance: r.balance };
  return { ok: true, charged, balance: r.balance };
}

// One message per outcome, so the customer is never left guessing.
export const creditText = {
  insufficient: (need, balance) => {
    const n = Number(need);
    const b = Number(balance);
    const parts = ['رصيدك مش كافي للفيديو ده.'];
    if (Number.isFinite(n) && n > 0) parts.push('محتاج ' + n + ' كريدت.');
    if (Number.isFinite(b)) parts.push('عندك ' + b + '.');
    parts.push('اشحن رصيدك من صفحة حسابك وجرب تاني.');
    return parts.join(' ');
  },
  failed: () => 'معلش، مقدرتش أسجّل العملية دلوقتي. جرّب تاني بعد شوية.',
};
