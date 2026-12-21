// 2026-12-21: العامل الخارجي للبناء — الدورة كاملة على سيرفر وهمي، من غير شبكة ولا مفتاح حقيقي.
// المهم هنا: الترتيب (next -> plan -> page × n -> deliver)، وإن أي فشل بينده fail مرة واحدة،
// وإن اللي بيتطبع مفيهوش نص العميل.
//
// 2026-12-21 (بعد أول تشغيل حقيقي): التسليم بيرد missing_pages لما تكون صفحة لسه مبنية،
// فالعامل لازم يبنيها ويبعت تاني. والعكس: publish_failed مش transient، بيوقف على طول.
import { runOnce } from '../build-worker.mjs';

let bad = 0;
const ok = (c, m, got) => { if (!c) { console.log('FAIL', m, JSON.stringify(String(got || '').slice(0, 160))); bad++; } };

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
const pageStub = (b) => ({ ok: true, name: b.name, bytes: 900, html: '<html>' + 'x'.repeat(900) + '</html>' });

// 1) الحالة السعيدة: ٣ صفحات، تسليم واحد.
{
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }, { name: 'products.html', brief: 'b' }, { name: 'contact.html', brief: 'c' }] },
    page: pageStub,
    deliver: { ok: true, url: 'https://kafeelo.ranfo.store/p/abc', delivery: 'web_turn', pages: 3 },
  });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: (s) => quiet.push(s) });
  ok(r.ok && r.ran, 'happy path delivers', JSON.stringify(r));
  ok(r.url === 'https://kafeelo.ranfo.store/p/abc', 'the url comes back', r.url);
  ok(calls.map((c) => c.op).join(',') === 'next,plan,page,page,page,deliver', 'the order is next/plan/pages/deliver', calls.map((c) => c.op).join(','));
  ok(calls[2].body.pages === undefined, 'page call carries name+brief, not a page list body', '');
  ok(calls[0].body.job === undefined, 'next is called with no job', '');
  const sent = calls[calls.length - 1].body.pages;
  ok(sent.map((p) => p.name).join(',') === 'index.html,products.html,contact.html', 'deliver carries exactly the planned pages, in order', sent.map((p) => p.name).join(','));
  ok(sent.every((p) => typeof p.html === 'string' && p.html.length > 0), 'every delivered page carries its html', '');
}

// 2) طابور فاضي: مفيش أي نداء تاني.
{
  const { f, calls } = stub({ next: { ok: true, job: null } });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {} });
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
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {} });
  ok(!r.ok && r.ran, 'a failed page fails the job', JSON.stringify(r));
  ok(r.transient === true, 'page_too_small is transient', r.transient);
  ok(calls.filter((c) => c.op === 'fail').length === 1, 'fail is reported exactly once', calls.map((c) => c.op).join(','));
  ok(calls.filter((c) => c.op === 'deliver').length === 0, 'a failed job never delivers', '');
}

// 4) مفيش مفتاح: ولا نداء واحد.
{
  const { f, calls } = stub({});
  const r = await runOnce({ site: 'http://stub', key: '', fetchImpl: f, log: () => {} });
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
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {} });
  ok(r.ok && r.url === 'https://x.test/p/1', 'missing_pages is built and delivered again', JSON.stringify(r));
  ok(calls.map((c) => c.op).join(',') === 'next,plan,page,deliver,page,deliver', 'the second round builds then delivers', calls.map((c) => c.op).join(','));
  const sent = calls[calls.length - 1].body.pages.map((p) => p.name).join(',');
  ok(sent === 'index.html,products.html', 'the second deliver carries the planned page then the missing one', sent);
}

// 7) missing_pages اللي مابيتحلّش: جولات محدودة، fail مرة واحدة، transient.
{
  const { f, calls } = stub({
    next: { ok: true, job },
    plan: { ok: true, pages: [{ name: 'index.html', brief: 'a' }] },
    page: pageStub,
    deliver: { ok: false, error: 'missing_pages:products.html' },
    fail: { ok: true },
  });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {} });
  ok(!r.ok && r.transient === true, 'an unresolved missing_pages is transient', JSON.stringify(r));
  ok(calls.filter((c) => c.op === 'deliver').length === 2, 'it builds the missing page once, re-delivers once, then stops', calls.filter((c) => c.op === 'deliver').length);
  ok(calls.filter((c) => c.op === 'page').length === 2, 'the missing page is built exactly once, not in a loop', calls.filter((c) => c.op === 'page').length);
  ok(calls.filter((c) => c.op === 'fail').length === 1, 'fail once when the missing page does not clear', '');
}

// 8) خطة فاضية: تفشل قبل أي بناء، ومفيش تسليم.
{
  const { f, calls } = stub({ next: { ok: true, job }, plan: { ok: true, pages: [] }, fail: { ok: true } });
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {} });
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
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: (s) => lines.push(s) });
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
  const r = await runOnce({ site: 'http://stub', key: 'k', fetchImpl: f, log: () => {} });
  ok(!r.ok && r.transient === false, 'publish_failed is not transient', JSON.stringify(r));
  ok(calls.filter((c) => c.op === 'deliver').length === 1, 'a publish_failed is not retried here', calls.filter((c) => c.op === 'deliver').length);
}

if (bad) { console.log('build-worker: ' + bad + ' failed'); process.exit(1); }
console.log('build-worker: all good');
