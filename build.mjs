// node build.mjs <scenes.json> -> writes plan.json + public/*.mp3 with frame counts.
import fs from 'node:fs'; import {execFileSync} from 'node:child_process';
import {validatePlan} from './schema.mjs'; import {synth} from './tts/index.mjs';
const [,,inp,minutes='3']=process.argv; const provider=process.env.TTS_PROVIDER||'edge';
const plan=JSON.parse(fs.readFileSync(inp,'utf8'));
const errs=validatePlan(plan,+minutes); if(errs.length){console.error('INVALID',errs);process.exit(2);}
fs.mkdirSync('public',{recursive:true});
for(let i=0;i<plan.scenes.length;i++){
  const s=plan.scenes[i]; let sec;
  const f=await synth(provider,s.voice,`public/s${i}.mp3`,{voice:plan.voice||'eg',gender:plan.gender||'female'});
  if(f){ s.audio=`s${i}.mp3`; sec=parseFloat(execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',f]).toString());}
  else sec=Math.max(4,s.voice.length/9.4); // no voice: on-screen text only, reading time
  s.frames=Math.round((sec+0.6)*30);
}
fs.writeFileSync('plan.json',JSON.stringify(plan));
console.log('total sec',plan.scenes.reduce((a,s)=>a+s.frames,0)/30);
