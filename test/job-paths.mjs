// Offline tests for job.mjs against a stand-in for Supabase RPC, Telegram and WhatsApp.
import http from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const script = path.resolve('job.mjs');
let state;

const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const url = new URL(req.url, 'http://test');
  const json = (v, code = 200) => { res.writeHead(code, {'Content-Type': 'application/json'}); res.end(JSON.stringify(v)); };
  const p = url.pathname;

  if (p.startsWith('/rest/v1/rpc/')) {
    const fn = p.split('/').pop();
    const args = body.length ? JSON.parse(body.toString()) : {};
    state.calls.push(fn);
    if (fn === 'ya_video_get') {
      if (state.missing) return json([]);
      return json([{...state.job, ...(state.patch || {})}]);
    }
    if (fn === 'ya_gate_tg2' || fn === 'ya_gate2') return json(state.gate || {allowed: true, reason: 'ok'});
    if (fn.startsWith('ya_credit')) { state.charges.push(args); return json(null, 204); }
    if (fn === 'ya_video_done') { state.done = args; return json(null, 204); }
    if (fn === 'ya_video_fail') { state.failed = args; return json(null, 204); }
    if (fn === 'ya_video_set_scenes') { state.scenes = args; return json(null, 204); }
    return json({message: 'unknown rpc ' + fn}, 404);
  }
  if (p.startsWith('/bot') && p.endsWith('/sendVideo')) {
    state.videos++;
    if (state.rejectVideo) return json({ok: false, description: 'chat not found'}, 400);
    return json({ok: true, result: {message_id: 4242}});
  }
  if (p.startsWith('/bot') && p.endsWith('/sendMessage')) {
    state.messages.push(body.toString());
    return json({ok: true, result: {message_id: 4243}});
  }
  if (p === '/deliver') {
    state.delivers.push({body: JSON.parse(body.toString() || '{}'), key: req.headers['x-video-worker']});
    // deliverFailFirst lets a test fail the first N calls and then succeed, which is what a 409
    // "in_progress" from the site looks like when it clears on its own.
    if (state.deliverStatus && state.deliverStatus !== 200) {
      if (!state.deliverFailFirst || state.delivers.length <= state.deliverFailFirst) {
        return json({ok: false, error: state.deliverError || 'in_progress'}, state.deliverStatus);
      }
    }
    return json({ok: true, message_id: 'site-777'});
  }
  // The GitHub artifacts API, so the worker can resolve the id of the clip it uploaded.
  if (p.startsWith('/repos/') && p.endsWith('/artifacts')) {
    state.artifactLookups = (state.artifactLookups || 0) + 1;
    const runId = (p.match(/runs\/(\d+)\/artifacts/) || [])[1] || '0';
    if (state.artifactsEmpty) return json({total_count: 0, artifacts: []});
    return json({total_count: 1, artifacts: [{id: 424242, name: 'clip-' + runId, expired: false}]});
  }
  if (p === '/hook') {
    state.hooks.push({body: JSON.parse(body.toString() || '{}'), key: req.headers['x-video-hook']});
    if (state.hookDown) return json({error: 'down'}, 500);
    return json({ok: true});
  }
  if (p.endsWith('/media')) {
    state.uploads++;
    return json({id: 'media-abc'});
  }
  if (p.endsWith('/messages')) {
    state.waMessages.push(body.toString());
    return json({messaging_product: 'whatsapp', messages: [{id: 'wamid.TEST123'}]});
  }
  return json({}, 404);
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const dirs = [];

function setup(over = {}) {
  state = {
    job: {id: 'j1', session: 'tg:555', platform: 'telegram', chat: '555', minutes: 1, voice: 'eg',
      status: 'queued', scenes: {title: 't', voice: 'eg', scenes: []}, message_id: null},
    calls: [], videos: 0, uploads: 0, messages: [], waMessages: [], done: null, failed: null,
    hooks: [], hookDown: false, scenes: null, delivers: [], deliverStatus: 200,
    gate: {allowed: true, reason: 'ok'}, charges: [], ...over,
  };
  const dir = mkdtempSync(path.join(tmpdir(), 'job-test-'));
  dirs.push(dir);
  writeFileSync(path.join(dir, 'out.mp4'), Buffer.alloc(2048));
  return dir;
}

