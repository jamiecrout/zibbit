'use strict';
/* Official channel logos.
 * A provider's playlist names a logo per channel, and many of them are not the channel's own: the logo of the group it came from (a streaming
 * service's, say) sits on dozens of unrelated channels. This module keeps a catalog of official logos (the iptv-org channel database: names, other
 * names, country, logo address), lines a channel up with an entry by its cleaned name and country, and says which logo to show.
 *
 * Rules, strict on purpose (a wrong logo is worse than the provider's):
 *  - the name is cleaned the same way on both sides (cleanParts: no HD/FHD, East/West, "TV", "Channel", prefix);
 *  - the country comes from the channel's own prefix ("UK|", "CA:"), else its group's, else none;
 *  - with a country: only an entry from that country counts; without: the one entry for the name if there is exactly one, else the single US one;
 *  - two different logos left after that = no match, the provider's logo stays;
 *  - a local station of a US broadcast network ("NBC 21 JACKSON MS (WLBT)", "ABC 3 ...") shows its network's logo;
 *  - a provider logo that sits on many differently named channels is a group logo: it is dropped (initials show) unless the channel has an official one. */
const fs = require('fs');
const path = require('path');

const API = 'https://iptv-org.github.io/api/';
const WEEK = 7 * 86400 * 1000;
const ALIAS = { usa: 'us', gb: 'uk', gbr: 'uk', can: 'ca', aus: 'au', deu: 'de', fra: 'fr', esp: 'es', ita: 'it', mex: 'mx', bra: 'br', irl: 'ie', nld: 'nl' };
const NETWORKS = ['abc', 'cbs', 'cw', 'fox', 'nbc'];

/* which of a channel's logos to use: one in use, the channel's own (not a regional feed's), a format with a see-through background, bigger up to a point */
function score(l) {
  let s = 0;
  if (l.in_use) s += 100;
  if (!l.feed) s += 50;
  const f = String(l.format || '').toUpperCase();
  s += f === 'SVG' ? 30 : f === 'PNG' ? 28 : f === 'WEBP' ? 20 : f === 'AVIF' ? 10 : f === 'JPEG' ? 0 : -20;
  if ((l.tags || []).includes('color')) s += 3;
  s += Math.min(+l.width || 0, 600) / 100;
  return s;
}

