'use strict';
// Preference-aware selection + human explanation of packages. Pure (no I/O).
// Works for flights, buses, trains and hotel-only packages. Default order is cheapest first;
// anything the user asks for ("evening", "direct", "fastest", "under 50k", "4 star") adapts it.
// Missing data never throws: unknown fields simply mean "no opinion".

const LIMIT = 4;
const WINDOWS = {
  morning:   { from: 300,  to: 719,  label: 'morning' },
  afternoon: { from: 720,  to: 1019, label: 'afternoon' },
  evening:   { from: 1020, to: 1319, label: 'evening' },
  night:     { from: 1320, to: 299,  label: 'night' },
};
const clean = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9:$ ,.]/g, ' ').replace(/\s+/g, ' ').trim();

// ---------- reading a request ----------
function hm(h, m, ap) {
  h = parseInt(h, 10); m = parseInt(m || '0', 10);
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  return h * 60 + m;
}

function parsePreferences(text) {
  const t = clean(text);
  const p = {};
  if (!t) return p;

  // clearing words first, so "any time, direct" still sets direct
  if (/\b(any ?time|time doesn t matter|whenever|any time of day|flexible on time)\b/.test(t)) p.timeWindow = null;
  if (/\b(layovers? (are )?(ok|fine)|allow (layovers|stops)|stops? (are )?(ok|fine)|don t mind (a )?(layover|stop)s?)\b/.test(t)) { p.directOnly = null; p.maxStops = null; }

  if (/\b(cheapest|cheap|lowest|most affordable|affordable|least expensive|best price|best deal|budget|bei nafuu)\b/.test(t)) p.sort = 'cheapest';
  if (/\b(fastest|quickest|shortest|least time|asap)\b/.test(t)) p.sort = 'fastest';
  if (/\b(luxury|top rated|best rated|nicest|premium|most comfortable)\b/.test(t)) p.sort = 'quality';

  const a = /\bafter (\d{1,2})(?::(\d{2}))? ?(am|pm)?\b/.exec(t);
  const b = /\bbefore (\d{1,2})(?::(\d{2}))? ?(am|pm)?\b/.exec(t);
  if (a || b) {
    p.timeWindow = { from: a ? hm(a[1], a[2], a[3] || (parseInt(a[1], 10) <= 11 && !a[2] ? 'pm' : '')) : 0,
                     to:   b ? hm(b[1], b[2], b[3]) : 1439, label: a && b ? 'in your time window' : a ? `after ${a[1]}${a[3] || ''}` : `before ${b[1]}${b[3] || ''}` };
  } else if (/\b(red ?eye|overnight|late night|at night|night (flight|bus|train))\b/.test(t)) p.timeWindow = WINDOWS.night;
  else if (/\b(evening|jioni)\b/.test(t)) p.timeWindow = WINDOWS.evening;
  else if (/\b(morning|early|asubuhi)\b/.test(t)) p.timeWindow = WINDOWS.morning;
  else if (/\b(afternoon|mchana)\b/.test(t)) p.timeWindow = WINDOWS.afternoon;

  if (/\b(direct|non ?stop|no layovers?|no stops?|without (a )?(layover|stop)s?|no connections?)\b/.test(t)) { p.directOnly = true; }
  const ms = /\b(one|1|two|2) stops? (at most|max|or fewer)\b/.exec(t);
  if (ms) p.maxStops = /^(one|1)$/.test(ms[1]) ? 1 : 2;

  if (/\b(by )?(bus|coach)\b/.test(t) && !/\bbus station\b/.test(t)) p.mode = 'bus';
  else if (/\b(by )?(train|sgr|madaraka)\b/.test(t)) p.mode = 'train';
  else if (/\b(fly|flight|flights|plane|airline)\b/.test(t)) p.mode = 'flight';

  if (/\b(refundable|flexible (fare|ticket|booking)|free cancell?ation)\b/.test(t) && !/\bnon ?refundable\b/.test(t)) p.refundable = true;

  const st = /\b([3-5]) ?-? ?stars?\b/.exec(t);
  if (st) p.minStars = parseInt(st[1], 10);

  const mp = /\b(?:under|below|less than|max(?:imum)?|up to|budget of|within)\s*(?:kes|ksh|kshs)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k|m)?\b/.exec(t);
  if (mp && !/[$]|\busd\b|\bdollars?\b|\beur\b|\bgbp\b/.test(t)) {
    let n = parseFloat(mp[1].replace(/,/g, '')); if (mp[2] === 'k') n *= 1e3; if (mp[2] === 'm') n *= 1e6;
    if (n >= 1000) p.maxPriceKES = Math.round(n);
  }
  if (/\b(no (price )?limit|any price|money (is )?no object)\b/.test(t)) p.maxPriceKES = null;
  return p;
}

