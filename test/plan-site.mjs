// The plan step talks to the product's own planner, so this tests the client against a stand-in
// for POST /api/video/plan: a good plan, a bad status, and the two configuration mistakes.
import http from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtempSync, readFileSync, existsSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const script = path.resolve('make-plan.mjs');
const root = path.resolve('.');
let mode = 'ok';
let seen = null;

// Sized like a real 2-minute plan: about 540 spoken characters per minute, which is what Egyptian
// Arabic actually measures on edge-tts, so the punctuation-aware rule in schema.mjs accepts it.
const LINE = 'المية سر الحياة وكل ما تشربها بانتظام جسمك بيستفيد بطرق كتير، وده اللي بنشرحه في الفيديو ده بالتفصيل. ';
const plan = {
  title: 'اختبار فيديو كفيلو', voice: 'eg', gender: 'female',
  scenes: Array.from({length: 8}, (_, i) => (i === 0
    ? {type: 'title', text: 'القهوة', sub: 'كافيلو', voice: LINE + LINE.slice(0, 32)}
    : i === 7
      ? {type: 'outro', text: 'تابعنا', sub: 'whatever the model wrote', voice: LINE + LINE.slice(0, 32)}
      : {type: 'stat', text: 'خطوة', sub: 'بتفرق', voice: LINE + LINE.slice(0, 32)})),
};

const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  seen = {url: req.url, key: req.headers['x-video-hook'], body: JSON.parse(Buffer.concat(chunks).toString() || '{}')};
  if (mode === 'ok') {
    res.writeHead(200, {'Content-Type': 'application/json'});
    return res.end(JSON.stringify(plan));
  }
  res.writeHead(502, {'Content-Type': 'text/plain'});
  res.end('upstream model unavailable');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const dirs = [];
function run(extra = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'plan-site-'));
  dirs.push(dir);
  return new Promise((resolve) => {
    let output = '';
    const p = spawn(process.execPath, [script], {
      cwd: root,
      env: {...process.env, PLAN_PROVIDER: 'site', JOB_ID: 'job-1', REQUEST_TEXT: 'القهوة', MINUTES: '2',
        VOICE: 'eg', SITE_PLAN_URL: base + '/api/video/plan', SITE_HOOK_KEY: 'hk', ...extra},
    });
    p.stdout.on('data', (d) => { output += d; });
    p.stderr.on('data', (d) => { output += d; });
    p.on('close', (code) => resolve({code, output, dir}));
  });
}

let passed = 0;
try {
  // 1. A good plan is used as-is, and the outro handle is corrected to the real bot.
  let r = await run();
  assert.equal(r.code, 0, r.output);
  const out = JSON.parse(readFileSync(path.join(root, 'scenes.json'), 'utf8'));
  assert.equal(out.scenes.length, 8);
  assert.equal(out.scenes[7].sub, '@Kafeeelo_bot', 'the handle is ours, not the model’s');
  assert.equal(seen.url, '/api/video/plan');
  assert.equal(seen.key, 'hk');
  assert.deepEqual(seen.body, {job_id: 'job-1', topic: 'القهوة', minutes: 2, seconds: 120, voice: 'eg'});
  passed++;

  // 2. A failing endpoint fails the step with the status and the body in the message.
  mode = 'bad';
  r = await run();
  assert.equal(r.code, 1, r.output);
  assert.ok(/plan endpoint 502/.test(r.output), r.output);
  assert.ok(/upstream model unavailable/.test(r.output), r.output);
  passed++;

  // 3. No shared secret is named, not guessed at.
  mode = 'ok';
  r = await run({SITE_HOOK_KEY: ''});
  assert.equal(r.code, 1, r.output);
  assert.ok(/neither SITE_HOOK_KEY nor VIDEO_WORKER_KEY is set/.test(r.output), r.output);
  passed++;

  // 4. No URL at all is named too.
  r = await run({SITE_PLAN_URL: '', SITE_HOOK_URL: ''});
  assert.equal(r.code, 1, r.output);
  assert.ok(/SITE_PLAN_URL is not set/.test(r.output), r.output);
  passed++;

  // 5. The stub still refuses outside a smoke row.
  r = await run({PLAN_PROVIDER: 'stub'});
  assert.equal(r.code, 3, r.output);
  assert.ok(/refusing to plan with the stub/.test(r.output), r.output);
  passed++;

  // 6. The stub, when a smoke row allows it, produces a plan the customer validator accepts.
  for (const minutes of ['1', '2', '3']) {
    r = await run({PLAN_PROVIDER: 'stub', ALLOW_STUB: 'true', MINUTES: minutes});
    assert.equal(r.code, 0, `stub plan for ${minutes} min: ${r.output}`);
  }
  passed++;

  // 7. The outro carries the channel's own address, not another app's handle. A video delivered on
  // WhatsApp ended on @Kafeeelo_bot (2026-12-14), which sends a WhatsApp customer to Telegram.
  r = await run({PLATFORM: 'whatsapp'});
  assert.equal(r.code, 0, r.output);
  let wa = JSON.parse(readFileSync(path.join(root, 'scenes.json'), 'utf8'));
  assert.equal(wa.scenes[7].sub, 'واتساب 201158245756', 'a WhatsApp video carries the WhatsApp number');
  assert.ok(/outro carries .*whatsapp/.test(r.output), r.output);
  r = await run({PLATFORM: 'telegram'});
  assert.equal(r.code, 0, r.output);
  wa = JSON.parse(readFileSync(path.join(root, 'scenes.json'), 'utf8'));
  assert.equal(wa.scenes[7].sub, '@Kafeeelo_bot', 'a Telegram video keeps the bot handle');
  passed++;

  console.log(`PASS ${passed} groups: site plan used, failing endpoint readable, missing key named, missing url named, stub guarded, stub fits every length, outro follows the channel`);
} finally {
  server.close();
  for (const d of dirs) rmSync(d, {recursive: true, force: true});
}
