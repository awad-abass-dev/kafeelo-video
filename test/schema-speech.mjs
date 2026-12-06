// Total spoken length, not just the scene count.
// Measured on row 807e7377: 2,663 characters of Egyptian Arabic came out as 228 seconds of audio,
// about 700 characters per spoken minute. So a 2-minute plan must land between 1,120 and 1,820
// characters of voice text, and the plan that shipped (2,663) has to be rejected.
import {validatePlan} from '../schema.mjs';

const SENT = 'المية هي سر الحياة، وكل ما تشربها بانتظام جسمك بيستفيد بطرق كتير، والكلام ده بنشرحه بالتفصيل. ';
// Meaningless filler of an exact length: this file tests length, not meaning.
const fill = (n) => (SENT.repeat(Math.ceil(n / SENT.length) + 1)).slice(0, n);

function makePlan(total, scenes = 8, minutes = 2) {
  const each = Math.floor(total / scenes);
  const sizes = Array.from({length: scenes}, (_, i) => (i === scenes - 1 ? total - each * (scenes - 1) : each));
  return {title: 'فوائد شرب المية', voice: 'eg', gender: 'female', minutes,
    scenes: sizes.map((n, i) => ({
      type: i === 0 ? 'title' : i === scenes - 1 ? 'outro' : 'stat',
      text: 'فوائد المية', voice: fill(n)}))};
}

const total = (p) => p.scenes.reduce((n, s) => n + s.voice.trim().length, 0);
const speechErrs = (p, minutes) => validatePlan(p, minutes).filter((e) => e.startsWith('total voice'));

let pass = 0; const fails = [];
const check = (name, fn) => { try { fn(); pass++; } catch (e) { fails.push(`${name}: ${e.message}`); } };
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); };

check('the shipped 2,663-character 2-minute plan is rejected', () => {
  const p = makePlan(2663);
  eq(total(p), 2663, 'fixture length');
  eq(speechErrs(p, 2), ['total voice 2663 chars outside 1120-1820 for 2 min'], 'errors');
});

check('a correctly sized 2-minute plan passes', () => {
  const p = makePlan(1440);
  eq(validatePlan(p, 2), [], 'all errors');
});

check('the band edges are inclusive', () => {
  eq(speechErrs(makePlan(1120), 2), [], 'at the floor');
  eq(speechErrs(makePlan(1820), 2), [], 'at the ceiling');
  eq(speechErrs(makePlan(1119), 2).length, 1, 'one char under the floor');
  eq(speechErrs(makePlan(1821), 2).length, 1, 'one char over the ceiling');
});

check('a 3-minute plan scales with the minutes', () => {
  eq(speechErrs(makePlan(2100, 12, 3), 3), [], '2,100 chars for 3 min');
  eq(speechErrs(makePlan(2663, 12, 3), 3), [], 'the same 2,663 chars is fine at 3 min');
});

check('a plan far too short is rejected too', () => {
  const p = makePlan(600);
  eq(speechErrs(p, 2), ['total voice 600 chars outside 1120-1820 for 2 min'], 'errors');
});

if (fails.length) { console.error('FAIL\n' + fails.join('\n')); process.exit(1); }
console.log(`PASS ${pass} groups: shipped plan rejected, sized plan accepted, band edges, 3-minute scaling, short plan rejected`);
