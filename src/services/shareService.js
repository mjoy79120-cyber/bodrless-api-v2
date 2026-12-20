/**
 * SHARE SERVICE
 * ─────────────────────────────────────────────────────────────
 * Lets a traveler send the options they were shown to a partner or
 * friend. The shared page shows an exact snapshot, collects a vote,
 * and (for WhatsApp travelers) pings the original traveler.
 *
 * Security rules this file enforces:
 *   - The snapshot is built SERVER-SIDE from packageCache, never from
 *     data posted by a browser (a forged snapshot would put fake prices
 *     on an agency's own domain).
 *   - Only a whitelist of fields is ever stored for the public view:
 *     no supplier offer ids, cost prices, commission or session keys.
 *   - The token is a random secret, expires after 7 days, is read-only.
 *   - notify_to (the traveler's WhatsApp number) is never returned.
 *
 * Cache keys:
 *   widget   -> `widget:<agencyId>:<sessionId>`  (saved in routes/trips.js)
 *   whatsapp -> the traveler's userKey (already used by webhooks.js)
 * ─────────────────────────────────────────────────────────────
 */

const crypto = require('crypto');
const supabase = require('../utils/supabase');
const packageCache = require('./packageCache');
const whatsappService = require('./whatsapp');
const { logger } = require('../utils/logger');

const TTL_DAYS   = 7;
const MAX_VOTES  = 50;
const MAX_OPTIONS = 6;
const TOKEN_RE   = /^[A-Za-z0-9_-]{16,64}$/;

const baseUrl = () =>
  (process.env.API_BASE_URL || 'https://bodrless-api-v2.onrender.com').replace(/\/$/, '');

