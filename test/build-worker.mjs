// 2026-12-21: العامل الخارجي للبناء — الدورة كاملة على سيرفر وهمي، من غير شبكة ولا مفتاح حقيقي.
// المهم هنا: الترتيب (next -> plan -> page × n -> check -> deliver)، وإن أي فشل بينده fail مرة
// واحدة، وإن اللي بيتطبع مفيهوش نص العميل.
//
// 2026-12-22: المراجعة بالمتصفح بقت جزء من الدورة، فكل حالة هنا بتحقن review مزيّف:
// عيوب ← إعادة بناء الصفحة بـdefects ← مراجعة تانية ← تسليم. والسقف ٣ دورات.
import { runOnce } from '../build-worker.mjs';

let bad = 0;
const ok = (c, m, got) => { if (!c) { console.log('FAIL', m, JSON.stringify(String(got || '').slice(0, 200))); bad++; } };

const stub = (handlers) => {
  const calls = [];
  const f = async (url, opts) => {
    const op = String(url).split('/api/build/')[1];
    const body = JSON.parse((opts && opts.body) || '{}');
    calls.push({ op, body });
    const h = handlers[op];
    const data = typeof h === 'function' ? h(body) : (h || { ok: false, error: 'no_stub' });
    return { ok: true, status: 200, text: async () => JSON.stringify(data) };
  };
  return { f, calls };
};

const job = { id: '3f1e8c2a-1111-4222-8333-944455556666', request: 'عايز متجر', session: 's1', phone: 'p', platform: 'web', chat: '', kind: 'store', attempts: 1 };
const quiet = [];
const cleanReview = async () => ({ defects: [], skipped: false });
const pageStub = (b) => ({ ok: true, name: b.name, bytes: 900, html: '<html data-gen="' + (b.defects ? b.defects.length : 0) + '">' + 'x'.repeat(900) + '</html>' });

// 1) الحالة السعيدة: ٣ صفحات، مراجعة نضيفة، تسليم واحد.
{
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }, { name: 'products.html', brief: 'b' }, { name: 'contact.html', brief: 'c' }] },
    page: pageStub,
    deliver: { ok: true, url: 'https://kafeelo.ranfo.store/p/abc', delivery: 'web_turn', pages: 3 },
  });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: (s) => quiet.push(s), review: cleanReview });
  ok(r.ok && r.ran, 'happy path delivers', JSON.stringify(r));
  ok(r.url === 'https://kafeelo.ranfo.store/p/abc', 'the url comes back', r.url);
  ok(calls.map((c) => c.op).join(',') === 'next,plan,page,page,page,deliver', 'the order is next/plan/pages/check/deliver', calls.map((c) => c.op).join(','));
  ok(calls[2].body.pages === undefined, 'page call carries name+brief, not a page list body', '');
  ok(calls[0].body.job === undefined, 'next is called with no job', '');
  const sent = calls[calls.length - 1].body.pages;
  ok(sent.map((p) => p.name).join(',') === 'index.html,products.html,contact.html', 'deliver carries exactly the planned pages, in order', sent.map((p) => p.name).join(','));
  ok(sent.every((p) => typeof p.html === 'string' && p.html.length > 0), 'every delivered page carries its html', '');
  ok(quiet.some((l) => l.includes('check') && l.includes('clean')), 'the log says the check ran clean', quiet.join(' | '));
}

// 2) طابور فاضي: مفيش أي نداء تاني.
{
  const { f, calls } = stub({ next: { ok: true, job: null } });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {}, review: cleanReview });
  ok(r.ok && !r.ran, 'empty queue is a clean no-op', JSON.stringify(r));
  ok(calls.length === 1, 'nothing else is called on an empty queue', calls.length);
}

