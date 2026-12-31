'use strict';
/* "Top channels": the best-known English-language networks, found in each provider's own channel list and kept listed with the over-the-air networks (ABC, CBS, CW, FOX, NBC) first and the rest A to Z.
 *
 * The networks are the English-language ones from IndieWire's ranking of U.S. channels by 2023 primetime viewers (Nielsen); Spanish-language
 * channels are left out. For each network the provider's channels are searched by cleaned name, and one is chosen:
 *   1. not one that gave no picture when it was tried (the resolution scan, see scanner.js)
 *   2. a channel marked U.S. before one with no country, and that before a U.K. or Canadian one (other countries are never taken; French Canadian ones are left out)
 *   3. for NBC, CBS, ABC, FOX and CW: a station from the places named in the "topLocal" setting (call signs or towns, nearest first), the nearest one named winning
 *   4. one that is known to play (the scan saw a picture) before one that has not been tried
 *   5. the sharpest picture (what the scan measured, otherwise what the name says: 4K, FHD, HD, SD)
 *   6. the provider's own order
 * The next best few are kept as the ones to try when the pick goes bad, and the scan keeps looking at them. */

// name[=other names, comma separated][|local]   (names are cleaned the way guide names are: "&" and "and", punctuation, HD/FHD tags and filler words do not matter)
const NAMES = [
  'ABC|local', 'ACCUWEATHER', 'ADULT SWIM', 'AMC', 'AMERICAN HEROES CHANNEL', 'ANIMAL PLANET', 'ANTENNA TV', 'AXS TV', 'A&E NETWORK=a and e,ae,a&e',
  'BABY FIRST TV=babyfirst', 'BBC AMERICA', 'BET', 'BET HER', 'BIG TEN NETWORK=btn', 'BEIN SPORT=bein sports', 'BOOMERANG', 'BOUNCE TV', 'BRAVO',
  'CARTOON NETWORK', 'CATCHY COMEDY', 'CBS|local', 'CHARGE!=charge', 'CLEO TV', 'CMT', 'CNBC', 'CNN', 'COMEDY CENTRAL', 'COMEDY.TV=comedy tv', 'COMET', 'COOKING CHANNEL', 'COURT TV', 'COURT TV MYSTERY', 'COZI TV=cozi', 'CW=the cw,cw network|local',
  'DABL', 'DEFY TV', 'DESTINATION AMERICA', 'DISCOVERY CHANNEL=discovery', 'DISCOVERY FAMILY CHANNEL=discovery family', 'DISCOVERY LIFE CHANNEL=discovery life', 'DISNEY CHANNEL', 'DISNEY JUNIOR=disney jr', 'DISNEY XD',
  'E!=e,e entertainment', 'ESPN', 'ESPN2', 'ESPNU', 'FETV=family entertainment tv', 'FOOD NETWORK', 'FOX|local', 'FOX BUSINESS NETWORK=fox business', 'FOX NEWS CHANNEL=fox news', 'FOX SPORTS 1=fs1', 'FOX SPORTS 2=fs2', 'FREEFORM', 'FX', 'FX MOVIE CHANNEL=fxm', 'FXX', 'FYI',
  'GET TV=gettv', 'GOLF CHANNEL', 'GRIT', 'GREAT AMERICAN FAMILY=gaf', 'GSN', 'HALLMARK CHANNEL', 'HALLMARK DRAMA', 'HALLMARK MOVIES & MYSTERIES=hallmark movies and mysteries,hallmark mystery', 'HBO=hbo prime', 'HEROES AND ICONS=heroes icons',
  'HGTV', 'HISTORY=history channel', 'HLN', 'ID=investigation discovery', 'IFC TV=ifc', 'INSP', 'ION', 'JUSTICE CENTRAL',
  'LAFF', 'LIFETIME TELEVISION=lifetime', 'LIFETIME MOVIE NETWORK=lmn,lifetime movies', 'LOGO', 'MAGNOLIA NETWORK', 'ME TV=metv', 'MLB NETWORK', 'MOTOR TREND', 'MSNBC=ms now', 'MTV', 'MTV2',
  'NATIONAL GEOGRAPHIC=nat geo,national geographic channel', 'NAT GEO WILD', 'NBA TV=nba-tv', 'NBC|local', 'NBCLX', 'NEWSMAX TV=newsmax', 'NEWSNATION', 'NFL NETWORK', 'NICK AT NITE=nick-at-nite', 'NICK JR', 'NICKELODEON=nick', 'NICKTOONS',
  'OUTDOOR CHANNEL', 'OVATION', 'OWN', 'OXYGEN MEDIA=oxygen', 'PARAMOUNT=paramount network', 'POP', 'REELZ', 'RFD TV=rfd-tv', 'SCIENCE=science channel', 'SHOWTIME=showtime prime', 'SMITHSONIAN', 'SPORTSMAN CHANNEL', 'START TV', 'STARZ=starz primary', 'STORY TELEVISION=story tv', 'SUNDANCE TV', 'SYFY',
  'TBD TV=tbd', 'TBS', 'TEENNICK', 'TENNIS CHANNEL', 'THE COWBOY CHANNEL=cowboy channel', 'THE WEATHER CHANNEL=weather channel', 'TLC', 'TNT', 'TRAVEL CHANNEL', 'TRUEREAL', 'TRUTV', 'TV LAND=tvland', 'TV ONE',
  'UNIVERSAL KIDS', 'UP=up tv', 'USA NETWORK=usa', 'VH1', 'VICE', 'WE TV=wetv'
];

