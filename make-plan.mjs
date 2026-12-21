// Turns a customer request into a validated scene plan.
// PROVIDERS: site (the product's own planner endpoint) | stub (plumbing tests only)
//            | groq | cloudflare | gemini
import fs from 'node:fs';
import {validatePlan, estimatePlanSeconds, speechWarning, layoutWarnings} from './schema.mjs';

const req = process.env.REQUEST_TEXT || '';
// "اعمل اعلان عن نفسك" asks for an ad about Kafeelo itself. A real 20 second row with that request
// came back as an ad for a funding service ("محتاج تمويل لمشروعك؟ كفيلو هي الحل الأسرع", delivered
// 2026-12-21) and the customer asked what Kafeelo had to do with funding. The planner only ever
// sees the topic, so the brief rides along with it, and the plan is checked before it ships.
const SELF_AD = /عن\s+(?:نفسك|نفسكو|نفسه|ك[اف]{1,2}ف?يل+و|المنص[هة])|(?:اعلان|فيديو|اعمل|اعملي|محتاج)[^\n]{0,24}(?:نفسك|ك[اف]{1,2}ف?يل+و)|عرف(?:نا|ني)?\s+(?:بنفسك|نفسك)|انت(?:و|وا)?\s+مين/;
const SELF_AD_CAPS = 'بناء المواقع، نشر المحتوى، عمل الفيديوهات، التذكير بالمواعيد، والرد على الشات على واتساب وتيليجرام';
const SELF_AD_BRIEF = `الفيديو ده إعلان عن كفيلو نفسها (المنصة)، مش عن أي خدمة تانية. اتكلم بس عن قدرات كفيلو: ${SELF_AD_CAPS}. ` +
  'ممنوع تجيب سيرة التمويل أو القروض أو أي خدمة مش من كفيلو، وممنوع تحط اسم كفيلو جوه إعلان لخدمة تانية.';
const SELF_AD_RETRY = ' المحاولة اللي فاتت كتبت عن موضوع تاني خالص. اكتب من أول السطر إعلان عن كفيلو نفسها وقدراتها بس.';
const selfAd = SELF_AD.test(req);
const KAFEELO = /ك[اف]{1,2}ف?يل+و|kafeelo/i;
// The delivered script named Kafeelo and was still an ad for a funding service, so naming the brand
// is not enough. An ad about Kafeelo has to talk about what Kafeelo does: at least two of these.
const CAPABILITIES = [
  /مواقع|موقع|سايت|ويب|web/i,
  /نشر|بوست|سوشيال|انستجرام|فيسبوك|تيك توك|tiktok/i,
  /فيديو/,
  /تذكير|مواعيد|ميعاد|منبه|reminder/i,
  /شات|محادث|واتساب|تيليجرام|تلجرام|whatsapp|telegram/i,
];
// Every piece of text the customer would read or hear, so a mention anywhere counts.
function planText(p) {
  const scenes = (p && Array.isArray(p.scenes)) ? p.scenes : [];
  const bits = [p && p.title, ...scenes.flatMap((s) => (s ? [s.text, s.sub, s.voice, ...(Array.isArray(s.items) ? s.items : [])] : []))];
  return bits.filter(Boolean).join(' ').replace(/[\u0640\u064B-\u0652]/g, '');
}
function onTopicSelfAd(p) {
  const text = planText(p);
  return KAFEELO.test(text) && CAPABILITIES.filter((r) => r.test(text)).length >= 2;
}
const minutes = Number(process.env.MINUTES || 3);
// The length the customer actually asked for, in seconds. A 10 second request used to be rounded up
// to a whole minute and charged as one (2026-12-08), so seconds is the number that drives the plan.
const seconds = Number(process.env.SECONDS || 0) || Math.round(minutes * 60);
const mins = seconds / 60;
// 549 characters a spoken minute is what the Egyptian edge voice measures (664 characters ran 72.6
// seconds on a real render). 700 was 27% too generous, so every one minute video came out ~1:16.
const CPM = Number(process.env.SPEECH_CPM || 549);
const voice = process.env.VOICE || 'eg';
const provider = process.env.PLAN_PROVIDER || 'stub';
// The handle is fixed, not model output: a wrong one on screen sends customers nowhere, and the
// channel matters as much as the name. A Telegram handle on a video delivered over WhatsApp points
// the customer at the wrong app (delivered 2026-12-14), so the outro carries the channel the row is
// delivered on. The fetch step writes the row's platform to meta.json before this runs.
const rowPlatform = (() => {
  if (process.env.PLATFORM) return String(process.env.PLATFORM);
  try { return String(JSON.parse(fs.readFileSync('meta.json', 'utf8')).platform || ''); } catch { return ''; }
})();
const HANDLE = rowPlatform === 'whatsapp'
  ? (process.env.WHATSAPP_HANDLE || 'واتساب 201158245756')
  : (process.env.BOT_HANDLE || '@Kafeeelo_bot');