// 3) صفحة فشلت: fail مرة واحدة، والفشل المؤقت بيتقال.
{
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }, { name: 'products.html', brief: 'b' }] },
    page: (b) => (b.name === 'products.html' ? { ok: false, error: 'page_too_small:products.html' } : pageStub(b)),
    fail: { ok: true, r: { retry: true } },
  });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {}, review: cleanReview });
  ok(!r.ok && r.ran, 'a failed page fails the job', JSON.stringify(r));
  ok(r.transient === true, 'page_too_small is transient', r.transient);
  ok(calls.filter((c) => c.op === 'fail').length === 1, 'fail is reported exactly once', calls.map((c) => c.op).join(','));
  ok(calls.filter((c) => c.op === 'deliver').length === 0, 'a failed job never delivers', '');
}

// 4) مفيش مفتاح: ولا نداء واحد.
{
  const { f, calls } = stub({});
  const r = await runOnce({ site: 'http://stub', key: '', fetchImpl: f, log: () => {}, review: cleanReview });
  ok(!r.ok && r.error === 'no_hook_key', 'no key stops before any call', JSON.stringify(r));
  ok(calls.length === 0, 'no key means no request', calls.length);
}

// 5) اللي بيتطبع مفيش فيه نص العميل.
{
  ok(!quiet.join(' ').includes('عايز متجر'), 'customer text never reaches the log', quiet.join(' '));
  ok(quiet.some((l) => l.includes('delivered')), 'the log says what happened', quiet.join(' '));
}

// 6) missing_pages: الصفحة الناقصة بتتبني والتسليم بيتكرر — بنفس الترتيب.
{
  let n = 0;
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }] },
    page: pageStub,
    deliver: () => (++n === 1 ? { ok: false, error: 'missing_pages:products.html' } : { ok: true, url: 'https://x.test/p/1', delivery: 'web_turn' }),
  });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {}, review: cleanReview });
  ok(r.ok && r.url === 'https://x.test/p/1', 'missing_pages is built and delivered again', JSON.stringify(r));
  ok(calls.map((c) => c.op).join(',') === 'next,plan,page,page,deliver,page,deliver', 'the second round builds then delivers', calls.map((c) => c.op).join(','));
  const sent = calls[calls.length - 1].body.pages.map((p) => p.name).join(',');
  ok(sent === 'index.html,contact.html,products.html', 'the second deliver carries the planned pages, the contact page, then the missing one', sent);
}

// 7) missing_pages اللي مابيتحلّش: بيقف على طول، fail مرة واحدة، transient.
{
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }] },
    page: pageStub,
    deliver: { ok: false, error: 'missing_pages:products.html' },
    fail: { ok: true },
  });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {}, review: cleanReview });
  ok(!r.ok && r.transient === true, 'an unresolved missing_pages is transient', JSON.stringify(r));
  ok(calls.filter((c) => c.op === 'deliver').length === 2, 'it builds the missing page once, re-delivers once, then stops', calls.filter((c) => c.op === 'deliver').length);
  ok(calls.filter((c) => c.op === 'page' && c.body.name === 'products.html').length === 1, 'the missing page is built exactly once, not in a loop', calls.filter((c) => c.op === 'page').map((c) => c.body.name).join(','));
  ok(calls.filter((c) => c.op === 'fail').length === 1, 'fail once when the missing page does not clear', '');
}

// 8) خطة فاضية: تفشل قبل أي بناء، ومفيش تسليم.
{
  const { f, calls } = stub({ next: { ok: true, job }, plan: { ok: true, pages: [] }, fail: { ok: true } });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {}, review: cleanReview });
  ok(!r.ok && r.error === 'plan:no_pages', 'an empty plan fails before building', JSON.stringify(r));
  ok(calls.filter((c) => c.op === 'deliver').length === 0, 'an empty plan never delivers', '');
}