module.exports = function ({ cleanParts, callSigns, configDir, log }) {
  const file = path.join(configDir, 'cache', 'logo-catalog.json');
  let cat = null; // { t, k: { cleaned name: [[country, url], ...] }, cc: [country codes] }
  let ccSet = new Set();
  let ver = 0;
  const memo = new Map();

  /* the compact catalog from the two lists */
  function build(channels, logos) {
    const best = new Map();
    for (const l of logos || []) {
      if (!l || !l.channel || !/^https?:\/\//i.test(l.url || '')) continue;
      const b = best.get(l.channel);
      if (!b || score(l) > score(b)) best.set(l.channel, l);
    }
    const k = {}, cc = new Set();
    for (const c of channels || []) {
      const l = best.get(c.id);
      if (!l || !c.country) continue;
      const co = String(c.country).toLowerCase();
      cc.add(co);
      [c.name, ...(c.alt_names || [])].forEach((nm, ni) => {
        const key = cleanParts(nm).k;
        if (!key || key.length < 2) return;
        const arr = k[key] || (k[key] = []);
        const old = arr.find((x) => x[0] === co && x[1] === l.url);
        if (old) { if (!ni) old[2] = 1; } else arr.push([co, l.url, ni ? 0 : 1]); // third: 1 when the channel's own name (not another name it is known by) gave this key
      });
    }
    return { t: Date.now(), k, cc: [...cc] };
  }
  function use(c) { cat = c; ccSet = new Set(c.cc || []); ccSet.add('uk'); memo.clear(); ver++; }

  /* a provider's list-type prefix (TV:, RK:) is not a country, even where it spells one's code (TV is Tuvalu) */
  const country = (x) => { x = String(x || '').toLowerCase(); x = ALIAS[x] || x; return x !== 'tv' && ccSet.has(x) ? x : ''; };

  const distinct = (c) => [...new Set(c.map((x) => x[1]))];
  function pick(cands, cc) {
    if (!cands || !cands.length) return '';
    let c = cands;
    if (cc) c = cands.filter((x) => x[0] === cc);
    else if (distinct(cands).length > 1) { const us = cands.filter((x) => x[0] === 'us'); c = us.length ? us : []; }
    let urls = distinct(c);
    if (urls.length > 1) urls = distinct(c.filter((x) => x[2])); // several channels answer to this name: the one that is named that wins
    return urls.length === 1 ? urls[0] : '';
  }

  /* the official logo address for a channel (name, group name), or '' */
  function match(name, group) {
    if (!cat) return '';
    const mk = name + '\u0001' + (group || '');
    if (memo.has(mk)) return memo.get(mk);
    let out = '';
    const cp = cleanParts(name);
    const cc = country(cp.cc) || country(cleanParts(group || '').cc);
    out = pick(cat.k[cp.k], cc);
    if (!out && (!cc || cc === 'us')) {
      const raw = String(name || '').replace(/[^\x20-\x7e]/g, '').trim();
      const m = /^(?:[A-Za-z]{2,3}\s*[|:]\s*)?(abc|cbs|cw|fox|nbc)\b(.*)$/i.exec(raw);
      if (m && NETWORKS.includes(m[1].toLowerCase()) && (/^[\s:|-]*\d{1,3}\b/.test(m[2]) || callSigns(raw).length)) out = pick(cat.k[m[1].toLowerCase()], 'us');
    }
    if (memo.size > 60000) memo.clear();
    memo.set(mk, out);
    return out;
  }

  /* provider logos that sit on many differently named channels: a group's logo, not a channel's */
  const sharedSets = new WeakMap();
  function shared(channels) {
    let s = sharedSets.get(channels);
    if (s) return s;
    const by = new Map();
    for (const ch of channels) {
      if (!ch.i) continue;
      let e = by.get(ch.i);
      if (!e) by.set(ch.i, (e = { n: 0, names: new Set() }));
      e.n++; e.names.add(cleanParts(ch.n).k);
    }
    s = new Set();
    for (const [u, e] of by) if (e.n >= 8 && e.names.size >= 8) s.add(u);
    sharedSets.set(channels, s);
    return s;
  }

  /* what to show for a channel: { url, official } where url is '' when the provider's logo is a group logo and nothing official is known */
  function resolve(channels, ch, on) {
    if (on !== false) {
      const u = match(ch.n, ch.c);
      if (u) return { url: u, official: true };
      if (ch.i && shared(channels).has(ch.i)) return { url: '', official: false };
    }
    return { url: ch.i || '', official: false };
  }

  /* how many of a provider's channels got an official logo, and how many group logos were dropped */
  function stats(channels) {
    let off = 0, drop = 0;
    const sh = shared(channels);
    for (const ch of channels) { if (match(ch.n, ch.c)) off++; else if (ch.i && sh.has(ch.i)) drop++; }
    return { total: channels.length, official: off, dropped: drop };
  }

  async function fetchJson(u, UA) {
    const r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw new Error(`${u} answered HTTP ${r.status}`);
    return r.json();
  }
  /* loads the saved catalog if it is under a week old, else downloads a fresh one (the saved one stays in use if that fails) */
  async function load(UA) {
    let saved = null;
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
    if (saved && saved.k && Date.now() - saved.t < WEEK) { if (!cat) { use(saved); return true; } return false; }
    try {
      const [chs, lgs] = await Promise.all([fetchJson(API + 'channels.json', UA), fetchJson(API + 'logos.json', UA)]);
      const c = build(chs, lgs);
      try { fs.writeFileSync(file, JSON.stringify(c)); } catch (e) { log(`the logo catalog could not be saved: ${e.message}`); }
      use(c);
      log(`Logos: catalog downloaded (${Object.keys(c.k).length} names with an official logo)`);
      return true;
    } catch (e) {
      log(`Logos: the catalog could not be downloaded (${e.message})${saved && saved.k ? '; using the saved one' : ''}`);
      if (saved && saved.k && !cat) { use(saved); return true; }
      return false;
    }
  }

  return { build, use, match, resolve, stats, load, ready: () => !!cat, version: () => ver, _shared: shared };
};
