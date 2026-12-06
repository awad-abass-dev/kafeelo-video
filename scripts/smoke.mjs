// One smoke test of the whole pipeline, without charging anyone and without touching the price.
//
// It creates a ya_video row with the site's public key, then dispatches the render workflow with a
// Contents: write GitHub token. The row is never charged, because ya_spend is only called by the
// bot webhook, and this script does not go through the webhook.
//
//   node scripts/smoke.mjs --chat 201130030712 --platform whatsapp --topic "القهوة" [--minutes 1] [--dry-run] --confirm-notified
//
// Two hard gates, both required to send anything:
//   --confirm-notified  the owner has been told a test clip is coming. An unexplained video on a
//                       real customer channel reads as a glitch.
//   --window-open TEXT  the evidence that the WhatsApp 24 hour customer service window is open,
//                       i.e. that the target messaged the bot recently. Queuing a send outside the
//                       window just fails at delivery. The text is recorded on the row's session.
//
// WhatsApp only accepts a free-form message inside the 24 hour customer service window, which
// opens when the user messages the business. Outside it the delivery step is refused and the job
// fails at 'deliver' with the charge (if any) standing. So the target must have messaged the bot
// shortly before the run. Meta, "Service messages": free-form messages are allowed "during a
// customer service window"; Twilio documents the same window as error 63016.
//
// Needs SB_KEY (public key is fine), GITHUB_TOKEN, VIDEO_REPO (optional). Prints the row id and the
// run URL, and nothing else. --dry-run prints the two requests instead of sending them.
const SB_URL = process.env.SB_URL || 'https://feiedpycjfeoczvqwoal.supabase.co';
const SB_KEY = process.env.SB_KEY || '';
const REPO = process.env.VIDEO_REPO || 'awad-abass-dev/kafeelo-video';
const TOKEN = process.env.GITHUB_TOKEN || '';

const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : dflt;
};
const dry = args.includes('--dry-run');
const jobId = flag('job-id', '');
const notified = args.includes('--confirm-notified');
const windowEvidence = flag('window-open', '');

const chat = flag('chat', '');
const platform = flag('platform', 'whatsapp');
const topic = flag('topic', '');
const minutes = Number(flag('minutes', '1'));
const voice = flag('voice', 'eg');

if (!jobId && (!chat || !topic)) {
  console.error('usage: node scripts/smoke.mjs --job-id <id> | --chat <id> --topic <subject> ' +
    '[--platform whatsapp|telegram] [--minutes 1] [--voice eg|sd] [--dry-run]');
  process.exit(64);
}
if (!dry && !notified) {
  console.error('refusing to dispatch: pass --confirm-notified once the owner knows a test clip is coming.');
  process.exit(64);
}
if (!dry && platform === 'whatsapp' && !windowEvidence) {
  console.error('refusing to dispatch: pass --window-open "<evidence of a recent inbound message>" ' +
    'so the send cannot land outside the 24 hour window.');
  process.exit(64);
}
if (!dry && !jobId && !SB_KEY) { console.error('missing SB_KEY'); process.exit(78); }
if (!dry && !TOKEN) { console.error('missing GITHUB_TOKEN (Contents: write on the render repo)'); process.exit(78); }

async function dispatchRender(id) {
  const d = await fetch(`https://api.github.com/repos/${REPO}/dispatches`, {
    method: 'POST',
    headers: {Authorization: `Bearer ${TOKEN}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json'},
    body: JSON.stringify({event_type: 'render', client_payload: {job_id: id}}),
    signal: AbortSignal.timeout(20000),
  });
  if (d.status !== 204) {
    console.error(`dispatch ${d.status}. The row is queued and will block that chat until someone ` +
      `closes it: tell the site, which owns the row.`);
    process.exit(1);
  }
  console.log(`dispatched. runs: https://github.com/${REPO}/actions`);
}

// The site creates every row now, so this is the normal path: it hands over a job id and the
// worker only dispatches. Creating a row here is kept for a manual check on a non-production chat.
if (jobId) {
  if (dry) { console.log(JSON.stringify({dispatch: {repo: REPO, event_type: 'render', client_payload: {job_id: jobId}}}, null, 2)); process.exit(0); }
  if (!TOKEN) { console.error('missing GITHUB_TOKEN (Contents: write on the render repo)'); process.exit(78); }
  console.log(`dispatching the row the site created: ${jobId}`);
  await dispatchRender(jobId);
  process.exit(0);
}

const newRow = {
  url: `${SB_URL}/rest/v1/rpc/ya_video_new`,
  body: {
    p_session: `smoke:${Date.now()}${windowEvidence ? ' window:' + windowEvidence : ''}`.slice(0, 120),
    p_platform: platform,
    p_chat: String(chat),
    p_topic: topic,
    p_minutes: Math.max(1, Math.min(10, minutes || 1)),
    p_voice: voice === 'sd' ? 'sd' : 'eg',
  },
};

if (dry) {
  console.log(JSON.stringify({create: newRow, dispatch: {repo: REPO, event_type: 'render', client_payload: {job_id: '<row id>'}}}, null, 2));
  process.exit(0);
}

const r = await fetch(newRow.url, {
  method: 'POST',
  headers: {apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json'},
  body: JSON.stringify(newRow.body),
  signal: AbortSignal.timeout(20000),
});
const text = await r.text();
if (!r.ok) {
  // The row function refuses with 'busy' when that chat already has a job in flight, and 'limit'
  // after three in a day. Both are answers, not crashes.
  console.error(`ya_video_new ${r.status}: ${text.slice(0, 200)}`);
  process.exit(1);
}
const row = (Array.isArray(JSON.parse(text)) ? JSON.parse(text)[0] : JSON.parse(text)) || {};
if (!row.id) { console.error('ya_video_new returned no id: ' + text.slice(0, 200)); process.exit(1); }
// The whole create response, so a charging create function shows its hand here.
console.log('create response: ' + JSON.stringify(row));

// Nothing may cost this account anything, so a create that reports a charge aborts the run.
const chargedLike = ['charged', 'credits', 'cost', 'price', 'amount']
  .map((k) => Number(row[k]))
  .filter((n) => Number.isFinite(n) && n > 0);
if (chargedLike.length) {
  console.error('ABORT: creating the row reported a charge (' + chargedLike.join(', ') + '). ' +
    `Row ${row.id} is queued and must be closed with ya_video_fail and the worker key. Not dispatching.`);
  process.exit(1);
}
console.log(`row ${row.id} queued, ${row.minutes} min, no charge reported`);

await dispatchRender(row.id);
console.log(`the site owns the row from here: it reads status, stage, error and message id back.`);