// The stub writes placeholder text. It may only ever produce a plumbing test, so it refuses to run
// for anything that is not a smoke row: a customer must never receive "النقطة الأولى".
if (provider === 'stub' && process.env.ALLOW_STUB !== 'true') {
  console.error('refusing to plan with the stub provider: set PLAN_PROVIDER to the site planner, ' +
    'or set ALLOW_STUB=true for a smoke row only');
  process.exit(3);
}

// 540 characters a spoken minute is what Egyptian Arabic actually measures on edge-tts; see
// SPEECH in schema.mjs for the punctuation-aware estimate the plan is then checked against.
// What the planner is told the video is about. Identical to the request unless it asks for an ad
// about Kafeelo itself, in which case the brief says what the script has to be about.
const topicSent = selfAd ? `${req}\n\n${SELF_AD_BRIEF}` : req;
let prompt = fs.readFileSync('prompt.md', 'utf8')
  .replaceAll('{MINUTES}', String(mins))
  .replaceAll('{TOPIC}', topicSent)
  .replaceAll('{SCENES}', String(Math.max(3, Math.round(mins * 4))))
  .replaceAll('{TOTAL_CHARS}', String(Math.round((seconds * CPM) / 60)));

// A revision note is appended below, so this has to stay assignable: as a const it threw
// "Assignment to constant variable" on the first short one-minute row (2de8fa9a, 2026-12-08) and the
// gate then refused a job whose only problem was that the planner had written too little.
// The length gate in build.mjs asks for one more attempt when the spoken audio came out short. Say so
// plainly, with the measured number, so the planner writes more speech instead of the same plan.
// (The site provider ignores prompt.md and gets the same seconds it always does; only the model
// providers read this.)
if (process.env.LENGTH_REVISE === '1' && Number(process.env.MEASURED_SECONDS) > 0) {
  prompt += '\nملاحظة مهمة: المحاولة السابقة طلعت ' + Math.round(Number(process.env.MEASURED_SECONDS)) +
    ' ثانية كلام والمطلوب ' + Math.round(seconds) + ' ثانية. اكتب كلام أطول، حوالي ' +
    Math.round((seconds * CPM) / 60) + ' حرف في الفيديو كله.';
}

// The stub is for plumbing, never for a customer video. It still has to respect the row's length:
// about four scenes per minute, with voice lines long enough to fill them. A fixed four scenes made
// a two minute request come out nineteen seconds long.
function padTo(text, target) {
  let v = text;
  while (v.length < target) v += ' ' + text;
  if (v.length <= target + 60) return v;
  const cut = v.lastIndexOf(' ', target);
  return v.slice(0, cut > 0 ? cut : target);
}