// New request wins; anything not mentioned is kept. null means "cleared".
function mergePrefs(prior, delta) {
  const out = { ...(prior || {}) };
  Object.keys(delta || {}).forEach((k) => { if (delta[k] === null) delete out[k]; else out[k] = delta[k]; });
  return out;
}
const hasPrefs = (p) => !!p && Object.keys(p).length > 0;

// ---------- reading a package ----------
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
function minutesOf(timeStr) {
  const m = /(\d{1,2}):(\d{2})/.exec(String(timeStr || ''));
  return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null;
}
function durationMin(d) {
  if (d == null) return null;
  if (typeof d === 'number') return d > 0 ? Math.round(d) : null;
  const s = String(d);
  let m = /^P(?:\d+D)?T(?:(\d+)H)?(?:(\d+)M)?/i.exec(s);
  if (m && (m[1] || m[2])) return (parseInt(m[1] || '0', 10) * 60) + parseInt(m[2] || '0', 10);
  m = /(\d+)\s*h(?:ours?|rs?)?\s*(?:(\d+)\s*m)?/i.exec(s);
  if (m) return parseInt(m[1], 10) * 60 + parseInt(m[2] || '0', 10);
  m = /^(\d+)\s*m(?:in)?/i.exec(s);
  return m ? parseInt(m[1], 10) : null;
}
const fmtDur = (min) => `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ''}`;
function inWindow(min, w) {
  if (min == null || !w) return true;
  return w.from <= w.to ? (min >= w.from && min <= w.to) : (min >= w.from || min <= w.to);
}

function facts(p) {
  const tr = p.transport || null;
  const mode = tr ? String(tr.transportType || p.summary?.transportType || 'flight').toLowerCase() : 'stay';
  const stopsRaw = tr ? (num(tr.stops) ?? (Array.isArray(tr.via) ? tr.via.length : null)) : null;
  return {
    mode, hasTransport: !!tr,
    price: num(p.summary?.totalPrice),
    depMin: tr ? minutesOf(tr.departureTime) : null,
    arrMin: tr ? minutesOf(tr.arrivalTime) : null,
    durMin: tr ? durationMin(tr.duration) : null,
    stops: stopsRaw,
    via: tr && Array.isArray(tr.via) && tr.via.length ? tr.via : null,
    stars: num(p.hotel?.stars),
    refundable: tr && typeof tr.isRefundable === 'boolean' ? tr.isRefundable : null,
    canBook: tr && tr.canBook === false ? false : true,
    canHold: !!(tr && tr.canHold),
    carrier: tr ? (tr.airline || tr.provider || tr.serviceName || '') : '',
  };
}

function failures(f, prefs) {
  const fails = [];
  if (prefs.mode && f.hasTransport && f.mode !== prefs.mode) fails.push('mode');
  if (prefs.timeWindow && f.hasTransport && f.depMin != null && !inWindow(f.depMin, prefs.timeWindow)) fails.push('time');
  if (prefs.directOnly && f.hasTransport && f.stops != null && f.stops > 0) fails.push('direct');
  if (prefs.maxStops != null && f.hasTransport && f.stops != null && f.stops > prefs.maxStops) fails.push('stops');
  if (prefs.refundable && f.hasTransport && f.refundable === false) fails.push('refundable');
  if (prefs.minStars && f.stars != null && f.stars < prefs.minStars) fails.push('stars');
  if (prefs.maxPriceKES && f.price != null && f.price > prefs.maxPriceKES) fails.push('price');
  return fails;
}