// 9) اسم صفحة غير لاتيني: بيتبني وبيتسلّم، ومابيتطبعش في اللوج.
{
  const lines = [];
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'منتجات.html', brief: 'b' }] },
    page: pageStub,
    deliver: { ok: true, url: 'https://x.test/p/2', delivery: 'web_turn' },
  });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: (s) => lines.push(s), review: cleanReview });
  ok(r.ok, 'a non-latin page name still builds and delivers', JSON.stringify(r));
  ok(!lines.join(' ').includes('منتجات'), 'a non-latin page name is masked in the log', lines.join(' '));
  ok(calls[calls.length - 1].body.pages[0].name === 'منتجات.html', 'the real name still goes to the server', calls[calls.length - 1].body.pages[0].name);
}

// 10) publish_failed مش transient: مفيش إعادة، وfail مرة واحدة.
{
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }] },
    page: pageStub,
    deliver: { ok: false, error: 'publish_failed: index.html' },
    fail: { ok: true },
  });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {}, review: cleanReview });
  ok(!r.ok && r.transient === false, 'publish_failed is not transient', JSON.stringify(r));
  ok(calls.filter((c) => c.op === 'deliver').length === 1, 'a publish_failed is not retried here', calls.filter((c) => c.op === 'deliver').length);
}

// 11) المتصفح لقى عيب: الصفحة بترجع للمولّد بالعيوب، وبعدين التسليم.
{
  let looked = 0;
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }, { name: 'products.html', brief: 'b' }] },
    page: pageStub,
    deliver: { ok: true, url: 'https://x.test/p/3', delivery: 'sent' },
  });
  const review = async () => {
    looked++;
    return looked === 1 ? { defects: [{ id: 'img_broken', page: 'products.html', detail: 'Image 2 did not load.' }], skipped: false } : { defects: [], skipped: false };
  };
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {}, review });
  ok(r.ok, 'a defect is fixed and then delivered', JSON.stringify(r));
  const pageCalls = calls.filter((c) => c.op === 'page');
  ok(pageCalls.length === 4, 'the planned pages, the contact page, then the defective page again', pageCalls.map((c) => c.body.name).join(','));
  const fixed = pageCalls[pageCalls.length - 1].body;
  ok(fixed.name === 'products.html', 'the page that gets rebuilt is the one with the defect', fixed.name);
  ok(Array.isArray(fixed.defects) && fixed.defects.length === 1 && fixed.defects[0] === 'Image 2 did not load.', 'the defect text goes to the generator', JSON.stringify(fixed.defects));
  ok(calls.filter((c) => c.op === 'deliver').length === 1, 'delivery happens after the second look', '');
  const sent = calls[calls.length - 1].body.pages.find((p) => p.name === 'products.html');
  ok(sent.html.includes('data-gen="1"'), 'deliver carries the rebuilt page, not the first one', sent.html.slice(0, 60));
}

// 12) عيوب مابتنتهيش: ٣ دورات، مفيش تسليم، fail غير مؤقت.
{
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }] },
    page: pageStub,
    deliver: { ok: true, url: 'https://x.test/p/4', delivery: 'sent' },
    fail: { ok: true },
  });
  const review = async () => ({ defects: [{ id: 'overflow_phone', page: 'index.html', detail: 'The page scrolls sideways on a 390px phone.' }], skipped: false });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {}, review });
  ok(!r.ok && r.transient === false, 'defects that never clear are not transient', JSON.stringify(r));
  ok(String(r.error).startsWith('check:defects_after_3_cycles'), 'the reason names the cap', r.error);
  ok(calls.filter((c) => c.op === 'deliver').length === 0, 'a page that keeps failing review is never delivered', '');
  ok(calls.filter((c) => c.op === 'page' && c.body.name === 'index.html').length === 3, 'three cycles means three builds of that page', calls.filter((c) => c.op === 'page').map((c) => c.body.name).join(','));
  ok(calls.filter((c) => c.op === 'fail').length === 1, 'fail exactly once', '');
}

