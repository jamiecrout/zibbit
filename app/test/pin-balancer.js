'use strict';
/* A provider whose balancer answers every playlist request with a 302 to one of three edge servers picked at random (the Strong8k
 * Weather Channel on Dec 6: 435 server moves in nine hours). The edges are a segment or two apart in time and each lists its own
 * segments by address. This runs the real server against it and counts how often the channel's server pin moves, how stale the list
 * the viewer gets ever is, and what happens when the pinned edge dies or freezes.
 * Time is compressed: playlists every 1 s, switch window 2 s (PIN_SWITCH_MS), segments of 1 s. */
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, failN = 0;
const ok = (c, msg) => { if (c) { pass++; console.log('  ok   ' + msg); } else { failN++; console.log('  FAIL ' + msg); } };
let seed = +process.env.SEED || 12345;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

async function scenario(name, mode, secs) {
  const T0 = Date.now() - 1e6, SEG = 1000, LAG = { 2: 0, 3: 1, 4: 2 };
  const edge = { 2: { hits: 0, mode: 'ok', froze: 0 }, 3: { hits: 0, mode: 'ok', froze: 0 }, 4: { hits: 0, mode: 'ok', froze: 0 } };
  const edgePort = 30000 + Math.floor(rnd() * 20000);
  const edges = [2, 3, 4].map((k) => {
    const s = http.createServer((req, res) => {
      const e = edge[k];
      if (/\.m3u8/.test(req.url)) {
        e.hits++;
        if (e.mode === 'dead') return req.socket.destroy();
        const now = e.mode === 'frozen' ? e.froze : Date.now();
        const top = Math.floor((now - T0) / SEG) - LAG[k];
        let t = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:' + (top - 5) + '\n';
        for (let n = top - 5; n <= top; n++) t += `#EXTINF:1.0,\nhttp://127.0.0.${k}:${edgePort}/seg/${n}.ts\n`;
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }); return res.end(t);
      }
      res.writeHead(200, { 'Content-Type': 'video/mp2t' }); res.end('VIDEO');
    });
    s.listen(edgePort, '127.0.0.' + k); return s;
  });
  const prov = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const j = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/player_api.php') {
      if (u.searchParams.get('username') !== 'u1' || u.searchParams.get('password') !== 'p1') return j({ user_info: { auth: 0 } });
      return u.searchParams.get('action') ? j([]) : j({ user_info: { auth: 1, status: 'Active', exp_date: '1893456000', max_connections: '1', active_cons: '0' } });
    }
    if (u.pathname === '/live/u1/p1/7020.m3u8') { // the balancer: any edge that is not dead
      const up = [2, 3, 4].filter((k) => edge[k].mode !== 'dead'), k = up[Math.floor(rnd() * up.length)];
      res.writeHead(302, { Location: `http://127.0.0.${k}:${edgePort}/live/u1/p1/7020.m3u8` }); return res.end();
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => prov.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pinbal-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), CONFIG_DIR: dir, TRUST_IP_HEADER: '', ALLOW_PRIVATE_UPSTREAM: '1', PIN_SWITCH_MS: '2000' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 80 && !log.includes('listening'); i++) await sleep(100);
  const base = `http://127.0.0.1:${port}`; let cookie = '';
  const A = async (method, p, body) => {
    const r = await fetch(base + p, { method, redirect: 'manual', headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { status: r.status, t: await r.text() };
  };
  const out = { name };
  try {
    const pw = (log.match(/temporary password "([^"]+)"/) || [])[1];
    await A('POST', '/api/login', { name: 'admin', password: pw });
    await A('POST', '/api/password', { current: pw, next: 'a-new-password-1' });
    await A('POST', '/api/login', { name: 'admin', password: 'a-new-password-1' });
    await A('POST', '/api/admin/providers', { name: 'Bal', type: 'xtream', url: `http://127.0.0.1:${prov.address().port}/`, username: 'u1', password: 'p1', epg: [] });
    await A('PUT', '/api/admin/settings', { rewindMinutes: 0 });
    let last = '', lastAt = Date.now(), staleMax = 0, polls = 0, bad = 0, killedAt = 0, killedEdge = 0, movedAfter = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < secs * 1000) {
      const r = await A('GET', '/live/bal/7020.m3u8?cid=a'); polls++;
      const segs = r.t.split('\n').filter((l) => l.startsWith('/x/')), newest = segs[segs.length - 1] || '';
      if (r.status !== 200 || !newest) bad++;
      if (newest && newest !== last) { last = newest; lastAt = Date.now(); }
      if (polls > 3) staleMax = Math.max(staleMax, Date.now() - lastAt);
      if (!killedAt && mode !== 'live' && Date.now() - t0 > 6000) {
        const pins = [...log.matchAll(/(?:now takes its playlist and segments from server|moved to server) 127\.0\.0\.(\d)/g)]; if (!pins.length) { console.log(log.slice(-1500)); throw new Error('no pin in the log'); } const k = +pins[pins.length - 1][1];
        killedEdge = k; killedAt = Date.now(); edge[k].mode = mode; edge[k].froze = Date.now(); movedAfter = (log.match(/moved to server/g) || []).length;
      }
      await sleep(1000);
    }
    out.moves = (log.match(/moved to server/g) || []).length; out.pins = (log.match(/now takes its playlist/g) || []).length;
    out.staleMax = staleMax; out.polls = polls; out.bad = bad; out.hits = { 2: edge[2].hits, 3: edge[3].hits, 4: edge[4].hits };
    out.killedEdge = killedEdge; out.movesAfterFailure = out.moves - movedAfter;
    const lastPin = [...log.matchAll(/(?:now takes its playlist and segments from server|moved to server) 127\.0\.0\.(\d)/g)].pop();
    out.finalEdge = lastPin ? +lastPin[1] : 0;
    out.log = log; if (process.env.DEBUG) console.log('--- ' + name + '\n' + log.split('\n').filter((l) => /Bal:/.test(l)).join('\n'));
  } finally { child.kill(); prov.close(); edges.forEach((s) => s.close()); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ } }
  return out;
}

