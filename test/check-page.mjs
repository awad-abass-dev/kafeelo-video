// 2026-12-22: مراجعة الصفحة بالمتصفح — صفحة مكسورة عن قصد، وصفحة سليمة.
// المهم: العيوب الحقيقية بتتلقّط (صورة مش بتحمّل، زرار ميت، سكرول أفقي، نص داخلي)،
// والصفحة السليمة مابتطلعش عيوب. ولو المتصفح مش متسطّب (npm ci بدون browsers)
// الفحص بيتخطّى بنجاح بدل ما يفشل الـCI.
import { reviewPages } from '../check-page.mjs';

let bad = 0;
const ok = (c, m, got) => { if (!c) { console.log('FAIL', m, JSON.stringify(String(got || '').slice(0, 200))); bad++; } };

const broken = `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>دكاني</title></head>
<body>
<h1>دكاني</h1>
<img src="/no-such-image-here.png" alt="">
<button>اشتري الآن</button>
<div style="width:900px;height:24px;background:#ddd">عريض</div>
<p>تحرير</p>
</body></html>`;

const clean = `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>دكاني</title></head>
<body>
<h1>دكاني</h1>
<nav><a href="products.html">المنتجات</a> <a href="#top">فوق</a></nav>
<div id="top"></div>
<form action="checkout.html"><button type="submit">اشتري الآن</button></form>
<a href="login.html">سجل الآن</a>
<button data-cart-add data-cart-id="1" data-cart-name="تيشيرت" data-cart-price="250">إضافة للسلة</button>
</body></html>`;

const run = async () => {
  const brokenOut = await reviewPages([{ name: 'index.html', html: broken }]);
  if (brokenOut.skipped) {
    console.log('check-page: skipped (' + brokenOut.error + ')');
    return;
  }
  const ids = brokenOut.defects.map((d) => d.id);
  ok(ids.includes('img_broken'), 'a broken image is a defect', ids.join(','));
  ok(ids.includes('dead_control'), 'a button that goes nowhere is a defect', ids.join(','));
  ok(ids.includes('overflow_phone'), 'a page that scrolls sideways on a phone is a defect', ids.join(','));
  ok(ids.includes('internal_text'), 'internal text on the page is a defect', ids.join(','));
  ok(brokenOut.defects.every((d) => d.page === 'index.html'), 'every defect names its page', JSON.stringify(brokenOut.defects.map((d) => d.page)));
  ok(brokenOut.defects.every((d) => d.detail && d.detail.length <= 200), 'every defect is a short sentence', Math.max(...brokenOut.defects.map((d) => d.detail.length)));
  ok(brokenOut.defects.length <= 6, 'at most six defects per page', brokenOut.defects.length);

  const cleanOut = await reviewPages([{ name: 'index.html', html: clean }]);
  ok(!cleanOut.skipped, 'the second pass still runs', JSON.stringify(cleanOut));
  ok(cleanOut.defects.length === 0, 'a sound page has no defects', JSON.stringify(cleanOut.defects));

  // «سجل الآن» جملة مشروعة على صفحة تسجيل، مش نص داخلي.
  ok(!cleanOut.defects.some((d) => d.id === 'internal_text'), 'a login call to action is not internal text', JSON.stringify(cleanOut.defects));

  // 2026-12-25: زرار السلة بيتربط بسكريبت الموقع وقت النشر، فمش عيب. زرار فاضي عادي يفضل عيب.
  ok(!cleanOut.defects.some((d) => d.id === 'dead_control'), 'an add-to-cart button is live, not a dead control', JSON.stringify(cleanOut.defects));
  const bare = await reviewPages([{ name: 'index.html', html: clean.replace(' data-cart-add', '') }]);
  ok(bare.defects.some((d) => d.id === 'dead_control'), 'the same button without data-cart-add is still a defect', JSON.stringify(bare.defects.map((d) => d.id)));
};

try {
  await run();
} catch (e) {
  console.log('FAIL the check threw', String((e && e.message) || e).slice(0, 200));
  bad++;
}

if (bad) { console.log('check-page: ' + bad + ' failed'); process.exit(1); }
console.log('check-page: all good');