// 13) فحص الموقع رد check: الصفحات اللي فيه بتتبني تاني والتسليم بيتكرر.
{
  let n = 0;
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }, { name: 'products.html', brief: 'b' }] },
    page: pageStub,
    deliver: () => (++n === 1
      ? { ok: false, error: 'check_failed', check: [{ id: 'broken_image', page: 'products.html', detail: 'The product image is broken.' }] }
      : { ok: true, url: 'https://x.test/p/5', delivery: 'sent' }),
  });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {}, review: cleanReview });
  ok(r.ok && r.url === 'https://x.test/p/5', 'the site check is answered and delivered', JSON.stringify(r));
  const pageCalls = calls.filter((c) => c.op === 'page');
  ok(pageCalls.length === 4, 'only the named page is rebuilt', pageCalls.map((c) => c.body.name).join(','));
  ok(pageCalls[3].body.name === 'products.html' && pageCalls[3].body.defects[0] === 'The product image is broken.', 'the site detail is passed to the generator', JSON.stringify(pageCalls[3].body));
  ok(calls.filter((c) => c.op === 'deliver').length === 2, 'delivery is retried once after the fix', '');
}

// 14) المتصفح نفسه وقع: الوظيفة بتتسلّم، واللوج بيقول إن الفحص ما اشتغلش.
{
  const lines = [];
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }] },
    page: pageStub,
    deliver: { ok: true, url: 'https://x.test/p/6', delivery: 'sent' },
  });
  const review = async () => ({ defects: [], skipped: true, error: 'playwright_missing' });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: (s) => lines.push(s), review });
  ok(r.ok, 'a broken checker does not block delivery', JSON.stringify(r));
  ok(lines.some((l) => l.includes('skipped')), 'the log says the check was skipped', lines.join(' | '));
  ok(calls.filter((c) => c.op === 'deliver').length === 1, 'it still delivers', '');
}

// 15) سقف العيوب: ٦ جُمل قصيرة كحد أقصى للمولّد.
{
  const many = Array.from({ length: 9 }, (_, i) => ({ id: 'img_broken', page: 'index.html', detail: 'Defect number ' + i + ' ' + 'y'.repeat(300) }));
  let looked = 0;
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }] },
    page: pageStub,
    deliver: { ok: true, url: 'https://x.test/p/7', delivery: 'sent' },
  });
  const review = async () => { looked++; return looked === 1 ? { defects: many, skipped: false } : { defects: [], skipped: false }; };
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {}, review });
  ok(r.ok, 'many defects are capped and then delivered', JSON.stringify(r));
  const sent = calls.filter((c) => c.op === 'page').pop().body.defects;
  ok(sent.length === 6, 'at most six defects go to the generator', sent.length);
  ok(sent.every((d) => d.length <= 200), 'every defect is 200 chars or less', Math.max(...sent.map((d) => d.length)));
}

// 16) المراجعة بتشوف نفس الصفحات اللي هتتسلّم، وبنفس الترتيب، وعلى عنوان المتجر.
{
  let seen = null;
  const { f } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }, { name: 'about.html', brief: 'b' }] },
    page: pageStub,
    deliver: { ok: true, url: 'https://x.test/p/8', delivery: 'sent' },
  });
  const review = async (pages, opts) => { seen = { names: pages.map((p) => p.name), base: opts && opts.baseUrl }; return { defects: [], skipped: false }; };
  await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {}, review });
  ok(seen && seen.names.join(',') === 'index.html,about.html,contact.html', 'the check sees every page in plan order', JSON.stringify(seen));
  ok(seen && seen.base === 'http://stub', 'the check resolves relative urls against the site', JSON.stringify(seen));
}

// 17) تسليم من غير مراجعة: تنبيه إداري لازم يطلع، والوظيفة بتتسلّم.
{
  const lines = [];
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }] },
    page: pageStub,
    deliver: { ok: true, url: 'https://x.test/p/9', delivery: 'sent' },
    alert: { ok: true },
  });
  const review = async () => ({ defects: [], skipped: true, error: 'playwright_missing' });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: (s) => lines.push(s), review });
  ok(r.ok, 'an unreviewed build is still delivered', JSON.stringify(r));
  const alerts = calls.filter((c) => c.op === 'alert');
  ok(alerts.length === 1, 'exactly one alert for an unreviewed delivery', alerts.length);
  ok(alerts[0].body.kind === 'unreviewed', 'the alert says it went out unreviewed', JSON.stringify(alerts[0].body.kind));
  ok(alerts[0].body.job && alerts[0].body.job.id === job.id, 'the alert carries the job', JSON.stringify(alerts[0].body.job && alerts[0].body.job.id));
  ok(lines.some((l) => l.startsWith('alert unreviewed')), 'the alert is a log line as well', lines.join(' | '));
  ok(lines.some((l) => l.includes('sent')), 'the log says the alert reached the site', lines.join(' | '));
}

