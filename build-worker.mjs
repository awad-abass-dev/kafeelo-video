// 2026-12-21: عامل البناء الخارجي. وظيفة واحدة في كل تشغيل.
//
// ليه خارج Vercel: متجر بخمس صفحات = ٥ نداءات موديل + نشر. الفانكشن سقفها ٦٠ ثانية، فالوظيفة
// كانت بتفشل في نص الطريق. هنا كل نداء قصير لوحده، والمجدول (workflow) هو اللي بيوصّلهم.
//
// الدورة على السيرفر (كلها بمفتاح العامل في هيدر x-build-hook):
//   next    -> يحجز وظيفة من الطابور
//   plan    -> خطة الصفحات
//   page    -> صفحة واحدة (نداء لكل صفحة)
//   deliver -> ينشر الموقع كله ويسلّم مرة واحدة للعميل
//   fail    -> رجوع للطابور أو استرجاع، لو أي خطوة وقعت
//
// قاعدة خصوصية: المستودع ده عام، فممنوع أي نص عميل في اللوجز أو في ملف جوّه المستودع.
// اللي بنطبعه في الآخر: معرّف الوظيفة واللينك والحالة بس.

// المفتاح: SITE_HOOK_KEY — نفس المفتاح اللي مسارات الفيديو بتتحقق بيه (ya_video_keycheck)،
// فمش محتاجين سر جديد ولا مفتاح جديد على السيرفر. مش VIDEO_WORKER_KEY: ده مفتاح مسار التسليم
// في الفيديو، والسيرفر رفضه في أول تشغيل (2026-12-21، run 50898502405 → next:unauthorized).
const DEFAULTS = {
  site: process.env.SITE_URL || 'https://kafeelo.ranfo.store',
  key: process.env.BUILD_HOOK_KEY || process.env.SITE_HOOK_KEY || '',
};

const post = async (fetchImpl, site, key, op, body) => {
  const r = await fetchImpl(site.replace(/\/+$/, '') + '/api/build/' + op, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-build-hook': key },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(55000),
  });
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch (e) { data = { ok: false, error: 'bad_json:' + String(text).slice(0, 80) }; }
  if (!r.ok && data && data.ok !== false) data = { ok: false, error: 'http_' + r.status };
  return data || { ok: false, error: 'empty' };
};

// وظيفة واحدة. بترجع { ran, ok, id, url, delivery, error } — من غير أي نص عميل.
export async function runOnce({ site, key, fetchImpl, log } = {}) {
  const S = (site || DEFAULTS.site).replace(/\/+$/, '');
  const K = key || DEFAULTS.key;
  const f = fetchImpl || fetch;
  const say = log || ((...a) => console.log(...a));
  if (!K) return { ran: false, ok: false, error: 'no_hook_key' };

  const next = await post(f, S, K, 'next', {});
  if (!next.ok) return { ran: false, ok: false, error: 'next:' + String(next.error || 'failed') };
  const job = next.job;
  if (!job || !job.id) return { ran: false, ok: true, error: '' };

  const id = String(job.id);
  const transientOf = (e) => /transient|429|503|timeout|too_small|empty/i.test(String(e || ''));
  try {
    const plan = await post(f, S, K, 'plan', { job });
    if (!plan.ok || !Array.isArray(plan.pages) || !plan.pages.length) throw new Error('plan:' + String(plan.error || 'empty'));
    const names = plan.pages.map((p) => String(p.name)).slice(0, 8);
    say('plan ' + id + ' pages=' + names.length);
    const pages = [];
    for (const p of plan.pages.slice(0, 8)) {
      const one = await post(f, S, K, 'page', { job, name: p.name, brief: p.brief, names });
      if (!one.ok || !one.html) throw new Error('page:' + String(p.name) + ':' + String(one.error || 'empty'));
      pages.push({ name: String(one.name || p.name), html: String(one.html) });
      say('page ' + id + ' ' + String(one.name || p.name) + ' bytes=' + String(one.html).length);
    }
    const d = await post(f, S, K, 'deliver', { job, pages });
    if (!d.ok || !d.url) throw new Error('deliver:' + String(d.error || 'no_url'));
    say('delivered ' + id + ' ' + String(d.url) + ' ' + String(d.delivery || ''));
    return { ran: true, ok: true, id, url: String(d.url), delivery: String(d.delivery || '') };
  } catch (e) {
    const reason = String((e && e.message) || e).slice(0, 150);
    const transient = transientOf(reason);
    say('failed ' + id + ' ' + reason + ' transient=' + transient);
    const fr = await post(f, S, K, 'fail', { job, reason, transient }).catch(() => ({ ok: false }));
    return { ran: true, ok: false, id, error: reason, transient, reported: !!(fr && fr.ok) };
  }
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const r = await runOnce();
  // لا نص عميل هنا: id + لينك + حالة.
  console.log(JSON.stringify(r));
  process.exit(r.ok ? 0 : 1);
}
