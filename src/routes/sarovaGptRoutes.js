/**
 * SAROVA GPT ROUTES
 * ─────────────────────────────────────────────────────────────
 * Thin public-facing routes for the Sarova Custom GPT.
 * Auth: x-api-key header checked against SAROVA_GPT_KEY env var.
 * Proxies to existing hotelDirectEngine and hotelDirectBookingService.
 * 
 * Mount in server.js:
 *   const sarovaGptRoutes = require('./routes/sarovaGptRoutes');
 *   app.use('/api/gpt/sarova', sarovaGptRoutes);
 *
 * Routes:
 *   POST /api/gpt/sarova/search       — room search
 *   POST /api/gpt/sarova/book         — create reservation
 *   GET  /api/gpt/sarova/booking/:ref — look up reservation
 *   POST /api/gpt/sarova/cancel       — cancel reservation
 * ─────────────────────────────────────────────────────────────
 */

const express  = require('express');
const router   = express.Router();

const hotelDirectEngine        = require('../orchestration/hotelDirectEngine');
const hotelDirectBookingService = require('../services/hotelDirectBookingService');
const { createClient }         = require('@supabase/supabase-js');

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY
);

const SAROVA_GROUP_SLUG = 'sarova';
const SAROVA_GPT_KEY    = process.env.SAROVA_GPT_KEY; // set this in .env

// ─────────────────────────────
// Auth middleware
// ─────────────────────────────
async function requireGptKey(req, res, next) {
  const key = req.headers['x-api-key'];

  if (!key || key !== SAROVA_GPT_KEY) {
    return res.status(401).json({ success: false, error: 'Unauthorized.' });
  }

  // Load the Sarova group record so downstream services have it
  const { data: group, error } = await supabase
    .from('hotel_groups')
    .select('id, name, slug, commission_rate, payment_type, is_active')
    .eq('slug', SAROVA_GROUP_SLUG)
    .eq('is_active', true)
    .single();

  if (error || !group) {
    return res.status(500).json({ success: false, error: 'Hotel group not found.' });
  }

  req.hotelGroup = group;
  next();
}

// ─────────────────────────────
// POST /api/gpt/sarova/search
// ─────────────────────────────
router.post('/search', requireGptKey, async (req, res) => {
  try {
    const { prompt, conversationHistory, previousParams } = req.body;

    if (!prompt) {
      return res.status(400).json({ success: false, error: 'prompt is required.' });
    }

    const result = await hotelDirectEngine.orchestrate(
      prompt,
      SAROVA_GROUP_SLUG,
      {
        conversationHistory: conversationHistory || [],
        previousParams:      previousParams      || null,
      }
    );

    return res.json(result);

  } catch (err) {
    console.error('[sarovaGpt] search error', err.message);
    return res.status(500).json({ success: false, error: 'Search failed. Please try again.' });
  }
});

// ─────────────────────────────
// POST /api/gpt/sarova/book
// ─────────────────────────────
router.post('/book', requireGptKey, async (req, res) => {
  try {
    const {
      pkg,
      selectedAncillaries,
      guestName,
      guestPhone,
      guestEmail,
      specialRequests,
    } = req.body;

    if (!pkg || !guestName || !guestPhone) {
      return res.status(400).json({
        success: false,
        error: 'pkg, guestName, and guestPhone are required.',
      });
    }

    const result = await hotelDirectBookingService.createReservation({
      pkg,
      selectedAncillaries: selectedAncillaries || [],
      guestName,
      guestPhone,
      guestEmail:      guestEmail      || null,
      specialRequests: specialRequests || null,
      channel:         'widget',
      groupId:         req.hotelGroup.id,
    });

    if (!result.success) {
      return res.status(400).json(result);
    }

    return res.json(result);

  } catch (err) {
    console.error('[sarovaGpt] book error', err.message);
    return res.status(500).json({ success: false, error: 'Booking failed. Please try again.' });
  }
});

// ─────────────────────────────
// GET /api/gpt/sarova/booking/:ref
// ─────────────────────────────
router.get('/booking/:ref', requireGptKey, async (req, res) => {
  try {
    const { ref } = req.params;

    const { data: reservation, error } = await supabase
      .from('reservations')
      .select('*')
      .eq('reservation_ref', ref)
      .eq('group_id', req.hotelGroup.id)
      .maybeSingle();

    if (error || !reservation) {
      return res.status(404).json({ success: false, error: 'Reservation not found.' });
    }

    return res.json({ success: true, reservation });

  } catch (err) {
    console.error('[sarovaGpt] lookup error', err.message);
    return res.status(500).json({ success: false, error: 'Lookup failed.' });
  }
});

// ─────────────────────────────
// POST /api/gpt/sarova/cancel
// ─────────────────────────────
router.post('/cancel', requireGptKey, async (req, res) => {
  try {
    const { ref, reason } = req.body;

    if (!ref) {
      return res.status(400).json({ success: false, error: 'ref is required.' });
    }

    const { data: reservation, error } = await supabase
      .from('reservations')
      .select('id, status')
      .eq('reservation_ref', ref)
      .eq('group_id', req.hotelGroup.id)
      .maybeSingle();

    if (error || !reservation) {
      return res.status(404).json({ success: false, error: 'Reservation not found.' });
    }

    if (reservation.status === 'cancelled') {
      return res.json({ success: true, message: 'Reservation was already cancelled.' });
    }

    const { error: updateError } = await supabase
      .from('reservations')
      .update({
        status:           'cancelled',
        cancellation_reason: reason || 'Cancelled via ChatGPT',
        cancelled_at:     new Date().toISOString(),
      })
      .eq('id', reservation.id);

    if (updateError) {
      return res.status(500).json({ success: false, error: 'Cancellation failed.' });
    }

    return res.json({ success: true, message: `Reservation ${ref} has been cancelled.` });

  } catch (err) {
    console.error('[sarovaGpt] cancel error', err.message);
    return res.status(500).json({ success: false, error: 'Cancellation failed.' });
  }
});

module.exports = router;