// 18) وقفة بعد ٣ دورات: تنبيه إداري مع الـfail.
{
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }] },
    page: pageStub,
    deliver: { ok: true, url: 'https://x.test/p/10', delivery: 'sent' },
    fail: { ok: true },
    alert: { ok: true },
  });
  const review = async () => ({ defects: [{ id: 'dead_control', page: 'index.html', detail: 'The button does nothing.' }], skipped: false });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {}, review });
  ok(!r.ok, 'a job that never passes review fails', JSON.stringify(r));
  const alerts = calls.filter((c) => c.op === 'alert');
  ok(alerts.length === 1 && alerts[0].body.kind === 'defects_exhausted', 'one alert, marked as defects exhausted', JSON.stringify(alerts.map((a) => a.body.kind)));
  ok(calls.filter((c) => c.op === 'fail').length === 1, 'fail is still reported once', '');
}

// 19) invented_contact: التعليم الثابت بيروح للمولّد قبل اسم العيب، مرة واحدة.
{
  let n = 0;
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }, { name: 'cart.html', brief: 'b' }] },
    page: pageStub,
    deliver: () => (++n === 1
      ? { ok: false, error: 'check_failed', check: [{ id: 'invented_contact', page: 'cart.html', detail: 'Remove the invented phone number.' }] }
      : { ok: true, url: 'https://x.test/p/11', delivery: 'sent' }),
  });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {}, review: cleanReview });
  ok(r.ok, 'an invented_contact round still delivers', JSON.stringify(r));
  const last = calls.filter((c) => c.op === 'page').pop().body;
  ok(last.name === 'cart.html', 'the flagged page is the one rebuilt', last.name);
  ok(Array.isArray(last.defects) && /ممنوع/.test(last.defects[0]), 'the standing instruction goes first', JSON.stringify(last.defects));
  ok(last.defects.length === 2 && last.defects[1] === 'Remove the invented phone number.', 'the site detail is kept after it', JSON.stringify(last.defects));
  ok(last.defects[0].length <= 200, 'the instruction fits the generator limit', last.defects[0].length);
}

// 20) صفحة التواصل بتتضاف مرة واحدة، ولو الخطة فيها هي مش بتتكرر.
{
  const lines = [];
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }, { name: 'contact.html', brief: 'c' }] },
    page: pageStub,
    deliver: { ok: true, url: 'https://x.test/p/12', delivery: 'sent' },
  });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: (s) => lines.push(s), review: cleanReview });
  ok(r.ok, 'a plan that already has contact.html delivers', JSON.stringify(r));
  ok(calls.filter((c) => c.body && c.body.name === 'contact.html').length === 1, 'contact.html is built exactly once', calls.filter((c) => c.op === 'page').map((c) => c.body.name).join(','));
  ok(!lines.some((l) => l.includes('added=')), 'nothing is added when the plan already has it', lines.join(' | '));
}
{
  const lines = [];
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }] },
    page: pageStub,
    deliver: { ok: true, url: 'https://x.test/p/13', delivery: 'sent' },
  });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: (s) => lines.push(s), review: cleanReview });
  ok(r.ok, 'a one-page plan still delivers', JSON.stringify(r));
  ok(lines.some((l) => l.includes('added=contact.html')), 'the log says the contact page was added', lines.join(' | '));
  const names = calls.find((c) => c.op === 'page' && c.body.name === 'index.html').body.names;
  ok(Array.isArray(names) && names.includes('contact.html'), 'index.html is built knowing contact.html exists', JSON.stringify(names));
}

