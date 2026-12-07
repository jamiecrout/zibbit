'use strict';
/* How close a name or title is to what was typed, for ordering search results. The yes/no of whether something matches is decided by the caller;
 * this only says how good a match it is (5 best, 0 none):
 *   5 exact   4 starts with it   3 all the words, in order   2 all the words, any order   1 the words only as parts of words */
const SUP = /[²³¹ʰ-ʸˠ-ˤᴬ-ᵪᵸᶛ-ᶿ⁰ⁱ⁴-₎ₐ-ₜ]+/g;
const QUALITY = /\b(?:uhd|fhd|hd|sd|4k|8k|hevc|h\.?265|raw|50fps|60fps)\b/g;

/* the words of a name or title, plain: no accents or superscripts, "&" as "and", no leading "The".
 * kind 'name' (a channel) also drops [tags] and (tags), a country prefix such as "US:" and quality words such as HD; a program title keeps those. */
function words(text, kind) {
  let s = String(text || '').replace(SUP, ' ').normalize('NFKD').replace(/[̀-ͯ]/g, '');
  if (kind === 'name') s = s.replace(/[[(][^\])]*[\])]/g, ' ').replace(/^\s*\|?[A-Za-z]{2,3}\|?\s*[:|]\s*/, '');
  s = s.toLowerCase().replace(/&/g, ' and ');
  if (kind === 'name') s = s.replace(QUALITY, ' ');
  const w = s.replace(/[^\p{L}\p{N}\s]+/gu, ' ').split(/\s+/).filter(Boolean);
  if (w.length > 1 && w[0] === 'the') w.shift();
  return w;
}

/* 0 when there is nothing to compare, else 1..5 as above */
function score(query, target, kind) {
  const q = words(query, kind), t = words(target, kind);
  if (!q.length || !t.length) return 0;
  const n = q.length;
  if (q.length === t.length && q.every((w, i) => w === t[i])) return 5;
  if (t.length >= n && q.every((w, i) => (i < n - 1 ? t[i] === w : t[i].startsWith(w)))) return 4; // the last word may be unfinished
  let at = 0, inOrder = true;
  for (const w of q) { const j = t.indexOf(w, at); if (j < 0) { inOrder = false; break; } at = j + 1; }
  if (inOrder) return 3;
  if (q.every((w) => t.includes(w))) return 2;
  return 1;
}
module.exports = { words, score };