function run(cwd, cmd, extra = {}) {
  return new Promise((resolve) => {
    let output = '';
    const p = spawn(process.execPath, [script, cmd, 'j1'], {
      cwd,
      env: {...process.env, SB_URL: base, SB_KEY: 'sb_publishable_test', VIDEO_WORKER_KEY: 'wk',
        GITHUB_RUN_ID: '47644105082', SITE_DELIVER_RETRY_MS: '0,10,20',
        TELEGRAM_BOT_TOKEN: 'tg', TG_API_BASE: base, WHATSAPP_TOKEN: 'wa', WHATSAPP_PHONE_ID: 'PN1',
        GRAPH_BASE: base, ...extra},
    });
    p.stdout.on('data', (d) => { output += d; });
    p.stderr.on('data', (d) => { output += d; });
    p.on('close', (code) => resolve({code, output}));
  });
}

let passed = 0;
try {
  // 1. fetch writes the destination, then the plan.
  let d = setup();
  let r = await run(d, 'fetch');
  assert.equal(r.code, 0, r.output);
  const meta = JSON.parse(readFileSync(path.join(d, 'meta.json'), 'utf8'));
  assert.equal(meta.chat, '555');
  assert.equal(meta.platform, 'telegram');
  assert.equal(readFileSync(path.join(d, 'minutes.txt'), 'utf8'), '1');
  passed++;

  // 2. Telegram delivery records the message id and closes the job.
  r = await run(d, 'deliver');
  assert.equal(r.code, 0, r.output);
  assert.equal(state.videos, 1);
  assert.equal(state.done.p_message_id, '4242');
  assert.equal(state.done.p_key, 'wk');
  assert.ok(readFileSync(path.join(d, 'delivery.json'), 'utf8').includes('4242'));
  passed++;

  // 3. A failure after delivery never tells the customer the video failed.
  r = await run(d, 'fail', {STAGE: 'render'});
  assert.equal(r.code, 0, r.output);
  assert.equal(state.messages.length, 0);
  assert.equal(state.failed, null);
  passed++;

  // 4. A row with no plan is normal now: the fetch saves the topic, and the plan step writes it.
  d = setup({job: {id: 'j1', session: 'tg:555', platform: 'telegram', chat: '555', minutes: 1,
    voice: 'eg', status: 'queued', scenes: null, topic: 'القهوة', message_id: null}});
  r = await run(d, 'fetch');
  assert.equal(r.code, 0, r.output);
  assert.ok(readFileSync(path.join(d, 'meta.json'), 'utf8').includes('555'));
  assert.equal(readFileSync(path.join(d, 'topic.txt'), 'utf8'), 'القهوة');
  assert.equal(existsSync(path.join(d, 'scenes.json')), false);
  assert.equal(readFileSync(path.join(d, 'voice.txt'), 'utf8'), 'eg');
  passed++;

  // 4b. Storing the plan writes it to the row, so a retry reuses it.
  writeFileSync(path.join(d, 'scenes.json'), JSON.stringify({title: 't', voice: 'eg', scenes: []}));
  r = await run(d, 'scenes');
  assert.equal(r.code, 0, r.output);
  assert.equal(state.scenes.p_id, 'j1');
  assert.equal(state.scenes.p_key, 'wk');
  passed++;

  // 5. WhatsApp delivery: upload the bytes, then send a video message by media id.
  d = setup({job: {id: 'j1', session: 'wa:2011', platform: 'whatsapp', chat: '2011', minutes: 2,
    voice: 'sd', status: 'queued', scenes: {title: 't', voice: 'sd', scenes: []}, message_id: null}});
  r = await run(d, 'fetch');
  assert.equal(r.code, 0, r.output);
  assert.equal(JSON.parse(readFileSync(path.join(d, 'meta.json'), 'utf8')).voice, 'sd');
  r = await run(d, 'deliver');
  assert.equal(r.code, 0, r.output);
  assert.equal(state.uploads, 1);
  assert.ok(state.waMessages[0].includes('media-abc'));
  assert.equal(state.done.p_message_id, 'wamid.TEST123');
  passed++;

  // 6. A rejected send does not close the job, and the customer hears about it once.
  d = setup({rejectVideo: true});
  await run(d, 'fetch');
  r = await run(d, 'deliver');
  assert.equal(r.code, 1);
  assert.equal(state.done, null);
  r = await run(d, 'fail', {STAGE: 'deliver'});
  assert.equal(r.code, 0, r.output);
  assert.equal(state.failed.p_stage, 'deliver');
  assert.equal(state.messages.length, 1);
  passed++;

  // 7. Every stage maps to its own message, and none of them claim a credit was kept.
  for (const stage of ['plan', 'tts', 'render', 'deliver', 'fetch', 'default']) {
    d = setup();
    await run(d, 'fetch');
    r = await run(d, 'fail', {STAGE: stage});
    assert.equal(r.code, 0, r.output);
    assert.equal(state.failed.p_stage, stage);
    assert.equal(state.messages.length, 1);
    const text = decodeURIComponent(state.messages[0]);
    assert.ok(!/كريدت/.test(text), 'stage ' + stage + ' must not mention credits');
  }
  passed++;

  // 8. A chat that is not an active account is refused before any render work.
  d = setup({gate: {allowed: false, reason: 'no_account'}});
  r = await run(d, 'fetch');
  assert.equal(r.code, 0, r.output);
  assert.equal(readFileSync(path.join(d, 'skip.txt'), 'utf8'), 'unauthorized');
  assert.equal(state.failed.p_stage, 'unauthorized');
  assert.ok(!existsSync(path.join(d, 'scenes.json')));
  r = await run(d, 'fail', {STAGE: 'unauthorized'});
  assert.equal(r.code, 0, r.output);
  assert.equal(state.messages.length, 0, 'a refused chat must not be messaged');
  passed++;

  // 8b. A second dispatch for a job that already delivered renders nothing and sends nothing.
  d = setup({job: {id: 'j1', session: 'tg:555', platform: 'telegram', chat: '555', minutes: 1,
    voice: 'eg', status: 'done', scenes: {title: 't', voice: 'eg', scenes: []}, message_id: '4242'}});
  r = await run(d, 'fetch');
  assert.equal(r.code, 0, r.output);
  assert.equal(readFileSync(path.join(d, 'skip.txt'), 'utf8'), 'already-done');
  assert.equal(existsSync(path.join(d, 'scenes.json')), false, 'a duplicate dispatch must not re-render');
  assert.equal(state.videos, 0);
  passed++;

  // 8c. A row left at rendering is the recovery path: it is not skipped.
  d = setup({job: {id: 'j1', session: 'tg:555', platform: 'telegram', chat: '555', minutes: 1,
    voice: 'eg', status: 'rendering', scenes: {title: 't', voice: 'eg', scenes: []}, message_id: null}});
  r = await run(d, 'fetch');
  assert.equal(r.code, 0, r.output);
  assert.ok(!existsSync(path.join(d, 'skip.txt')), 'a stuck row must be able to recover');
  assert.ok(existsSync(path.join(d, 'scenes.json')));
  passed++;

  // 9. An allowed account renders normally.
  d = setup();
  r = await run(d, 'fetch');
  assert.equal(r.code, 0, r.output);
  assert.ok(!existsSync(path.join(d, 'skip.txt')));
  assert.ok(existsSync(path.join(d, 'scenes.json')));
  passed++;

  // 10. A missing secret names itself instead of failing vaguely.
  d = setup();
  r = await run(d, 'fetch', {VIDEO_WORKER_KEY: ''});
  assert.equal(r.code, 78);
  assert.ok(/missing secret\(s\): VIDEO_WORKER_KEY/.test(r.output), r.output);
  assert.equal(state.calls.includes('ya_video_get'), false);
  passed++;

  // 11. The preflight lists every name. A missing channel token is reported but does not stop a
  //     job on the other channel; a missing base secret does.
  d = setup();
  r = await run(d, 'check', {WHATSAPP_TOKEN: ''});
  assert.equal(r.code, 0, r.output);
  assert.ok(/MISSING\s+whatsapp\s+WHATSAPP_TOKEN/.test(r.output), r.output);
  assert.ok(/would stop at fetch/.test(r.output), r.output);
  r = await run(d, 'check', {SB_KEY: ''});
  assert.equal(r.code, 78);
  assert.ok(/MISSING\s+base\s+SB_KEY/.test(r.output), r.output);
  r = await run(d, 'check');
  assert.equal(r.code, 0, r.output);
  passed++;

  // 11b. A WhatsApp job runs without a Telegram token; a Telegram job stops at fetch and names it.
  d = setup({job: {id: 'j1', session: 'wa:555', platform: 'whatsapp', chat: '555', minutes: 1,
    voice: 'eg', status: 'queued', scenes: {title: 't', voice: 'eg', scenes: []}, message_id: null}});
  r = await run(d, 'fetch', {TELEGRAM_BOT_TOKEN: ''});
  assert.equal(r.code, 0, r.output);
  assert.ok(existsSync(path.join(d, 'scenes.json')), r.output);
  d = setup();
  r = await run(d, 'fetch', {TELEGRAM_BOT_TOKEN: ''});
  assert.equal(r.code, 78, r.output);
  assert.ok(/missing secret\(s\): TELEGRAM_BOT_TOKEN/.test(r.output), r.output);
  assert.ok(!existsSync(path.join(d, 'scenes.json')), 'nothing renders for a channel it cannot send on');
  passed++;

  // 11c. When the site delivers, a Telegram job runs with no Telegram token: the worker never posts
  //      on that channel. This is the shape that stopped two real jobs at fetch on 2026-12-07.
  d = setup();
  r = await run(d, 'fetch', {TELEGRAM_BOT_TOKEN: '', SITE_DELIVER_URL: base + '/deliver'});
  assert.equal(r.code, 0, r.output);
  assert.ok(existsSync(path.join(d, 'scenes.json')), r.output);
  assert.ok(!existsSync(path.join(d, 'skip.txt')));
  r = await run(d, 'deliver', {TELEGRAM_BOT_TOKEN: '', SITE_DELIVER_URL: base + '/deliver'});
  assert.equal(r.code, 0, r.output);
  assert.equal(state.delivers.length, 1, 'the site delivered it');
  assert.equal(state.done.p_message_id, 'site-777');
  passed++;

  // 11d. The preflight says the channel token is not needed while the site delivers, instead of
  //      warning about a stop that will not happen.
  d = setup();
  r = await run(d, 'check', {TELEGRAM_BOT_TOKEN: '', SITE_DELIVER_URL: base + '/deliver'});
  assert.equal(r.code, 0, r.output);
  assert.ok(/not needed while SITE_DELIVER_URL is set/.test(r.output), r.output);
  passed++;

  // 11e. The workflow itself must hand SITE_DELIVER_URL to the fetch step. The worker decides from
  //      that variable whether it needs a channel token, and on 2026-12-07 the variable was only on
  //      the deliver step, so fetch demanded a Telegram token the worker would never use and the job
  //      died at stage fetch anyway. A static check, because the offline suite cannot see the workflow.
  {
    const yml = readFileSync(path.resolve('.github/workflows/render.yml'), 'utf8').split('\n');
    const stepEnv = (name) => {
      const at = yml.findIndex((l) => l.trim() === `- name: ${name}`);
      assert.ok(at >= 0, `step ${name} is missing from the workflow`);
      const next = yml.findIndex((l, i) => i > at && /^\s{6}- name:/.test(l));
      return yml.slice(at, next < 0 ? yml.length : next).join('\n');
    };
    assert.ok(/SITE_DELIVER_URL/.test(stepEnv('Fetch the job row')), 'fetch needs SITE_DELIVER_URL');
    assert.ok(/SITE_DELIVER_URL/.test(stepEnv('Deliver to the customer and close the job')), 'deliver needs it too');
    passed++;
  }

  // 12. A delivery reports exactly one 'delivered' outcome to the site, with the shared key and
  //     nothing about the customer in the body.
  d = setup();
  await run(d, 'fetch');
  r = await run(d, 'deliver', {SITE_HOOK_URL: base + '/hook', SITE_HOOK_KEY: 'hk'});
  assert.equal(r.code, 0, r.output);
  assert.equal(state.hooks.length, 1, r.output);
  assert.equal(state.hooks[0].key, 'hk');
  assert.equal(state.hooks[0].body.outcome, 'delivered');
  assert.equal(state.hooks[0].body.job_id, 'j1');
  assert.ok(!JSON.stringify(state.hooks[0].body).includes('555'), 'no chat id in the hook body');
  passed++;

  // 13. A failure after the charge reports 'failed' with the stage, so the site can refund.
  d = setup();
  await run(d, 'fetch');
  r = await run(d, 'fail', {STAGE: 'render', SITE_HOOK_URL: base + '/hook', SITE_HOOK_KEY: 'hk'});
  assert.equal(r.code, 0, r.output);
  assert.equal(state.hooks.length, 1);
  assert.equal(state.hooks[0].body.outcome, 'failed');
  assert.equal(state.hooks[0].body.stage, 'render');
  assert.equal(state.failed, null, 'the site closes the row when the hook took the report');
  passed++;

  // 13b. A hook that is down falls back to ya_video_fail, so the row cannot stick at rendering.
  d = setup({hookDown: true});
  await run(d, 'fetch');
  r = await run(d, 'fail', {STAGE: 'render', SITE_HOOK_URL: base + '/hook', SITE_HOOK_KEY: 'hk'});
  assert.equal(r.code, 0, r.output);
  assert.equal(state.failed.p_stage, 'render');
  passed++;

  // 13b2. A refusal about length keeps its own stage and carries its reason, instead of closing the
  //       row as "default" with an empty error (row 2de8fa9a, 2026-12-08).
  d = setup();
  await run(d, 'fetch');
  writeFileSync(path.join(d, 'stage.txt'), 'length');
  writeFileSync(path.join(d, 'error.txt'),
    'length unreachable: 44.6s of audio for 60s requested (0.783x) after 1 adjustment(s)');
  r = await run(d, 'fail', {SITE_HOOK_URL: base + '/hook', SITE_HOOK_KEY: 'hk'});
  assert.equal(r.code, 0, r.output);
  assert.equal(state.hooks[0].body.stage, 'length', 'the stage was flattened');
  assert.ok(/44\.6s of audio for 60s/.test(state.hooks[0].body.error || ''), JSON.stringify(state.hooks[0].body));
  passed++;

  // 13c. When the site took the failure report it also tells the customer, so the worker sends
  //      nothing: a second notice would duplicate it, and with no channel token it fails outright
  //      (the real run logged "customer notice failed: telegram notify failed (404)").
  d = setup();
  await run(d, 'fetch', {SITE_DELIVER_URL: base + '/deliver'});
  r = await run(d, 'fail', {STAGE: 'fetch', TELEGRAM_BOT_TOKEN: '', SITE_HOOK_URL: base + '/hook',
    SITE_HOOK_KEY: 'hk', SITE_DELIVER_URL: base + '/deliver'});
  assert.equal(r.code, 0, r.output);
  assert.equal(state.hooks.length, 1, 'the outcome was reported');
  assert.equal(state.messages.length, 0, 'the site sends the failure message');
  assert.equal(state.failed, null, 'the site closes the row');
  assert.ok(!/customer notice failed/.test(r.output), r.output);
  passed++;

  // 14. A site hook that is down never fails a job the customer already received.
  d = setup({hookDown: true});
  await run(d, 'fetch');
  r = await run(d, 'deliver', {SITE_HOOK_URL: base + '/hook', SITE_HOOK_KEY: 'hk'});
  assert.equal(r.code, 0, r.output);
  assert.equal(state.done.p_message_id, '4242');
  assert.ok(/site hook failed/.test(r.output), r.output);
  passed++;

  // 15. With no hook configured, nothing is posted and the job still succeeds.
  d = setup();
  await run(d, 'fetch');
  r = await run(d, 'deliver');
  assert.equal(r.code, 0, r.output);
  assert.equal(state.hooks.length, 0);
  assert.ok(/site hook not configured/.test(r.output), r.output);
  passed++;

  // 16. Delivery goes through the site when it is configured, and the row records its message id.
  d = setup();
  await run(d, 'fetch');
  r = await run(d, 'deliver', {SITE_DELIVER_URL: base + '/deliver'});
  assert.equal(r.code, 0, r.output);
  assert.equal(state.delivers.length, 1, r.output);
  assert.equal(state.delivers[0].key, 'wk');
  assert.equal(state.delivers[0].body.id, 'j1');
  assert.equal(state.delivers[0].body.run_id, '47644105082');
  assert.equal(state.delivers[0].body.platform, 'telegram');
  assert.equal(state.done.p_message_id, 'site-777');
  assert.equal(state.videos, 0, 'no direct send when the site delivers');
  assert.ok(/site deliver: 200 .*site-777/.test(r.output), 'the site answer is quoted in the log: ' + r.output);
  passed++;

  // 16b. WhatsApp goes through the same site route, and the worker uploads nothing itself.
  d = setup({job: {id: 'j1', session: 'wa:2011', platform: 'whatsapp', chat: '2011', minutes: 2,
    voice: 'sd', status: 'queued', scenes: {title: 't', voice: 'sd', scenes: []}, message_id: null}});
  await run(d, 'fetch');
  r = await run(d, 'deliver', {SITE_DELIVER_URL: base + '/deliver'});
  assert.equal(r.code, 0, r.output);
  assert.equal(state.delivers.length, 1, r.output);
  assert.equal(state.delivers[0].body.platform, 'whatsapp');
  assert.equal(state.delivers[0].body.id, 'j1');
  assert.equal(state.uploads, 0, 'the site sends, so no WhatsApp media upload here');
  assert.equal(state.waMessages.length, 0);
  assert.equal(state.done.p_message_id, 'site-777');
  passed++;

  // 16c. A 409 that clears on its own is retried and the delivery lands.
  d = setup({deliverStatus: 409, deliverFailFirst: 1});
  await run(d, 'fetch');
  r = await run(d, 'deliver', {SITE_DELIVER_URL: base + '/deliver'});
  assert.equal(r.code, 0, r.output);
  assert.equal(state.delivers.length, 2, 'the second attempt went through');
  assert.equal(state.done.p_message_id, 'site-777');
  passed++;

  // 17. A 5xx is waited out across the whole retry budget, then the run fails loudly.
  d = setup({deliverStatus: 500});
  await run(d, 'fetch');
  r = await run(d, 'deliver', {SITE_DELIVER_URL: base + '/deliver'});
  assert.equal(r.code, 1, r.output);
  assert.equal(state.delivers.length, 3, 'three attempts, no more');
  assert.ok(/deliver endpoint 500/.test(r.output), r.output);
  assert.equal(state.videos, 0);
  passed++;

  // 17b. A 409 means the site is already sending this job: wait it out instead of failing a run
  //      whose video is fine.
  d = setup({deliverStatus: 409});
  await run(d, 'fetch');
  r = await run(d, 'deliver', {SITE_DELIVER_URL: base + '/deliver'});
  assert.equal(r.code, 1, r.output);
  assert.equal(state.delivers.length, 3, 'a 409 is retried, not treated as a refusal');
  assert.ok(/deliver endpoint 409/.test(r.output), r.output);
  passed++;

  // 17c. A 422 no_account is the site's account lookup lagging behind a finished render: it is
  //      retried, and a second call that succeeds delivers the video. Four runs died on it in a row
  //      on 2026-12-08 between 10:00 and 10:10 UTC, and the next job delivered fine.
  d = setup({deliverStatus: 422, deliverError: 'no_account', deliverFailFirst: 1});
  await run(d, 'fetch');
  r = await run(d, 'deliver', {SITE_DELIVER_URL: base + '/deliver'});
  assert.equal(r.code, 0, r.output);
  assert.equal(state.delivers.length, 2, 'the 422 no_account was retried and the retry delivered');
  assert.equal(state.done.p_message_id, 'site-777');
  passed++;

  // 17d. When the account never appears, it is still fatal after the whole budget, not silently
  //      swallowed.
  d = setup({deliverStatus: 422, deliverError: 'no_account'});
  await run(d, 'fetch');
  r = await run(d, 'deliver', {SITE_DELIVER_URL: base + '/deliver'});
  assert.equal(r.code, 1, r.output);
  assert.equal(state.delivers.length, 3, 'three attempts, then it fails');
  assert.ok(/deliver endpoint 422/.test(r.output), r.output);
  passed++;

  // 17e. The worker resolves the uploaded clip's id itself and sends it with the call, instead of
  //      leaving the site to guess. Rows 16beaa91 and 6f9e065f died on that guess on 2026-12-08.
  d = setup();
  await run(d, 'fetch');
  r = await run(d, 'deliver', {SITE_DELIVER_URL: base + '/deliver', GITHUB_TOKEN: 'gh',
    GITHUB_REPOSITORY: 'o/r', GITHUB_API_URL: base});
  assert.equal(r.code, 0, r.output);
  assert.equal(state.delivers[0].body.artifact_id, '424242', 'the artifact id is not in the call');
  assert.ok(/artifact 424242 for run 47644105082/.test(r.output), r.output);
  passed++;

  // 17f. artifact_not_found is the site looking before GitHub indexed the clip: retried, and the
  //      retry delivers.
  d = setup({deliverStatus: 422, deliverError: 'artifact_not_found', deliverFailFirst: 1});
  await run(d, 'fetch');
  r = await run(d, 'deliver', {SITE_DELIVER_URL: base + '/deliver', GITHUB_TOKEN: 'gh',
    GITHUB_REPOSITORY: 'o/r', GITHUB_API_URL: base});
  assert.equal(r.code, 0, r.output);
  assert.equal(state.delivers.length, 2, 'artifact_not_found was not retried');
  assert.equal(state.done.p_message_id, 'site-777');
  passed++;

  // 17g. When no artifact ever appears, the retry budget runs out and the run fails, loudly.
  d = setup({deliverStatus: 422, deliverError: 'artifact_not_found', artifactsEmpty: true});
  await run(d, 'fetch');
  r = await run(d, 'deliver', {SITE_DELIVER_URL: base + '/deliver', GITHUB_TOKEN: 'gh',
    GITHUB_REPOSITORY: 'o/r', GITHUB_API_URL: base});
  assert.equal(r.code, 1, r.output);
  assert.equal(state.delivers.length, 3, 'three attempts, then it fails');
  assert.ok(/artifact_not_found/.test(r.output), r.output);
  passed++;

  // 18. A 4xx is not retried: it will fail the same way again.
  d = setup({deliverStatus: 403});
  await run(d, 'fetch');
  r = await run(d, 'deliver', {SITE_DELIVER_URL: base + '/deliver'});
  assert.equal(r.code, 1, r.output);
  assert.equal(state.delivers.length, 1);
  passed++;

  // 19. A deliver URL with no run reference fails before calling anything.
  d = setup();
  await run(d, 'fetch');
  r = await run(d, 'deliver', {SITE_DELIVER_URL: base + '/deliver', GITHUB_RUN_ID: '', ARTIFACT_ID: ''});
  assert.equal(r.code, 1, r.output);
  assert.ok(/neither GITHUB_RUN_ID nor ARTIFACT_ID/.test(r.output), r.output);
  assert.equal(state.delivers.length, 0);
  passed++;

  console.log(`PASS ${passed} groups: fetch, telegram deliver, post-delivery suppression, topic without a plan, plan stored, whatsapp deliver, rejected send, stage messages, refused chat, duplicate dispatch no-op, stuck row recovers, allowed chat, named missing secret, preflight, channel-specific secrets, telegram job with no token while the site delivers, preflight says so, workflow passes the deliver url, site hook delivered, site hook failed, hook down, hook off, site owns the failure notice, hook-down fallback, site delivery on telegram, site delivery on whatsapp, deliver 409 clears on retry, deliver retry on 5xx, deliver retry on 409, deliver 4xx, no_account retried then delivered, no_account fatal after the budget, length stage and reason kept, artifact id resolved by the worker, artifact_not_found retried, artifact_not_found fatal, missing run reference`);
} finally {
  server.close();
  for (const dir of dirs) rmSync(dir, {recursive: true, force: true});
}
