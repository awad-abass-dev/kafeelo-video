import {fitFontSize} from './fit.mjs';

// Spoken length, punctuation-aware. Fitted on six edge-tts ar-EG-SalmaNeural clips rendered
// 2026-12-06 (18 s to 137 s): 11.4 characters per second of speech, plus 1.1 s at every full stop
// and 0.13 s at every Arabic comma. Predicted against measured came back within 1.4 s on every clip,
// where the old flat 700 characters per minute was out by 40% on ordinary prose.
export const SPEECH = {charsPerSecond: 11.4, sentencePause: 1.1, clausePause: 0.13};

export function estimateSpokenSeconds(text) {
  const t = typeof text === 'string' ? text.trim() : '';
  if (!t) return 0;
  const sentences = (t.match(/[.!?؟…]/g) || []).length;
  const clauses = (t.match(/[،,؛;:]/g) || []).length;
  return t.length / SPEECH.charsPerSecond + sentences * SPEECH.sentencePause + clauses * SPEECH.clausePause;
}

// Spoken length is a product promise, not a reason to fail a customer's job. A plan that estimates
// four seconds short of two minutes still renders and is worth sending; failing it costs the
// customer a video they paid for and returns nothing. So the estimate is reported, and the measured
// audio after TTS is the number that matters. A near miss at the plan gate is what killed a real
// row on 2026-12-06 14:46 ("spoken length ~92s outside 96-156s for 2 min").
export function speechWarning(p, minutes) {
  const spoken = estimatePlanSeconds(p);
  const target = Number(minutes) * 60;
  const lo = target * 0.8, hi = target * 1.3;
  if (spoken < lo || spoken > hi) {
    return `spoken length ~${Math.round(spoken)}s outside ${Math.round(lo)}-${Math.round(hi)}s for ${minutes} min`;
  }
  return null;
}

export function estimatePlanSeconds(plan) {
  const scenes = plan && Array.isArray(plan.scenes) ? plan.scenes : [];
  return scenes.reduce((n, s) => n + estimateSpokenSeconds(s && s.voice), 0);
}

// Scene JSON validator. The model only ever produces data matching this; never code.
export const TYPES = ['title','bullets','stat','quote','outro'];
const str=(v,max)=>typeof v==='string'&&v.trim().length>0&&v.length<=max;
export function validatePlan(p, minutes){
  const errs=[];
  if(!p||typeof p!=='object') return ['not an object'];
  if(!str(p.title,80)) errs.push('title missing/too long');
  if(p.voice!==undefined&&!['eg','sd'].includes(p.voice)) errs.push('voice must be eg or sd');
  if(p.gender!==undefined&&!['female','male'].includes(p.gender)) errs.push('gender must be female or male');
  if(!Array.isArray(p.scenes)) return [...errs,'scenes not an array'];
  // About four scenes per minute, enforced: three to five per minute. A plan that ignores the
  // requested length is how a two minute video came out nineteen seconds long.
  const min=Math.max(3,Math.round(minutes*3)), max=Math.max(5,Math.round(minutes*5));
  if(p.scenes.length<min||p.scenes.length>max) errs.push(`scene count ${p.scenes.length} outside ${min}-${max}`);
  p.scenes.forEach((s,i)=>{
    const w=`scene ${i}`;
    if(!TYPES.includes(s.type)) {errs.push(`${w}: bad type`);return;}
    if(!str(s.text,70)) errs.push(`${w}: text missing/too long (max 70)`);
    if(s.sub!==undefined&&!str(s.sub,90)) errs.push(`${w}: bad sub`);
    if(s.type==='bullets'&&!(Array.isArray(s.items)&&s.items.length>=2&&s.items.length<=5&&s.items.every(x=>str(x,50)))) errs.push(`${w}: bullets need 2-5 items <=50 chars`);
    if(s.type!=='bullets'&&s.items!==undefined) errs.push(`${w}: items only on bullets`);
    if(!str(s.voice,600)) errs.push(`${w}: voice missing/too long (max 600)`);
    for(const k of Object.keys(s)) if(!['type','text','sub','items','voice'].includes(k)) errs.push(`${w}: unknown key ${k}`);
  });
  return errs;
}

// What the layout can hold, checked before anything is rendered.
//
// A stat is a number or a short phrase set huge; a quote is a sentence set large. Past these lengths
// the scene still renders, because fit.mjs shrinks the text to the frame, but it has stopped being the
// scene the planner meant. So the planner is told, and nothing fails: on 2026-12-07 a 27-character
// stat was cut off at both edges of a delivered video, and the fix has to be a warning plus a layout
// that cannot clip, not a refusal that costs the customer the video they paid for.
export const TEXT_MAX_CHARS = {stat: 22, quote: 60};
export const MIN_LEGIBLE_PX = 64;

export function layoutWarnings(p) {
  const out = [];
  const scenes = p && Array.isArray(p.scenes) ? p.scenes : [];
  scenes.forEach((s, i) => {
    if (!s || typeof s.text !== 'string') return;
    const t = s.text.trim();
    const cap = TEXT_MAX_CHARS[s.type];
    if (cap && t.length > cap) out.push(`scene ${i}: ${s.type} text is ${t.length} chars, over ${cap}; it will be shrunk to fit`);
    if (fitFontSize(t, {max: 300, min: MIN_LEGIBLE_PX, safeHeight: 620}) <= MIN_LEGIBLE_PX) out.push(`scene ${i}: text is ${t.length} chars, at the ${MIN_LEGIBLE_PX}px floor to stay in frame`);
    if (s.sub && fitFontSize(s.sub, {max: 72, min: 40, safeHeight: 150}) <= 40) out.push(`scene ${i}: sub is ${s.sub.trim().length} chars, at the 40px floor`);
  });
  return out;
}
