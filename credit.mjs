// The credit charge for a finished video, kept in one place so the real ledger drops in
// without touching the worker's flow.
//
// What the product already speaks (read from the live account page): a balance plus a ledger
// of movements, each with a kind, a delta and a created_at. The kinds are topup, subscription,
// plan, usage, trial and adjustment. A video is a `usage` movement with a negative delta.
//
// Two things are deliberately NOT invented here: the function that writes a movement, and the
// price. Until both are supplied the charge is skipped and says so in one log line, so a
// missing configuration can never be mistaken for a free video.
//
// To switch it on, set on the workflow:
//   CREDIT_RPC                  the balance/ledger function name, e.g. the one the account page uses
//   CREDIT_COST_PER_MINUTE      credits charged per video minute
// and, if the real function names its arguments differently, change the three keys in chargeArgs().

const RPC = process.env.CREDIT_RPC || '';
const PER_MINUTE = Number(process.env.CREDIT_COST_PER_MINUTE || 0);

export function chargeConfigured() {
  return !!RPC && Number.isFinite(PER_MINUTE) && PER_MINUTE > 0;
}

// The one line to edit when the real signature arrives.
export function chargeArgs(session, delta, note) {
  return { p_sess: session, p_kind: 'usage', p_delta: delta, p_note: note };
}

export function videoCost(minutes) {
  const m = Math.max(1, Math.min(10, Number(minutes) || 3));
  return Math.round(PER_MINUTE * m * 100) / 100;
}

// Returns {charged, cost} or {skipped, reason}. Never throws: the video is already delivered
// by the time this runs, so a billing problem must not turn a successful delivery into a
// failed job. The caller logs the outcome.
export async function chargeUsage({ session, minutes, jobId, rpc }) {
  if (!chargeConfigured()) {
    return { skipped: true, reason: RPC ? 'CREDIT_COST_PER_MINUTE not set' : 'CREDIT_RPC not set' };
  }
  const cost = videoCost(minutes);
  const note = 'فيديو ' + Math.max(1, Math.min(10, Number(minutes) || 3)) + ' دقايق · ' + String(jobId).slice(0, 36);
  try {
    await rpc(RPC, chargeArgs(session, -Math.abs(cost), note));
    return { charged: true, cost };
  } catch (e) {
    return { skipped: true, reason: 'charge failed: ' + String((e && e.message) || e).slice(0, 120), cost };
  }
}
