// node build.mjs <scenes.json> [minutes] -> writes plan.json + public/*.mp3 (or .wav) with frame counts.
// Speech is paced and retried, and a refusal falls back rather than failing the job: see tts/speak.mjs.
import fs from 'node:fs'; import path from 'node:path'; import {execFileSync} from 'node:child_process';
import {validatePlan, estimatePlanSeconds} from './schema.mjs'; import {speakAll, summaryLine} from './tts/speak.mjs';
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

if(provider==='none'){
  plan.scenes.forEach((s)=>{s.frames=silentFrames(s);});
} else {
  const speech=await speakAll(plan,{
    provider,
    fallback:process.env.TTS_FALLBACK_PROVIDER||'',
    voice:plan.voice||'eg', gender:plan.gender||'female', style:plan.style||process.env.TTS_STYLE||'',
    outPath:(i)=>`public/s${i}.mp3`,
    log:(line)=>console.log(line),
  });
  let spoken=0;
  for(const r of speech.scenes){
    const s=plan.scenes[r.index];
    if(r.file){s.audio=path.basename(r.file);const sec=spokenSeconds(r.file);spoken+=sec;s.speechSec=sec;s.frames=Math.round((sec+0.6)*30);}
    else s.frames=silentFrames(s);
  }
  // المدة المطلوبة هي الحكم: كل مشهد كان بياخد 0.6 ثانية padding، فطلب 10 ثواني بـ5 مشاهد
  // طلع 15.03 ثانية (اختبار حقيقي 2026-12-08، ffprobe). بنقص الـpadding الأول، والباقي
  // بناخده من آخر المشاهد (كروت ثابتة) من غير ما نقص كلام في نص المشهد.
  {
    // SECONDS مش مضمون إنه بيوصل للخطوة دي: رن حقيقي طلب 10 ثواني وطلع 14.03 لأن build.mjs
    // قري minutes=1 ومشافش seconds.txt. فبنقرا الملف بنفسه بدل ما نفترض متغير بيئة.
    const secTxt=Number((fs.existsSync('seconds.txt')?fs.readFileSync('seconds.txt','utf8'):'').trim())||0;
    const targetSec=Number(process.env.SECONDS||0)||secTxt||Number(minutes)*60;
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
  // sentences and 137 s of short ones on edge-tts, because every full stop is a pause. So the
  // length the plan predicted is checked against the audio that actually exists, and a plan whose
  // spoken length drifts more than the band allows says so in the log.
  const chars=speech.scenes.reduce((n,r)=>n+plan.scenes[r.index].voice.trim().length,0);
  const rate=spoken?chars/spoken*60:0;
  const ratio=spoken/(Number(minutes)*60);
  speech.audioSeconds=Number(spoken.toFixed(2));
  speech.chars=chars;
  speech.charsPerMinute=Math.round(rate);
  speech.lengthRatio=Number(ratio.toFixed(2));
  speech.predictedSeconds=Number(predicted.toFixed(2));
  console.log(`speech length: ${spoken.toFixed(1)}s of audio for ${minutes} min requested ` +
    `(${chars} chars, ${rate.toFixed(0)} chars/min, ${ratio.toFixed(2)}x)`);
  if(ratio<0.8||ratio>1.3) console.log(`::warning::spoken length is ${ratio.toFixed(2)}x the requested ${minutes} min`);
  // The fallback rate is the number that says whether the site's voice is holding up.
  fs.writeFileSync('speech.json',JSON.stringify(speech,null,1));
  console.log(summaryLine(speech));
  if(process.env.GITHUB_STEP_SUMMARY){
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,`### ${summaryLine(speech)}\n\n`+
      speech.scenes.map((r)=>`- scene ${r.index+1}: ${r.provider}${r.fellBack?' (fallback)':''}, ${r.attempts} call(s), waited ${(r.waitedMs/1000).toFixed(0)}s`).join('\n')+'\n');
  }
}
fs.writeFileSync('plan.json',JSON.stringify(plan));
console.log('total sec',plan.scenes.reduce((a,s)=>a+s.frames,0)/30);
