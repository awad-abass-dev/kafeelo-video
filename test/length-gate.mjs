// The length the customer asked for is the length he gets.
//
// A warning that fires and then delivers is not a guard. On 2026-12-08 a one-minute request was
// planned at 97 characters, spoke 9.4 s, logged "spoken length is 0.16x the requested 1 min", and
// shipped as a ten-second video. In the other direction a one-minute request shipped 75 s of video
// from 72.6 s of audio (1.21x). These checks hold the bands, the trim arithmetic, and the wiring in
// build.mjs that refuses to render outside 20%.
import {LENGTH, FLOOR, MAX_EXTENSIONS, lengthVerdict, charsFor, trimText, trimPlan, unspokenMaterial,
  extensionScene, projectedFileSeconds} from '../length.mjs';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';

let pass = 0; const fails = [];

const check = (name, fn) => { try { fn(); pass++; } catch (e) { fails.push(`${name}: ${e.message}`); } };
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); };
const ok = (c, m) => { if (!c) throw new Error(m); };

check('the planner can be asked again for more speech without crashing', () => {
  // Row 2de8fa9a (2026-12-08): the revision note did `prompt +=` on a const, so every short row died
  // with "Assignment to constant variable" and the gate refused a job it had tried to fix.
  const r = spawnSync(process.execPath, ['make-plan.mjs'], {encoding: 'utf8', env: {...process.env,
    PLAN_PROVIDER: 'stub', ALLOW_STUB: 'true', REQUEST_TEXT: 'قهوة مختصة', MINUTES: '1', SECONDS: '60',
    LENGTH_REVISE: '1', MEASURED_SECONDS: '44.6'}});
  ok(r.status === 0, `exit ${r.status}: ${(r.stderr || '').slice(0, 300)}`);
  ok(!/Assignment to constant/.test(r.stderr || ''), 'the revision note threw');
});

check('the projection matches what the frame plan clamps to, in both directions', () => {
  // 10.0s of audio plus 1.8s of padding for a 10s request is a 10.005s file, not an 11.8s one.
  eq(projectedFileSeconds(10.0, 3, 10), 10, 'short request, padding trimmed');
  eq(projectedFileSeconds(55.5, 4, 60), 57.9, 'under the target, padding kept');
  // Speech longer than the target is the floor: the padding goes, the speech does not.
  eq(projectedFileSeconds(10.6, 3, 10), 10.6, 'a little over, judged on the speech');
  eq(lengthVerdict(projectedFileSeconds(10.6, 3, 10), 10).deliverable, true, '10.6s for 10s still ships');
  eq(projectedFileSeconds(70, 4, 60), 70, 'well over, judged on the speech');
  eq(lengthVerdict(projectedFileSeconds(70, 4, 60), 60).state, 'adjust', '1.167x is a warning, not a refusal');
  // Genuinely over-long still refuses.
  eq(lengthVerdict(projectedFileSeconds(75, 4, 60), 60).deliverable, false, '1.25x must not ship');
  eq(lengthVerdict(projectedFileSeconds(44.6, 4, 60), 60).deliverable, false, '0.78x must not ship');
});

check('a video inside 10% of the request renders as it is', () => {
  for (const [m, t] of [[60, 60], [66, 60], [54, 60], [10.4, 10]]) {
    eq(lengthVerdict(m, t).state, 'ok', `${m}s for ${t}s`);
  }
});

check('outside 10% is adjusted, in both directions, and is still deliverable up to 20%', () => {
  for (const [m, t, ratio] of [[67, 60, 1.12], [71, 60, 1.18], [52, 60, 0.87], [49, 60, 0.82]]) {
    const v = lengthVerdict(m, t);
    eq(v.state, 'adjust', `${m}s for ${t}s`);
    ok(v.deliverable, `${ratio}x should still be deliverable`);
  }
});

check('outside 20% is never delivered, in both directions', () => {
  for (const [m, t] of [[73, 60], [47, 60], [9.4, 60], [75, 60]]) {
    const v = lengthVerdict(m, t);
    eq(v.state, 'adjust', `${m}s for ${t}s needs work`);
    ok(!v.deliverable, `${m}s for ${t}s must not be deliverable`);
  }
});

check('no audio or no target is unknown, never ok', () => {
  eq(lengthVerdict(0, 60).state, 'unknown', 'nothing spoken');
  eq(lengthVerdict(30, 0).state, 'unknown', 'no target');
});

check('the verdict carries the numbers the log quotes', () => {
  const v = lengthVerdict(72.6, 60);
  eq(v.ratio, 1.21, 'ratio');
  eq(v.deltaSec, -12.6, 'seconds to give back');
});

