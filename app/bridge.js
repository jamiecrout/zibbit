'use strict';
/* One numbering for a channel, whether the player is on the server's buffer or on the provider's own playlist.
 * The player counts segments by their media sequence number. When a channel moves between the buffer (numbers like 2005) and the provider's
 * playlist (numbers like 565), it was handed a list from a different count, did not know where it stood in it, and jumped around to find its place.
 * Here the provider's list is renumbered to carry on from wherever the buffer got to, with a discontinuity mark at the join; the buffer, when it starts
 * again, carries on from where this got to (transcode.directMark). A provider that restarts its own numbering is joined the same way.
 * A channel that was live a moment ago and now answers with a tiny list marked as ended is a placeholder, not a stream (hls.js takes an ended list as the
 * end of the stream and never asks again, so the picture froze until the page's watchdog restarted it): it is passed on as a live list, with a join each way,
 * so the player keeps asking and carries on by itself when the real list is back. */
module.exports = function bridge(o) {
  const st = new Map();   // key -> { off, outEnd, rawStart, disc: [out seq...], gone, d0, total }
  const SEQ = /^#EXT-X-MEDIA-SEQUENCE:(\d+)/m;

  function apply(text, key) {
    if (!/^#EXTM3U/.test(text) || /#EXT-X-DISCONTINUITY\b|#EXT-X-STREAM-INF|#EXT-X-MAP|#EXT-X-KEY/.test(text.replace(/#EXT-X-DISCONTINUITY-SEQUENCE:\d+/g, ''))) return text;
    const n = (text.match(/^#EXTINF/gm) || []).length; if (!n) return text;
    const now = o.now ? o.now() : Date.now();
    let ph = false;
    if (/#EXT-X-ENDLIST/.test(text)) {
      const s0 = st.get(key);
      if (!s0 || now - s0.at > 600000 || n > 2) return text;   // an ended list that is not a placeholder for a channel that was just live is left alone
      ph = true; text = text.replace(/^#EXT-X-ENDLIST[^\n]*\n?/m, '').replace(/^#EXT-X-PLAYLIST-TYPE:[^\n]*\n?/m, '');
    }
    const m = SEQ.exec(text), raw = m ? parseInt(m[1], 10) : 0;
    const end = o.endOf(key);                                   // where the buffer's numbering stands now: { n, d } or null
    let s = st.get(key);
    if (s && end && end.n > s.outEnd) s = null;                 // the buffer has run since: start again from where it got to
    if (!s) {
      if (!end) s = { off: 0, outEnd: raw - 1, rawStart: raw, disc: [], gone: 0, d0: 0, total: 0 };           // nothing to carry on from: as it is
      else s = { off: end.n + 1 - raw, outEnd: end.n, rawStart: raw, disc: [end.n + 1], gone: 0, d0: end.d, total: 1 };
    } else if (raw < s.rawStart || ph !== !!s.ph) {             // the provider began its numbering again, or its placeholder starts or ends
      s.off = s.outEnd + 1 - raw; s.disc.push(s.outEnd + 1); s.total++;
    }
    if (o.note && s.ph !== undefined && ph !== !!s.ph) { try { o.note(ph ? 'placeholder' : 'back', key, n); } catch { /* log only */ } }
    s.ph = ph; s.at = now; s.rawStart = raw;
    const start = raw + s.off;
    s.outEnd = Math.max(s.outEnd, start + n - 1);
    while (s.disc.length && s.disc[0] < start) { s.disc.shift(); s.gone++; }
    st.set(key, s);
    if (st.size > 500) { for (const k of st.keys()) { if (k !== key) { st.delete(k); break; } } }
    if (o.mark) o.mark(key, s.outEnd, s.d0 + s.gone + s.disc.length, now);
    if (!s.off && !s.disc.length && !s.gone && !s.d0) return text;   // nothing to change
    const dseq = s.d0 + s.gone + s.disc.filter((x) => x < start).length;
    const out = []; let k = 0;
    for (const line of text.split(/\r?\n/)) {
      if (/^#EXT-X-MEDIA-SEQUENCE:/.test(line)) { out.push('#EXT-X-MEDIA-SEQUENCE:' + start); if (dseq > 0) out.push('#EXT-X-DISCONTINUITY-SEQUENCE:' + dseq); continue; }
      if (/^#EXT-X-DISCONTINUITY-SEQUENCE:/.test(line)) continue;
      if (/^#EXTINF/.test(line)) { if (s.disc.includes(start + k) && !(k === 0 && false)) out.push('#EXT-X-DISCONTINUITY'); k++; }
      out.push(line);
    }
    if (!m && !out.some((l) => /^#EXT-X-MEDIA-SEQUENCE:/.test(l))) { const i = out.findIndex((l) => /^#EXTINF|^#EXT-X-TARGETDURATION/.test(l)); out.splice(i < 0 ? 1 : i, 0, '#EXT-X-MEDIA-SEQUENCE:' + start); }
    return out.join('\n');
  }
  return { apply, _st: st };
};
