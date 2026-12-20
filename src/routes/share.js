/**
 * SHARE ROUTES
 * ─────────────────────────────────────────────────────────────
 * apiRouter  (mount at /api/share)
 *   POST /                  create a share link   (agency key required)
 *   GET  /:token            public JSON view of a shared trip
 *   POST /:token/vote       public: record a vote / comment
 *
 * pageRouter (mount at /s)
 *   GET  /:token            hosted, agency-named share page
 *                           (works for links sent from widget OR WhatsApp)
 * ─────────────────────────────────────────────────────────────
 */

const express = require('express');
const rateLimit = require('express-rate-limit');
const Joi = require('joi');
const shareService = require('../services/shareService');
const { authenticateAgency } = require('../middleware/auth');
const { logger } = require('../utils/logger');

const apiRouter  = express.Router();
const pageRouter = express.Router();

const voteLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, max: 20,
  message: { success: false, error: 'Too many votes, please try again later.' },
});
const readLimiter = rateLimit({
  windowMs: 60 * 1000, max: 60,
  message: { success: false, error: 'Too many requests.' },
});

const createLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, max: 20,
  message: { success: false, error: 'Too many share links created, please try again later.' },
});

// authenticateAgency also accepts a bare agencyId in the body with NO key at all.
// Creating a share link must at least arrive with a key header (the widget sends its
// public key; API clients send their secret key).
const requireKeyHeader = (req, res, next) => {
  if (!req.headers['x-api-key'] && !req.headers.authorization) {
    return res.status(401).json({ success: false, error: 'API key required' });
  }
  next();
};

// Never let a shared link be cached or leak through the Referer header.
const noStore = (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  next();
};

// ── Create (widget) ───────────────────────────────────────────
apiRouter.post('/', createLimiter, requireKeyHeader, authenticateAgency, async (req, res) => {
  const { error, value } = Joi.object({
    sessionId: Joi.string().min(12).max(120).required(),
    agencyId:  Joi.string().max(120).optional(),   // accepted for older widgets, never used
  }).validate(req.body);
  if (error) return res.status(400).json({ success: false, error: error.details[0].message });

  // Only the agency the auth middleware resolved. A body agencyId can never choose another agency's cache.
  const agencyId = req.agencyId;
  if (!agencyId) return res.status(401).json({ success: false, error: 'Not authenticated' });

  // The key includes the agency, so a session id alone can't reach another agency's cache.
  const result = await shareService.createShare({
    cacheKey: `widget:${agencyId}:${value.sessionId}`,
    agencyId,
    channel: 'widget',
  });

  if (!result.ok) {
    const status = result.code === 'NO_RECENT_SEARCH' ? 404 : 500;
    return res.status(status).json({ success: false, code: result.code,
      error: result.code === 'NO_RECENT_SEARCH'
        ? 'Nothing to share yet — run a search first.' : 'Could not create the share link.' });
  }
  return res.json({ success: true, url: result.url, token: result.token, expiresAt: result.expiresAt });
});

// ── Read (public) ─────────────────────────────────────────────
apiRouter.get('/:token', readLimiter, noStore, async (req, res) => {
  const view = await shareService.getPublicShare(req.params.token);
  if (!view) return res.status(404).json({ success: false, error: 'This link has expired or does not exist.' });
  return res.json({ success: true, ...view });
});

// ── Vote (public) ─────────────────────────────────────────────
apiRouter.post('/:token/vote', voteLimiter, noStore, async (req, res) => {
  const { error, value } = Joi.object({
    choice:  Joi.number().integer().min(0).max(20).required(),
    name:    Joi.string().trim().max(30).allow('', null).optional(),
    comment: Joi.string().trim().max(200).allow('', null).optional(),
  }).validate(req.body);
  if (error) return res.status(400).json({ success: false, error: error.details[0].message });

  const result = await shareService.addVote(req.params.token, value);
  if (!result.ok) {
    const status = result.code === 'NOT_FOUND' ? 404 : result.code === 'SAVE_FAILED' ? 500 : 400;
    return res.status(status).json({ success: false, code: result.code });
  }
  return res.json({ success: true });
});

// ── Hosted page ───────────────────────────────────────────────
const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function money(cur, n) {
  if (n == null) return 'Price on request';
  return `${esc(cur || '')} ${Number(n).toLocaleString('en-US')}`.trim();
}

function tripLine(t) {
  const bits = [];
  if (t.destination) bits.push(esc(t.destination));
  const start = t.startDate || t.departureDate || t.checkIn;
  const end   = t.endDate   || t.returnDate    || t.checkOut;
  if (start && end) bits.push(`${esc(start)} to ${esc(end)}`);
  else if (t.nights) bits.push(`${esc(t.nights)} nights`);
  const pax = t.passengers || t.adults;
  if (pax) bits.push(`${esc(pax)} ${Number(pax) === 1 ? 'traveler' : 'travelers'}`);
  return bits.join(' · ');
}

