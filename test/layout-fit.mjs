// Text must fit the frame whatever the planner writes.
//
// On 2026-12-07 a real video was delivered with "النيل مصدر الطاقة والاقتصاد" as a stat scene and the
// line was cut off at both edges, because index.jsx drew every stat at a flat 300px. These checks hold
// the layout to the frame for every length the schema allows, so the next long string cannot reach a
// customer, and they fail if anyone puts a constant size back into the composition.
import {fitFontSize, fitItems, sceneLayout, fits, lineCount, FRAME} from '../fit.mjs';
import {layoutWarnings, validatePlan, TEXT_MAX_CHARS, MIN_LEGIBLE_PX} from '../schema.mjs';
import fs from 'node:fs';

let pass = 0; const fails = [];
const check = (name, fn) => { try { fn(); pass++; } catch (e) { fails.push(`${name}: ${e.message}`); } };
const ok = (cond, msg) => { if (!cond) throw new Error(msg); };

check('any number of bullets is scaled until the block fits the frame', () => {
  for (const n of [2, 4, 5, 6, 7]) {
    const items = Array.from({length: n}, (_, i) => 'بند رقم ' + (i + 1) + ' طويل شوية عن العادي');
    const L = sceneLayout({type: 'bullets', text: 'إحنا بنقدملك تشكيلة واسعة', items}, {headMax: 180});
    ok(L.height <= 960, `${n} bullets: block ${Math.round(L.height)}px`);
    ok(L.item >= 26, `${n} bullets: item ${L.item}px below the floor`);
  }
  // The case that shipped clipped: five bullets plus a heading, ~1280px of text in a 1080px frame.
  const six = sceneLayout({type: 'bullets', text: 'إحنا بنقدملك تشكيلة واسعة',
    items: ['صالونات فخمة', 'غرف نوم عصرية', 'مكتبة منزلية', 'كراسي مطبخ مريحة', 'تصميم حسب الطلب', 'ستائر']}, {headMax: 180});
  ok(six.height <= 960, `six bullets: block ${Math.round(six.height)}px`);
});


// The line that was clipped in the delivered video.
const CLIPPED = 'النيل مصدر الطاقة والاقتصاد';

check('the clipped stat line now fits, and still reads as a stat', () => {
  const {head, height} = sceneLayout({type: 'stat', text: CLIPPED}, {headMax: 300});
  ok(fits(CLIPPED, head), `${head}px still overflows`);
  ok(head >= 120, `${head}px is too small to look like a stat`);
  ok(height <= FRAME.height, `block is ${Math.round(height)}px tall`);
  ok(head < 300, 'a 27 character stat should not be drawn at the old flat 300px');
});

check('a short stat keeps the full size', () => {
  const {head} = sceneLayout({type: 'stat', text: '٦٠٪'}, {headMax: 300});
  ok(head === 300, `short stat got ${head}px`);
});

check('every text length the schema allows fits the frame', () => {
  const long = 'ال Nile '.repeat(30);
  for (let n = 1; n <= 70; n++) {
    for (const type of ['title', 'stat', 'quote', 'outro']) {
      const text = long.slice(0, n);
      const {head, height} = sceneLayout({type, text, sub: 'كافيلو'}, {headMax: type === 'stat' ? 300 : type === 'title' ? 210 : 180});
      ok(fits(text, head), `${type} ${n} chars at ${head}px overflows the width`);
      ok(height <= FRAME.height, `${type} ${n} chars: block ${Math.round(height)}px tall`);
      ok(head >= 56, `${type} ${n} chars: ${head}px is under the 56px floor`);
    }
  }
});

check('a full bullet list with long items stays on screen', () => {
  const items = Array.from({length: 5}, () => 'نص طويل جدا في بند من بنود القائمة للاختبار');
  for (const sub of [undefined, 'كافيلو']) {
    const {head, item, height} = sceneLayout({type: 'bullets', text: 'ثلاث حقائق عن القهوة', sub, items});
    ok(item >= 40, `item text at ${item}px`);
    ok(height <= FRAME.height, `bullets block ${Math.round(height)}px tall (sub=${sub ? 'yes' : 'no'})`);
    for (const it of items) ok(fits('• ' + it, item, {safeWidth: 1520, safeHeight: item * 2.3}), `item overflows at ${item}px`);
  }
});

check('fitFontSize never returns a size that overflows', () => {
  const long = 'ا'.repeat(200);
  for (let n = 1; n <= 120; n++) {
    const t = long.slice(0, n);
    const s = fitFontSize(t, {max: 300, min: 40});
    ok(fits(t, s) || s === 40, `${n} chars at ${s}px`);
  }
});

check('the planner is warned when a stat is too long, and the plan still renders', () => {
  const plan = (text) => ({title: 'النيل', scenes: [
    {type: 'title', text: 'النيل', voice: 'النيل نهر طويل. '.repeat(4)},
    {type: 'stat', text, voice: 'النيل مصدر الطاقة والاقتصاد في مصر. '.repeat(4)},
    {type: 'outro', text: 'كافيلو', voice: 'اعمل فيديو تاني مع كافيلو. '.repeat(4)},
  ]});
  const bad = layoutWarnings(plan(CLIPPED));
  ok(bad.some((w) => /stat text is 27 chars, over 22/.test(w)), `no stat warning: ${JSON.stringify(bad)}`);
  ok(validatePlan(plan(CLIPPED), 1).length === 0, 'a long stat must not fail the plan');
  ok(layoutWarnings(plan('٦٠٪')).length === 0, 'a short stat should not warn');
  ok(TEXT_MAX_CHARS.stat === 22 && MIN_LEGIBLE_PX === 64, 'guard constants moved without updating this test');
});

check('no constant font size is left in the compositions', () => {
  for (const f of ['index.jsx', 'brand.jsx']) {
    const src = fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
    ok(!/fontSize:\s*\d/.test(src), `${f} still sets a fixed fontSize`);
    ok(/fit\.mjs/.test(src), `${f} does not use the fitter`);
  }
});

check('the frame box leaves a margin', () => {
  ok(FRAME.safeWidth < FRAME.width && FRAME.safeHeight < FRAME.height, 'safe box must be inside the frame');
  ok(FRAME.width === 1920 && FRAME.height === 1080, 'the composition is 1920x1080');
});

console.log(fails.length ? 'FAIL' : `layout-fit: ${pass} checks passed`);
for (const f of fails) console.log('  ' + f);
process.exit(fails.length ? 1 : 0);