function sortKey(f, sort) {
  const price = f.price ?? Infinity;
  if (sort === 'fastest') return [f.durMin ?? Infinity, price];
  if (sort === 'quality') return [-(f.stars ?? 0), price];
  return [price, f.durMin ?? Infinity];
}
const cmp = (a, b) => { for (let i = 0; i < a.length; i++) { if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; } return 0; };

// ---------- main ----------
function selectPackages(packages, rawPrefs, opts = {}) {
  const limit = opts.limit || LIMIT;
  const prefs = rawPrefs || {};
  const sort = prefs.sort || 'cheapest';
  const all = (packages || []).map((p, i) => ({ p, i, f: facts(p) }));
  all.forEach((c) => { c.fails = failures(c.f, prefs); });

  // drop exact duplicates (same carrier, times, price)
  const seen = new Set();
  const uniq = all.filter((c) => {
    const k = [c.f.mode, c.f.carrier, c.p.transport?.departureTime, c.p.transport?.arrivalTime, Math.round(c.f.price || 0), c.p.hotel?.name || ''].join('|');
    if (seen.has(k)) return false; seen.add(k); return true;
  });

  const matches = uniq.filter((c) => c.fails.length === 0);
  let pool = matches.length ? uniq.filter((c) => c.fails.length <= 1) : uniq;
  if (opts.keepOrder) pool = uniq; else pool = pool.slice().sort((a, b) => (a.fails.length - b.fails.length) || cmp(sortKey(a.f, sort), sortKey(b.f, sort)) || (a.i - b.i));
  let chosen = pool.slice(0, limit);

  // flights: if every pick has a stop but a direct one exists, keep one direct in view
  if (!opts.keepOrder && chosen.length && chosen.every((c) => c.f.mode === 'flight' && (c.f.stops || 0) > 0)) {
    const direct = pool.find((c) => c.f.mode === 'flight' && c.f.stops === 0 && !chosen.includes(c));
    if (direct) chosen[chosen.length - 1] = direct;
  }
  // keep a train in view if the user asked for one (existing engine behaviour)
  if (!opts.keepOrder && prefs.mode === 'train' && !chosen.some((c) => c.f.mode === 'train')) {
    const tr = uniq.find((c) => c.f.mode === 'train'); if (tr && chosen.length) chosen[chosen.length - 1] = tr;
  }

  const priced = chosen.filter((c) => c.f.price != null);
  const minPrice = priced.length ? Math.min(...priced.map((c) => c.f.price)) : null;
  const timed = chosen.filter((c) => c.f.durMin != null);
  const minDur = timed.length ? Math.min(...timed.map((c) => c.f.durMin)) : null;
  const maxStars = Math.max(0, ...chosen.map((c) => c.f.stars || 0));
  const anyStops = chosen.some((c) => (c.f.stops || 0) > 0);

  const out = chosen.map((c) => {
    const labels = [], notes = [];
    const f = c.f;
    if (minPrice != null && f.price === minPrice && chosen.length > 1) labels.push('Cheapest');
    if (minDur != null && f.durMin === minDur && timed.length > 1 && !labels.includes('Cheapest')) labels.push('Fastest');
    if (f.hasTransport && f.stops === 0 && anyStops) labels.push('Direct');
    if (f.stars && f.stars === maxStars && maxStars >= 4 && chosen.some((x) => (x.f.stars || 0) < maxStars)) labels.push('Top rated');
    if (c.fails.length) labels.push('Close match');

    if (f.hasTransport && f.stops > 0) notes.push(`Heads up: ${f.stops === 1 ? 'this has a layover' : `this has ${f.stops} stops`}${f.via ? ` in ${f.via.join(' and ')}` : ''}.`);
    if (f.durMin != null && minDur != null && f.durMin - minDur >= 120 && f.mode !== 'stay') notes.push(`Takes ${fmtDur(f.durMin - minDur)} longer than the fastest option.`);
    if (f.durMin != null && f.depMin != null && f.depMin + f.durMin >= 1440 && f.mode === 'flight') notes.push('Arrives the next day.');
    if (f.mode === 'bus' && f.depMin != null && (f.depMin >= 1260 || f.depMin < 300)) notes.push('Overnight departure.');
    if (f.refundable === false) notes.push('Non-refundable.');
    c.fails.forEach((x) => {
      const why = { time: `Departs outside your ${prefs.timeWindow && prefs.timeWindow.label} window.`, direct: 'Not direct.', stops: 'More stops than you wanted.',
        mode: `Not a ${prefs.mode}.`, refundable: 'Not refundable.', stars: `Under ${prefs.minStars} stars.`, price: 'Above your budget.' }[x];
      if (why && !notes.includes(why)) notes.push(why);
    });
    return { ...c.p, _advice: { labels, headline: labels.join(' · ') || null, notes, matchesRequest: c.fails.length === 0, failed: c.fails } };
  });

  const matchCount = matches.length;
  const relaxed = out.length > 0 && out.every((p) => !p._advice.matchesRequest) && hasPrefsThatFilter(prefs);
  return { packages: out, matchCount, relaxed, prefs, sort, intro: composeIntro(out, { prefs, sort, matchCount, relaxed }) };
}

