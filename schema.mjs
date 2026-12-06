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
