// Turns a customer request into a validated scene plan.
// PROVIDERS: stub (offline, for plumbing tests) | groq | cloudflare | gemini
import fs from 'node:fs';
import {validatePlan} from './schema.mjs';

const req = process.env.REQUEST_TEXT || '';
const minutes = Number(process.env.MINUTES || 3);
const voice = process.env.VOICE || 'eg';
const provider = process.env.PLAN_PROVIDER || 'stub';

const prompt = fs.readFileSync('prompt.md', 'utf8')
  .replaceAll('{MINUTES}', String(minutes))
  .replaceAll('{TOPIC}', req)
  .replaceAll('{SCENES}', String(Math.round(minutes * 4)));

function stubPlan() {
  const topic = req.slice(0, 40) || 'موضوع';
  return {title: topic, voice, gender: 'female', scenes: [
    {type: 'title', text: topic, sub: 'كافيلو', voice: `أهلاً بيك. النهارده هنتكلم عن ${topic}.`},
    {type: 'bullets', text: 'أهم النقط', items: ['النقطة الأولى', 'النقطة التانية', 'النقطة التالتة'], voice: 'خلينا نشوف أهم النقط في الموضوع ده.'},
    {type: 'stat', text: '٣ دقايق', sub: 'وخلاص', voice: 'كل ده في تلات دقايق بس.'},
    {type: 'outro', text: 'تابعنا', sub: '@Kafeeelo_bot', voice: 'تابعنا، وجرب كافيلو بنفسك.'},
  ]};
}

async function callModel() {
  const sys = 'أنت بتكتب سيناريو فيديو. رد بـ JSON فقط.';
  if (provider === 'groq') {
    return chat('https://api.groq.com/openai/v1/chat/completions', process.env.GROQ_KEY, 'llama-3.3-70b-versatile', sys);
  }
  if (provider === 'cloudflare') {
    const acct = process.env.CF_ACCOUNT_ID;
    return chat(`https://api.cloudflare.com/client/v4/accounts/${acct}/ai/v1/chat/completions`, process.env.CF_KEY, process.env.CF_MODEL || '@cf/meta/llama-3.1-8b-instruct', sys);
  }
  if (provider === 'gemini') {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${process.env.GEMINI_MODEL || 'gemini-2.0-flash'}:generateContent?key=${process.env.GEMINI_KEY}`, {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({contents: [{parts: [{text: prompt}]}], generationConfig: {responseMimeType: 'application/json'}}),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(`gemini ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
    return j.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }
  throw new Error('unknown PLAN_PROVIDER ' + provider);
}

async function chat(url, key, model, sys) {
  const r = await fetch(url, {
    method: 'POST',
    headers: {Authorization: `Bearer ${key}`, 'Content-Type': 'application/json'},
    body: JSON.stringify({model, temperature: 0.6, response_format: {type: 'json_object'},
      messages: [{role: 'system', content: sys}, {role: 'user', content: prompt}]}),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`${provider} ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
  return j.choices?.[0]?.message?.content || '';
}

function parse(text) {
  const s = text.indexOf('{'); const e = text.lastIndexOf('}');
  if (s < 0 || e < 0) throw new Error('no JSON object in model reply');
  return JSON.parse(text.slice(s, e + 1));
}

let plan;
if (provider === 'stub') plan = stubPlan();
else {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { plan = parse(await callModel()); break; } catch (e) { lastErr = e; }
  }
  if (!plan) { console.error('model failed: ' + lastErr.message); process.exit(1); }
}
plan.voice = plan.voice || voice;
const errs = validatePlan(plan, minutes);
if (errs.length) { console.error('INVALID plan', errs); process.exit(2); }
fs.writeFileSync('scenes.json', JSON.stringify(plan, null, 1));
console.log(`plan ok: ${plan.scenes.length} scenes, provider=${provider}`);
