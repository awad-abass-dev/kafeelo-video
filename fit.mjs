// How big a line of Arabic can be before it runs off the frame.
//
// This exists because a stat scene used to be drawn at a flat 300 px whatever it said. The planner
// wrote "النيل مصدر الطاقة والاقتصاد" (29 characters) into one, it wrapped to three lines and was cut
// off at both edges of a real delivered video (2026-12-07, row 1de9a5de). One place now owns the
// arithmetic, so the renderer and the tests agree on what "fits" means.
export const FRAME = {width: 1920, height: 1080, safeWidth: 1640, safeHeight: 760};

// Average advance of one Arabic glyph as a fraction of the font size, at weight 800. Measured on the
// clipped frame: 11 characters at 300 px filled the full 1920 px width, so at least 0.58; 0.62 keeps
// a margin for diacritics and for word wrapping that leaves a line short.
export const ADVANCE = 0.62;
export const LINE_HEIGHT = 1.15;

const clean = (text) => String(text == null ? '' : text).replace(/\s+/g, ' ').trim();

export function charsPerLine(size, safeWidth = FRAME.safeWidth) {
  return Math.max(1, Math.floor(safeWidth / (size * ADVANCE)));
}

export function lineCount(chars, size, safeWidth = FRAME.safeWidth) {
  if (!chars) return 0;
  return Math.max(1, Math.ceil(chars / charsPerLine(size, safeWidth)));
}

export function fitsChars(chars, size, opts = {}) {
  const {safeWidth = FRAME.safeWidth, safeHeight = FRAME.safeHeight, lineHeight = LINE_HEIGHT} = opts;
  if (!chars) return true;
  return lineCount(chars, size, safeWidth) * size * lineHeight <= safeHeight;
}

export function fits(text, size, opts = {}) {
  return fitsChars(clean(text).length, size, opts);
}

// The largest size, stepping down from max, at which the whole string stays inside the safe box.
export function fitFontSize(text, {max = 300, min = 44, ...opts} = {}) {
  const chars = clean(text).length;
  if (!chars) return max;
  for (let size = max; size > min; size -= 2) if (fitsChars(chars, size, opts)) return size;
  return min;
}

// One size that suits every item in a bullet list, so the lines do not jump around.
export function fitItems(items, opts = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return opts.max || 86;
  return Math.min(...list.map((it) => fitFontSize('• ' + clean(it), opts)));
}

// One scene's sizes, so the renderer and the tests run the same arithmetic. `height` is the estimated
// height of the whole text block in pixels; index.jsx centers it, and the test holds it under the
// frame so a plan full of long lines cannot push text off the bottom.
export function sceneLayout(s, {headMax = 180, budget = 960} = {}) {
  const items = Array.isArray(s && s.items) ? s.items : [];
  const n = items.length;
  const text = clean(s && s.text);
  const subSize = s && s.sub ? Math.min(72, fitFontSize(s.sub, {max: 72, min: 40, safeHeight: 150})) : 0;
  const subBlock = subSize ? subSize * 1.2 + 36 : 0;
  // A heading over a bullet list gets less room than a whole-screen title, so the list still fits.
  const headRoom = n ? 240 : Math.min(FRAME.safeHeight, budget - subBlock);
  const head = fitFontSize(text, {max: headMax, min: 56, safeHeight: Math.max(200, headRoom)});
  const headBlock = head * LINE_HEIGHT * lineCount(text.length, head);
  // Largest item size at which the whole list, with its real line counts, still fits under the budget.
  let item = 0;
  if (n) {
    const room = budget - subBlock - headBlock;
    item = 40;
    for (let size = 86; size >= 40; size -= 2) {
      const total = items.reduce((acc, it) => acc + lineCount(('\u2022 ' + clean(it)).length, size, 1520) * size * LINE_HEIGHT + 52, 0);
      if (total <= room) { item = size; break; }
    }
  }
  // Whatever the count, the block has to fit. A five-bullet scene with a heading rendered ~1280px
  // tall against a 1080px frame and shipped clipped (row e28aea86, 2026-12-08), so the sizes step
  // down until the measured block is inside the budget instead of trusting the first guess.
  const heightOf = (h, it) => h * LINE_HEIGHT * lineCount(text.length, h) + subBlock +
    items.reduce((acc, x) => acc + lineCount(('\u2022 ' + clean(x)).length, it, 1520) * it * LINE_HEIGHT + 52, 0);
  let block = heightOf(head, item);
  for (let it = item; block > budget && it > 26; ) { it -= 2; item = it; block = heightOf(head, item); }
  for (let h = head; block > budget && h > 40; ) { h -= 2; head = h; block = heightOf(head, item); }
  return {head, sub: subSize, item, height: block};
}
