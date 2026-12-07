'use strict';
/* The rewind buffer for an HLS channel is made by the server itself: it reads the provider's list, saves each segment once as it arrives, and the
 * player is handed a list of what has been saved. This runs the real server against a fake provider (one segment a second) and checks how fast
 * playback can start, that every segment is fetched from the provider exactly once, that rewind keeps what has gone from the provider's own list,
 * and that a channel whose list never works is given up quickly instead of holding the viewer for the old 25 s. */
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, failN = 0;
const ok = (c, msg) => { if (c) { pass++; console.log('  ok   ' + msg); } else { failN++; console.log('  FAIL ' + msg); } };

async function scenario(mode) {
  const T0 = Date.now() - 1e6, SEG = mode === 'slow' ? 12000 : 1000, ONE = mode === 'slow'; // slow: one segment listed at a time, twelve seconds apart
  const st = { hits: new Map(), plHits: 0, mode, jump: 0, dead: false, ph: false, T0 };
  const prov = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const j = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/player_api.php') {
      if (u.searchParams.get('username') !== 'u1' || u.searchParams.get('password') !== 'p1') return j({ user_info: { auth: 0 } });
      return u.searchParams.get('action') ? j([]) : j({ user_info: { auth: 1, status: 'Active', exp_date: '1893456000', max_connections: '1', active_cons: '0' } });
    }
    if (u.pathname === '/live/u1/p1/7030.m3u8') {
      st.plHits++;
      if (st.mode === 'broken' || st.dead) { res.writeHead(st.mode === 'broken' ? 404 : 500); return res.end('no'); }
      if (st.ph) { res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }); return res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:600\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:600.0,\nseg/black.ts\n#EXT-X-ENDLIST\n'); }
      const top = Math.floor((Date.now() - T0) / SEG) + st.jump;
      let t = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:' + (top - 4) + '\n';
      for (let n = ONE ? top : top - 4; n <= top; n++) t += `#EXTINF:${SEG / 1000}.0,\nseg/${n}.ts\n`;
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }); return res.end(t);
    }
    const sm = /^\/live\/u1\/p1\/seg\/(\d+|black)\.ts$/.exec(u.pathname);
    if (sm) { st.hits.set(sm[1], (st.hits.get(sm[1]) || 0) + 1); res.writeHead(200, { 'Content-Type': 'video/mp2t' }); return res.end(('SEG' + sm[1] + ';').repeat(200)); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => prov.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), CONFIG_DIR: dir, TRANSCODE_DIR: path.join(dir, 'rw'), STALL_SECONDS: '4', TRUST_IP_HEADER: '', ALLOW_PRIVATE_UPSTREAM: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 80 && !log.includes('listening'); i++) await sleep(100);
  const base = `http://127.0.0.1:${port}`; let cookie = '';
  const A = async (method, p, body) => {
    const r = await fetch(base + p, { method, redirect: 'manual', headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { status: r.status, t: await r.text() };
  };
  const out = { st };
  try {
    const pw = (log.match(/temporary password "([^"]+)"/) || [])[1];
    await A('POST', '/api/login', { name: 'admin', password: pw });
    await A('POST', '/api/password', { current: pw, next: 'a-new-password-1' });
    await A('POST', '/api/login', { name: 'admin', password: 'a-new-password-1' });
    await A('POST', '/api/admin/providers', { name: 'Cap', type: 'xtream', url: `http://127.0.0.1:${prov.address().port}/`, username: 'u1', password: 'p1', epg: [] });
    const segsOf = (t) => [...t.matchAll(/^7030\/s(\d+)\.ts/gm)].map((x) => +x[1]);
    const t0 = Date.now();
    const r = await A('GET', '/live/cap/7030.m3u8?cid=a');
    out.firstMs = Date.now() - t0; out.first = r;
    out.firstSegs = segsOf(r.t);
    if (mode === 'outage') { // the provider goes quiet for longer than the stall limit, with a player polling all the while, then comes back
      await sleep(4000);
      const pre = segsOf((await A('GET', '/live/cap/7030.m3u8?cid=a')).t); out.preTop = pre[pre.length - 1];
      st.dead = true; out.codes = [];
      for (let i = 0; i < 14; i++) { const r = await A('GET', '/live/cap/7030.m3u8?cid=a'); out.codes.push(r.status); await sleep(1000); }
      st.dead = false; out.back = null;
      for (let i = 0; i < 20 && out.back === null; i++) { await sleep(1000); const r = await A('GET', '/live/cap/7030.m3u8?cid=a'); const sg = segsOf(r.t); if (r.status === 200 && sg.length && sg[sg.length - 1] > out.preTop + 1) out.back = i + 1; }
    }
    if (mode === 'live') {
      const sr = await A('GET', '/live/cap/7030/s' + out.firstSegs[0] + '.ts?cid=a');
      out.segOk = sr.status === 200 && /^SEG\d+;/.test(sr.t);
      await sleep(9000);
      const r2 = await A('GET', '/live/cap/7030.m3u8?cid=a'); out.later = segsOf(r2.t); out.laterText = r2.t;
      st.dead = true; await sleep(3000);
      const r3 = await A('GET', '/live/cap/7030.m3u8?cid=a'); out.afterDead = r3;
      const old = await A('GET', '/live/cap/7030/s' + out.later[0] + '.ts?cid=a'); out.oldStatus = old.status;
      st.dead = false;
      st.jump = 40; await sleep(4000); // the provider skips ahead: a gap in what was captured
      const r4 = await A('GET', '/live/cap/7030.m3u8?cid=a'); out.afterJump = r4.t;
      const before = (await A('GET', '/live/cap/7030.m3u8?cid=a')).t; st.ph = true; await sleep(4000); st.ph = false; await sleep(4000);
      const r5 = await A('GET', '/live/cap/7030.m3u8?cid=a'); out.afterPh = r5.t; out.phBefore = segsOf(before).length; out.phAfter = segsOf(r5.t).length;
      out.twice = [...st.hits.values()].filter((n) => n > 1).length;
      /* the provider restarts the channel: its numbering starts again from numbers this buffer has already seen */
      st.jump = -(Math.floor((Date.now() - T0) / SEG) - 1005); await sleep(7000);
      const r6 = await A('GET', '/live/cap/7030.m3u8?cid=a'); out.restartBefore = out.phAfter; out.restartAfter = segsOf(r6.t).length; out.afterRestart = r6.t;
    }
    out.log = log;
  } finally { child.kill(); prov.close(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ } }
  return out;
}

(async () => {
  const live = await scenario('live');
  const twice = live.twice;
  console.log(`  [live] first list after ${live.firstMs} ms with ${live.firstSegs.length} segments; later ${live.later.length} segments (${live.later[0]}..${live.later[live.later.length - 1]}); provider hits on a segment more than once: ${twice}`);
  ok(live.first.status === 200 && live.firstSegs.length >= 2, 'the viewer gets a playlist with at least two segments');
  ok(live.firstMs < 5000, `and it is there within a few seconds, not after a long wait (${live.firstMs} ms)`);
  ok(live.segOk, 'a saved segment is served with the provider\'s own bytes');
  ok(live.later.length >= 8, `the buffer keeps growing past what the provider lists at a time (${live.later.length} segments after 9 s; the provider lists 5)`);
  ok(twice === 0, 'every segment was fetched from the provider exactly once');
  ok(/#EXT-X-MEDIA-SEQUENCE:\d+/.test(live.laterText), 'the list says where it starts');
  ok(live.afterDead.status === 200 && segsOfLen(live.afterDead.t) >= 8, 'when the provider stops answering the viewer still has everything saved so far');
  ok(live.oldStatus === 200, 'and can still play and rewind into it');
  ok(/#EXT-X-DISCONTINUITY\b/.test(live.afterJump), 'a jump ahead by the provider is marked as a break in the list');
  ok(!live.st.hits.has('black') && !/EXTINF:600/.test(live.afterPh), 'the provider\'s placeholder for a down channel (a 10 minute black list marked as ended) is not saved into the buffer');
  ok(live.phAfter > live.phBefore, 'and the buffer carries on with the channel once it is back');
  ok(live.restartAfter >= live.restartBefore + 4, `a provider that restarts a channel and numbers its segments from numbers already seen is still saved (${live.restartBefore} -> ${live.restartAfter} segments in 7 s)`);
  ok(!/could not be buffered/.test(live.log), 'nothing fell back to direct play');
  const outage = await scenario('outage');
  console.log(`  [outage] viewer statuses during it: ${outage.codes.join(',')}; channel back after ${outage.back} s`);
  ok(outage.back !== null && outage.back <= 15, `a provider that goes quiet longer than the stall limit and then comes back: the same channel carries on by itself (${outage.back} s)`);
  ok(!/could not be buffered/.test(outage.log), 'and it never falls out of the buffer into direct play on the way');
  ok(/rewind capture: the provider stopped giving a playlist/.test(outage.log) && /rewind capture: the provider is answering again after \d+ s/.test(outage.log), 'the outage and the recovery are each said once in the log');
  const slow = await scenario('slow');
  console.log(`  [slow] first list after ${slow.firstMs} ms with ${slow.firstSegs.length} segment(s), HTTP ${slow.first.status}`);
  ok(slow.first.status === 200 && slow.firstSegs.length >= 1 && slow.firstMs < 5000, `a channel that lists one segment at a time, twelve seconds apart, starts playing from the first one (${slow.firstMs} ms)`);
  ok(!/could not be buffered/.test(slow.log), 'and is not given up on and sent to direct play for want of a second segment');
  const broken = await scenario('broken');
  console.log(`  [broken] answered after ${broken.firstMs} ms, HTTP ${broken.first.status}`);
  ok(broken.firstMs < 20000, `a channel whose list never works is given up in well under the old 25 s (${broken.firstMs} ms)`);
  console.log(`\n${pass} passed, ${failN} failed`);
  process.exit(failN ? 1 : 0);
  function segsOfLen(t) { return [...t.matchAll(/^7030\/s(\d+)\.ts/gm)].length; }
})().catch((e) => { console.error(e); process.exit(1); });