function stubPlan() {
  const topic = req.slice(0, 40) || 'موضوع';
  const count = Math.max(3, Math.min(40, Math.round(mins * 4)));
  const lines = [
    `أهلاً بيك في كافيلو. النهارده هنتكلم عن ${topic}، وهنشوف أهم حاجة تخليك تفهم الموضوع من أوله لآخره.`,
    `خلينا نبدأ بأول نقطة، وهي إن ${topic} مش موضوع معقد زي ما الناس فاكرة. لو مسكت فيه خطوة خطوة هتلاقي كل حاجة واضحة قدامك.`,
    'تاني حاجة، التنظيم هو الفرق كله. لما تعرف تبدأ منين وتوصل لفين، الوقت اللي بتضيعه بيقل والنتيجة بتبقى أحسن بكتير.',
    'تالت حاجة، جرب بنفسك وما تخافش من الغلط. أول تجربة بتعلّمك أكتر من عشر شرح، والتجربة التانية بتبقى أسهل.',
    'رابع حاجة، خد رأي حد تاني قبل ما تخلص. عين بره الموضوع بتشوف اللي إنت مش شايفه، وده بيوفر عليك وقت كبير.',
    'وفي الآخر، خليك ماشي بخطة واضحة، وراجع اللي عملته كل فترة. اللي بيراجع بيكبر أسرع من اللي بيكرر نفس الغلطة.',
  ];
  const kinds = ['bullets', 'stat', 'quote'];
  const scenes = [{type: 'title', text: topic, sub: 'كافيلو', voice: lines[0]}];
  for (let i = 1; i < count - 1; i++) {
    const kind = kinds[i % kinds.length];
    const voice = lines[i % lines.length];
    if (kind === 'bullets') scenes.push({type: 'bullets', text: 'أهم النقط', items: ['ابدأ بخطوة صغيرة', 'نظّم وقتك', 'راجع النتيجة'], voice});
    else if (kind === 'stat') scenes.push({type: 'stat', text: 'خطوة واحدة', sub: 'بتفرق', voice});
    else scenes.push({type: 'quote', text: 'اللي بيبدأ', sub: 'بيوصل', voice});
  }
  // No handle in the placeholder: the real bot handle has to be confirmed before it is printed on
  // a customer's screen, and this stub must not invent one.
  scenes.push({type: 'outro', text: 'تابعنا', sub: HANDLE, voice: 'تابعنا، وجرب كافيلو بنفسك. ابعتلنا رسالة واطلب فيديو عن أي حاجة.'});
  // Keep the placeholder inside the same spoken-length budget a real plan has to meet, so a smoke
  // row exercises the validator the way a customer row does. Padding is by characters, but the check
  // is punctuation-aware, so the padding is refitted against the estimate rather than assumed.
  const target = seconds;
  const originals = scenes.map((s, i) => s.voice || lines[i % lines.length]);
  let per = Math.round((seconds * CPM) / 60 / scenes.length);
  for (let pass = 0; pass < 6; pass++) {
    scenes.forEach((s, i) => { s.voice = padTo(originals[i], per); });
    const est = estimatePlanSeconds({scenes});
    if (Math.abs(est - target) <= target * 0.08) break;
    per = Math.max(40, Math.round(per * (target / est)));
  }
  return {title: topic, voice, gender: 'female', scenes};
}