const CC_RANK = { '': 1, us: 0, usa: 0, ca: 2, can: 2, uk: 2, gb: 2, gbr: 2 }; // the countries that are taken; the ones below are not
/* A name's prefix ("US:", "TV|", "RK:") is a country only when it is one of these. Providers also use prefixes for the kind of list a channel is in
   (TV, Roku, Prime, NBA, 4K...), and those say nothing about where the channel is from, so they are ignored. */
const FOREIGN = new Set('fr fra de ger deu es esp it ita pt por nl nld be bel ch swi at aut pl pol tr tur ar ara br bra mx mex in ind pk pak ru rus ua ukr se swe no nor dk dan fi fin gr gre ro rou bg bgr hu hun cz cze sk svk rs srb hr hrv si slo al alb ba bih mk mkd lt ltu lv lva ee est ie irl il isr ir irn iq irq sa ksa ae uae eg egy ma mar dz dza tn tun jp jpn kr kor cn chn hk tw tha th vn vnm id idn my mys ph phl sg au aus nz nzl za zaf ng ngr ke ken co col cl chl pe per ve ven ec ecu uy ury cu cub do dom pr pri la lat latam'.split(' '));
const FRENCH = /\b(?:fr|fra|french|francais|fran[cç]ais|qu[eé]bec|qc|rds|tva|ici)\b/i;
const tagHeight = (raw) => {
  const t = String(raw || '').normalize('NFKC');
  return /\b(?:4K|UHD)\b/i.test(t) ? 2160 : /\bFHD\b/i.test(t) ? 1080 : /\bHD\b/i.test(t) ? 720 : /\bSD\b/i.test(t) ? 480 : 0;
};

