// The request parser decides whether a message costs the customer credits, so it is tested on
// both sides: the phrasings that must start a video, and the mentions that must not.
import {mkdtempSync, copyFileSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = path.resolve('integration/kafeelo/lib');
const dir = mkdtempSync(path.join(tmpdir(), 'parse-test-'));
for (const f of ['video.js', 'credit.js']) copyFileSync(path.join(root, f), path.join(dir, f));
writeFileSync(path.join(dir, 'sb.js'), 'export async function sbRpc() { throw new Error("no network in tests"); }\n');

const {videoRequest} = await import(path.join(dir, 'video.js'));

let n = 0;
const yes = (text, minutes, voice) => {
  const r = videoRequest(text);
  assert.ok(r, 'should be a request: ' + text);
  if (minutes !== undefined) assert.equal(r.minutes, minutes, text);
  if (voice) assert.equal(r.voice, voice, text);
  n++;
};
const no = (text) => {
  assert.equal(videoRequest(text), null, 'must not start a video: ' + text);
  n++;
};

try {
  // Real requests, including the customer's own wording.
  yes('يا كافيلو اعمل لي فيديو ٣ دقايق عن القهوة', 3, 'eg');
  yes('عايز فيديو 5 دقايق عن كورس البرمجة', 5, 'eg');
  yes('اعملي فيديو دقيقتين عن منتجنا الجديد', 2, 'eg');
  yes('محتاج فيديو بالسوداني عن السفر', 3, 'sd');
  yes('اعمل فيديو نص دقيقة عن العرض', 1, 'eg');
  yes('فيديو عن القهوة', 3, 'eg');
  yes('اعمل فيديو 30 ثانية عن الخصم', 1, 'eg');
  yes('اعمل فيديو 15 دقيقة عن الشركة', 10, 'eg');
  yes('اعمل فيديو', 3, 'eg');
  yes('make a video about our new app', 3, 'eg');

  // Mentions that must never charge anyone.
  no('شوفت فيديو حلو امبارح');
  no('الفيديو اللي بعتّه عجبني');
  no('ابعتلي اللينك');
  no('');
  no('x'.repeat(1300));

  console.log(`PASS ${n} cases: 10 requests parsed (duration, cap, voice, default), 5 mentions ignored`);
} finally {
  rmSync(dir, {recursive: true, force: true});
}
