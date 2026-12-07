'use strict';
/* The rewind buffer for channels the provider sends as HLS: this server reads the provider's list and fetches each new segment once (through
 * /__ingest/, so the address checks, the server pin and the single pull from the provider all stay as they are), keeps it on disk as s{n}.ts and
 * lists it in index.m3u8. Nothing is converted: the provider's own segments are saved as they came.
 *
 * It stands in for the ffmpeg buffer behind the same folder layout and the same job, so the player's playlist, rewind, pause, the disk budget and
 * recordings read it exactly as before. What is different is that nothing waits for a long start: the first two segments are on disk about as soon
 * as they can be downloaded, and a failure here only means that channel plays straight from the provider.
 *
 * It looks like a child process (stderr, kill, 'close') so transcode.js runs and cleans it up the same way. */
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const FIRST = 2;            // segments taken from the list when it starts: the newest few, so playback begins near live
const GIVE_UP_MS = 600000;  // the provider has not given a usable list for this long: end. Shorter outages are waited out: the channel carries on in the same buffer when it is back (nobody watching for 2 minutes ends it sooner)

function parseList(text, base) {
  const lines = String(text).split(/\r?\n/);
  const out = { ents: [], variants: [], end: false, target: 6, seq: 0 };
  let dur = 0, disc = false, variant = false;
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) continue;
    if (l.startsWith('#')) {
      if (/^#EXT-X-STREAM-INF/.test(l)) variant = true;
      else if (/^#EXTINF:/.test(l)) dur = parseFloat(l.slice(8)) || 0;
      else if (l === '#EXT-X-DISCONTINUITY') disc = true;
      else if (/^#EXT-X-ENDLIST/.test(l)) out.end = true;
      else if (/^#EXT-X-MEDIA-SEQUENCE:/.test(l)) out.seq = parseInt(l.split(':')[1], 10) || 0;
      else if (/^#EXT-X-TARGETDURATION:/.test(l)) out.target = parseFloat(l.split(':')[1]) || 6;
      continue;
    }
    let url; try { url = new URL(l, base).href; } catch { continue; }
    if (variant) { out.variants.push(url); variant = false; continue; }
    out.ents.push({ line: l, url, dur: dur || out.target, disc }); dur = 0; disc = false;
  }
  return out;
}

/* what an earlier run left in this folder (a buffer carried on after a break) */
function readIndex(dir) {
  const ents = []; let dseq = 0;
  try {
    let d = 0, disc = false;
    for (const raw of fs.readFileSync(path.join(dir, 'index.m3u8'), 'utf8').split(/\r?\n/)) {
      const l = raw.trim();
      const dm = /^#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/.exec(l); if (dm) dseq = parseInt(dm[1], 10);
      if (/^#EXTINF:/.test(l)) d = parseFloat(l.slice(8)) || 0;
      else if (l === '#EXT-X-DISCONTINUITY') disc = true;
      const m = /^s(\d+)\.ts$/.exec(l);
      if (m) { ents.push({ n: parseInt(m[1], 10), dur: d, disc }); d = 0; disc = false; }
    }
  } catch { /* nothing there */ }
  return { ents, dseq };
}

module.exports = function capture(input, dir, o) {
  const opts = o || {};
  const proc = new EventEmitter(); proc.stderr = new EventEmitter();
  const ac = new AbortController();
  let stopped = false, closed = false;
  const say = (t) => { try { proc.stderr.emit('data', String(t) + '\n'); } catch { /* log only */ } };
  const tell = (t) => { try { if (opts.log) opts.log(String(t)); } catch { /* log only */ } }; // said in the server's log, once per change, never per poll
  const end = (code) => { if (closed) return; closed = true; stopped = true; setImmediate(() => proc.emit('close', code, null)); };
  proc.kill = () => { if (closed) return; stopped = true; ac.abort(); end(null); };

  const keepSec = Math.max(0, opts.keepSec || 0);
  let ents = [], dseq = 0, nextN = 0, discNext = false;
  if (opts.append) { const r = readIndex(dir); ents = r.ents; dseq = r.dseq; nextN = ents.length ? ents[ents.length - 1].n + 1 : 0; discNext = true; }
  else if (opts.startN > 0) { nextN = Math.floor(opts.startN); discNext = true; }

  const writeIndex = () => {
    const tgt = Math.max(1, Math.ceil(ents.reduce((a, e) => Math.max(a, e.dur), 0)));
    let t = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:${tgt}\n#EXT-X-MEDIA-SEQUENCE:${ents.length ? ents[0].n : nextN}\n`;
    if (dseq > 0) t += `#EXT-X-DISCONTINUITY-SEQUENCE:${dseq}\n`;
    for (const e of ents) t += (e.disc ? '#EXT-X-DISCONTINUITY\n' : '') + `#EXTINF:${e.dur.toFixed(3)},\ns${e.n}.ts\n`;
    const f = path.join(dir, 'index.m3u8');
    fs.writeFileSync(f + '.tmp', t); fs.renameSync(f + '.tmp', f);
  };
  const trim = () => {
    if (!(keepSec > 0)) return;
    const keep = keepSec + 30; let acc = 0, i = ents.length;
    while (i > 0 && acc < keep) { i--; acc += ents[i].dur; }
    for (let k = 0; k < i; k++) { if (ents[k].disc) dseq++; try { fs.unlinkSync(path.join(dir, 's' + ents[k].n + '.ts')); } catch { /* gone already */ } }
    if (i > 0) ents = ents.slice(i);
  };

  const get = async (url, ms, buf) => {
    const r = await fetch(url, { signal: AbortSignal.any([ac.signal, AbortSignal.timeout(ms)]), headers: { 'Accept-Encoding': 'identity' } });
    if (!r.ok) { try { await r.arrayBuffer(); } catch { /* drop */ } throw new Error('HTTP ' + r.status); }
    return buf ? Buffer.from(await r.arrayBuffer()) : r.text();
  };
  const sleep = (ms) => new Promise((res) => { const t = setTimeout(res, ms); ac.signal.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true }); });


  async function run() {
    let listUrl = input, firstPoll = true, lastGood = Date.now(), fails = 0, placeholderSaid = false, lostAt = 0, lastLine = '', lastTop = null;
    while (!stopped) {
      let p;
      try {
        let text = await get(listUrl, 8000, false);
        if (!/^\s*#EXTM3U/.test(text)) throw new Error('not a playlist');
        p = parseList(text, listUrl);
        if (!p.ents.length && p.variants.length) { listUrl = p.variants[0]; text = await get(listUrl, 8000, false); p = parseList(text, listUrl); }
        if (!/^\s*#EXTM3U/.test(text)) throw new Error('not a playlist');
        if (lostAt) { tell(`the provider is answering again after ${Math.round((Date.now() - lostAt) / 1000)} s; carrying on in the same buffer`); lostAt = 0; }
        lastGood = Date.now(); fails = 0;
      } catch (e) {
        if (stopped) return;
        say(`could not read the playlist (${e.message})`);
        if (!lostAt && !firstPoll) { lostAt = Date.now(); tell(`the provider stopped giving a playlist (${String(e.message).slice(0, 60)}); waiting for it, up to ${Math.round(GIVE_UP_MS / 60000)} min`); }
        if (Date.now() - lastGood > GIVE_UP_MS || (firstPoll && ++fails >= 3)) { say('the provider is not giving a usable playlist'); return end(1); }
        await sleep(firstPoll ? 1000 : 2500); continue;
      }
      /* a list marked as ended is not a live channel: it is the provider's placeholder (a black picture, many minutes long) for a channel that is down. Saved, it would sit in the buffer as minutes of black that the player has to sit through before it reaches the picture again. Wait for the real list. */
      if (p.end) { if (!placeholderSaid) { placeholderSaid = true; say('placeholder'); tell('the provider is sending its placeholder instead of the channel; waiting for the channel to come back'); } await sleep(2000); continue; }
      placeholderSaid = false;
      /* What is new is whatever comes after the newest segment already saved. Only that one segment is remembered, never a history of names: a provider that restarts a channel numbers its segments from 0 again, and a remembered name would make the new video look like video already saved (the buffer then saved nothing for as long as the old numbers lasted). A list whose newest number has dropped, or that no longer holds our newest segment, is a break. */
      const top = p.seq + p.ents.length - 1;
      const restarted = lastTop !== null && top < lastTop - 3;
      let fresh;
      if (firstPoll) { fresh = p.ents.slice(-FIRST); firstPoll = false; }
      else if (restarted) { fresh = p.ents.slice(-FIRST); discNext = true; tell('the provider started the channel over (its numbering went from ' + lastTop + ' back to ' + top + '); carrying on from the new video'); }
      else { let li = -1; for (let i = p.ents.length - 1; i >= 0; i--) if (p.ents[i].line === lastLine) { li = i; break; } if (li < 0 && lastLine) discNext = true; fresh = p.ents.slice(li + 1); }
      lastTop = top;
      let got = 0;
      for (const e of fresh) {
        if (stopped) return;
        let buf;
        try { buf = await get(e.url, 15000, true); } catch (err) { if (stopped) return; say(`segment ${e.line.slice(-40)} failed (${err.message})`); discNext = true; continue; }
        if (!buf.length) { discNext = true; continue; }
        const n = nextN++;
        const f = path.join(dir, 's' + n + '.ts');
        try { fs.writeFileSync(f + '.tmp', buf); fs.renameSync(f + '.tmp', f); } catch (err) { say('could not write a segment: ' + err.message); return end(1); }
        lastLine = e.line;
        ents.push({ n, dur: e.dur, disc: discNext || e.disc }); discNext = false;
        trim();
        try { writeIndex(); } catch (err) { say('could not write the playlist: ' + err.message); return end(1); }
        got++;
      }
      if (!got) await sleep(Math.min(3000, Math.max(700, p.target * 400)));
      else await sleep(150);
    }
  }
  setImmediate(() => { run().catch((e) => { say(String((e && e.message) || e)); end(1); }); });
  return proc;
};
