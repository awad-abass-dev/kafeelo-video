// Spoken length, punctuation-aware, against real measurements, and reported rather than fatal.
// Six clips were rendered on edge-tts ar-EG-SalmaNeural on 2026-12-06 and the estimate was fitted to
// them: the same 809 characters came out as 79 s of long sentences and 137 s of short ones, because
// every full stop is a pause.
//
// On 2026-12-06 14:46 a real row died at the plan step on this check alone:
// "INVALID plan [ 'spoken length ~92s outside 96-156s for 2 min' ]". Four seconds short cost a
// customer the video they had paid for, so the estimate is a warning now, not a refusal.
//
// 2026-12-08: the base rate moved from 11.4 to 9.15 characters per second. 9.15 is what the real
// customer clip measured - 664 characters of speech came out as 72.6 s of audio (row 5ba90ef0,
// run 48031200655) - so the estimate now leans high: it never promises less speech than a clip
// actually took. That bias is deliberate. It is also why the estimate is only the first pass: the
// measured audio after TTS is what the length gate holds a video to.
import {validatePlan, speechWarning, estimateSpokenSeconds, estimatePlanSeconds, SPEECH} from '../schema.mjs';

let pass = 0; const fails = [];
const check = (name, fn) => { try { fn(); pass++; } catch (e) { fails.push(`${name}: ${e.message}`); } };
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); };
const near = (a, b, tol, what) => { if (Math.abs(a - b) > tol) throw new Error(`${what}: got ${a.toFixed(2)} want ${b} +-${tol}`); };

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

check('the estimate is never short of a measured clip, and never more than 30% above', () => {
  for (const [text, measured, what] of CLIPS) {
    const est = estimateSpokenSeconds(text);
    if (est < measured) throw new Error(`${what}: estimate ${est.toFixed(2)}s is short of the measured ${measured}s`);
    if (est > measured * 1.3) throw new Error(`${what}: estimate ${est.toFixed(2)}s is more than 30% above the measured ${measured}s`);
  }
});

check('punctuation moves the estimate, not just character count', () => {
  const prose = estimateSpokenSeconds((PROSE.repeat(30)).slice(0, 809));
  const choppy = estimateSpokenSeconds((CHOPPY.repeat(100)).slice(0, 809));
  if (!(choppy > prose * 1.5)) throw new Error(`choppy ${choppy.toFixed(1)}s should be well over prose ${prose.toFixed(1)}s`);
});

check('the flat 700 a minute rate is gone', () => {
  eq(SPEECH.charsPerSecond, 9.15, 'base rate');
  const minute = estimateSpokenSeconds(fill(700));
  if (!(minute > 66)) throw new Error(`700 chars should estimate over a minute, got ${minute.toFixed(1)}s`);
});

check('the row that died at 14:46 would not die now', () => {
  const p = makePlan(900);
  eq(validatePlan(p, 2), [], 'no hard error, so the job runs');
  // At 9.15 characters per second this plan estimates about 111 s, inside the 96-156 s band for two
  // minutes, so the log says nothing at all. It is the measured audio that decides delivery now.
  eq(speechWarning(p, 2), null, 'inside the band at the measured rate, so no warning');
  const short = makePlan(600);
  if (!/^spoken length ~\d+s outside 96-156s for 2 min$/.test(speechWarning(short, 2))) throw new Error(speechWarning(short, 2));
});

check('a plan at about 540 characters a minute is inside the band and says nothing', () => {
  eq(speechWarning(makePlan(1080), 2), null, '1,080 chars for 2 min');
  eq(speechWarning(makePlan(540, 4, 1), 1), null, '540 chars for 1 min');
});

check('the shipped 2,663-character 2-minute plan is flagged, not refused', () => {
  const p = makePlan(2663);
  eq(validatePlan(p, 2), [], 'still renders');
  if (!/^spoken length ~\d+s outside 96-156s for 2 min$/.test(speechWarning(p, 2))) throw new Error(speechWarning(p, 2));
});

check('the same character count in choppy sentences is flagged', () => {
  const p = makePlan(1080);
  p.scenes.forEach((s) => { s.voice = (CHOPPY.repeat(20)).slice(0, s.voice.length); });
  if (!/outside 96-156s/.test(speechWarning(p, 2))) throw new Error('choppy text at 1,080 chars should be flagged');
});

check('a plan far too short is flagged', () => {
  if (!/outside 96-156s/.test(speechWarning(makePlan(600), 2))) throw new Error('600 chars for 2 min should be flagged');
});

check('the band is 0.8x to 1.3x of the paid length', () => {
  const target = 120;
  eq(speechWarning(makePlan(1080), 2), null, 'inside');
  let p = makePlan(1500);
  while (estimatePlanSeconds(p) <= target * 1.3 && p.scenes[0].voice.length < 400) {
    p = makePlan(p.scenes.reduce((n, s) => n + s.voice.length, 0) + 20);
  }
  if (!(estimatePlanSeconds(p) > target * 1.3)) throw new Error('fixture never crossed the ceiling');
  if (!speechWarning(p, 2)) throw new Error('a plan over 1.3x should be flagged');
  const floor = makePlan(400);
  if (!(estimatePlanSeconds(floor) < target * 0.8)) throw new Error('fixture is not under the floor');
  if (!speechWarning(floor, 2)) throw new Error('a plan under 0.8x should be flagged');
});

check('the structural checks still refuse a plan that cannot render', () => {
  const p = makePlan(1080);
  p.scenes[1].colour = 'red';
  eq(validatePlan(p, 2), ['scene 1: unknown key colour'], 'an unknown key is still fatal');
  const few = makePlan(1080, 2);
  eq(validatePlan(few, 2), ['scene count 2 outside 6-10'], 'two scenes for two minutes is still fatal');
});

check('a 3-minute plan scales with the minutes', () => {
  eq(speechWarning(makePlan(1620, 12, 3), 3), null, '1,620 chars for 3 min');
  if (!speechWarning(makePlan(2500, 12, 3), 3)) throw new Error('2,500 chars for 3 min should be flagged');
});

if (fails.length) { console.error('FAIL\n' + fails.join('\n')); process.exit(1); }
console.log(`PASS ${pass} groups: estimate against measurements, punctuation moves it, flat rate gone, the 14:46 row survives, 540/min clean, shipped plan flagged not refused, choppy flagged, short flagged, 0.8-1.3 band, structural checks still fatal, 3-minute scaling`);
