'use strict';
/* The live-stream player, shared by the TV page (tv.html) and the web page (index.html), so a fix to one is a fix to both:
 *   - setting up hls.js (or the browser's own HLS) and mpegts.js
 *   - what to do when they report trouble (one place, one order)
 *   - one watchdog for a picture that has stopped moving
 *   - the log line for a picture that jumps
 * Each page passes what is its own: the video element, its state object S, and a few functions (below). */
(function () {
  window.ZPlayer = function (A) {
    const { video, S } = A;
    const live = () => { const sk = video.seekable; return sk && sk.length ? { lo: sk.start(0), hi: sk.end(sk.length - 1) } : { lo: 0, hi: 0 }; };
    const ranges = (tr) => { let o = ''; try { for (let i = 0; i < tr.length; i++) o += `${Math.round(tr.start(i))}-${Math.round(tr.end(i))} `; } catch { /* none */ } return o.trim() || 'none'; };

    /* ---- starting a stream ---- */
    /* where a stream that is started again should pick up: the playlist is read first, the segment that was playing is found in it by its number, and the player is told to start there
       (hls.js' own start is a few segments behind live, which replays what was just watched). null when that segment is not in the playlist any more. */
    function resumeStart(txt, rs) {
      let seq = 0, t = 0, d = 0;
      for (const l of String(txt || '').split('\n')) {
        if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) seq = parseInt(l.slice(22), 10) || 0;
        else if (l.startsWith('#EXTINF:')) d = parseFloat(l.slice(8)) || 0;
        else if (l && l[0] !== '#') { if (seq === rs.sn) return t + Math.max(0, Math.min(rs.off, d)); t += d; seq++; }
      }
      return null;
    }
    function startHls(url, tsUrl) {
      const rs = S.resume; S.resume = null;
      if (!rs || !S.rw) return beginHls(url, tsUrl, null);
      const cur = S.current, tok = S.hlsTok = (S.hlsTok || 0) + 1;
      fetch(url, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : '')).catch(() => '').then((txt) => {
        if (S.hlsTok !== tok || S.current !== cur || S.hls) return; // stopped, or another channel started, while the playlist was being read
        const at = resumeStart(txt, rs);
        A.noteFail(at == null ? `restart: segment ${rs.sn} is not in the playlist, starting at the usual place` : `restart: resuming at segment ${rs.sn}, ${Math.round(rs.off)} s in, not at the live edge`);
        beginHls(url, tsUrl, at);
      });
    }
    function beginHls(url, tsUrl, startAt) {
      S.liveJumps = 0; S.lvl = null; S.frag = null;
      if (window.Hls && Hls.isSupported()) {
        const hls = new Hls(Object.assign({ maxBufferLength: 15, maxMaxBufferLength: 30, backBufferLength: 10, liveSyncDurationCount: 3, manifestLoadingMaxRetry: 1, levelLoadingMaxRetry: 3, fragLoadingMaxRetry: 4, enableWorker: true }, A.hlsExtra || {}, startAt != null ? { startPosition: startAt } : {}));
        S.hls = hls;
        hls.on(Hls.Events.LEVEL_UPDATED, (_, d) => { try { const x = d.details; S.lvl = { at: Date.now(), sn: x.startSN + '-' + x.endSN, n: x.fragments.length }; } catch { /* diagnostics only */ } });
        hls.on(Hls.Events.FRAG_CHANGED, (_, d) => { try { S.playFrag = { sn: d.frag.sn, start: d.frag.start }; } catch { /* restart only */ } });
        hls.on(Hls.Events.FRAG_LOADED, (_, d) => { try { S.frag = { at: Date.now(), sn: d.frag.sn }; } catch { /* diagnostics only */ } });
        hls.on(Hls.Events.MANIFEST_PARSED, () => { const p = video.play(); if (p && p.catch) p.catch(A.startedOk(() => S.hls === hls)); });
        hls.on(Hls.Events.ERROR, (_, d) => {
          if (!d.fatal || S.hls !== hls) return;
          const net = d.type === Hls.ErrorTypes.NETWORK_ERROR;
          /* in this order: no playlist at all -> the TS stream; a segment the server's buffer no longer holds -> live; any other network trouble -> ask again (3 times);
             a decoder problem -> recover (2 times); otherwise give up and say why */
          if (net && (d.details === 'manifestLoadError' || d.details === 'manifestLoadTimeOut') && !S.triedTs && window.mpegts) {
            S.triedTs = true; S.rw = false; A.teardownPlayer(); A.showOverlay('Connecting', 'Trying the TS stream', true); startTs(tsUrl); return;
          }
          if (net && d.details === 'fragLoadError' && d.response && d.response.code === 404 && S.rw && S.liveJumps++ < 2) {
            const r = live();
            A.noteFail(`recovering to live: ${d.frag && d.frag.sn != null ? 'segment ' + d.frag.sn + ' gone, ' : ''}at ${Math.round(video.currentTime)}s, buffer ${Math.round(r.lo)}-${Math.round(r.hi)}s`);
            hls.startLoad(-1); return;
          }
          if (net && S.netRetries++ < 3) { A.noteFail(`recovering from ${d.details}${d.response && d.response.code ? ' HTTP ' + d.response.code : ''}${d.reason ? ' ' + String(d.reason).slice(0, 80) : ''} (try ${S.netRetries})`); hls.startLoad(); return; }
          if (d.type === Hls.ErrorTypes.MEDIA_ERROR && S.mediaRetries++ < 2) { A.noteFail(`recovering from ${d.details} (try ${S.mediaRetries})`); hls.recoverMediaError(); return; }
          const why = `${d.type}/${d.details}${d.response && d.response.code ? ' HTTP ' + d.response.code : ''}${d.frag && d.frag.sn != null ? ' segment ' + d.frag.sn : ''}${d.reason ? ' ' + d.reason : ''}`;
          const r = live();
          A.noteFail(why + ` | at ${Math.round(video.currentTime)}s, buffer ${Math.round(r.lo)}-${Math.round(r.hi)}s`);
          A.fail('This channel isn’t responding');
        });
        hls.loadSource(url);
        hls.attachMedia(video);
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = url;
        const p = video.play(); if (p && p.catch) p.catch(() => {});
      } else A.fail(...A.cantHls);
    }
    function startTs(url) {
      if (!(window.mpegts && mpegts.isSupported())) return A.fail(...A.cantTs);
      const pl = mpegts.createPlayer({ type: 'mpegts', isLive: true, url }, { enableWorker: true, liveBufferLatencyChasing: true, liveBufferLatencyMaxLatency: 8, liveBufferLatencyMinRemain: 1.5, autoCleanupSourceBuffer: true });
      S.ts = pl;
      pl.attachMediaElement(video);
      pl.on(mpegts.Events.ERROR, (type, detail) => { if (S.ts === pl) { A.noteFail(`ts/${type}/${detail}`); A.fail('This channel isn’t responding'); } });
      pl.load();
      const p = pl.play(); if (p && p.catch) p.catch(A.startedOk(() => S.ts === pl));
    }

    /* what the player knows about the stream, for the log lines below: is it paused, is its playlist still being refreshed, is it still loading segments */
    const ago = (t) => Math.round((Date.now() - t) / 1000) + ' s ago';
    const state = () => `${video.paused ? 'paused' : 'playing'}, ready ${video.readyState}, playlist ${S.lvl ? S.lvl.sn + ' (' + S.lvl.n + ' segments) updated ' + ago(S.lvl.at) : 'not seen'}, last segment ${S.frag ? S.frag.sn + ' loaded ' + ago(S.frag.at) : 'none yet'}`;

    /* ---- a picture that jumps by more than a moment is logged: where from, where to, what was loaded, and whether we asked for it (go live, skip, scrub) or the player did on its own ---- */
    let why = '', jl = { t: 0, at: 0, sent: 0 };
    function noteJump(kind, from, to) {
      const now = Date.now(); if (now - jl.sent < 2000) return; jl.sent = now;
      const r = live();
      A.noteFail(`jump (${kind}${why ? ', ' + why : ', by the player'}, ${S.rw ? 'buffered' : S.ts ? 'ts' : 'direct hls'}): ${Math.round(from)}s -> ${Math.round(to)}s, seekable ${Math.round(r.lo)}-${Math.round(r.hi)}s, loaded ${ranges(video.buffered)}, rate ${video.playbackRate}, ${state()}`);
    }
    video.addEventListener('seeking', () => {
      if (!S.vod && S.playing && Math.abs(video.currentTime - jl.t) > 1.5) noteJump('seek', jl.t, video.currentTime);
      why = '';
    });
    video.addEventListener('timeupdate', () => {
      const t = video.currentTime, now = Date.now();
      // time that passed on the clock since the last update bounds how far the picture can honestly have moved
      if (!S.vod && S.playing && !video.seeking && !video.paused && jl.at && t - jl.t > (now - jl.at) / 1000 * video.playbackRate + 1.5) noteJump('silent', jl.t, t);
      // any step backwards, however small: a segment played again shows up here even when it is too short to count as a jump
      if (!S.vod && S.playing && !video.paused && jl.at && t < jl.t - 0.3 && now - (jl.back || 0) > 1000) { jl.back = now; A.noteFail(`stepped back (${video.seeking ? 'seeking' : 'while playing'}, ${S.rw ? 'buffered' : S.ts ? 'ts' : 'direct hls'}): ${jl.t.toFixed(1)}s -> ${t.toFixed(1)}s, loaded ${ranges(video.buffered)}, rate ${video.playbackRate}, ${state()}`); }
      jl.t = t; jl.at = video.paused ? 0 : now;
    });

    /* ---- the watchdog: staying close to live matters more than missing a few seconds. An HLS picture that is "playing" but has not moved for 10 s is
       started again from scratch, as if the channel had been left and come back to: it lands at the live edge. If that picture is also stuck 10 s on,
       it gives up and says so. Short stalls (under 10 s) are left to the spinner. Rewinding and pausing are the viewer's own doing and never trigger this:
       a paused picture is not checked, and a rewound one is moving. ---- */
    let fz = { t: -1, at: 0, since: 0, tries: 0, cur: '', waited: false };
    setInterval(() => {
      const cur = S.current ? S.current.p + '/' + S.current.s : '';
      if (cur !== fz.cur) fz = { t: -1, at: 0, since: 0, tries: 0, cur, waited: false };
      // a seek that never finishes counts as frozen too (the position stops where the seek aimed, with the spinner showing), so seeking does not stand the check down
      if (!cur || !S.hls || S.vod || !S.playing || video.paused || (A.busy && A.busy()) || S.tearing) { fz.at = 0; fz.since = 0; fz.t = -1; return; }
      const t = video.currentTime, now = Date.now();
      if (Math.abs(t - fz.t) > 0.05) { if (Math.abs(t - fz.t) > 3 || !fz.at) fz.tries = 0; fz.t = t; fz.at = now; fz.since = now; fz.waited = false; return; }
      if (!fz.at) fz.at = now;
      if (!fz.since) fz.since = now;
      if (now - fz.at < 10000) return;
      fz.at = now;
      const r = live();
      /* frozen right at the live edge means nothing newer exists: the provider stopped sending, and starting over cannot bring it back. It would only put the picture
         back a few segments, so the same video is shown twice. Wait for the provider (up to 45 s); the picture carries on by itself when it returns. */
      if (S.rw && r.hi - t < 4 && now - fz.since < 45000) {
        if (!fz.waited) { fz.waited = true; A.noteFail(`picture frozen at the live edge (${Math.round(r.hi - t)} s from it): the provider has stopped sending, waiting for it instead of restarting`); }
        return;
      }      A.noteFail(`picture frozen (try ${fz.tries + 1}): at ${Math.round(t)}s, seekable ${Math.round(r.lo)}-${Math.round(r.hi)}s, loaded ${ranges(video.buffered)}, ready ${video.readyState}, ${video.videoWidth}x${video.videoHeight}, ${state()}`);
      /* a first restart picks up where the picture stopped, so nothing is shown twice; if that is stuck too, the next one goes to the live edge */
      if (fz.tries === 0) { fz.tries = 1; if (S.rw && S.playFrag) S.resume = { sn: S.playFrag.sn, off: Math.max(0, t - S.playFrag.start) }; A.restart(); }
      else if (fz.tries === 1) { fz.tries = 2; S.resume = null; A.restart(); }
      else { fz.tries = 3; A.fail('This channel isn’t responding'); }
    }, 2000);

    /* ---- diagnostic only: how far behind the live edge is the picture, and is it growing? Each short stall that resumes where it stopped adds its length
       to the delay. A line is logged when the delay first passes 10, 20, 30, 60 and 120 s on a channel, when a stall of 2 s or more ends (with the delay
       after it), and when the delay falls back under 10 s. Time after a pause or rewind by the viewer is marked as theirs. Nothing here changes playback. ---- */
    let lg = { cur: '', step: 0, manual: false, stallAt: 0, stalls: 0, since: 0 };
    const behind = () => { const r = live(); return r.hi ? r.hi - video.currentTime : -1; };
    video.addEventListener('pause', () => { if (!S.vod && S.playing && !video.ended) lg.manual = true; });
    video.addEventListener('waiting', () => { if (!S.vod && S.playing && !video.paused && !lg.stallAt) lg.stallAt = Date.now(); });
    video.addEventListener('playing', () => {
      if (!lg.stallAt) return;
      const d = (Date.now() - lg.stallAt) / 1000; lg.stallAt = 0;
      if (d >= 2 && !S.vod) { lg.stalls++; A.noteFail(`behind live: stall of ${d.toFixed(1)} s ended, now ${Math.round(behind())} s behind (stall ${lg.stalls} on this channel${lg.manual ? ', after a pause or rewind' : ''}), ${S.rw ? 'buffered' : S.ts ? 'ts' : 'direct hls'}`); }
    });
    setInterval(() => {
      const cur = S.current ? S.current.p + '/' + S.current.s : '';
      if (cur !== lg.cur) lg = { cur, step: 0, manual: false, stallAt: 0, stalls: 0, since: Date.now() };
      if (!cur || !S.hls || S.vod || !S.playing || video.paused) return;
      const b = behind(); if (b < 0) return;
      // 10-30 s behind is normal now, so only log a new high past 30 s (30/60/120) and the return to near live
      const steps = [30, 60, 120]; let k = 0; while (k < steps.length && b >= steps[k]) k++;
      if (k > lg.step) { lg.step = k; A.noteFail(`behind live: ${Math.round(b)} s behind the live edge (${Math.round((Date.now() - lg.since) / 1000)} s after this channel started, ${lg.stalls} stalls so far${lg.manual ? ', viewer has paused or rewound' : ''}), ${S.rw ? 'buffered' : S.ts ? 'ts' : 'direct hls'}`); }
      else if (lg.step > 0 && b < 15) { lg.step = 0; A.noteFail(`behind live: back within ${Math.round(b)} s of the live edge`); }
    }, 2000);

    return { startHls, startTs, live, why: (w) => { why = w; } };
  };
})();