module.exports = function toplist(o) {
  const cleanParts = o.cleanParts;
  const entries = NAMES.map((spec) => {
    const local = /\|local$/.test(spec); spec = spec.replace(/\|local$/, '');
    const [name, alt] = spec.split('=');
    const keys = new Set([cleanParts(name).k, ...String(alt || '').split(',').map((x) => cleanParts(x.trim()).k)].filter(Boolean));
    return { id: cleanParts(name).k.replace(/ /g, '-') || name.toLowerCase(), name, keys, local, base: cleanParts(name).k };
  }).sort((a, b) => (b.local - a.local) || a.name.replace(/^THE /, '').localeCompare(b.name.replace(/^THE /, ''), 'en', { numeric: true }));

  /* a provider's channels by cleaned name, made once per catalog */
  const indexes = new WeakMap();
  function index(cat) {
    let x = indexes.get(cat); if (x) return x;
    const gcc = new Map(), gname = new Map(); for (const c of cat.categories || []) { gcc.set(c.id, cleanParts(c.name).cc); gname.set(c.id, String(c.name || '')); }
    const byKey = new Map(), bySid = new Map(), list = [];
    cat.channels.forEach((ch, order) => {
      if (String(ch.n).includes('#')) return; // a name with a # in it is a divider or filler line, not a channel
      const p = cleanParts(ch.n), own = p.cc in CC_RANK || FOREIGN.has(p.cc) ? p.cc : '', grp = gcc.get(ch.c) || '', cc = own || (grp in CC_RANK || FOREIGN.has(grp) ? grp : '');
      const rec = { ch, key: p.k, cc, order, fr: FRENCH.test(String(ch.n) + ' | ' + (gname.get(ch.c) || '')) };
      list.push(rec); bySid.set(ch.s, rec);
      if (!byKey.has(p.k)) byKey.set(p.k, []);
      byKey.get(p.k).push(rec);
    });
    x = { byKey, bySid, list }; indexes.set(cat, x); return x;
  }
  /* the "topLocal" setting is a list of call signs and towns, nearest first: a station that names the first one beats one that names the second, and so on */
  const localRes = (tokens) => (tokens || []).map((s) => String(s).trim().toLowerCase().replace(/[^a-z0-9 ]/g, '')).filter(Boolean).map((t) => new RegExp('\\b' + t + '\\b'));
  const nearness = (res, raw) => { const n = String(raw).toLowerCase().normalize('NFKC'); for (let i = 0; i < res.length; i++) if (res[i].test(n)) return i; return -1; };

  /* the candidates for one network: exact matches (and the local stations for the over-the-air ones), best first. all: also other countries and French
     feeds, for the person to choose from by hand */
  function candidates(ix, e, ctx, all) {
    const res = localRes(ctx.local), cand = [];
    for (const k of e.keys) for (const r of ix.byKey.get(k) || []) cand.push({ r, loc: -1 });
    if (e.local && res.length) for (const r of ix.list) if (r.key.startsWith(e.base + ' ')) { const k = nearness(res, r.ch.n); if (k >= 0) cand.push({ r, loc: k }); }
    const seen = new Set();
    const ok = cand.filter((c) => (all || (c.r.cc in CC_RANK && !c.r.fr)) && !(ctx.hidden && ctx.hidden.has(c.r.ch.s)) && (seen.has(c.r.ch.s) ? false : (seen.add(c.r.ch.s), true)));
    const sc = (c) => {
      const s = c.r.ch.s, h = ctx.height ? ctx.height(s) : 0, dead = !h && ctx.dead && ctx.dead(s);
      return [dead ? 1 : 0, c.r.cc in CC_RANK ? CC_RANK[c.r.cc] : 9, c.loc < 0 ? 1e6 : c.loc, h ? 0 : 1, -(h || tagHeight(c.r.ch.n)), c.r.order];
    };
    ok.sort((a, b) => { const x = sc(a), y = sc(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; });
    return ok;
  }
  /* ctx: { height(sid) known picture height or 0, dead(sid) tried and no picture, local: ['wlbt', ...] nearest first, hidden: Set of sids, pin(entry id) -> the feed the person chose }
     returns the picks (over-the-air networks first, then A to Z) with up to three spares each */
  function build(cat, ctx) {
    const ix = index(cat), out = [];
    for (const e of entries) {
      let ok = candidates(ix, e, ctx, false);
      const pin = ctx.pin ? ctx.pin(e.id) : '', pr = pin ? ix.bySid.get(pin) : null; // a feed the person chose stays, whatever its name or country, while it is still in the list
      if (pr && !(ctx.hidden && ctx.hidden.has(pin))) ok = [{ r: pr, loc: -1 }, ...ok.filter((c) => c.r.ch.s !== pin)];
      if (!ok.length) continue;
      out.push({ id: e.id, name: e.name, ch: ok[0].r.ch, pinned: !!(pr && ok[0].r === pr), spares: ok.slice(1, 4).map((c) => c.r.ch) });
    }
    return out;
  }
  /* what the person can choose from for one network: the exact matches first (best first), then any other channel with the network's name in its name */
  function options(cat, id, ctx) {
    const e = entries.find((x) => x.id === id); if (!e) return null;
    const ix = index(cat), exact = candidates(ix, e, ctx, true), seen = new Set(exact.map((c) => c.r.ch.s)), loose = [];
    const pad = ' ' + e.base + ' ';
    for (const r of ix.list) if (!seen.has(r.ch.s) && !(ctx.hidden && ctx.hidden.has(r.ch.s)) && (' ' + r.key + ' ').includes(pad)) loose.push({ r, loc: -1 });
    return exact.concat(loose).slice(0, 60).map((c) => ({ ch: c.r.ch, cc: c.r.cc }));
  }
  const watch = (picks) => { const s = new Set(); for (const p of picks) { s.add(p.ch.s); for (const x of p.spares) s.add(x.s); } return s; };
  return { build, options, watch, entries, tagHeight };
};
module.exports.NAMES = NAMES;
