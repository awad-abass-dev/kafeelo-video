import React from 'react';
import {registerRoot, Composition, AbsoluteFill, Sequence, Audio, staticFile, useCurrentFrame, interpolate, spring, useVideoConfig} from 'remotion';
import {loadFont} from '@remotion/fonts';
import scenes from './plan.json';
import {sceneLayout, FRAME} from './fit.mjs';
const FPS=30;
// 2026-12-14: الخط كان بيتجاب من خطوط النظام (Noto Sans Arabic) اللي بتتسطّب في الـworkflow.
// لو الصورة اتغيرت أو الحزمة اتشالت، العربي بيطلع مربعات فاضية في فيديو بيوصل لعميل.
// فبنحمّل خط المستودع نفسه (fonts/Cairo.ttf) زي brand.jsx بالظبط، والنظام يبقى احتياطي بس.
loadFont({family: 'Cairo', url: staticFile('fonts/Cairo.ttf'), weight: '700'});
loadFont({family: 'Cairo', url: staticFile('fonts/Cairo.ttf'), weight: '900'});
const font='"Cairo","Noto Sans Arabic","Noto Sans",sans-serif';
// A handle like @Kafeelo_bot inside an RTL paragraph gets bidi-reordered and the @ jumps to the
// end. Anything without Arabic letters is isolated as one left-to-right run so it renders as typed.
const iso=(t)=>{const x=String(t==null?'':t);return /[\u0600-\u06FF]/.test(x)?x:`\u2066${x}\u2069`;};
const Scene=({s})=>{
 const f=useCurrentFrame(); const {fps}=useVideoConfig();
 const pop=spring({frame:f,fps,config:{damping:14}});
 const op=interpolate(f,[0,12],[0,1],{extrapolateRight:'clamp'});
 const bg={background:'linear-gradient(135deg,#0f172a,#1e3a8a)',color:'#fff',direction:'rtl',fontFamily:font,justifyContent:'center',alignItems:'center'};
 // Every size here is measured against the frame by fit.mjs, never assumed. A stat used to be drawn
 // at a flat 300px whatever it said, so "النيل مصدر الطاقة والاقتصاد" wrapped to three lines and was
 // cut off at both edges of a delivered video (2026-12-07, row 1de9a5de).
 const items=Array.isArray(s.items)?s.items:[];
 const headMax=s.type==='stat'?300:s.type==='title'?210:180;
 const {head,sub:subSize,item}=sceneLayout(s,{headMax});
 return <AbsoluteFill style={bg}>
  <div style={{opacity:op,transform:`scale(${0.8+0.2*pop})`,textAlign:'center',width:FRAME.safeWidth,maxWidth:'92%'}}>
   <div style={{fontSize:head,fontWeight:800,lineHeight:1.15,overflowWrap:'break-word'}}>{iso(s.text)}</div>
   {s.sub&&<div style={{fontSize:subSize,marginTop:36,color:'#93c5fd',lineHeight:1.2}}>{iso(s.sub)}</div>}
   {/* lineHeight is set here on purpose: fit.mjs sizes the list at LINE_HEIGHT (1.15) per item, and
       without it the browser used the font's own line box (about 1.8em for Noto Sans Arabic), so a
       five-bullet scene rendered ~37% taller than the arithmetic and the heading was clipped off the
       top of a delivered one-minute video (row e28aea86, 20s, 2026-12-08). */}
   {items.map((it,i)=>{const o=interpolate(f,[20+i*20,35+i*20],[0,1],{extrapolateLeft:'clamp',extrapolateRight:'clamp'});return <div key={i} style={{fontSize:item,lineHeight:1.15,margin:'26px 0',opacity:o,transform:`translateX(${(1-o)*80}px)`}}>• {iso(it)}</div>})}
  </div>
 </AbsoluteFill>;
};
const Video=()=>{let from=0;return <AbsoluteFill>{scenes.scenes.map((s,i)=>{const d=s.frames;const el=<Sequence key={i} from={from} durationInFrames={d}><Scene s={s}/>{s.audio&&<Audio src={staticFile(s.audio)}/>}</Sequence>;from+=d;return el;})}</AbsoluteFill>};
const total=scenes.scenes.reduce((a,s)=>a+s.frames,0);
registerRoot(()=><Composition id="V" component={Video} durationInFrames={total} fps={FPS} width={1920} height={1080}/>);
