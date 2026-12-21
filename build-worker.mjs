// 2026-12-21: عامل البناء الخارجي. وظيفة واحدة في كل تشغيل.
//
// ليه خارج Vercel: متجر بخمس صفحات = ٥ نداءات موديل + نشر. الفانكشن سقفها ٦٠ ثانية، فالوظيفة
// كانت بتفشل في نص الطريق. هنا كل نداء قصير لوحده، والمجدول (workflow) هو اللي بيوصّلهم.
//
// الدورة على السيرفر (كلها بمفتاح العامل في هيدر x-build-hook):
//   next    -> يحجز وظيفة من الطابور
//   plan    -> خطة الصفحات: {ok, pages:[{name, brief}]} — كل صفحة الطلب بيسمّيها + index.html
//   page    -> صفحة واحدة: {ok, name, html}
//   deliver -> {job, pages:[{name, html}]} -> {ok, url, delivery}
//   fail    -> رجوع للطابور أو استرجاع، لو أي خطوة وقعت
//
// التسليم بيرد كمان {ok:false, error:"missing_pages:a.html,b.html"}: يعني الصفحات دي لسه
// مش مبنية، فبناها وبعت تاني (بحد أقصى جولتين). publish_failed مش كده: دي وقفة حقيقية.
//
// قاعدة خصوصية: المستودع ده عام، فممنوع أي نص عميل في اللوجز أو في ملف جوّه المستودع.
// اللي بنطبعه في الآخر: معرّف الوظيفة واللينك والحالة وأسماء صفحات لاتينية بس.
// أي اسم صفحة فيه حروف غير لاتينية بيتحوّل لعدّاد، لأن الاسم ممكن يكون جاي من كلام العميل.

// المفتاح: SITE_HOOK_KEY — نفس المفتاح اللي مسارات الفيديو بتتحقق بيه (ya_video_keycheck)،
// فمش محتاجين سر جديد ولا مفتاح جديد على السيرفر. مش VIDEO_WORKER_KEY: ده مفتاح مسار التسليم
// في الفيديو، والسيرفر رفضه في أول تشغيل (2026-12-21، run 50898502405 → next:unauthorized).
const DEFAULTS = {
  site: process.env.SITE_URL || 'https://kafeelo.ranfo.store',
  key: process.env.BUILD_HOOK_KEY || process.env.SITE_HOOK_KEY || '',
};

// سقف واقي بس: تشغيل واحد مايعلّقش على متجر بثلاثين صفحة. الخطة العادية ٣-٦ صفحات.
const MAX_PAGES = 12;
const MAX_REDELIVER = 2;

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

// أسماء الصفحات في اللوج: اللاتيني بس، والباقي عدّاد. الاسم ممكن يكون من كلام العميل.
const safeNames = (list) => {
  const ascii = list.filter((n) => /^[A-Za-z0-9._-]{1,60}$/.test(String(n)));
  const hidden = list.length - ascii.length;
  return ascii.join(',') + (hidden ? (ascii.length ? ',' : '') + '+' + hidden : '');
};

const missingFrom = (err) => {
  const m = /^missing_pages:(.*)$/i.exec(String(err || '').trim());
  if (!m) return [];
  return m[1].split(',').map((s) => s.trim()).filter(Boolean);
};

const buildOne = async (f, S, K, job, page, names, say, id) => {
  const name = String((page && page.name) || '').trim();
  if (!name) throw new Error('plan:page_without_name');
  const one = await post(f, S, K, 'page', { job, name, brief: String((page && page.brief) || ''), names });
  if (!one.ok || !one.html) throw new Error('page:' + name + ':' + String(one.error || 'empty'));
  say('page ' + id + ' ' + safeNames([name]) + ' bytes=' + String(one.html).length);
  return { name: String(one.name || name), html: String(one.html) };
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
  const transientOf = (e) => /transient|missing_pages|429|503|timeout|too_small|empty/i.test(String(e || ''));
  try {
    const plan = await post(f, S, K, 'plan', { job });
    if (!plan.ok) throw new Error('plan:' + String(plan.error || 'failed'));
    const planned = (Array.isArray(plan.pages) ? plan.pages : []).filter(Boolean);
    const plannedNames = planned.map((p) => String((p && p.name) || '')).filter(Boolean);
    say('plan ' + id + ' pages=' + planned.length + (plannedNames.length ? ' names=' + safeNames(plannedNames) : ''));
    if (!planned.length) throw new Error('plan:no_pages');
    if (planned.length > MAX_PAGES) say('plan ' + id + ' capped at ' + MAX_PAGES + ' pages');

    const pages = [];
    for (const p of planned.slice(0, MAX_PAGES)) {
      pages.push(await buildOne(f, S, K, job, p, plannedNames, say, id));
    }

    let rounds = 0;
    for (;;) {
      const d = await post(f, S, K, 'deliver', { job, pages });
      if (d.ok && d.url) {
        say('delivered ' + id + ' ' + String(d.url) + ' ' + String(d.delivery || ''));
        return { ran: true, ok: true, id, url: String(d.url), delivery: String(d.delivery || '') };
      }
      const missing = missingFrom(d.error);
      const fresh = missing.filter((n) => !pages.some((p) => p.name === n));
      if (fresh.length && rounds < MAX_REDELIVER) {
        rounds++;
        say('deliver ' + id + ' missing=' + safeNames(missing) + ' round=' + rounds);
        for (const n of fresh) {
          const fromPlan = planned.find((p) => String((p && p.name) || '') === n) || { name: n, brief: '' };
          pages.push(await buildOne(f, S, K, job, fromPlan, plannedNames.concat(missing), say, id));
        }
        continue;
      }
      throw new Error('deliver:' + String(d.error || 'no_url'));
    }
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