// Short per-option lines for plain-text channels (WhatsApp) and as a fallback in the widget.
function describeOptions(packages) {
  return (packages || []).map((p, i) => {
    const a = p && p._advice; if (!a || (!a.headline && !a.notes.length)) return null;
    return `*Option ${i + 1}*${a.headline ? ` (${a.headline})` : ''}${a.notes.length ? ': ' + a.notes.join(' ') : ''}`;
  }).filter(Boolean).join('\n');
}

function hasPrefsThatFilter(p) { return !!(p.mode || p.timeWindow || p.directOnly || p.maxStops != null || p.refundable || p.minStars || p.maxPriceKES); }

function composeIntro(out, { prefs, sort, matchCount, relaxed }) {
  const n = out.length;
  if (!n) return '';
  const stayOnly = out.every((p) => !p.transport);
  const noun = stayOnly ? 'stays' : ({ flight: 'flights', bus: 'buses', train: 'train options' }[prefs.mode] || 'options');
  const adj = [];
  if (prefs.directOnly) adj.push('direct');
  if (prefs.timeWindow && prefs.timeWindow.label) adj.push(prefs.timeWindow.label.startsWith('after') || prefs.timeWindow.label.startsWith('before') ? '' : prefs.timeWindow.label);
  if (prefs.minStars) adj.push(`${prefs.minStars}-star`);
  const sortWord = { cheapest: 'cheapest', fastest: 'fastest', quality: 'best-rated' }[sort] || 'cheapest';
  const when = prefs.timeWindow && /^(after|before)/.test(prefs.timeWindow.label || '') ? ` leaving ${prefs.timeWindow.label}` : '';
  const spec = adj.filter(Boolean).join(' ');
  let s;
  if (relaxed) {
    s = `I couldn't find anything that matches everything you asked for, so here are the ${n} closest ${noun}${spec || when ? ` to "${[spec, noun].filter(Boolean).join(' ')}${when}"` : ''}. I've marked where each one differs.`;
  } else if (matchCount > 0 && matchCount < n) {
    s = `Only ${matchCount} ${noun} match${matchCount === 1 ? 'es' : ''} exactly${spec ? ` (${spec})` : ''}, so I've added ${n - matchCount} close ${n - matchCount === 1 ? 'one' : 'ones'} and marked how they differ.`;
  } else {
    s = `Here ${n === 1 ? 'is the' : `are the ${n}`} ${sortWord}${spec ? ' ' + spec : ''} ${n === 1 && noun.endsWith('s') ? noun.slice(0, -1).replace(/^train option$/, 'train option') : noun}${when}.`;
  }
  const layovers = out.filter((p) => (p.transport && p.transport.stops > 0)).length;
  if (layovers && !prefs.directOnly) s += ` ${layovers === n ? 'All of them have' : layovers === 1 ? '1 has' : `${layovers} have`} a layover, which I've pointed out.`;
  return s;
}

module.exports = { parsePreferences, mergePrefs, selectPackages, composeIntro, describeOptions, hasPrefs, durationMin, WINDOWS, LIMIT };
