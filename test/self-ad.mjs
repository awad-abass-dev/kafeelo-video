// "اعمل اعلان عن نفسك" has to produce an ad about Kafeelo itself. A real 20 second row with that
// request was delivered as an ad for a funding service ("محتاج تمويل لمشروعك؟ كفيلو هي الحل الأسرع",
// 2026-12-21) and the customer asked what Kafeelo had to do with funding. This tests the stand-in for
// POST /api/video/plan: the brief that rides with the topic, the one re-ask, and the refusal.
import http from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const script = path.resolve('make-plan.mjs');
const root = path.resolve('.');
let replies = [];      // one plan per call, in order
let calls = [];        // the bodies the endpoint received

const V1 = 'التمويل هو الحل اللي بيساعد المشروع يكبر، وكتير من الناس بتدور على تمويل بسرعة ومن غير تعقيد. ';
const V2 = 'لو مشروعك محتاج فلوس، فيه طرق كتير تقدر تجيب بيها تمويل، وأهم حاجة تعرف شروط كل طريقة قبل ما تبدأ. ';
const V3 = 'ابدأ بالمبلغ اللي محتاجه بالظبط، واختار الطريقة اللي تريحك، واقرأ الشروط كويس قبل ما تمضي. ';

// The plan that was actually delivered: it names Kafeelo and sells funding.
const fundingPlan = {
  title: 'محتاج تمويل لمشروعك', voice: 'eg', gender: 'female',
  scenes: [
    {type: 'title', text: 'محتاج تمويل لمشروعك؟', sub: 'كفيلو هي الحل الأسرع', voice: V1},
    {type: 'bullets', text: 'طرق التمويل', items: ['تمويل سريع وميسر', 'خط سداد مرنة'], voice: V2},
    {type: 'outro', text: 'صل تطبيق كفيلو الآن', sub: 'whatever', voice: V3},
  ],
};

// What a self-ad should look like: Kafeelo and what it actually does.
const kafeeloPlan = {
  title: 'كفيلو بتعمل ايه', voice: 'eg', gender: 'female',
  scenes: [
    {type: 'title', text: 'كفيلو معاك في كل حاجة', sub: 'منصة واحدة', voice: V1},
    {type: 'bullets', text: 'قدرات كفيلو', items: ['بتبني لك موقع', 'بتعمل فيديو', 'بتفكرك بمواعيدك'], voice: V2},
    {type: 'outro', text: 'كلمنا على واتساب', sub: 'whatever', voice: V3},
  ],
};

// A plan that has nothing to do with Kafeelo at all, for the not-a-self-ad case.
const coffeePlan = {
  title: 'القهوة', voice: 'eg', gender: 'female',
  scenes: [
    {type: 'title', text: 'القهوة', sub: 'كافيلو', voice: V1},
    {type: 'bullets', text: 'فوائد القهوة', items: ['بتنشط', 'بتحسن المزاج'], voice: V2},
    {type: 'outro', text: 'تابعنا', sub: 'whatever', voice: V3},
  ],
};

const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  calls.push(body);
  const plan = replies.shift() || fundingPlan;
  res.writeHead(200, {'Content-Type': 'application/json'});
  res.end(JSON.stringify(plan));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const dirs = [];
function run(request, extra = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'self-ad-'));
  dirs.push(dir);
  return new Promise((resolve) => {
    let output = '';
    const p = spawn(process.execPath, [script], {
      cwd: root,
      env: {...process.env, PLAN_PROVIDER: 'site', JOB_ID: 'job-1', REQUEST_TEXT: request,
        MINUTES: '1', SECONDS: '20', VOICE: 'eg', PLATFORM: 'whatsapp',
        SITE_PLAN_URL: base + '/api/video/plan', SITE_HOOK_KEY: 'hk', ...extra},
    });
    p.stdout.on('data', (d) => { output += d; });
    p.stderr.on('data', (d) => { output += d; });
    p.on('close', (code) => resolve({code, output, dir}));
  });
}

let passed = 0;
try {
  // 1. The real failure: the planner sells funding. The topic carries the brief, the worker asks
  //    once more, and the second answer is what ships.
  replies = [fundingPlan, kafeeloPlan];
  calls = [];
  let r = await run('اعمل لي اعلان عن نفسك');
  assert.equal(r.code, 0, r.output);
  assert.equal(calls.length, 2, 'one re-ask, not a loop');
  assert.ok(/قدرات كفيلو/.test(calls[0].topic), 'the brief names the capabilities: ' + calls[0].topic);
  assert.ok(calls[0].topic.includes('اعمل لي اعلان عن نفسك'), 'the customer request is kept');
  assert.ok(/موضوع تاني/.test(calls[1].topic), 'the retry says the last try was off topic');
  const shipped = JSON.parse(readFileSync(path.join(root, 'scenes.json'), 'utf8'));
  assert.equal(shipped.title, 'كفيلو بتعمل ايه', 'the Kafeelo plan is the one written out');
  assert.ok(/كفيلو/.test(JSON.stringify(shipped.scenes)));
  assert.equal(shipped.scenes[2].sub, 'واتساب 201158245756', 'the outro still carries the channel handle');
  passed++;

  // 2. Off topic twice: the row fails instead of delivering an ad for another product.
  replies = [fundingPlan, fundingPlan];
  calls = [];
  r = await run('اعمل لي اعلان عن نفسك');
  assert.equal(r.code, 2, r.output);
  assert.equal(calls.length, 2, 'it stops after the one re-ask');
  assert.ok(/INVALID plan: the request asked for an ad about Kafeelo/.test(r.output), r.output);
  passed++;

  // 3. A request that is not about Kafeelo itself is sent exactly as the customer wrote it, in one
  //    call, and nothing is refused for it.
  replies = [coffeePlan];
  calls = [];
  r = await run('اعمل اعلان عن القهوة');
  assert.equal(r.code, 0, r.output);
  assert.equal(calls.length, 1, 'no re-ask for an ordinary topic');
  assert.equal(calls[0].topic, 'اعمل اعلان عن القهوة', 'the topic is not touched');
  passed++;

  // 4. Other ways of asking for an ad about Kafeelo are recognised too, and an ordinary request that
  //    happens to name the brand still gets the brief.
  replies = [kafeeloPlan];
  calls = [];
  r = await run('عايز فيديو عن كفيلو');
  assert.equal(r.code, 0, r.output);
  assert.ok(/قدرات كفيلو/.test(calls[0].topic), 'naming the brand as the subject counts: ' + calls[0].topic);
  passed++;

  console.log(`self-ad: ${passed} checks passed`);
} finally {
  server.close();
  for (const d of dirs) rmSync(d, {recursive: true, force: true});
}
