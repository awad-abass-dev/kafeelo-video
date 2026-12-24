// 2026-12-22: مراجعة الصفحة قبل التسليم — كفيلو بيشوف اللي بناه بنفسه قبل ما يبعته.
//
// كلام عوض: «يراجع مع نفسه ويكمل، ولو لقى غلط يظبطه — عشان كده احنا عاملين له المتصفح».
// العامل بيفتح كل صفحة في كروميوم (Playwright) على مقاس تليفون 390×844 وبيشوف:
//   - كل صورة بتحمّل فعلاً (naturalWidth > 0) ومش placeholder
//   - كل لينك/زرار/فورم ليه هدف حقيقي (مش # ومش فاضي)
//   - الصفحة مابتعملش سكرول أفقي على 390px
//   - مفيش نص داخلي (كافيلو / تحرير / سجل) ولا أقواس زيادة على الصفحة
// بيرجّع عيوب [{id, page, detail}]، وdetail جملة قصيرة (٢٠٠ حرف) بتتبعت للمولّد يصلّحها حرفياً.
//
// المستودع عام: أي حاجة بتتطبع هنا لازم تكون عدّاد أو نوع عيب بس. مفيش نص من الصفحة،
// ومفيش اسم صورة أو زرار. الصور (screenshot) بتتاخد في مجلد مؤقت وبتتمسح قبل الخروج،
// ومابتترفعش كـartifact: الصفحة عليها كلام العميل.

import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const MAX_DEFECTS = 6;
export const MAX_DETAIL = 200;

export const DEFECT = {
  image: 'img_broken',
  placeholder: 'img_placeholder',
  control: 'dead_control',
  overflow: 'overflow_phone',
  internal: 'internal_text',
  script: 'script_error',
  unreadable: 'page_unreadable',
};

// نص داخلي ممنوع يظهر للعميل. «سجل» ليها استعمال مشروع (سجل الآن / سجل الدخول)،
// فالجُمل المشروعة بتتشال من النص قبل الفحص، عشان مانرفضش صفحة سليمة.
const INTERNAL_TOKENS = ['كافيلو', 'تحرير', 'سجل', 'TODO', 'lorem ipsum'];
const ALLOWED_PHRASES = [
  'سجل الآن', 'سجل الان', 'سجل الدخول', 'سجّل الآن', 'سجّل الدخول',
  'تسجيل الدخول', 'سجل الطلبات', 'سجل عملياتك', 'سجل حسابك', 'السجل',
];

const clean = (s, n = MAX_DETAIL) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);

// المتصفح بيتحمّل من node_modules العادي، أو من NODE_PATH لو العامل بيشتغل في مجلد
// فيه playwright لوحده (workflow البناء بيعمل كده عشان ماينزّلش ديبندنسيز الفيديو كل تشغيل).
const loadChromium = async () => {
  try {
    const req = createRequire(import.meta.url);
    const cjs = req('playwright');
    if (cjs && cjs.chromium) return cjs.chromium;
  } catch (e) { /* بنجرّب ESM بعدها */ }
  try {
    const mod = await import('playwright');
    return (mod && mod.chromium) || (mod && mod.default && mod.default.chromium) || null;
  } catch (e) {
    return null;
  }
};

// الصفحة بتيجي HTML خام من السيرفر. بنفتحها من ملف محلي، وبنحط <base> على المتجر
// عشان الصور واللينكات النسبية تتحمّل زي ما هي على الموقع.
const withBase = (html, baseUrl) => {
  const src = String(html || '');
  if (!baseUrl || /<base\s/i.test(src)) return src;
  const href = String(baseUrl).replace(/\/+$/, '') + '/';
  const tag = '<base href="' + href + '">';
  if (/<head[^>]*>/i.test(src)) return src.replace(/<head[^>]*>/i, (m) => m + tag);
  return tag + src;
};