// 21) قواعد البريف الثابتة: شكل السعر ولينك صفحة التواصل في كل صفحة، ما عدا صفحة التواصل نفسها.
{
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'متجر تيشيرتات' }] },
    page: pageStub,
    deliver: { ok: true, url: 'https://x.test/p/14', delivery: 'sent' },
  });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {}, review: cleanReview });
  ok(r.ok, 'a job with the standing brief rules delivers', JSON.stringify(r));
  const idx = calls.find((c) => c.op === 'page' && c.body.name === 'index.html').body;
  ok(idx.brief.includes('متجر تيشيرتات'), 'the plan brief is kept', idx.brief.slice(0, 40));
  ok(idx.brief.includes('150 ج.م'), 'the price format rule goes with every page', idx.brief.slice(-160));
  ok(idx.brief.startsWith('لينك صفحة التواصل'), 'the contact link rule is the first line, unmissable', idx.brief.slice(0, 60));
  ok(idx.brief.includes('contact.html'), 'the contact link rule names the page', idx.brief.slice(0, 120));
  ok(idx.brief.includes('السلة (0)'), 'the cart rule names the one-line shape', idx.brief.slice(0, 400));
  ok(idx.brief.includes('ellipsis'), 'the brand rule forbids truncation', idx.brief.slice(0, 400));
  ok(idx.brief.includes('نفس المنتجات'), 'the catalog rule is there', idx.brief.slice(0, 400));
  const contact = calls.find((c) => c.op === 'page' && c.body.name === 'contact.html').body;
  ok(contact.brief.includes('150 ج.م'), 'the contact page still gets the price rule', contact.brief.slice(-160));
  ok(!contact.brief.includes('لينك صفحة التواصل'), 'the contact page does not link to itself', contact.brief.slice(-160));
}

// 22) فحص ثابت قبل المتصفح: صفحة فيها لينك لصفحة مش في القايمة أو <img> من غير مسار حقيقي
// بترجع للمولّد تاني في نفس الدورة بعيوب مكتوبة، بدل ما العيب يظهر في فحص الموقع بعد آخر دورة.
{
  let seen = 0;
  const deadHtml = (b) => {
    seen++;
    const bad = seen === 1;
    return { ok: true, name: b.name, bytes: 400, html: bad
      ? '<html><a href="shipping.html">شحن</a><img src="images/x.png"><a href="#top">فوق</a><img src="https://cdn.test/a.jpg"></html>'
      : '<html><a href="#top">فوق</a><img src="https://cdn.test/a.jpg"></html>' };
  };
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'متجر' }] },
    page: deadHtml,
    deliver: { ok: true, url: 'https://x.test/p/15', delivery: 'sent' },
  });
  const lines = [];
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: (s) => lines.push(s), review: cleanReview });
  ok(r.ok, 'a page with a dead link still delivers after one repair', JSON.stringify(r));
  const pages = calls.filter((c) => c.op === 'page');
  ok(pages.length === 3, 'index, its one repair, then contact', String(pages.length));
  const retry = pages[1];
  ok(Array.isArray(retry.body.defects) && retry.body.defects.length === 2, 'the repair carries the two static defects', JSON.stringify(retry.body.defects || []));
  ok(/لينك لصفحة مش موجودة/.test(retry.body.defects[0]), 'the dead link is named as a defect', retry.body.defects[0]);
  ok(/صورة من غير مسار حقيقي/.test(retry.body.defects[1]), 'the image without a real src is named too', retry.body.defects[1]);
  ok(lines.some((l) => / static=2$/.test(l)), 'the log says how many static defects were found', lines.filter((l) => l.includes(' static=')).join(' | '));
}

if (bad) { console.log('build-worker: ' + bad + ' failed'); process.exit(1); }
console.log('build-worker: all good');