(async () => {
  const live = await scenario('three edges, random balancer', 'live', +process.env.SECS || 25);
  console.log(`  [live] moves=${live.moves} pins=${live.pins} staleMax=${live.staleMax}ms polls=${live.polls} bad=${live.bad} edge hits=${JSON.stringify(live.hits)}`);
  ok(live.bad === 0, 'every playlist poll is answered');
  ok(live.moves <= 1, `the channel stays on one server while it answers (moved ${live.moves} times in ${live.polls} polls)`);
  ok(live.staleMax <= 3500, `the viewer's list is never more than a few seconds old (worst ${live.staleMax} ms)`);
  const dead = await scenario('pinned edge dies', 'dead', 18);
  console.log(`  [dead] moves after=${dead.movesAfterFailure} staleMax=${dead.staleMax}ms bad=${dead.bad} killed=.${dead.killedEdge} final=.${dead.finalEdge}`);
  ok(dead.finalEdge && dead.finalEdge !== dead.killedEdge, 'when the pinned server dies the channel moves to another one');
  ok(dead.staleMax <= 9000 && dead.bad === 0, `and the viewer keeps getting lists (worst gap ${dead.staleMax} ms, ${dead.bad} failed polls)`);
  const froze = await scenario('pinned edge freezes', 'frozen', 18);
  console.log(`  [frozen] moves after=${froze.movesAfterFailure} staleMax=${froze.staleMax}ms bad=${froze.bad} killed=.${froze.killedEdge} final=.${froze.finalEdge}`);
  ok(froze.finalEdge && froze.finalEdge !== froze.killedEdge, 'when the pinned server keeps answering but stops advancing, the channel moves to another one');
  ok(froze.staleMax <= 12000, `and the list is stuck for at most a few seconds (worst ${froze.staleMax} ms)`);
  console.log(`\n${pass} passed, ${failN} failed`);
  process.exit(failN ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