pageRouter.get('/:token', readLimiter, noStore, async (req, res) => {
  const view = await shareService.getPublicShare(req.params.token);
  if (!view) {
    return res.status(404).send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Link expired</title></head>
<body style="font-family:system-ui,sans-serif;padding:48px 20px;max-width:520px;margin:auto;color:#222">
<h2>This link has expired</h2><p>Ask your friend to share the trip again.</p></body></html>`);
  }

  const agency = esc(view.agencyName);
  const line = tripLine(view.trip);
  const firstImg = view.packages.map(p => p.hotel?.image).find(Boolean);
  // Optional: one public WhatsApp number (digits only, country code, no +) for the "Chat on WhatsApp" button.
  const waNum = /^\d{8,15}$/.test(process.env.WHATSAPP_PUBLIC_NUMBER || '') ? process.env.WHATSAPP_PUBLIC_NUMBER : null;
  const waLink = waNum ? `https://wa.me/${waNum}?text=${encodeURIComponent('TRIP-' + req.params.token)}` : null;

  const cards = view.packages.map(p => {
    const votes = view.voteCounts[p.index] || 0;
    const stars = p.hotel?.stars ? '★'.repeat(Math.min(5, Math.round(p.hotel.stars))) : '';
    const route = (p.transport?.origin && p.transport?.destination)
      ? `${esc(p.transport.origin)} → ${esc(p.transport.destination)}${p.transport.airline ? ' · ' + esc(p.transport.airline) : ''}` : '';
    return `<article class="card">
  ${p.hotel?.image ? `<img src="${esc(p.hotel.image)}" alt="" loading="lazy">` : ''}
  <div class="body">
    <h3>${esc(p.title)}</h3>
    ${p.hotel?.name ? `<p class="muted">${esc(p.hotel.name)}${p.hotel.location ? ', ' + esc(p.hotel.location) : ''} ${stars}</p>` : ''}
    ${route ? `<p class="muted">${route}</p>` : (p.route ? `<p class="muted">${esc(p.route)}</p>` : '')}
    ${p.nights ? `<p class="muted">${esc(p.nights)} nights</p>` : ''}
    ${p.highlights.length ? `<ul>${p.highlights.map(h => `<li>${esc(h)}</li>`).join('')}</ul>` : ''}
    <p class="price">${money(p.currency, p.totalPrice)}</p>
    <button data-choice="${p.index}">I like this one${votes ? ` (${votes})` : ''}</button>
  </div>
</article>`;
  }).join('\n');

  res.send(`<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta name="referrer" content="no-referrer">
<title>${agency} · Shared trip</title>
<meta property="og:title" content="${agency}: a trip shared with you">
<meta property="og:description" content="${esc(line || 'Take a look at these trip options')}">
${firstImg ? `<meta property="og:image" content="${esc(firstImg)}">` : ''}
<style>
  *{box-sizing:border-box} body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f7f5f0;color:#1f2933}
  header{padding:28px 20px 8px;max-width:760px;margin:auto} h1{font-size:22px;margin:0 0 6px} .muted{color:#667;font-size:14px;margin:4px 0}
  main{max-width:760px;margin:auto;padding:12px 20px 40px;display:grid;gap:16px}
  .card{background:#fff;border-radius:14px;overflow:hidden;box-shadow:0 6px 20px rgba(0,0,0,.07)}
  .card img{width:100%;height:190px;object-fit:cover;display:block} .body{padding:16px 18px}
  h3{margin:0 0 6px;font-size:18px} ul{margin:8px 0;padding-left:18px;font-size:14px}
  .price{font-size:20px;font-weight:700;margin:12px 0}
  button{border:0;background:#114b43;color:#fff;padding:12px 18px;border-radius:10px;font-size:15px;cursor:pointer;width:100%}
  button:disabled{opacity:.6;cursor:default} .form{background:#fff;border-radius:14px;padding:16px 18px}
  input,textarea{width:100%;padding:10px;border:1px solid #d8d4cc;border-radius:8px;font:inherit;margin-top:8px}
  .site{display:block;text-align:center;background:#114b43;color:#fff;text-decoration:none;padding:12px 18px;border-radius:10px;font-weight:600;margin-bottom:10px}
  .wa{display:block;text-align:center;background:#25d366;color:#fff;text-decoration:none;padding:12px 18px;border-radius:10px;font-weight:600}
  #msg{margin:10px 0 0;font-weight:600;color:#114b43} footer{max-width:760px;margin:auto;padding:0 20px 40px;color:#889;font-size:12px}
</style></head>
<body>
<header>
  <h1>A trip was shared with you</h1>
  <p class="muted">${esc(line)}</p>
  <p class="muted">Shared via ${agency}. Prices and availability can change, so ${agency} will re-check before booking.</p>
</header>
<main>
${cards}
<section class="form">
  <strong>Add a note (optional)</strong>
  <input id="name" maxlength="30" placeholder="Your first name">
  <textarea id="comment" rows="2" maxlength="200" placeholder="Anything to change? Dates, budget, beachfront…"></textarea>
  <p id="msg" role="status"></p>
</section>
${view.siteUrl ? `<a class="site" href="${esc(view.siteUrl)}">Continue with ${agency}</a>` : ''}
${waLink ? `<a class="wa" href="${esc(waLink)}">Chat about this trip on WhatsApp</a>` : ''}
</main>
<footer>Booking powered by Bodrless</footer>
<script>
(function () {
  var token = ${JSON.stringify(req.params.token)};
  var msg = document.getElementById('msg');
  document.querySelectorAll('button[data-choice]').forEach(function (b) {
    b.addEventListener('click', function () {
      b.disabled = true;
      fetch('/api/share/' + encodeURIComponent(token) + '/vote', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          choice: Number(b.dataset.choice),
          name: document.getElementById('name').value,
          comment: document.getElementById('comment').value
        })
      }).then(function (r) { return r.json(); }).then(function (d) {
        msg.textContent = d.success ? 'Thanks! Your pick was sent.' : 'Sorry, that did not go through. Please try again.';
        if (!d.success) b.disabled = false;
      }).catch(function () { msg.textContent = 'Network problem. Please try again.'; b.disabled = false; });
    });
  });
})();
</script>
</body></html>`);
});

logger.info('Share routes loaded');
module.exports = { apiRouter, pageRouter };