const isPlaceholder = (im) => {
  const src = String(im.src || '');
  if (!src) return true;
  if (/placeholder|placehold|dummy|lorem|picsum/i.test(src)) return true;
  if (/^data:image\//i.test(src) && src.length < 140) return true;
  return false;
};

const toDefects = (name, found, scriptErrors) => {
  const out = [];
  const add = (id, detail) => { if (out.length < MAX_DEFECTS) out.push({ id, page: name, detail: clean(detail) }); };

  for (const im of found.images || []) {
    if (!im.w) add(DEFECT.image, 'Image ' + im.i + ' did not load' + (im.src ? ' (' + im.src + ')' : ' (no src)') + '. Put a working image there or remove the element.');
    else if (isPlaceholder(im)) add(DEFECT.placeholder, 'Image ' + im.i + ' is a placeholder, not a real picture. Replace it with a real image or remove it.');
  }
  for (const c of found.controls || []) {
    const what = c.tag === 'a' ? 'link' : c.tag === 'form' ? 'form' : 'button';
    const label = c.text ? ' "' + c.text + '"' : '';
    add(DEFECT.control, 'The ' + what + label + ' does nothing (' + (c.href || 'no target') + '). Point it at a real page or action, or remove it.');
  }
  if (found.overflow) {
    const o = found.overflow;
    add(DEFECT.overflow, 'The page scrolls sideways on a 390px phone (' + o.scrollWidth + 'px wide' + (o.worst ? ', widest is <' + o.worst.tag + '> at ' + o.worst.right + 'px' : '') + '). Keep every element inside the screen width.');
  }
  for (const t of found.internal || []) add(DEFECT.internal, 'The page shows internal text "' + t + '". Remove it from the page.');
  for (const b of found.brackets || []) add(DEFECT.internal, 'The page shows a bracketed placeholder "' + b + '". Replace it with real copy.');
  for (const e of (scriptErrors || []).slice(0, 2)) add(DEFECT.script, 'The page throws a script error: ' + e + '. Fix or remove the script.');
  return out;
};

const reviewOne = async (browser, opts) => {
  const { name, html, baseUrl, dir, width, height } = opts;
  const safe = String(name).replace(/[^A-Za-z0-9._-]/g, '_') || 'page';
  const file = join(dir, safe + '.html');
  writeFileSync(file, withBase(html, baseUrl), 'utf8');
  const ctx = await browser.newContext({ viewport: { width, height } });
  const page = await ctx.newPage();
  const scriptErrors = [];
  page.on('pageerror', (e) => scriptErrors.push(clean((e && e.message) || e, 120)));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = String(m.text() || '');
    // فشل تحميل مورد بيتقاس من naturalWidth؛ هنا الأخطاء اللي جوه السكربت نفسه.
    if (/Failed to load resource|net::ERR_/i.test(t)) return;
    scriptErrors.push(clean(t, 120));
  });
  try {
    await page.goto('file://' + file, { waitUntil: 'load', timeout: 25000 });
    await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete), { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(400);
    // صورة للمراجعة البشرية لو احتجناها، في مجلد مؤقت بيتمسح — مابتترفعش ولا بتتطبع.
    await page.screenshot({ path: join(dir, safe + '.png'), fullPage: true }).catch(() => {});
    const found = await page.evaluate(({ tokens, allowed }) => {
      const out = { images: [], controls: [], overflow: null, internal: [], brackets: [] };
      const imgs = Array.from(document.querySelectorAll('img'));
      out.images = imgs.map((img, i) => ({
        i: i + 1,
        src: String(img.currentSrc || img.getAttribute('src') || '').slice(0, 160),
        w: img.naturalWidth || 0,
        alt: String(img.getAttribute('alt') || '').slice(0, 80),
      }));
      const push = (tag, text, href) => out.controls.push({ tag, text: String(text || '').slice(0, 40), href: String(href || '').slice(0, 120) });
      document.querySelectorAll('a').forEach((a) => {
        const href = String(a.getAttribute('href') || '').trim();
        if (!href || href === '#' || /^javascript:/i.test(href)) push('a', a.textContent, href);
        else if (href.startsWith('#') && href.length > 1 && !document.getElementById(href.slice(1))) push('a', a.textContent, href);
      });
      document.querySelectorAll('form').forEach((f) => {
        const action = String(f.getAttribute('action') || '').trim();
        if (!f.hasAttribute('onsubmit') && (!action || action === '#')) push('form', '', action);
      });
      document.querySelectorAll('button').forEach((b) => {
        const type = String(b.getAttribute('type') || '').toLowerCase();
        const inForm = !!b.closest('form');
        // زرار السلة: الموقع بيركّب سكريبت السلة وقت النشر وبيربط data-cart-add، فمش ميت.
        // الدليل (2026-12-25): على صفحة منشورة، الضغط على «إضافة للسلة» غيّر العدّاد من 0 لـ1،
        // ونفس الصفحة بعد النشر بتطلع dead_control لو حسبناها ميتة.
        const cart = b.hasAttribute('data-cart-add');
        const live = b.hasAttribute('onclick') || !!b.closest('a') || (inForm && type !== 'button') || cart;
        if (!live) push('button', b.textContent, '');
      });
      const vw = window.innerWidth;
      if (document.documentElement.scrollWidth > vw + 1) {
        let worst = null;
        document.querySelectorAll('body *').forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.right > vw + 1 && (!worst || r.right > worst.right)) {
            worst = { right: Math.round(r.right), tag: el.tagName.toLowerCase() };
          }
        });
        out.overflow = { vw, scrollWidth: document.documentElement.scrollWidth, worst };
      }
      let text = (document.body && document.body.innerText) || '';
      allowed.forEach((p) => { text = text.split(p).join(' '); });
      tokens.forEach((t) => { if (text.includes(t)) out.internal.push(t); });
      out.brackets = (text.match(/\[[^\]]{1,40}\]|\{\{[^}]{1,40}\}\}/g) || []).slice(0, 2);
      return out;
    }, { tokens: INTERNAL_TOKENS, allowed: ALLOWED_PHRASES });
    return toDefects(name, found, scriptErrors);
  } finally {
    await ctx.close().catch(() => {});
  }
};

// كل صفحات الوظيفة في متصفح واحد. أي عطل في المتصفح نفسه (مش في الصفحة) بيرجع
// {skipped:true} عشان الوظيفة ماتضيعش: العامل بيسلّم وبيقوله في اللوج إن الفحص ما اشتغلش.
export async function reviewPages(pages, { baseUrl = '', width = 390, height = 844 } = {}) {
  const chromium = await loadChromium();
  if (!chromium) return { defects: [], skipped: true, error: 'playwright_missing' };
  const dir = mkdtempSync(join(tmpdir(), 'kafeelo-check-'));
  let browser = null;
  try {
    browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const defects = [];
    for (const p of pages || []) {
      try {
        defects.push(...(await reviewOne(browser, { name: p.name, html: p.html, baseUrl, dir, width, height })));
      } catch (e) {
        if (defects.length < MAX_DEFECTS) defects.push({ id: DEFECT.unreadable, page: String(p.name || ''), detail: 'The page could not be opened in a browser: ' + clean((e && e.message) || e, 120) });
      }
    }
    return { defects, skipped: false };
  } catch (e) {
    return { defects: [], skipped: true, error: clean((e && e.message) || e, 120) };
  } finally {
    if (browser) await browser.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}
