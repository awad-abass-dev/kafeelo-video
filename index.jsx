import React from 'react';
import {registerRoot, Composition, AbsoluteFill, Sequence, Audio, staticFile, useCurrentFrame, interpolate, spring, useVideoConfig} from 'remotion';
import scenes from './plan.json';
const FPS=30;
const font='"Noto Sans Arabic","Noto Sans",sans-serif';
// A handle like @Kafeelo_bot inside an RTL paragraph gets bidi-reordered and the @ jumps to the
// end. Anything without Arabic letters is isolated as one left-to-right run so it renders as typed.
const iso=(t)=>{const x=String(t==null?'':t);return /[\u0600-\u06FF]/.test(x)?x:`\u2066${x}\u2069`;};
const Scene=({s})=>{
 const f=useCurrentFrame(); const {fps}=useVideoConfig();
 const pop=spring({frame:f,fps,config:{damping:14}});
 const op=interpolate(f,[0,12],[0,1],{extrapolateRight:'clamp'});
 const bg={background:'linear-gradient(135deg,#0f172a,#1e3a8a)',color:'#fff',direction:'rtl',fontFamily:font,justifyContent:'center',alignItems:'center'};
 return <AbsoluteFill style={bg}>
  <div style={{opacity:op,transform:`scale(${0.8+0.2*pop})`,textAlign:'center'}}>
   <div style={{fontSize:s.type==='stat'?300:(s.text.length>16?116:s.text.length>10?150:190),fontWeight:800,lineHeight:1.15}}>{iso(s.text)}</div>
   {s.sub&&<div style={{fontSize:72,marginTop:36,color:'#93c5fd'}}>{iso(s.sub)}</div>}
   {s.items&&s.items.map((it,i)=>{const o=interpolate(f,[20+i*20,35+i*20],[0,1],{extrapolateLeft:'clamp',extrapolateRight:'clamp'});return <div key={i} style={{fontSize:86,margin:'26px 0',opacity:o,transform:`translateX(${(1-o)*80}px)`}}>• {iso(it)}</div>})}
  </div>
 </AbsoluteFill>;
};
const Video=()=>{let from=0;return <AbsoluteFill>{scenes.scenes.map((s,i)=>{const d=s.frames;const el=<Sequence key={i} from={from} durationInFrames={d}><Scene s={s}/>{s.audio&&<Audio src={staticFile(s.audio)}/>}</Sequence>;from+=d;return el;})}</AbsoluteFill>};
const total=scenes.scenes.reduce((a,s)=>a+s.frames,0);
registerRoot(()=><Composition id="V" component={Video} durationInFrames={total} fps={FPS} width={1920} height={1080}/>);
