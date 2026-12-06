// Tests for the charge-at-request path: integration/kafeelo/lib/{video,credit}.js copied into a
// temp dir with a stand-in for the repo's lib/sb.js, so nothing here depends on the real project.
import {mkdtempSync, copyFileSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = path.resolve('integration/kafeelo/lib');
const dir = mkdtempSync(path.join(tmpdir(), 'credit-test-'));
copyFileSync(path.join(root, 'video.js'), path.join(dir, 'video.js'));
copyFileSync(path.join(root, 'credit.js'), path.join(dir, 'credit.js'));

// sbRpc stand-in: the scenario decides what each function answers.
writeFileSync(path.join(dir, 'sb.js'), `
export const calls = [];
export async function sbRpc(fn, args) {
  calls.push([fn, args]);
  const s = globalThis.__scenario[fn];
  if (!s) throw new Error('no scenario for ' + fn);
  if (s.throw) throw new Error(s.throw);
  return s.rows;
}
`);

let dispatches = 0;
let dispatchStatus = 204;
globalThis.fetch = async (url) => {
  if (String(url).includes('/dispatches')) {
    dispatches++;
    return {status: dispatchStatus, text: async () => ''};
  }
  throw new Error('unexpected fetch ' + url);
};

process.env.SERVER_TOKEN = 'srv';
process.env.VIDEO_WORKER_KEY = 'wk';
process.env.VIDEO_GITHUB_TOKEN = 'gh';

const {startVideo} = await import(path.join(dir, 'video.js'));
const {spendForVideo, creditText} = await import(path.join(dir, 'credit.js'));
const sb = await import(path.join(dir, 'sb.js'));

const JOB = {rows: [{id: 'vid-1', minutes: 3}]};
const OK25 = {rows: {ok: true, charged: 25, balance: 100, action: 'video'}};

function scenario(over) {
  globalThis.__scenario = {ya_video_new: JOB, ya_spend: OK25, ya_video_fail: {rows: null}, ...over};
  dispatches = 0;
  dispatchStatus = 204;
  sb.calls.length = 0;
}

const base = {session: 'tg:555', platform: 'telegram', chat: '555', phone: '201130030712', minutes: 3, voice: 'eg', topic: 'قهوة'};
let passed = 0;
try {
  // 1. Charged, then dispatched, with the row id as p_ref.
  scenario();
  let r = await startVideo(base);
  assert.equal(r.ok, true);
  assert.equal(r.charged, 25);
  assert.equal(dispatches, 1);
  const spend = sb.calls.find((c) => c[0] === 'ya_spend')[1];
  assert.equal(spend.p_ref, 'vid-1');
  assert.equal(spend.p_phone, '201130030712');
  assert.equal(spend.p_action, 'video');
  assert.equal(spend.p_channel, 'telegram');
  assert.equal(spend.p_server, 'srv');
  passed++;

  // 2. THE TRAP: ok:true with nothing charged must not become a free video.
  scenario({ya_spend: {rows: {ok: true, charged: 0, balance: 100, action: 'video'}}});
  r = await startVideo(base);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'billing');
  assert.equal(dispatches, 0, 'nothing may render when nothing was charged');
  const failed = sb.calls.find((c) => c[0] === 'ya_video_fail')[1];
  assert.equal(failed.p_stage, 'billing');
  passed++;

  // 3. Short balance: refused before any render, and the row is closed so the chat is not blocked.
  scenario({ya_spend: {rows: {ok: false, error: 'insufficient_credit', balance: 5, need: 25}}});
  r = await startVideo(base);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'insufficient');
  assert.equal(r.need, 25);
  assert.equal(r.balance, 5);
  assert.equal(dispatches, 0);
  assert.equal(sb.calls.find((c) => c[0] === 'ya_video_fail')[1].p_stage, 'credit');
  passed++;

  // 3b. A short balance under a different code name still reads as insufficient, not billing.
  scenario({ya_spend: {rows: {ok: false, error: 'insufficient_balance', balance: 0, need: 25}}});
  r = await startVideo(base);
  assert.equal(r.reason, 'insufficient');
  assert.equal(sb.calls.find((c) => c[0] === 'ya_video_fail')[1].p_stage, 'credit');
  passed++;

  // 4. A spend that throws is a failure, never a pass.
  scenario({ya_spend: {throw: 'network'}});
  r = await startVideo(base);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'billing');
  assert.equal(dispatches, 0);
  passed++;

  // 5. Charged but the dispatch fails: the job is closed and the failure is visible.
  scenario({});
  dispatchStatus = 500;
  r = await startVideo(base);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'dispatch');
  assert.equal(sb.calls.find((c) => c[0] === 'ya_video_fail')[1].p_stage, 'dispatch');
  passed++;

  // 6. No SERVER_TOKEN means no charge is even attempted.
  scenario();
  const saved = process.env.SERVER_TOKEN;
  delete process.env.SERVER_TOKEN;
  const direct = await spendForVideo({phone: '201130030712', channel: 'telegram', ref: 'vid-1'});
  assert.equal(direct.ok, false);
  assert.equal(direct.error, 'no_server_token');
  process.env.SERVER_TOKEN = saved;
  passed++;

  // 7. A phone that is not a phone is refused, not silently sent as an empty string.
  scenario();
  const noPhone = await spendForVideo({phone: 'abc', channel: 'telegram', ref: 'vid-1'});
  assert.equal(noPhone.ok, false);
  assert.equal(noPhone.error, 'no_phone');
  passed++;

  // 8. The insufficient message tells the customer the number and where to fix it.
  const msg = creditText.insufficient(25, 5);
  assert.ok(msg.includes('25') && msg.includes('5') && msg.includes('اشحن'), msg);
  passed++;

  console.log(`PASS ${passed} groups: charge then dispatch, ok-but-zero trap, short balance (two code names), spend error, dispatch error, no server token, bad phone, message`);
} finally {
  rmSync(dir, {recursive: true, force: true});
}
