'use strict';
// Conversational wording for Bodrless. Pure (no I/O).
// Principles: react to what the user actually said, never repeat yourself, ask one thing at a time,
// say what you did in plain words, no filler ("Leave it with me", "I want to get this right").
let advisor = null; try { advisor = require('./packageAdvisor'); } catch (_) {}

const hash = (s) => {            // FNV-1a with a final mix, so small input changes spread across any modulus
  let h = 2166136261;
  for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  h ^= h >>> 15; h = Math.imul(h, 2246822507); h ^= h >>> 13;
  return h >>> 0;
};
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

function recentAssistant(history, n = 4) {
  return (Array.isArray(history) ? history : []).filter((m) => m && m.role === 'assistant' && typeof m.content === 'string')
    .slice(-n).map((m) => m.content.toLowerCase());
}
// Choose a variant that does not repeat what we said recently. Deterministic for a given conversation state.
function pick(variants, { history, seed } = {}) {
  const recent = recentAssistant(history);
  const start = hash(`${seed || ''}|${Array.isArray(history) ? history.length : 0}`) % variants.length;
  let best = null;
  for (let i = 0; i < variants.length; i++) {
    const text = variants[(start + i) % variants.length];
    const stem = text.toLowerCase().slice(0, 18);
    let last = -1; recent.forEach((r, idx) => { if (r.includes(stem)) last = idx; });
    if (last === -1) return text;                       // not said recently: use it
    if (!best || last < best.last) best = { text, last };  // otherwise reuse the one said longest ago
  }
  return best.text;
}

// "the cheapest evening flights" from what the user asked for (null if they asked for nothing specific)
function describeAsk(prefs) {
  const p = prefs || {};
  const parts = [];
  if (p.sort) parts.push({ cheapest: 'cheapest', fastest: 'fastest', quality: 'best-rated' }[p.sort]);
  if (p.directOnly) parts.push('direct');
  let when = '';
  if (p.timeWindow && p.timeWindow.label) {
    if (/^(after|before)/.test(p.timeWindow.label)) when = ` leaving ${p.timeWindow.label}`;
    else if (!/window/.test(p.timeWindow.label)) parts.push(p.timeWindow.label);
  }
  if (p.minStars) parts.push(`${p.minStars}-star`);
  const noun = { flight: 'flights', bus: 'buses', train: 'train options' }[p.mode] || (parts.length || when ? 'options' : null);
  if (!noun || (!parts.length && !when && !p.mode)) return null;
  return `${p.sort ? 'the ' : ''}${parts.join(' ')} ${noun}${when}`.replace(/\s+/g, ' ').trim();
}

function mergedPrefs(ctx) {
  if (!advisor) return ctx.prefs || {};
  try { return advisor.mergePrefs(ctx.prefs, advisor.parsePreferences(ctx.prompt || '')); } catch (_) { return ctx.prefs || {}; }
}

// Rewrites a stock clarifying question so it reacts to the conversation. Unknown questions pass through untouched.
function rephraseQuestion(question, ctx = {}) {
  const type = ctx.type;
  const dest = ctx.dest ? String(ctx.dest).replace(/\b\w/g, (c) => c.toUpperCase()) : null;
  const ask = describeAsk(mergedPrefs(ctx));
  const o = { history: ctx.history, seed: ctx.seed };
  const retry = /^i didn'?t (quite )?catch|couldn'?t (quite )?(follow|read)/i.test(String(question || ''));

  if (type === 'destination') {
    if (/which city or country/i.test(question) && !/get this right/i.test(question) && ctx.keepOriginal) return question;
    return ask
      ? pick([`Happy to find ${ask}. Where are you headed?`, `Sure, I'll look for ${ask}. Where to?`, `On it. Where should I look for ${ask}?`], o)
      : pick(['Where would you like to go?', 'Where are you headed?', 'Sure, where to?'], o);
  }
  if (type === 'single_origin' || type === 'leg_origin' || type === 'overall_origin') {
    const d = type === 'leg_origin' ? (ctx.legDest ? String(ctx.legDest) : dest) : dest;
    if (type === 'overall_origin' || !d) return pick(['Where will you be starting from?', 'Where are you leaving from?'], o);
    return pick([`Got it, ${d}. Where will you be leaving from?`, `${d} it is. Where are you leaving from?`, `And where are you starting from for ${d}?`], o);
  }
  if (type === 'departure_date') {
    if (retry) return pick([`Sorry, I couldn't read that date. You can say "20 December", "next Friday" or just "December".`, `I didn't get that date. Try "20 December", "next Friday", or a month.`], o);
    return dest
      ? pick([`When are you thinking of going to ${dest}? A rough month is fine.`, `What dates work for ${dest}? Even an approximate date helps.`, `When would you like to travel to ${dest}?`], o)
      : pick(['When are you thinking of going? A rough month is fine.', 'What dates work for you?'], o);
  }
  return question;
}

// One intro for results. If the user asked for something specific, say what we did about it.
function resultsIntro(ctx = {}) {
  const { dest, count = 0, dateLabel = '', adv } = ctx;
  const o = { history: ctx.history, seed: ctx.seed };
  const where = dest ? ` for ${dest}` : '';
  if (adv && adv.intro) {
    // "Here are the 4 cheapest evening flights." -> "... flights to Cape Town — 15 Dec."
    const m = /^(Here (?:are|is) the [^.]*?)\.(.*)$/.exec(adv.intro);
    if (m && dest) return `${m[1]} to ${dest}${dateLabel}.${m[2]}`.replace(/\s+\./g, '.');
    return adv.intro;
  }
  return pick([
    `Here ${count === 1 ? 'is' : 'are'} ${plural(count, 'option')}${where}${dateLabel}.`,
    `I found ${plural(count, 'option')}${where}${dateLabel}.`,
    `${cap(plural(count, 'option'))}${where}${dateLabel}, have a look.`,
  ], o);
}

function tripIntro(ctx = {}) {
  return pick([
    "Here's your trip, leg by leg.",
    "Here's the full trip, one leg at a time.",
    'Your trip is below, one leg at a time.',
  ], ctx);
}

module.exports = { rephraseQuestion, resultsIntro, tripIntro, describeAsk, pick };