check('trimText cuts at a word boundary and keeps a full stop', () => {
  const text = 'النيل مصدر الطاقة والاقتصاد في مصر منذ آلاف السنين.';
  const cut = trimText(text, 30);
  ok(cut.length <= 31, `cut is ${cut.length} chars: ${cut}`);
  ok(cut.endsWith('.'), 'no full stop on the trimmed line');
  ok(text.startsWith(cut.slice(0, -1)), 'the trimmed line is not a prefix of the original');
  ok(!/\s$/.test(cut.slice(0, -1)), 'the trimmed line ends in a space');
  eq(trimText('قصير.', 100), 'قصير.', 'a line that already fits is untouched');
  eq(trimText('', 10), '', 'empty stays empty');
});

check('trimText never returns a fragment too short to speak', () => {
  const text = 'كلمة واحدة طويلة جدا جدا جدا هنا';
  ok(trimText(text, 2).length >= LENGTH.minSceneChars, 'a 2 character target must not leave a stub');
});

check('charsFor turns seconds into a character budget at the measured rate', () => {
  eq(charsFor(60, 9.15), 549, 'one minute at the measured rate');
  eq(charsFor(10, 9.15), 92, 'ten seconds');
  eq(charsFor(0, 9.15), 0, 'nothing asked');
});

check('trimPlan scales a long plan toward the target and reports what changed', () => {
  const plan = {scenes: [
    {type: 'title', text: 'النيل', voice: 'أ'.repeat(200)},
    {type: 'stat', text: '٦٠٪', voice: 'ب'.repeat(200)},
    {type: 'outro', text: 'كافيلو', voice: 'ج'.repeat(20)},
  ]};
  const {changed} = trimPlan(plan, {targetSec: 60, measuredSec: 72.6});
  eq(changed, [0, 1], 'the two long lines were trimmed, the short one was not');
  ok(plan.scenes[0].voice.length < 200 && plan.scenes[0].voice.length > 100, `first line now ${plan.scenes[0].voice.length}`);
  eq(plan.scenes[2].voice, 'ج'.repeat(20), 'the short line is untouched');
});

check('a short video can still be trimmed, line by line', () => {
  // Row 516ee526 asked for 10 s, the planner wrote three lines of about 40 characters, the audio
  // measured 12.6 s, and the old 40-character floor left nothing to trim so the job was refused.
  const line = 'القهوة بتزيد التركيز والانتباه لمدة ساعات بعد شربها.';
  const plan = {scenes: [1, 2, 3].map((i) => ({type: 'stat', text: 'س' + i, voice: line}))};
  const {changed} = trimPlan(plan, {targetSec: 10, measuredSec: 12.6});
  eq(changed, [0, 1, 2], 'all three short lines are trimmed toward 10 s');
  for (const sc of plan.scenes) ok(sc.voice.length < line.length, `line not shortened: ${sc.voice}`);
});

check('trimPlan does nothing when the video is not long', () => {
  const plan = {scenes: [{type: 'title', text: 't', voice: 'أ'.repeat(200)}]};
  const before = plan.scenes[0].voice;
  const {changed} = trimPlan(plan, {targetSec: 60, measuredSec: 55});
  eq(changed, [], 'nothing to trim');
  eq(plan.scenes[0].voice, before, 'text unchanged');
});

check('the gate judges the video the customer gets, not only the audio', () => {
  // A real one-minute run measured 53.7 s of audio and delivered 56.1 s of video (row 39c78ab1).
  // Judged on the audio alone that was 0.895x and "outside the band"; the file was 0.935x.
  const projected = (audio, scenes) => audio + 0.6 * scenes;
  eq(Number(projected(53.7, 4).toFixed(1)), 56.1, 'four scenes of 0.6s pad');
  eq(lengthVerdict(projected(53.7, 4), 60).state, 'ok', 'the delivered 56.1s is inside the band');
  eq(lengthVerdict(53.7, 60).state, 'adjust', 'the audio alone would have been flagged');
  eq(lengthVerdict(projected(75, 4), 60).deliverable, false, 'a 77.4s video is still refused');
});

check('build.mjs refuses to render outside the band and drives the adjustment loop', () => {
  const b = fs.readFileSync(new URL('../build.mjs', import.meta.url), 'utf8');
  ok(/lengthVerdict/.test(b), 'build.mjs does not consult the verdict');
  ok(/process\.exit\(5\)/.test(b), 'build.mjs does not stop on a rejected length');
  ok(/::error::length unreachable/.test(b), 'the refusal is not greppable in the run log');
  ok(/trimPlan/.test(b), 'build.mjs never trims a long script');
  ok(/replan\(\)/.test(b), 'build.mjs never asks the planner for more speech');
  ok(/LENGTH\.maxAdjustments/.test(b), 'the adjustment loop is unbounded');
  ok(/projectedSeconds/.test(b), 'the gate does not judge the video it is about to deliver');
  // The reject must come before the render, or a refused video is rendered and thrown away.
  ok(b.indexOf('length unreachable') < b.lastIndexOf("fs.writeFileSync('plan.json'"), 'the refusal is after the plan is written');
});

