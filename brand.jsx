import React from 'react';
import {registerRoot, Composition, AbsoluteFill, Sequence, Audio, staticFile, useCurrentFrame, useVideoConfig, interpolate, spring} from 'remotion';
import {loadFont} from '@remotion/fonts';
import plan from './plan.json';
import {fitFontSize, fitItems} from './fit.mjs';

loadFont({family: 'Cairo', url: staticFile('fonts/Cairo.ttf'), weight: '700'});
loadFont({family: 'Cairo', url: staticFile('fonts/Cairo.ttf'), weight: '900'});

// Same bidi guard as index.jsx: an @handle must not be reordered by the RTL paragraph.
const iso=(t)=>{const x=String(t==null?'':t);return /[\u0600-\u06FF]/.test(x)?x:`\u2066${x}\u2069`;};
// Brand renders 1080x1080, so its safe box is smaller than index.jsx's.
const SAFE = {safeWidth: 900, safeHeight: 700};
const ACCENT = '#FF6B00';
const BG = '#0A0A0A';
const font = '"Cairo","Noto Sans Arabic",sans-serif';

const Glow = () => {
  const f = useCurrentFrame();
  const {durationInFrames} = useVideoConfig();
  const t = f / durationInFrames;
  return (
    <AbsoluteFill style={{overflow: 'hidden'}}>
      <div style={{position: 'absolute', width: 1400, height: 1400, left: -400 + Math.sin(t * Math.PI * 2) * 120, top: -500 + Math.cos(t * Math.PI * 2) * 80, background: `radial-gradient(circle, ${ACCENT}55 0%, transparent 62%)`, filter: 'blur(30px)'}} />
      <div style={{position: 'absolute', width: 1200, height: 1200, right: -500, bottom: -520, background: `radial-gradient(circle, ${ACCENT}33 0%, transparent 65%)`, filter: 'blur(40px)'}} />
      {[0, 1, 2].map((i) => (
        <div key={i} style={{position: 'absolute', top: 0, bottom: 0, width: 2, right: 160 + i * 300 + Math.sin((t + i / 3) * Math.PI * 2) * 60, background: `linear-gradient(180deg, transparent, ${ACCENT}66, transparent)`, opacity: 0.5}} />
      ))}
    </AbsoluteFill>
  );
};

const Bar = () => {
  const f = useCurrentFrame();
  const {durationInFrames} = useVideoConfig();
  return (
    <div style={{position: 'absolute', bottom: 0, right: 0, height: 10, width: `${(f / durationInFrames) * 100}%`, background: ACCENT}} />
  );
};

const Scene = ({s}) => {
  const f = useCurrentFrame();
  const {fps} = useVideoConfig();
  const pop = spring({frame: f, fps, config: {damping: 13, mass: 0.7}});
  const fade = interpolate(f, [0, 10], [0, 1], {extrapolateRight: 'clamp'});
  const sweep = interpolate(f, [8, 26], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const base = {direction: 'rtl', fontFamily: font, color: '#fff', textAlign: 'center'};

  if (s.type === 'title') {
    return (
      <AbsoluteFill style={{justifyContent: 'center', alignItems: 'center', padding: 80}}>
        <div style={{...base, opacity: fade, transform: `scale(${0.86 + 0.14 * pop})`}}>
          <div style={{fontSize: fitFontSize(s.text, {max: 200, min: 52, ...SAFE, safeHeight: 560}), fontWeight: 900, lineHeight: 1, letterSpacing: -4, overflowWrap: 'break-word'}}>{s.text}</div>
          <div style={{height: 16, width: `${sweep * 78}%`, background: ACCENT, margin: '26px auto 0', borderRadius: 8}} />
          {s.sub && <div style={{fontSize: fitFontSize(s.sub, {max: 62, min: 34, safeWidth: 880, safeHeight: 120}), fontWeight: 700, marginTop: 34, color: '#fff', opacity: sweep}}>{iso(s.sub)}</div>}
        </div>
      </AbsoluteFill>
    );
  }
  if (s.type === 'stat') {
    return (
      <AbsoluteFill style={{justifyContent: 'center', alignItems: 'center', padding: 80}}>
        <div style={{...base}}>
          <div style={{fontSize: fitFontSize(s.text, {max: 168, min: 44, ...SAFE, safeHeight: 520}), fontWeight: 900, color: ACCENT, transform: `scale(${0.9 + 0.1 * pop})`, lineHeight: 1.22, textShadow: `0 0 80px ${ACCENT}66`, whiteSpace: 'pre-wrap'}}>{s.text}</div>
          {s.sub && <div style={{fontSize: fitFontSize(s.sub, {max: 56, min: 32, safeWidth: 880, safeHeight: 120}), fontWeight: 700, marginTop: 46, opacity: fade}}>{iso(s.sub)}</div>}
        </div>
      </AbsoluteFill>
    );
  }
  if (s.type === 'outro') {
    return (
      <AbsoluteFill style={{justifyContent: 'center', alignItems: 'center', padding: 80}}>
        <div style={{...base}}>
          <div style={{display: 'inline-block', background: ACCENT, color: BG, fontSize: fitFontSize(s.text, {max: 86, min: 36, safeWidth: 720, safeHeight: 420}), fontWeight: 900, padding: '34px 74px', borderRadius: 100, transform: `scale(${0.9 + 0.1 * pop})`, boxShadow: `0 24px 70px ${ACCENT}55`}}>{s.text}</div>
          {s.sub && <div style={{fontSize: fitFontSize(s.sub, {max: 54, min: 32, safeWidth: 880, safeHeight: 120}), fontWeight: 700, marginTop: 46, letterSpacing: 3, opacity: fade}}>{iso(s.sub)}</div>}
        </div>
      </AbsoluteFill>
    );
  }
  // bullets
  return (
    <AbsoluteFill style={{justifyContent: 'center', alignItems: 'center', padding: 90}}>
      <div style={{...base, width: 900, maxWidth: '100%', textAlign: 'right'}}>
        <div style={{fontSize: fitFontSize(s.text, {max: 92, min: 44, ...SAFE, safeHeight: 220}), fontWeight: 900, marginBottom: 44, opacity: fade}}>{s.text}</div>
        {(s.items || []).map((it, i) => {
          const o = interpolate(f, [14 + i * 12, 28 + i * 12], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
          return (
            <div key={i} style={{display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: 26, fontSize: fitItems(s.items, {max: 66, min: 34, safeWidth: 760, safeHeight: 150}), fontWeight: 700, margin: '20px 0', opacity: o, transform: `translateX(${(1 - o) * 90}px)`}}>
              <span style={{width: 22, height: 22, background: ACCENT, borderRadius: 4, display: 'inline-block', flex: '0 0 auto'}} />
              <span>{it}</span>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

const Video = () => {
  let from = 0;
  return (
    <AbsoluteFill style={{background: BG}}>
      <Glow />
      {plan.scenes.map((s, i) => {
        const d = s.frames;
        const el = (
          <Sequence key={i} from={from} durationInFrames={d}>
            <Scene s={s} />
            {s.audio && <Audio src={staticFile(s.audio)} />}
          </Sequence>
        );
        from += d;
        return el;
      })}
      <Bar />
    </AbsoluteFill>
  );
};

const total = plan.scenes.reduce((a, s) => a + s.frames, 0);

registerRoot(() => (
  <Composition id="Brand" component={Video} durationInFrames={total} fps={30} width={1080} height={1080} />
));
