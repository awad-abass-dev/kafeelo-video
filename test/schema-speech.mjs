// Spoken length, punctuation-aware, against real measurements.
// Six clips were rendered on edge-tts ar-EG-SalmaNeural on 2026-12-06 and the estimate below was
// fitted to them. The point of the fit: the same 809 characters came out as 79 s of long sentences
// and 137 s of short ones, so a flat characters-per-minute rule is out by half on ordinary prose.
import {validatePlan, estimateSpokenSeconds, estimatePlanSeconds, SPEECH} from '../schema.mjs';

let pass = 0; const fails = [];
const check = (name, fn) => { try { fn(); pass++; } catch (e) { fails.push(`${name}: ${e.message}`); } };
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); };
const near = (a, b, tol, what) => { if (Math.abs(a - b) > tol) throw new Error(`${what}: got ${a.toFixed(2)} want ${b} +-${tol}`); };

// Real clips: text, measured seconds. The two 809-character clips are the same length and differ
// only in punctuation, which is the whole reason this estimate exists.
const PROSE = 'المية سر الحياة وكل ما تشربها بانتظام جسمك بيستفيد بطرق كتير، وده اللي بنشرحه في الفيديو ده بالتفصيل. ';
const CHOPPY = 'القهوة مفيدة. شربها باعتدال كويس. متكترش منها. جرب بنفسك. خد رأي حد. راجع كل فترة. ';
const CLIPS = [
  [(PROSE.repeat(30)).slice(0, 809), 79.39, 'long sentences, 809 chars'],
  [(CHOPPY.repeat(100)).slice(0, 809), 136.54, 'short sentences, same 809 chars'],
  ['أهلاً بيك في كافيلو. النهارده هنتكلم عن القهوة وفوائدها، وهنشوف أهم حاجة تخليك تفهم الموضوع من أوله لآخره. '.repeat(2).slice(0, 213), 23.40, 'scene 1 of the stub plan'],
  [('تابعنا، وجرب كافيلو بنفسك. ابعتلنا رسالة واطلب فيديو عن أي حاجة. '.repeat(6)).slice(0, 194), 23.26, 'the outro, more full stops'],
];

const SENT = 'المية هي سر الحياة، وكل ما تشربها بانتظام جسمك بيستفيد بطرق كتير، والكلام ده بنشرحه بالتفصيل. ';
const fill = (n) => (SENT.repeat(Math.ceil(n / SENT.length) + 1)).slice(0, n);

function makePlan(total, scenes = 8, minutes = 2) {
  const each = Math.floor(total / scenes);
  const sizes = Array.from({length: scenes}, (_, i) => (i === scenes - 1 ? total - each * (scenes - 1) : each));
  return {title: 'فوائد شرب المية', voice: 'eg', gender: 'female', minutes,
    scenes: sizes.map((n, i) => ({
      type: i === 0 ? 'title' : i === scenes - 1 ? 'outro' : 'stat',
      text: 'فوائد المية', voice: fill(n)}))};
}

const speechErrs = (p, minutes) => validatePlan(p, minutes).filter((e) => e.startsWith('spoken length'));

check('the estimate matches every measured clip within two seconds', () => {
  for (const [text, measured, what] of CLIPS) near(estimateSpokenSeconds(text), measured, 2, what);
});

check('punctuation moves the estimate, not just character count', () => {
  const prose = estimateSpokenSeconds((PROSE.repeat(30)).slice(0, 809));
  const choppy = estimateSpokenSeconds((CHOPPY.repeat(100)).slice(0, 809));
  if (!(choppy > prose * 1.5)) throw new Error(`choppy ${choppy.toFixed(1)}s should be well over prose ${prose.toFixed(1)}s`);
});

check('the old flat rate is gone: 700 characters a minute is not the model any more', () => {
  eq(SPEECH.charsPerSecond, 11.4, 'base rate');
  const minute = estimateSpokenSeconds(fill(700));
  if (!(minute > 66)) throw new Error(`700 chars should estimate over a minute, got ${minute.toFixed(1)}s`);
});

check('the shipped 2,663-character 2-minute plan is rejected', () => {
  const p = makePlan(2663);
  const errs = speechErrs(p, 2);
  eq(errs.length, 1, 'one error');
  if (!/^spoken length ~\d+s outside 96-156s for 2 min$/.test(errs[0])) throw new Error(errs[0]);
});

check('a plan at about 540 characters a minute passes', () => {
  eq(speechErrs(makePlan(1080), 2), [], '1,080 chars for 2 min');
  eq(speechErrs(makePlan(540, 4, 1), 1), [], '540 chars for 1 min');
});

check('the same character count in choppy sentences is refused', () => {
  const p = makePlan(1080);
  p.scenes.forEach((s) => { s.voice = (CHOPPY.repeat(20)).slice(0, s.voice.length); });
  const errs = speechErrs(p, 2);
  eq(errs.length, 1, 'refused');
  if (!/outside 96-156s/.test(errs[0])) throw new Error(errs[0]);
});

check('a plan far too short is rejected too', () => {
  const errs = speechErrs(makePlan(600), 2);
  eq(errs.length, 1, 'refused');
});

check('the tolerance is 0.8x to 1.3x of the paid length', () => {
  const target = 120;
  const est = estimatePlanSeconds(makePlan(1080));
  if (!(est > target * 0.8 && est < target * 1.3)) throw new Error(`the passing fixture should sit inside the band, got ${est.toFixed(1)}s`);
  let p = makePlan(1500);
  while (estimatePlanSeconds(p) <= target * 1.3 && p.scenes[0].voice.length < 400) {
    p = makePlan(p.scenes.reduce((n, s) => n + s.voice.length, 0) + 20);
  }
  if (!(estimatePlanSeconds(p) > target * 1.3)) throw new Error('fixture never crossed the ceiling');
  eq(speechErrs(p, 2).length, 1, 'one second over the ceiling is refused');
  const justInside = makePlan(p.scenes.reduce((n, s) => n + s.voice.length, 0) - 40);
  if (estimatePlanSeconds(justInside) <= target * 1.3) eq(speechErrs(justInside, 2), [], 'inside the ceiling passes');
});

check('a 3-minute plan scales with the minutes', () => {
  eq(speechErrs(makePlan(1620, 12, 3), 3), [], '1,620 chars for 3 min');
  eq(speechErrs(makePlan(2500, 12, 3), 3).length, 1, '2,500 chars for 3 min is long');
});

if (fails.length) { console.error('FAIL\n' + fails.join('\n')); process.exit(1); }
console.log(`PASS ${pass} groups: estimate against measurements, punctuation moves it, flat rate gone, shipped plan rejected, 540/min accepted, choppy refused, short refused, 0.8-1.3 tolerance, 3-minute scaling`);
