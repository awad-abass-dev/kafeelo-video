// 2026-12-21: عامل البناء الخارجي. وظيفة واحدة في كل تشغيل.
//
// ليه خارج Vercel: متجر بخمس صفحات = ٥ نداءات موديل + نشر. الفانكشن سقفها ٦٠ ثانية، فالوظيفة
// كانت بتفشل في نص الطريق. هنا كل نداء قصير لوحده، والمجدول (workflow) هو اللي بيوصّلهم.
//
// الدورة على السيرفر (كلها بمفتاح العامل في هيدر x-build-hook):
//   next    -> يحجز وظيفة من الطابور
//   plan    -> خطة الصفحات: {ok, pages:[{name, brief}]} — كل صفحة الطلب بيسمّيها + index.html
//   page    -> صفحة واحدة: {ok, name, bytes, html}
//   deliver -> {job, pages:[{name, html}]} -> {ok, url, delivery, pages}
//   fail    -> رجوع للطابور أو استرجاع، لو أي خطوة وقعت
//
// 2026-12-22: كفيلو بيراجع نفسه قبل التسليم. بعد البناء بيفتح كل صفحة في كروميوم (check-page.mjs)،
// ولو لقى عيب بيرجّع الصفحة بـdefects للمولّد يصلّحها، وبيعيد المراجعة. التسليم نفسه ممكن يرد
// check:[{id, page, detail}] لما فحص الموقع يمنع التسليم، فبنصلّح الصفحات دي ونسلّم تاني.
// السقف ٣ دورات كاملة: بعدها fail بـtransient:false — العميل بياخد لينك شغال أو جملة صادقة،
// ومابيتقالهوش «معلش في عيوب».
//
// التسليم بيرد كمان {ok:false, error:"missing_pages:a.html,b.html"}: صفحة بتشاور على صفحة مش موجودة،
// فبناها وبعت تاني.
//
// 2026-12-25: الموقع بقى بيرفض التسليم لو مفيش صفحة تواصل (missing_pages:contact.html)، وبيرفض
// بيانات تواصل مخترعة (check:[{id:"invented_contact"}]). فصفحة contact.html بتتبني من الأول مع الخطة
// بدل ما تكتشف متأخر وتاكل دورة، وعيب invented_contact بيتبعت للمولّد كتعليم ثابت مش كاسم عيب.
//
// قاعدة خصوصية: المستودع ده عام، فممنوع أي نص عميل في اللوجز أو في ملف جوّه المستودع.
// اللي بنطبعه: معرّف الوظيفة واللينك والحالة وعدّاد العيوب وأنواعها وأسماء صفحات لاتينية بس.
// أي اسم صفحة فيه حروف غير لاتينية بيتحوّل لعدّاد، لأن الاسم ممكن يكون جاي من كلام العميل.

import { appendFileSync } from 'node:fs';
import { reviewPages, MAX_DEFECTS, MAX_DETAIL } from './check-page.mjs';

// المفتاح: SITE_HOOK_KEY — نفس المفتاح اللي مسارات الفيديو بتتحقق بيه (ya_video_keycheck)،
// فمش محتاجين سر جديد ولا مفتاح جديد على السيرفر. مش VIDEO_WORKER_KEY: ده مفتاح مسار التسليم
// في الفيديو، والسيرفر رفضه في أول تشغيل (2026-12-21، run 50898502405 → next:unauthorized).
const DEFAULTS = {
  site: process.env.SITE_URL || 'https://kafeelo.ranfo.store',
  key: process.env.BUILD_HOOK_KEY || process.env.SITE_HOOK_KEY || '',
};

// سقف واقي بس: تشغيل واحد مايعلّقش على متجر بثلاثين صفحة. الخطة العادية ٣-٦ صفحات.
const MAX_PAGES = 12;
// 2026-12-25: ٣ دورات مكانوش كافيين: الفحص المحلي كان بياكل دورتين على عيب واحد، وعيوب الموقع
// (dead_link) كانت بتظهر في الدورة التالتة من غير دورة إصلاح متبقية. دورة رابعة أرخص من بيلد فاشل.
const MAX_CYCLES = 4;

// 2026-12-25: الموقع بيرفض التسليم لو مفيش صفحة تواصل (missing_pages:contact.html)، ولو استنينا
// لحد التسليم بتاكل دورة من الثلاثة. فبنتها من الأول مع باقي الصفحات.
const CONTACT_PAGE = 'contact.html';

