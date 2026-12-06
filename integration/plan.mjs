// Model call for the request path. Same providers as make-plan.mjs, callable from a function.
import fs from 'node:fs';
import {validatePlan} from '../schema.mjs';

const PROMPT = () => fs.readFileSync(new URL('../prompt.md', import.meta.url), 'utf8');

export async function makePlan(topic, minutes) {
  const provider = process.env.PLAN_PROVIDER || 'stub';
  const prompt = PROMPT().replaceAll('{MINUTES}', String(minutes)).replaceAll('{TOPIC}', topic).replaceAll('{SCENES}', String(Math.round(minutes * 4)));
  if (provider === 'stub') {
    return {title: topic.slice(0, 40), voice: 'eg', gender: 'female', scenes: [
      {type: 'title', text: topic.slice(0, 60), sub: 'كافيلو', voice: `أهلاً بيك. النهارده هنتكلم عن ${topic}.`},
      {type: 'bullets', text: 'أهم النقط', items: ['النقطة الأولى', 'النقطة التانية', 'النقطة التالتة'], voice: 'خلينا نشوف أهم النقط.'},
      {type: 'stat', text: '٣ دقايق', sub: 'وخلاص', voice: 'كل ده في تلات دقايق بس.'},
      {type: 'outro', text: 'تابعنا', sub: '@Kafeeelo_bot', voice: 'تابعنا وجرب كافيلو.'},
    ]};
  }
  const url = provider === 'groq' ? 'https://api.groq.com/openai/v1/chat/completions'
    : `https://api.cloudflare.com/client/v4/accounts/${process.env.CF_ACCOUNT_ID}/ai/v1/chat/completions`;
  const model = provider === 'groq' ? (process.env.GROQ_MODEL || 'openai/gpt-oss-120b') : (process.env.CF_MODEL || '@cf/meta/llama-3.1-8b-instruct');
  const key = provider === 'groq' ? process.env.GROQ_KEY : process.env.CF_KEY;
  const r = await fetch(url, {
    method: 'POST', headers: {Authorization: `Bearer ${key}`, 'Content-Type': 'application/json'},
    body: JSON.stringify({model, temperature: 0.6, response_format: {type: 'json_object'},
      messages: [{role: 'system', content: 'رد بـ JSON فقط.'}, {role: 'user', content: prompt}]}),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`${provider} ${r.status}`);
  const txt = j.choices?.[0]?.message?.content || '';
  return JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1));
}