const newToken = () => crypto.randomBytes(18).toString('base64url');
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const str = (v, max = 200) => (v == null ? null : String(v).slice(0, max));
const httpsUrl = u => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u.replace(/^http:\/\//i, 'https://') : null);

// ── Public-safe views ──────────────────────────────────────────
// Real packages carry a `summary` object (route, currency, totalPrice, nights, passengers).
// Only the fields listed here are ever exposed; everything else is dropped.
function toPublicPackage(pkg, index) {
  const p = pkg || {};
  const s = p.summary || {};
  const hotel = p.hotel || {};
  const transport = p.transport || p.flight || {};
  const price = num(s.totalPrice ?? p.totalPrice ?? p.total_price ?? p.price ?? p.total);

  if (price == null) {
    logger.warn('shareService: package has no recognisable price field', { keys: Object.keys(p).slice(0, 20) });
  }

  return {
    index,
    title:     str(p.title || p.name || hotel.name || s.route || `Option ${index + 1}`, 120),
    route:     str(s.route, 120),
    hotel: {
      name:     str(hotel.name, 120),
      location: str(hotel.location || hotel.destination, 120),
      stars:    num(hotel.stars),
      image:    httpsUrl(Array.isArray(hotel.images) ? hotel.images[0] : hotel.image),
    },
    transport: {
      airline:     str(transport.airline, 80),
      origin:      str(transport.origin, 40),
      destination: str(transport.destination, 40),
    },
    nights:     num(s.nights ?? p.nights),
    currency:   str(s.currency || p.currency || p.priceCurrency || 'KES', 8),
    totalPrice: price,
    highlights: Array.isArray(p.highlights) ? p.highlights.slice(0, 4).map(h => str(h, 100)) : [],
  };
}

function toPublicTrip(tripParams) {
  const t = tripParams || {};
  const keys = ['destination', 'origin', 'passengers', 'adults', 'children', 'nights', 'budget',
                'startDate', 'endDate', 'departureDate', 'returnDate', 'checkIn', 'checkOut'];
  const out = {};
  for (const k of keys) {
    if (t[k] != null && typeof t[k] !== 'object') out[k] = str(t[k], 60);
  }
  return out;
}

// Agency landing page for a share link. Only https URLs the agency owns (agencies.site_url);
// the share token is added as ?bdl_trip= so the widget on that page can pick the trip up.
function safeSiteUrl(raw, token) {
  try {
    const u = new URL(String(raw || '').trim());
    if (u.protocol !== 'https:') return null;
    u.searchParams.set('bdl_trip', token);
    return u.toString();
  } catch (_) { return null; }
}

// ── Create ─────────────────────────────────────────────────────
async function createShare({ cacheKey, agencyId, channel, notifyTo = null }) {
  const cached = await packageCache.get(cacheKey);
  if (!cached || !Array.isArray(cached.packages) || cached.packages.length === 0) {
    return { ok: false, code: 'NO_RECENT_SEARCH' };
  }

  const packages = cached.packages
    .filter(p => p && !p.isEstimate)            // Trip Remix estimates aren't bookable
    .slice(0, MAX_OPTIONS)
    .map(toPublicPackage);
  if (packages.length === 0) return { ok: false, code: 'NO_RECENT_SEARCH' };
  const token = newToken();
  const expiresAt = new Date(Date.now() + TTL_DAYS * 86400000).toISOString();

  const { error } = await supabase.from('shared_trips').insert({
    token,
    agency_id: agencyId,
    channel,
    snapshot: { trip: toPublicTrip(cached.tripParams), packages, sharedAt: new Date().toISOString() },
    notify_to: notifyTo,
    expires_at: expiresAt,
  });

  if (error) {
    logger.error('shareService.createShare failed', { error: error.message });
    return { ok: false, code: 'SAVE_FAILED' };
  }
  return { ok: true, token, url: `${baseUrl()}/s/${token}`, expiresAt };
}

// ── Read (public) ──────────────────────────────────────────────
async function _load(token) {
  if (!TOKEN_RE.test(token || '')) return null;
  const { data, error } = await supabase
    .from('shared_trips')
    .select('token, agency_id, channel, snapshot, votes, notify_to, expires_at')
    .eq('token', token)
    .maybeSingle();
  if (error || !data) return null;
  if (new Date(data.expires_at).getTime() < Date.now()) return null;
  return data;
}

async function getPublicShare(token) {
  const row = await _load(token);
  if (!row) return null;

  const { data: agency } = await supabase
    .from('agencies').select('name, site_url').eq('id', row.agency_id).maybeSingle();

  const votes = Array.isArray(row.votes) ? row.votes : [];
  const counts = {};
  for (const v of votes) counts[v.choice] = (counts[v.choice] || 0) + 1;

  return {
    agencyName: agency?.name || 'Your travel agency',
    siteUrl:    safeSiteUrl(agency?.site_url, token),
    trip:       row.snapshot?.trip || {},
    packages:   row.snapshot?.packages || [],
    sharedAt:   row.snapshot?.sharedAt || null,
    expiresAt:  row.expires_at,
    voteCounts: counts,
    votes:      votes.map(v => ({ choice: v.choice, name: v.name || null, comment: v.comment || null, at: v.at })),
  };
}

// ── Vote (public) ──────────────────────────────────────────────
async function addVote(token, { choice, name, comment }) {
  const row = await _load(token);
  if (!row) return { ok: false, code: 'NOT_FOUND' };

  const options = row.snapshot?.packages || [];
  if (!Number.isInteger(choice) || choice < 0 || choice >= options.length) {
    return { ok: false, code: 'BAD_CHOICE' };
  }

  const votes = Array.isArray(row.votes) ? row.votes : [];
  if (votes.length >= MAX_VOTES) return { ok: false, code: 'TOO_MANY_VOTES' };

  const vote = { choice, name: str(name, 30), comment: str(comment, 200), at: new Date().toISOString() };
  votes.push(vote);

  const { error } = await supabase.from('shared_trips').update({ votes }).eq('token', token);
  if (error) {
    logger.error('shareService.addVote failed', { error: error.message });
    return { ok: false, code: 'SAVE_FAILED' };
  }

  _notifyOwner(row, vote, options[choice]).catch(err =>
    logger.warn('shareService: owner notification failed', { error: err.message })
  );
  return { ok: true };
}

// Plain-text version of a shared trip for WhatsApp.
function formatSummary(view, url) {
  const t = view.trip || {};
  const head = [t.destination, t.nights ? `${t.nights} nights` : null,
                t.passengers ? `${t.passengers} traveler${Number(t.passengers) === 1 ? '' : 's'}` : null]
    .filter(Boolean).join(' · ');
  const lines = (view.packages || []).map(p => {
    const price = p.totalPrice != null ? `${p.currency || ''} ${Number(p.totalPrice).toLocaleString('en-US')}`.trim() : 'price on request';
    return `${p.index + 1}. ${p.title} — ${price}`;
  });
  return `A trip was shared with you${head ? ` (${head})` : ''}:\n\n${lines.join('\n')}\n\n` +
         `Open it to see photos and pick your favourite:\n${url}\n\n` +
         `Prices and availability can change, so we'll re-check before booking.`;
}

// WhatsApp only. Free-form text works only inside WhatsApp's 24-hour window;
// after that you need an approved template message (TODO: submit one).
async function _notifyOwner(row, vote, option) {
  if (!row.notify_to) return;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!phoneNumberId) return;

  const who = vote.name || 'Your friend';
  const title = option?.title || `Option ${vote.choice + 1}`;
  const comment = vote.comment ? `\n"${vote.comment}"` : '';
  await whatsappService.sendText(phoneNumberId, row.notify_to,
    `${who} picked *${title}* from the trip you shared.${comment}`);
}

module.exports = { createShare, getPublicShare, addVote, formatSummary, publicBase: baseUrl, TOKEN_RE };