// عيب invented_contact: المولّد بيحط رقم/إيميل/عنوان من دمّه، والموقع بيرفض. الجملة دي بتتبعت
// مع إعادة البناء عشان تبقى تعليم واضح للمولّد، مش مجرد اسم عيب.
const INVENTED_CONTACT_NOTE =
  'ممنوع أي رقم تليفون أو إيميل أو عنوان مخترع: استخدم بيانات التواصل اللي في البريف بس، ولو مفيش بيانات سيب الصفحة من غير بيانات تواصل.';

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

const clean = (s, n = MAX_DETAIL) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);

// أسماء الصفحات في اللوج: اللاتيني بس، والباقي عدّاد. الاسم ممكن يكون من كلام العميل.
const safeNames = (list) => {
  const ascii = list.filter((n) => /^[A-Za-z0-9._-]{1,60}$/.test(String(n)));
  const hidden = list.length - ascii.length;
  return ascii.join(',') + (hidden ? (ascii.length ? ',' : '') + '+' + hidden : '');
};

// أنواع العيوب بس اللي بتتطبع. أي معرّف جاي من السيرفر ومش بالشكل ده بيتحسب عدّاد.
const idsOf = (list) => {
  const ids = [];
  for (const d of list) {
    const v = String((d && d.id) || '');
    if (/^[A-Za-z0-9_-]{1,30}$/.test(v) && !ids.includes(v)) ids.push(v);
  }
  return ids.length ? ids.join(',') : '(' + list.length + ')';
};

const missingFrom = (err) => {
  const m = /^missing_pages:(.*)$/i.exec(String(err || '').trim());
  if (!m) return [];
  return m[1].split(',').map((s) => s.trim()).filter(Boolean);
};

// 2026-12-25: قواعد ثابتة بتتبعت مع بريف كل صفحة للمولّد. دي حاجات شافها العين في الصفحات المنشورة
// ومش من شغل الفحص، وكل واحدة ليها قياس على 390 بكسل: شكل السعر، الكتالوج، السلة، اسم المتجر، لينك التواصل.
const CONTACT_LINK_RULE = 'لينك صفحة التواصل لازم يبان في الناف بار في كل صفحة (تواصل معنا) ويوصل على contact.html.';
// 2026-12-25: التسليم كان بيرجع dead_link و image_without_source بعد ما الدورات تخلص، والمولّد
// ما كانش بيتقاله غير لما يبقى مفيش دورة تصلّح. القواعد دي بتتبعت من الأول مع كل صفحة.
const LINK_RULE = 'كل لينك داخلي (href) لازم يقابل صفحة موجودة فعلًا: يا صفحة من قايمة الصفحات اللي في البريف، يا contact.html. ممنوع تعمل صفحة مش في القايمة، وأي حاجة مش صفحة تبقى قسم في نفس الصفحة (#id).';
const IMAGE_RULE = 'ممنوع <img> من غير src حقيقي: يا مسار كامل لصورة من البريف، يا بلاش <img> واستخدم بلوك CSS بدالها. ممنوع src="" ولا مسار متخيل زي images/placeholder.png.';
const SELF_CHECK_RULE = 'قبل ما ترجّع الصفحة راجعها بنفسك: كل href داخلي ليه صفحة في القايمة، وكل <img> ليه src كامل، ومفيش لينك لصفحة مش موجودة.';
const BRIEF_RULES = [
  CONTACT_LINK_RULE,
  LINK_RULE,
  IMAGE_RULE,
  SELF_CHECK_RULE,
  'كل الأسعار بنفس الشكل: 150 ج.م — رقم وكلمة ج.م بس. ممنوع «جنيه مصري» وممنوع أقواس.',
  'كل الصفحات بنفس الكتالوج بالظبط: نفس المنتجات ونفس الأسعار، وماتضيفش منتج مش في الكتالوج.',
  'السلة آخر عنصر في الهيدر على الطرف، ومكتوبة في سطر واحد «السلة (0)»: الرقم بين قوسين، وممنوع ينكسر سطر أو يتغطّى على الكلمة.',
  'اسم المتجر يبان كامل: صغّر الخط أو خليه سطرين أو فوق الناف — ممنوع قص أو نقاط (ellipsis) في اسم المتجر.',
];