// The product's own planner: the site holds the model key, so the worker asks it and never holds
// one. Same shared secret as the outcome hook. Returns the plan in the shape ya_video_set_scenes
// takes, or throws with the status and the body so a failure is readable from the run log.
async function callSitePlan(attempt = 0) {
  const url = process.env.SITE_PLAN_URL ||
    (process.env.SITE_HOOK_URL ? new URL('/api/video/plan', process.env.SITE_HOOK_URL).origin + '/api/video/plan' : '');
  // The hook secret is the documented auth. Until it is installed on the repo, fall back to the
  // worker key, which the same host already accepts for delivery.
  const key = process.env.SITE_HOOK_KEY || process.env.VIDEO_WORKER_KEY || '';
  if (!url) throw new Error('SITE_PLAN_URL is not set and cannot be derived from SITE_HOOK_URL');
  if (!key) throw new Error('neither SITE_HOOK_KEY nor VIDEO_WORKER_KEY is set');
  const r = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'x-video-hook': key},
    body: JSON.stringify({job_id: process.env.JOB_ID || '', topic: topicSent + (selfAd && attempt ? SELF_AD_RETRY : ''), minutes, seconds, voice}),
    signal: AbortSignal.timeout(60000),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`plan endpoint ${r.status}: ${text.slice(0, 300)}`);
  let j;
  try { j = JSON.parse(text); } catch { throw new Error(`plan endpoint returned non-JSON: ${text.slice(0, 200)}`); }
  if (j && j.ok === false) throw new Error(`plan endpoint refused: ${JSON.stringify(j).slice(0, 400)}`);
  const got = unwrapPlan(j);
  if (!got) throw new Error(`plan endpoint returned no scenes array; body starts: ${text.slice(0, 600)}`);
  return got;
}

// The endpoint may wrap the plan or hand scenes back as a string. Accept the shapes we can
// name, and return null so the caller can report exactly what arrived.
function unwrapPlan(j) {
  const cands = [j, j && j.plan, j && j.data, j && j.result, j && j.video,
    j && j.data && j.data.plan, j && j.data && j.data.video];
  for (const c of cands) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) continue;
    let s = c.scenes;
    if (typeof s === 'string') { try { s = JSON.parse(s); } catch { s = null; } }
    if (Array.isArray(s) && s.length) return {...c, scenes: s};
  }
  return null;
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

async function generate(attempt = 0) {
  if (provider === 'stub') return stubPlan();
  if (provider === 'site') return callSitePlan(attempt);
  if (attempt) prompt += '\n' + SELF_AD_RETRY;
  let lastErr;
  for (let i = 0; i < 2; i++) {
    try { return parse(await callModel()); } catch (e) { lastErr = e; }
  }
  console.error('model failed: ' + lastErr.message);
  process.exit(1);
}

let plan = await generate(0);
// A self-ad that names Kafeelo but talks about something else is still the wrong ad. Ask once more
// with the brief spelled out, and if it still misses, fail the row: the customer must not be sent an
// ad for another product.
if (selfAd && !onTopicSelfAd(plan)) {
  console.log('self-ad request: the plan is not about what Kafeelo does, asking the planner once more with the brief');
  const retry = await generate(1);
  if (onTopicSelfAd(retry)) plan = retry;
  else {
    console.error('INVALID plan: the request asked for an ad about Kafeelo, but the script is about something else');
    process.exit(2);
  }
}
plan.voice = plan.voice || voice;
// Whatever the planner wrote, the outro carries the real handle.
const outro = [...(Array.isArray(plan.scenes) ? plan.scenes : [])].reverse().find((x) => x && x.type === 'outro');
if (outro) { outro.sub = HANDLE; console.log(`outro carries ${HANDLE} for ${rowPlatform || 'an unknown channel'}`); }
const errs = validatePlan(plan, mins);
if (errs.length) { console.error('INVALID plan', errs); process.exit(2); }
// Length is reported, never fatal: the customer gets the video they paid for and the run log says
// how far off it is. The measured audio after TTS is the number that counts.
const warn = speechWarning(plan, mins);
if (warn) console.log(`::warning::${warn}`);
// Text that will not fit at its natural size is shrunk by the layout, so it still ships; the log says
// which scene so the prompt can be tightened instead of the customer getting a squashed stat.
for (const w of layoutWarnings(plan)) console.log(`::warning::${w}`);
fs.writeFileSync('scenes.json', JSON.stringify(plan, null, 1));
console.log(`plan ok: ${plan.scenes.length} scenes, provider=${provider}`);
