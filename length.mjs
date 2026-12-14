// How far a video's real spoken length may sit from what the customer asked for.
//
// A warning that fires and then delivers is not a guard. On 2026-12-08 a one-minute request was
// planned at 97 characters, spoke 9.4 s, logged "spoken length is 0.16x the requested 1 min", and
// shipped as a ten-second video. The same bug in the other direction shipped 75 s for a one-minute
// request (664 characters, 72.6 s of audio, 1.21x). Both are the customer's whole point: the length
// he asks for is the length he gets.
//
// So the measured audio, not the estimate, decides. Inside 10% renders. Outside 10% the script is
// trimmed or the planner is asked again, and the audio is measured again. Outside 20% the job stops
// and the customer is told the video could not be made at that length, rather than being handed a
// ten-second clip for a one-minute request.
export const LENGTH = {adjust: 0.10, deliver: 0.20, maxAdjustments: 2, minSceneChars: 12, minTrimSaving: 4};
const EPS = 1e-9;

// state: ok (inside 10%, render it), adjust (outside 10%, trim or extend and measure again),
// unknown (no audio, nothing to judge). `deliverable` is the hard 20% rule: a video outside it is
// never delivered, whatever the adjustments managed to do.
// What the delivered file will measure, not what the audio plus padding adds up to.
//
// The frame plan trims padding to hit the requested length: a ten second request with 10.0s of audio
// and 1.8s of padding is a 10.005s file, not the 11.8s the gate used to judge (row 5877cb19), and a
// ten second request with 10.6s of audio would have been a ~10.6s file, inside the band, but the
// padded 12.4s refused it (row 2c63eab0, 2026-12-08). So both directions are judged on the file that
// will actually be produced: padding can be trimmed, speech cannot. The band itself is unchanged.
export function projectedFileSeconds(audioSec, nScenes, targetSec, pad = 0.6) {
  const padded = audioSec + pad * nScenes;
  if (!targetSec) return padded;
  // Speech alone is longer than the target: that is the floor, and the padding goes.
  if (audioSec > targetSec) return audioSec;
  // Otherwise the padding is trimmed down to whatever brings the file to the target.
  return Math.min(padded, targetSec);
}

export function lengthVerdict(measuredSec, targetSec) {
  const target = Number(targetSec) || 0;
  const measured = Number(measuredSec) || 0;
  if (!(target > 0) || !(measured > 0)) return {state: 'unknown', ratio: 0, deltaSec: 0, deliverable: false};
  const ratio = measured / target;
  const off = Math.abs(ratio - 1);
  return {
    state: off <= LENGTH.adjust + EPS ? 'ok' : 'adjust',
    ratio: Number(ratio.toFixed(3)),
    deltaSec: Number((target - measured).toFixed(2)),
    deliverable: off <= LENGTH.deliver + EPS,
  };
}

// How many characters a voice line needs to fill sec seconds at a measured rate.
export function charsFor(sec, charsPerSecond) {
  const cps = Number(charsPerSecond) || 0;
  if (!(cps > 0) || !(sec > 0)) return 0;
  return Math.max(1, Math.round(sec * cps));
}

// Cut a voice line to about `chars`, at a word boundary, keeping a full stop so the spoken pause the
// estimate counts survives. Returns the text unchanged when it is already short enough.
export function trimText(text, chars) {
  const t = String(text == null ? '' : text).trim();
  if (!t || t.length <= chars) return t;
  const head = t.slice(0, Math.max(1, chars));
  const cut = head.lastIndexOf(' ');
  let out = (cut > LENGTH.minSceneChars ? head.slice(0, cut) : head).trim();
  out = out.replace(/[،,؛;:.\s]+$/u, '');
  if (out.length < LENGTH.minSceneChars) return t;
  return out + '.';
}

