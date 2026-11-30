'use strict';
/* A recording whose channel's buffer ends: a short gap is a skip in the same file; a longer one ends the file and the next one starts when the channel is back.
 * The buffer is pretended (folders of numbered segments); nothing here needs ffmpeg to succeed. */
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zrecgap-'));
process.env.RECORDINGS_DIR = path.join(dir, 'rec'); fs.mkdirSync(process.env.RECORDINGS_DIR);
const transcode = require('../transcode');
const rec = require('../recorder');
rec.setLimits({ blipMs: 600, tickMs: 25, floorBytes: 0 });
transcode.probeAll = async () => [];
let cur = {};
transcode.get = (k) => cur[k];
transcode.touch = () => true;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (f, ms = 4000) => { const t = Date.now(); while (Date.now() - t < ms) { if (f()) return true; await sleep(20); } return false; };
let n = 0, bad = 0;
const ok = (c, m) => { n++; if (!c) bad++; console.log((c ? 'ok ' : 'FAIL ') + m); };
let jid = 0;
function mkJob(from, to) { const j = { dir: path.join(dir, 'job' + (++jid)), dead: false, keepSec: 600, floor: 0, segs: [] }; fs.mkdirSync(j.dir); add(j, from, to); return j; }
function add(j, from, to) { for (let i = from; i <= to; i++) { fs.writeFileSync(path.join(j.dir, 's' + i + '.ts'), 'S' + i + ';'); j.segs.push(i); } fs.writeFileSync(path.join(j.dir, 'index.m3u8'), '#EXTM3U\n' + j.segs.map((i) => `#EXTINF:2.0,\ns${i}.ts`).join('\n') + '\n'); }
const P = 'tester', recDir = () => rec.helpers.dirOf(P, 'recordings');
const files = () => { try { return fs.readdirSync(recDir()).filter((f) => f.endsWith('.rec.ts')).sort((x, y) => (x.includes('(') ? 1 : 0) - (y.includes('(') ? 1 : 0)).map((f) => fs.readFileSync(path.join(recDir(), f), 'utf8')); } catch { return []; } };
const idle = () => waitFor(() => rec.runningFor(P).length === 0 && rec.list(P).every((x) => x.state !== 'recording' && x.state !== 'finishing'));
const upTo = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => 'S' + (a + i) + ';').join('');

(async () => {
  /* a blip: the buffer is replaced within the wait, and the same file goes on */
  let key = 'b1', a = mkJob(1, 4); cur[key] = a;
  rec.start({ profile: P, key, chName: 'Chan', title: 'blip', back: 0 });
  await sleep(100); add(a, 5, 7); await sleep(150);
  a.dead = true; cur[key] = undefined; await sleep(250);
  let b = mkJob(8, 9); cur[key] = b; await sleep(150); add(b, 10, 11); await sleep(150);
  ok(rec.runningFor(P).length === 1 && !rec.runningFor(P)[0].waiting, 'a gap shorter than the wait: the recording is still running');
  rec.stop(P, key); await idle();
  ok(files().length === 1 && files()[0] === upTo(5, 11), 'and it is one file with everything from before and after the gap, in order and once each');
  ok(rec.list(P).length === 1 && !rec.list(P)[0].waiting, 'nothing is left waiting once it is stopped');
  fs.rmSync(recDir(), { recursive: true, force: true });

  /* the new buffer numbers from the start again: all of it is new, nothing is skipped */
  key = 'b2'; a = mkJob(100, 103); cur[key] = a;
  rec.start({ profile: P, key, chName: 'Chan', title: 'restart', back: 0 });
  await sleep(100); add(a, 104, 106); await sleep(150);
  a.dead = true; cur[key] = undefined; await sleep(150);
  b = mkJob(1, 3); cur[key] = b; await sleep(200);
  rec.stop(P, key); await idle();
  ok(files().length === 1 && files()[0] === upTo(104, 106) + upTo(1, 3), 'a restarted buffer that counts from 1 again is recorded from its first segment');
  fs.rmSync(recDir(), { recursive: true, force: true });

  /* a longer gap: the file is finished, the recording waits, and a new file starts when the channel comes back (without repeating what the first holds) */
  key = 'g1'; a = mkJob(1, 4); cur[key] = a;
  rec.start({ profile: P, key, chName: 'Chan', title: 'long', back: 0, until: Math.floor(Date.now() / 1000) + 600 });
  await sleep(100); add(a, 5, 7); await sleep(150);
  a.dead = true; cur[key] = undefined;
  const waiting = await waitFor(() => rec.list(P).some((x) => x.waiting));
  ok(waiting && rec.list(P).length === 1 && rec.list(P)[0].state !== 'recording', 'past the wait, that file is finished and the recording shows as waiting for the channel');
  ok(rec.runningFor(P).some((x) => x.waiting), 'the page is told it is waiting');
  await sleep(300);
  ok(rec.list(P).length === 1 && files().length === 1, 'while the channel is down nothing new is created');
  const c = mkJob(5, 10); cur[key] = c; // this buffer still holds the footage the first file already has
  await waitFor(() => rec.runningFor(P).some((x) => !x.waiting));
  await sleep(150); add(c, 11, 12); await sleep(150);
  rec.stop(P, key); await idle();
  const fl = files();
  ok(fl.length === 2 && fl[0] === upTo(5, 7), 'the first file holds what came before the gap');
  ok(fl.length === 2 && fl[1] === upTo(8, 12), 'the second starts where the first ended: no repeat of the footage the first has');
  ok(rec.list(P).length === 2 && !rec.list(P).some((x) => x.waiting), 'two recordings, and nothing is waiting after Stop');
  fs.rmSync(recDir(), { recursive: true, force: true });

  /* stopping while it waits cancels it */
  key = 'g2'; a = mkJob(1, 4); cur[key] = a;
  rec.start({ profile: P, key, chName: 'Chan', title: 'cancel', back: 0 });
  await sleep(100); add(a, 5, 7); await sleep(150);
  a.dead = true; cur[key] = undefined;
  await waitFor(() => rec.list(P).some((x) => x.waiting));
  ok(rec.stop(P, key) === true && !rec.list(P).some((x) => x.waiting) && rec.runningFor(P).length === 0, 'Stop while waiting cancels it');
  cur[key] = mkJob(20, 25); await sleep(300);
  ok(rec.runningFor(P).length === 0 && rec.list(P).length === 1, 'and the channel coming back starts nothing');

  console.log(`${n - bad}/${n}`);
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed: ' + e.message); process.exit(1); });