// القواعد بتتبعت في أول البريف قبل كلام الخطة: لو الموقع بيقص البريف، القواعد تفضل موجودة.
const briefFor = (name, brief) =>
  [...BRIEF_RULES.filter((r) => String(name) !== CONTACT_PAGE || r !== CONTACT_LINK_RULE), String(brief || '')]
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .join('\n');

// فحص ثابت للصفحة قبل ما تروح للمتصفح: لينك لصفحة مش في القايمة، أو <img> من غير مسار حقيقي.
// بيرجع جُمل تتبعت للمولّد كعيوب في نفس الدورة — مش بيرفض التسليم بنفسه.
const ABSOLUTE_OR_INLINE = /^(https?:)?\/\/|^data:/i;
const SKIP_HREF = /^(#|mailto:|tel:|javascript:)/i;
const staticDefects = (html, names) => {
  const allowed = new Set((names || []).map((n) => String(n).trim().toLowerCase()).filter(Boolean));
  const src = String(html || '');
  const out = [];
  const hrefs = src.match(/href\s*=\s*("[^"]*"|'[^']*')/gi) || [];
  for (const raw of hrefs) {
    const v = raw.slice(raw.indexOf('=') + 1).replace(/^["']|["']$/g, '').trim();
    if (!v || SKIP_HREF.test(v) || ABSOLUTE_OR_INLINE.test(v)) continue;
    const p = v.split('#')[0].split('?')[0].replace(/^\.?\//, '');
    if (!/\.html?$/i.test(p)) continue;
    if (allowed.has(p.toLowerCase()) || out.length >= MAX_DEFECTS) continue;
    out.push('لينك لصفحة مش موجودة: كل href داخلي لازم يقابل صفحة من قايمة الصفحات.');
  }
  const imgs = src.match(/<img\b[^>]*>/gi) || [];
  for (const tag of imgs) {
    if (out.length >= MAX_DEFECTS) break;
    const m = /\bsrc\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
    const v = m ? String(m[2] != null ? m[2] : m[3]).trim() : '';
    if (v && ABSOLUTE_OR_INLINE.test(v)) continue;
    out.push('صورة من غير مسار حقيقي: يا src كامل لصورة من البريف، يا بلاش <img> واستخدم بلوك CSS.');
  }
  return out;
};

// صفحة واحدة من المولّد. defects: جُمل قصيرة اتشافت في المتصفح، المولّد بيتقاله يصلّحها حرفياً.
const buildOne = async (f, S, K, job, page, names, say, id, defects) => {
  const name = String((page && page.name) || '').trim();
  if (!name) throw new Error('plan:page_without_name');
  const body = { job, name, brief: briefFor(name, page && page.brief), names };
  const list = (defects || []).map((d) => clean(d, MAX_DETAIL)).filter(Boolean).slice(0, MAX_DEFECTS);
  if (list.length) body.defects = list;
  const one = await post(f, S, K, 'page', body);
  if (!one.ok || !one.html) throw new Error('page:' + name + ':' + String(one.error || 'empty'));
  say('page ' + id + ' ' + safeNames([name]) + ' bytes=' + String(one.html).length + (list.length ? ' defects=' + list.length : ''));
  let html = String(one.html);
  // محاولة إصلاح واحدة بفحص ثابت: اللينك الميت والصورة من غير مسار بيتبلّغوا للمولّد بدري،
  // مش بعد ما الدورات تخلص. لو لسه فيهم، الفحص بالمتصفح هو اللي بيقرر.
  const stat = staticDefects(html, names);
  if (stat.length) {
    say('page ' + id + ' ' + safeNames([name]) + ' static=' + stat.length);
    const two = await post(f, S, K, 'page', { ...body, defects: stat.concat(list).slice(0, MAX_DEFECTS) });
    if (two.ok && two.html) html = String(two.html);
  }
  return { name: String(one.name || name), html };
};

// وظيفة واحدة. بترجع { ran, ok, id, url, delivery, error } — من غير أي نص عميل.
export async function runOnce({ site, key, fetchImpl, log, review } = {}) {  const S = (site || DEFAULTS.site).replace(/\/+$/, '');
  const K = key || DEFAULTS.key;
  const f = fetchImpl || fetch;
  const say = log || ((...a) => console.log(...a));
  const look = review || reviewPages;
  if (!K) return { ran: false, ok: false, error: 'no_hook_key' };

  const next = await post(f, S, K, 'next', {});
  if (!next.ok) return { ran: false, ok: false, error: 'next:' + String(next.error || 'failed') };
  const job = next.job;
  if (!job || !job.id) return { ran: false, ok: true, error: '' };

  const id = String(job.id);
  const transientOf = (e) => /transient|missing_pages|429|503|timeout|too_small|empty/i.test(String(e || ''));

  // تنبيه إداري: حاجة حصلت ومسؤول لازم يشوفها، مش العميل. بيطلع في مكانين:
  //   ١. سطر في اللوج + تحذير في واجهة Actions + سطر في ملخص التشغيل (GITHUB_STEP_SUMMARY)
  //   ٢. نداء alert على السيرفر لما المسار ده يبقى موجود، عشان يظهر في لوحة الإدارة والمراقبة
  // النداء ده عمره ما بيفشّل الوظيفة: التسليم بيبقى حصل خلاص.
  const raise = async (kind, detail) => {
    const line = 'alert ' + kind + ' ' + id + ' ' + clean(detail, 100);
    say(line);
    try {
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '- ' + line + '\n');
    } catch (e) { /* الملخص مش شرط */ }
    if (process.env.GITHUB_ACTIONS) console.log('::warning::' + line);
    const r = await post(f, S, K, 'alert', { job, kind, reason: clean(detail, 200) }).catch(() => ({ ok: false }));
    if (r && r.ok) say('alert ' + kind + ' ' + id + ' sent');
    return !!(r && r.ok);
  };
  let unreviewed = '';
  try {
    const plan = await post(f, S, K, 'plan', { job });
    if (!plan.ok) throw new Error('plan:' + String(plan.error || 'failed'));
    const planned = (Array.isArray(plan.pages) ? plan.pages : []).filter(Boolean);
    const plannedNames = planned.map((p) => String((p && p.name) || '')).filter(Boolean);
    say('plan ' + id + ' pages=' + planned.length + (plannedNames.length ? ' names=' + safeNames(plannedNames) : ''));
    if (!planned.length) throw new Error('plan:no_pages');
    if (planned.length > MAX_PAGES) say('plan ' + id + ' capped at ' + MAX_PAGES + ' pages');

    // صفحة التواصل جزء من القايمة اللي كل صفحة بتتبني وهي شايفاها، عشان اللينكات تطلع عليها.
    const allNames = plannedNames.includes(CONTACT_PAGE) ? plannedNames.slice() : plannedNames.concat(CONTACT_PAGE);

    const order = [];
    const briefs = new Map();
    const built = new Map();
    for (const p of planned.slice(0, MAX_PAGES)) {
      const name = String((p && p.name) || '').trim();
      if (!name) throw new Error('plan:page_without_name');
      order.push(name);
      briefs.set(name, String((p && p.brief) || ''));
      built.set(name, (await buildOne(f, S, K, job, { name, brief: briefs.get(name) }, allNames, say, id)).html);
    }
    if (!order.includes(CONTACT_PAGE) && order.length < MAX_PAGES) {
      order.push(CONTACT_PAGE);
      briefs.set(CONTACT_PAGE, '');
      say('plan ' + id + ' added=' + CONTACT_PAGE);
      built.set(CONTACT_PAGE, (await buildOne(f, S, K, job, { name: CONTACT_PAGE, brief: '' }, allNames, say, id)).html);
    }

    // إصلاح صفحة أو أكتر بالعيوب اللي اتشافت. بيرجع عدد الصفحات اللي اتبعتت للمولّد تاني.
    const repair = async (list) => {
      const byPage = new Map();
      const invented = new Set();
      for (const d of list) {
        if (!d || !d.page) continue;
        const name = String(d.page);
        if (!byPage.has(name)) byPage.set(name, []);
        if (String((d && d.id) || '') === 'invented_contact') invented.add(name);
        const arr = byPage.get(name);
        const text = clean(d.detail || d.id || '', MAX_DETAIL);
        if (text && arr.length < MAX_DEFECTS && !arr.includes(text)) arr.push(text);
      }
      for (const [name, first] of byPage) {
        // العيب invented_contact بيتقال للمولّد كتعليم واضح، مش كاسم عيب بس.
        const details = invented.has(name) ? [INVENTED_CONTACT_NOTE].concat(first.filter((t) => t !== INVENTED_CONTACT_NOTE)).slice(0, MAX_DEFECTS) : first;
        if (!order.includes(name)) {
          order.push(name);
          briefs.set(name, '');
        }
        const one = await buildOne(f, S, K, job, { name, brief: briefs.get(name) || '' }, order.slice(), say, id, details);
        built.set(name, one.html);
      }
      return byPage.size;
    };

    const pagesNow = () => order.map((n) => ({ name: n, html: built.get(n) })).filter((p) => p.html);

    for (let cycle = 1; cycle <= MAX_CYCLES; cycle++) {
      const pages = pagesNow();
      let rv = { defects: [] };
      try {
        rv = await look(pages, { baseUrl: S });
      } catch (e) {
        rv = { defects: [], skipped: true, error: clean((e && e.message) || e, 120) };
      }
      const local = Array.isArray(rv && rv.defects) ? rv.defects : [];
      if (rv && rv.skipped) {
        unreviewed = clean(rv.error || 'skipped', 80);
        say('check ' + id + ' cycle=' + cycle + ' skipped ' + unreviewed);
      } else if (local.length) say('check ' + id + ' cycle=' + cycle + ' defects=' + local.length + ' ids=' + idsOf(local));
      else say('check ' + id + ' cycle=' + cycle + ' clean pages=' + pages.length);

      if (local.length) {
        if (cycle >= MAX_CYCLES) throw new Error('check:defects_after_' + MAX_CYCLES + '_cycles(' + local.length + ')');
        await repair(local);
        continue;
      }

      const d = await post(f, S, K, 'deliver', { job, pages });

      if (d.ok && d.url) {
        say('delivered ' + id + ' ' + String(d.url) + ' ' + String(d.delivery || '') + ' pages=' + pages.length);
        // تسليم من غير مراجعة: العميل شاف لينك، واحنا لازم نشوف إن المراجعة ما اشتغلتش.
        if (unreviewed) await raise('unreviewed', 'delivered without a browser check: ' + unreviewed);
        return { ran: true, ok: true, id, url: String(d.url), delivery: String(d.delivery || '') };
      }

      const missing = missingFrom(d.error);
      if (missing.length) {
        const fresh = missing.filter((n) => !built.has(n));
        if (!fresh.length || cycle >= MAX_CYCLES) throw new Error('deliver:' + String(d.error || 'no_url'));
        say('deliver ' + id + ' missing=' + safeNames(missing));
        for (const n of fresh) {
          order.push(n);
          briefs.set(n, '');
          built.set(n, (await buildOne(f, S, K, job, { name: n, brief: '' }, order.slice(), say, id)).html);
        }
        continue;
      }

      const siteCheck = (Array.isArray(d.check) ? d.check : []).filter((x) => x && x.page);
      if (siteCheck.length) {
        say('check ' + id + ' site=' + siteCheck.length + ' ids=' + idsOf(siteCheck));
        if (cycle >= MAX_CYCLES) throw new Error('check:site_defects_after_' + MAX_CYCLES + '_cycles(' + siteCheck.length + ')');
        await repair(siteCheck);
        continue;
      }

      throw new Error('deliver:' + String(d.error || 'no_url'));
    }
    // السقف بيقفل الدورة، فالسطر ده مش بيوصل إلا لو المنطق اتغيّر.
    throw new Error('check:cycles_exhausted');
  } catch (e) {
    const reason = clean((e && e.message) || e, 150);
    const transient = transientOf(reason);
    say('failed ' + id + ' ' + reason + ' transient=' + transient);
    const fr = await post(f, S, K, 'fail', { job, reason, transient }).catch(() => ({ ok: false }));
    // وظيفة وقفت بعد الدورات: عميل مستني موقع، فلازم تظهر للمراقبة مش في اللوج بس.
    if (/^check:/.test(reason)) await raise('defects_exhausted', reason);
    return { ran: true, ok: false, id, error: reason, transient, reported: !!(fr && fr.ok) };
  }
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const r = await runOnce();
  // لا نص عميل هنا: id + لينك + حالة.
  console.log(JSON.stringify(r));
  process.exit(r.ok ? 0 : 1);
}