// Scale every spoken line toward the target, longest first, so the audio lands in the band without
// touching the number of scenes. Only lines that actually got shorter are reported, so a re-speak
// only pays for what changed.
export function trimPlan(plan, {targetSec, measuredSec}) {
  const scenes = plan && Array.isArray(plan.scenes) ? plan.scenes : [];
  const target = Number(targetSec) || 0;
  const measured = Number(measuredSec) || 0;
  if (!(target > 0) || !(measured > target)) return {plan, changed: []};
  const factor = target / measured;
  const changed = [];
  scenes.forEach((s, i) => {
    const text = typeof s.voice === 'string' ? s.voice : '';
    if (!text) return;
    const want = Math.max(LENGTH.minSceneChars, Math.round(text.length * factor));
    // Every line is fair game when the video is long, including short ones: a ten-second request
    // whose three lines were 40 characters each had nothing to trim under a 40-character floor and
    // the job was refused instead (row 516ee526, 12.6 s for 10 s). Only a cut that saves nothing is
    // skipped.
    if (text.length - want < LENGTH.minTrimSaving) return;
    const next = trimText(text, want);
    if (next && next.length < text.length) { s.voice = next; changed.push(i); }
  });
  return {plan, changed};
}

// The floor a plan has to reach before a short script may be delivered at all.
//
// A script that is short cannot be trimmed into shape, and the site planner takes no longer request
// (build.mjs says so in as many words). So a short plan used to be delivered short: on 2026-12-14 a
// one minute row came out 51.5 s, 0.859x, inside the delivery band and therefore shipped. The plan
// already carries text it never speaks: the bullets on the screen, a scene's subtitle, the title.
// One more scene narrating that material adds real speech without inventing any, and trimming stays
// where it belongs, on a video that is too long.
export const FLOOR = 0.95;
export const MAX_EXTENSIONS = 3;

const cleanText = (t) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim();
const clipTo = (t, max) => {
  const x = cleanText(t);
  if (x.length <= max) return x;
  const cut = x.lastIndexOf(' ', max);
  return (cut > 0 ? x.slice(0, cut) : x.slice(0, max)).trim();
};

// Text the plan shows but never says, in the order a viewer meets it. Nothing here is written by
// this file: it is the plan's own material, minus whatever is already spoken or already used by an
// earlier extension, and minus handles, which belong to a channel, not to a sentence.
export function unspokenMaterial(plan, used = []) {
  const scenes = plan && Array.isArray(plan.scenes) ? plan.scenes : [];
  const spoken = scenes.map((s) => cleanText(s && s.voice)).join(' ');
  const taken = new Set((used || []).map(cleanText));
  const out = [];
  const push = (text) => {
    const t = cleanText(text);
    if (!t || t.startsWith('@') || taken.has(t) || spoken.includes(t)) return;
    taken.add(t);
    out.push(t);
  };
  for (const s of scenes) for (const it of (Array.isArray(s && s.items) ? s.items : [])) push(it);
  for (const s of scenes) push(s && s.sub);
  if (plan) push(plan.title);
  return out;
}

// One bullets scene that speaks material the plan already carries, sized to the seconds still
// missing. The words are the plan's own; the only added text is the connective a spoken list needs.
export function extensionScene(plan, {missingSec, charsPerSecond, used = [], maxItems = 4}) {
  const cps = Number(charsPerSecond) || 0;
  const need = Number(missingSec) || 0;
  if (!(need > 0)) return {scene: null, reason: 'nothing is missing'};
  if (!(cps > 0)) return {scene: null, reason: 'no measured speaking rate to size the scene by'};
  const material = unspokenMaterial(plan, used).map((t) => clipTo(t, 50)).filter((t) => t.length >= 3);
  if (material.length < 2) return {scene: null, reason: 'the plan has no unspoken material left'};
  const want = Math.round(need * cps) + 24;
  const items = [];
  let len = 0;
  for (const t of material) {
    if (items.includes(t)) continue;
    items.push(t);
    len += t.length + 2;
    if (items.length >= 2 && len >= want) break;
    if (items.length >= maxItems) break;
  }
  if (items.length < 2) return {scene: null, reason: 'not enough unspoken material left'};
  const voice = 'ومن أهم النقاط: ' + items.join('، ') + '.';
  const heading = clipTo((plan && plan.title) || '', 70) || 'نقاط مهمة';
  return {scene: {type: 'bullets', text: heading, items, voice}, items};
}