check('the build step is given the planner it needs to ask for more speech', () => {
  const y = fs.readFileSync(new URL('../.github/workflows/render.yml', import.meta.url), 'utf8');
  const step = y.slice(y.indexOf('Voice and frame plan'), y.indexOf('Render 1080p'));
  ok(/PLAN_PROVIDER/.test(step), 'the build step has no PLAN_PROVIDER, so a short plan cannot be re-asked');
  ok(/SITE_PLAN_URL/.test(step), 'the build step has no SITE_PLAN_URL, so a short plan cannot be re-asked');
});

check('a short script is extended from the plan\u2019s own material, not delivered short', () => {
  // 2026-12-14: a one-minute row came out 51.5 s (0.859x), the site planner takes no longer request,
  // and trimming cannot add speech, so the video shipped 8.5 s short. The plan carries text it never
  // says; one more scene says it.
  const plan = {title: 'خطوات تصميم المنزل السكني', scenes: [
    {type: 'title', text: 'خطوات', sub: 'رحلة بناء بيت العمر', voice: 'كلام المشهد الأول.'},
    {type: 'bullets', text: 'المراحل', items: ['دراسة قطعة الأرض والموقع', 'تحديد احتياجات الأسرة'], voice: 'كلام المشهد التاني.'},
    {type: 'outro', text: 'ابدأ', sub: '@Kafeeelo_bot', voice: 'كلام الختام.'},
  ]};
  const material = unspokenMaterial(plan);
  eq(material.length, 4, 'unspoken material');
  ok(material.includes('دراسة قطعة الأرض والموقع'), 'a bullet is material');
  ok(material.includes('رحلة بناء بيت العمر'), 'a subtitle is material');
  ok(!material.includes('@Kafeeelo_bot'), 'a handle is not material');
  ok(!material.includes('كلام المشهد الأول.'), 'spoken text is not material');

  const ext = extensionScene(plan, {missingSec: 8.5, charsPerSecond: 10.1});
  ok(ext.scene, 'no extension scene built: ' + ext.reason);
  eq(ext.scene.type, 'bullets', 'type');
  ok(ext.scene.items.length >= 2 && ext.scene.items.length <= 4, 'items ' + ext.scene.items.length);
  ok(ext.scene.items.every((x) => x.length <= 50), 'an item is over the 50 char limit');
  ok(ext.scene.voice.length <= 600, 'voice over the schema limit');
  ok(ext.scene.text.length <= 70, 'heading over the schema limit');
  ok(ext.scene.voice.length >= 8.5 * 10.1, 'the scene is too short to close the gap: ' + ext.scene.voice.length);
  ok(!ext.scene.voice.includes('كلام المشهد'), 'it repeated something already spoken');

  // Used material is not offered twice, and nothing is left once it has all been spoken.
  const partial = extensionScene(plan, {missingSec: 8.5, charsPerSecond: 10.1, used: ext.items.slice(0, 2)});
  ok(partial.scene, 'a second scene should still be possible from the remaining material');
  ok(!partial.scene.items.some((x) => ext.items.slice(0, 2).includes(x)), 'material was reused');
  eq(extensionScene(plan, {missingSec: 8.5, charsPerSecond: 10.1, used: material}).scene, null,
    'no material should be left');
  eq(extensionScene(plan, {missingSec: 0, charsPerSecond: 10.1}).scene, null, 'nothing missing means no scene');
});

check('build.mjs extends a short plan before it will deliver one', () => {
  const b = fs.readFileSync(new URL('../build.mjs', import.meta.url), 'utf8');
  ok(/extensionScene/.test(b), 'build.mjs never extends a short plan');
  ok(/extendFromOwnMaterial/.test(b), 'build.mjs has no extension step');
  ok(/FLOOR/.test(b), 'the extension does not use the 95% floor');
  ok(/MAX_EXTENSIONS/.test(b), 'the extension is unbounded');
  // The extension must be kept out of the long direction: trimming stays for a video that is too long.
  ok(b.indexOf('extendFromOwnMaterial()') < b.indexOf('trimPlan(plan'), 'the extension runs after the trim');
});

if (fails.length) { console.error('FAIL\n' + fails.join('\n')); process.exit(1); }
console.log(`length-gate: ${pass} checks passed`);
