// node build.mjs <scenes.json> [minutes] -> writes plan.json + public/*.mp3 (or .wav) with frame counts.
// Speech is paced and retried, and a refusal falls back rather than failing the job: see tts/speak.mjs.
// The spoken length is gated here, not warned about: see length.mjs and the loop below.
import fs from 'node:fs'; import path from 'node:path'; import {execFileSync} from 'node:child_process';
import {validatePlan, estimatePlanSeconds} from './schema.mjs'; import {speakAll, summaryLine} from './tts/speak.mjs';
import {LENGTH, FLOOR, MAX_EXTENSIONS, lengthVerdict, trimPlan, extensionScene, projectedFileSeconds} from './length.mjs';
import {sceneLayout, FRAME} from './fit.mjs';
const [,,inp,minutes='3']=process.argv; const provider=process.env.TTS_PROVIDER||'site';
const plan=JSON.parse(fs.readFileSync(inp,'utf8'));
const errs=validatePlan(plan,+minutes); if(errs.length){console.error('INVALID',errs);process.exit(2);}
fs.mkdirSync('public',{recursive:true});

// No voice: on-screen text only, timed by reading speed.
const silentFrames=(s)=>Math.round((Math.max(4,s.voice.length/9.4)+0.6)*30);
const spokenSeconds=(file)=>parseFloat(execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',file]).toString());

// The estimate the plan was checked against, so the run log carries prediction next to the audio.
const predicted=estimatePlanSeconds(plan);
console.log(`predicted speech: ~${Math.round(predicted)}s for ${minutes} min requested`);

// SECONDS is not guaranteed to reach this step: a real run asked for 10 seconds and read minutes=1
// because seconds.txt was there and the variable was not. Read the file, do not assume.
const secTxt=Number((fs.existsSync('seconds.txt')?fs.readFileSync('seconds.txt','utf8'):'').trim())||0;
const targetSec=Number(process.env.SECONDS||0)||secTxt||Number(minutes)*60;

if(provider==='none'){
  plan.scenes.forEach((s)=>{s.frames=silentFrames(s);});
  fs.writeFileSync('plan.json',JSON.stringify(plan));
  console.log('total sec',plan.scenes.reduce((a,s)=>a+s.frames,0)/30);
  process.exit(0);
}

let spoken=0;

// One more planner attempt, only when the audio came out too short: extra speech has to come from
// the planner, never from repeating a sentence here. Returns true only if the plan file changed and
// still validates.
function replan(){
  // The site provider writes the script itself and ignores prompt.md, so asking it again with a
  // longer request returns the same short script (a one-minute row came back 44.6s twice on
  // 2026-12-08). There is nothing to ask, and the gate must say so rather than pretend it tried.
  if((process.env.PLAN_PROVIDER||'')==='site'){
    console.log('length: the site planner writes the script and takes no longer request, so it cannot be asked again; extending the plan from its own material instead');
    return false;
  }
  if(!fs.existsSync('topic.txt')){ console.log('length: no topic.txt, so the planner cannot be asked again'); return false; }
  const env={...process.env, REQUEST_TEXT:fs.readFileSync('topic.txt','utf8').trim(), MINUTES:String(minutes),
    SECONDS:String(targetSec), LENGTH_REVISE:'1', MEASURED_SECONDS:String(spoken)};
  try{ execFileSync(process.execPath,['make-plan.mjs'],{env,stdio:'inherit'}); }
  catch(e){ console.log('length: the planner could not be asked again'); return false; }
  let next=null;
  try{ next=JSON.parse(fs.readFileSync(inp,'utf8')); }catch(e){ console.log('length: the second plan is not readable'); return false; }
  const bad=next?validatePlan(next,+minutes):['no plan'];
  if(bad.length){ console.log('length: the second plan did not validate: '+bad.join('; ')); return false; }
  plan.scenes=next.scenes;
  if(next.title) plan.title=next.title;
  if(next.voice) plan.voice=next.voice;
  if(next.gender) plan.gender=next.gender;
  return true;
}

// What the customer receives is the audio plus the 0.6 s pad each scene keeps, so that is the number
// the gate judges. Measuring only the audio called a 56.1 s video "0.895x of 60 s" on a real run
// (39c78ab1) when the delivered file was 0.935x, inside the band.
// Judged on the file the frame plan will actually produce, padding trimmable and speech not (length.mjs).
const projectedSeconds=(audio,nScenes)=>projectedFileSeconds(audio,nScenes,targetSec);

// Speak, measure the audio that actually exists, and drive it into the band before rendering.
// Inside 10% renders. Outside that, the script is trimmed (long) or the planner is asked again
// (short), and the audio is measured again. Outside 20% the job stops: a ten-second clip for a
// one-minute request is not a video, it is a refund with extra steps.
const reuse={};
let speech=null, adjustments=0, extensions=0;

// A short script cannot be trimmed into shape, and the site planner takes no longer request, so the
// only honest way to reach the length the customer paid for is to say more of what the plan already
// carries: one scene at a time, validated and layout-checked before it is kept, never more than the
// plan's own material allows. Returns true only if a scene was added and the plan still validates.
const usedItems=[];
function extendFromOwnMaterial(){
  if(extensions>=MAX_EXTENSIONS){ console.log('length: no more scenes to add from the plan\u2019s own material'); return false; }
  const projected=projectedSeconds(spoken,plan.scenes.length);
  const missing=targetSec*FLOOR-projected;
  const chars=plan.scenes.reduce((n,s)=>n+((s.speechSec!=null&&s.voice)?s.voice.trim().length:0),0);
  const cps=spoken>0&&chars>0?chars/spoken:0;
  const ext=extensionScene(plan,{missingSec:missing,charsPerSecond:cps,used:usedItems});
  if(!ext.scene){ console.log('length: cannot extend the plan: '+ext.reason); return false; }
  let at=plan.scenes.length;
  for(let i=plan.scenes.length-1;i>=0;i--) if(plan.scenes[i]&&plan.scenes[i].type==='outro'){ at=i; break; }
  plan.scenes.splice(at,0,ext.scene);
  const bad=validatePlan(plan,+minutes);
  const L=sceneLayout(ext.scene,{headMax:180});
  if(bad.length||L.height>FRAME.safeHeight+200){
    plan.scenes.splice(at,1);
    console.log('length: cannot extend the plan: '+(bad.length?bad.join('; '):`the added scene needs ${Math.round(L.height)}px`));
    return false;
  }
  // The scenes after the insertion point moved one along; the audio already spoken is still theirs.
  const moved={};
  for(const [k,v] of Object.entries(reuse)){ const i=Number(k); moved[i>=at?i+1:i]=v; }
  for(const k of Object.keys(reuse)) delete reuse[k];
  Object.assign(reuse,moved);
  usedItems.push(...ext.items);
  extensions++;
  console.log(`length: added a scene of the plan's own material at scene ${at+1} (${ext.items.length} item(s)), measuring again`);
  return true;
}
// A voice that will not speak after its retries is an honest failure, not a reason to swap speakers:
// speak.mjs throws rather than mixing voices, so the reason is written where the row can carry it.
try {
for(;;){
  speech=await speakAll(plan,{
    provider,
    fallback:process.env.TTS_FALLBACK_PROVIDER||'',
    voice:plan.voice||'eg', gender:plan.gender||'female', style:plan.style||process.env.TTS_STYLE||'',
    outPath:(i)=>`public/s${i}.mp3`,
    reuse,
    log:(line)=>console.log(line),
  });
  spoken=0;
  for(const r of speech.scenes){
    const s=plan.scenes[r.index];
    if(r.file){
      s.audio=path.basename(r.file);
      const sec=spokenSeconds(r.file);
      spoken+=sec; s.speechSec=sec;
      reuse[r.index]={file:r.file,provider:r.provider};
    } else s.speechSec=null;
  }
  const projected=projectedSeconds(spoken,plan.scenes.length);
  const v=lengthVerdict(projected,targetSec);
  console.log(`spoken length: ${spoken.toFixed(1)}s of audio for ${targetSec}s requested ` +
    `(video ${projected.toFixed(1)}s, ${v.ratio}x, ${v.state})`);
  if(v.state==='ok'||adjustments>=LENGTH.maxAdjustments) break;
  adjustments++;
  if(v.deltaSec<0){
    // Short. Trimming can only remove speech, so it is never the answer here: ask the planner once
    // more when the provider can be asked, and otherwise extend the plan from its own material.
    const asked=replan();
    if(asked){ for(const k of Object.keys(reuse)) delete reuse[k]; console.log(`length: asked the planner for more speech (adjustment ${adjustments}), measuring again`); }
    else if(extendFromOwnMaterial()){ /* the extension logs itself */ }
    else break;
  } else {
    const {changed}=trimPlan(plan,{targetSec,measuredSec:spoken});
    if(!changed.length){ console.log('length: nothing left to trim'); break; }
    for(const i of changed) delete reuse[i];
    console.log(`length: trimmed ${changed.length} line(s) toward ${targetSec}s (adjustment ${adjustments}), measuring again`);
  }
}

} catch(e){
  console.error('::error::speech stopped: '+e.message);
  try{ fs.writeFileSync('stage.txt','tts'); }catch{}
  try{ fs.writeFileSync('error.txt',String(e.message).slice(0,180)); }catch{}
  process.exit(4);
}

const verdict=lengthVerdict(projectedSeconds(spoken,plan.scenes.length),targetSec);
if(!verdict.deliverable){
  console.error(`::error::length unreachable: ${spoken.toFixed(1)}s of audio for ${targetSec}s requested (${verdict.ratio}x) after ${adjustments} adjustment(s)`);
  console.error('length: not rendering, and not delivering, a video this far from the length that was paid for');
  // The site owns the customer notice, so name the stage: a refusal about length is not a speech
  // failure, and the customer should be told the length could not be met, not that the voice broke.
  try{ fs.writeFileSync('stage.txt','length'); }catch(e){ /* the notice still goes out */ }
  // So the row can say why it failed instead of carrying an empty error. Numbers only: this file is
  // read by the worker, never by the customer.
  try{ fs.writeFileSync('error.txt',
    `length unreachable: ${spoken.toFixed(1)}s of audio for ${targetSec}s requested (${verdict.ratio}x) after ${adjustments} adjustment(s)`); }catch(e){ /* the stage still says it */ }
  process.exit(5);
}
if(verdict.state!=='ok'){
  console.log(`::warning::length is ${verdict.ratio}x the requested ${targetSec}s: outside the 10% band, inside the 20% delivery limit`);
}

// The layout is measured before anything is rendered: a scene whose text block cannot fit the frame
// is refused here, with a stage of its own, instead of rendering a clipped frame the guard has to
// catch. Five bullets plus a heading was ~1280px of text in a 1080px frame on 2026-12-08.
{
  const over=[];
  plan.scenes.forEach((s,i)=>{ const L=sceneLayout(s,{headMax:s.type==='stat'?300:s.type==='title'?210:180});
    if(L.height>FRAME.safeHeight+200) over.push(`scene ${i}: text block ${Math.round(L.height)}px`); });
  if(over.length){
    console.error('::error::layout does not fit: '+over.join('; '));
    try{ fs.writeFileSync('stage.txt','layout'); }catch(e){}
    try{ fs.writeFileSync('error.txt',('layout does not fit: '+over.join('; ')).slice(0,180)); }catch(e){}
    process.exit(7);
  }
}

// Frames come from the audio that survived the gate.
for(const s of plan.scenes){ s.frames=s.speechSec!=null?Math.round((s.speechSec+0.6)*30):silentFrames(s); }

// المدة المطلوبة هي الحكم: كل مشهد كان بياخد 0.6 ثانية padding، فطلب 10 ثواني بـ5 مشاهد
// طلع 15.03 ثانية (اختبار حقيقي 2026-12-08، ffprobe). بنقص الـpadding الأول، والباقي
// بناخده من آخر المشاهد (كروت ثابتة) من غير ما نقص كلام في نص المشهد.
{
  const wantFrames=Math.round(targetSec*30);
  let total=plan.scenes.reduce((a,s)=>a+s.frames,0);
  if(total>wantFrames){
    for(const s of plan.scenes){ if(s.audio) s.frames=Math.max(15,s.frames-14); }
    total=plan.scenes.reduce((a,s)=>a+s.frames,0);
    let over=total-wantFrames;
    for(let i=plan.scenes.length-1;i>=0&&over>0;i--){
      const s=plan.scenes[i];
      const keep=Math.max(6,Math.round((s.speechSec||1)*0.5*30));
      const cut=Math.min(over,s.frames-keep);
      if(cut>0){s.frames-=cut;over-=cut;}
    }
    // الضمانة الأخيرة: الملف المسلَّم لازم يساوي المدة المطلوبة، مش يقرب منها.
    let left=plan.scenes.reduce((a,s)=>a+s.frames,0)-wantFrames;
    for(let i=plan.scenes.length-1;i>=0&&left>0;i--){
      const s=plan.scenes[i]; const cut=Math.min(left,s.frames-6);
      if(cut>0){s.frames-=cut;left-=cut;}
    }
    // القص بيسيب الملف أقصر شوية (9.77 لطلب 10) لأن آخر مشهد ليه حد أدنى. الفرق بيضاف
    // لآخر مشهد عشان المدة تطلع مساوية للمطلوب بالظبط من الناحيتين.
    total=plan.scenes.reduce((a,s)=>a+s.frames,0);
    if(total<wantFrames){const last=plan.scenes[plan.scenes.length-1];last.frames+=wantFrames-total;total=wantFrames;}
    console.log(`length fitted: ${(total/30).toFixed(2)}s for ${targetSec}s requested`);
  }
}

// Characters per minute is not one number: the same 809 characters came out as 79 s of long
// sentences and 137 s of short ones on edge-tts, because every full stop is a pause. The rate here
// is measured from the audio that exists, and the length gate above is what acts on it.
const chars=speech.scenes.reduce((n,r)=>n+plan.scenes[r.index].voice.trim().length,0);
const rate=spoken?chars/spoken*60:0;
const ratio=spoken/targetSec;
speech.audioSeconds=Number(spoken.toFixed(2));
speech.chars=chars;
speech.charsPerMinute=Math.round(rate);
speech.lengthRatio=Number(ratio.toFixed(2));
speech.predictedSeconds=Number(predicted.toFixed(2));
speech.targetSeconds=targetSec;
speech.lengthState=verdict.state;
speech.lengthAdjustments=adjustments;
console.log(`speech length: ${spoken.toFixed(1)}s of audio for ${minutes} min requested ` +
  `(${chars} chars, ${rate.toFixed(0)} chars/min, ${ratio.toFixed(2)}x)`);
// The fallback rate is the number that says whether the site's voice is holding up.
fs.writeFileSync('speech.json',JSON.stringify(speech,null,1));
console.log(summaryLine(speech));
if(process.env.GITHUB_STEP_SUMMARY){
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,`### ${summaryLine(speech)}\n\n`+
    `length: ${spoken.toFixed(1)}s of ${targetSec}s requested (${ratio.toFixed(2)}x, ${verdict.state}, ${adjustments} adjustment(s))\n\n`+
    speech.scenes.map((r)=>`- scene ${r.index+1}: ${r.provider}${r.fellBack?' (fallback)':''}, ${r.attempts} call(s), waited ${(r.waitedMs/1000).toFixed(0)}s`).join('\n')+'\n');
}
fs.writeFileSync('plan.json',JSON.stringify(plan));
console.log('total sec',plan.scenes.reduce((a,s)=>a+s.frames,0)/30);
