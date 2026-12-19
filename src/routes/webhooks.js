/**
 * WEBHOOK ROUTES
 * ─────────────────────────────────────────────────────────────
 * Handles incoming messages from WhatsApp Business API.
 * Supports both phone-based (from/wa_id) and user_id-based identities.
 *
 * Added (2026-08-17): Child age interception before orchestration.
 * When parsePrompt returns needsChildAge: true (a child is mentioned
 * but no age was given), the webhook asks "How old is the child?"
 * before running the search engine. The answer is stored in the
 * conversation session so the follow-up turn inherits childAges[]
 * and runs orchestration with the correct fare class from the start.
 *
 * State key: conversationMemory stores `pendingChildAgeCapture: true`
 * in previousParams. On the next turn, if that flag is set and the
 * message looks like an age answer, childAges is populated and
 * orchestration runs with the completed params.
 *
 * v3.1 — Recommendation engine event capture added (fire-and-forget).
 * logEvent: package_viewed, asked_for_cheaper
 * logFeedback: package_viewed on selection, package_rejected on control-word clear
 * writeProfile: triggered after every orchestration result (non-blocking)
 *
 * v3.2 (2026-10-04):
 *   - PASSENGER_DETAIL_LINE recognises Nationality / Passport country
 *   - Message-id dedup (processed_message_ids table) so a redelivered
 *     WhatsApp message can't trigger two booking attempts / deposits
 *   - Passenger/contact detail blocks are never treated as a "fresh
 *     search" (a DOB like "21 May 1990" used to match the month+digit
 *     rule and wipe the booking session)
 * ─────────────────────────────────────────────────────────────
 */

const express = require('express');
const axios = require('axios');
const router = express.Router();
const supabase = require('../utils/supabase');
const approvalGate = require('../services/approvalGate');
const orchestrationEngine = require('../orchestration/engine');
const { createConversation } = require('../conversation');
const whatsappService = require('../services/whatsapp');
const whatsappBookingFlow = require('../services/whatsappBooking');
const whatsappCancelFlow = require('../services/whatsappCancelFlow');
const whatsappChangeFlow = require('../services/whatsappChangeFlow');
const packageCache = require('../services/packageCache');
const conversationMemory = require('../services/conversationMemoryService');
const disruptionFlow = require('../services/disruptionFlow');
const tripRemixFlow = require('../services/tripRemixFlow');
const shareService = require('../services/shareService');
const { handleAudioMessage } = require('../services/audioHandler');
const { logger } = require('../utils/logger');
const conversation = createConversation({ engine: orchestrationEngine, logger });

// ── Recommendation engine (fire-and-forget — never throws) ────────────────
let _logEvent, _logFeedback, _writeProfile;
try {
  const rec = require('../services/travelerProfileWriter');
  _logEvent    = rec.logEvent;
  _logFeedback = rec.logFeedback;
  _writeProfile = rec.writeProfile;
} catch (e) {
  _logEvent    = async () => {};
  _logFeedback = async () => {};
  _writeProfile = async () => {};
  logger.warn('travelerProfileWriter not loaded — recommendation logging disabled', { error: e.message });
}

// Safe wrappers — never block the main flow
const recLog = (fn, ...args) => {
  try { fn(...args).catch(() => {}); } catch (_) {}
};

const PASSENGER_DETAIL_LINE = /^(name|id\/passport no|id\/passport|id|passport|gender|nationality|passport country|type|dob|date of birth|seat)\s*:/im;
const CONTACT_DETAIL_LINE = /^(phone|email)\s*:/im;
const HISTORY_QUERY_PATTERN = /\b(what (have|did) i (been )?(search|look|book|plan)\w*|what trips|my trips|my searches|my bookings|my (travel )?history|my past trips|trips i('ve| have) (booked|searched|taken)|what do you know about me|what was i (looking|searching))\b/i;
const HISTORY_EXCLUDE_PATTERN = /\b(cancel|change|modify|refund|reschedule|amend)\b/i;
const _pendingResumeChoice = new Map();

// ─────────────────────────────────────────────
// CHILD AGE ANSWER PARSER
// ─────────────────────────────────────────────
function _parseChildAgeAnswer(text) {
  const t = text.trim().toLowerCase();
  if (t.split(/\s+/).length > 8) return null;

  const ages = [];
  const yearOldPattern = /(\d{1,2})\s*[-–]?\s*(?:year[s]?[-\s]?old|yr[s]?[-\s]?old|y\.?o\.?|yrs?)\b/gi;
  let m;
  while ((m = yearOldPattern.exec(t)) !== null) {
    const age = parseInt(m[1], 10);
    if (age >= 0 && age < 18) ages.push(age);
  }

  const agedPattern = /aged?\s+(\d{1,2})/gi;
  while ((m = agedPattern.exec(t)) !== null) {
    const age = parseInt(m[1], 10);
    if (age >= 0 && age < 18 && !ages.includes(age)) ages.push(age);
  }

  if (ages.length === 0) {
    const nums = t.match(/\b(\d{1,2})\b/g) || [];
    nums.forEach(n => {
      const age = parseInt(n, 10);
      if (age >= 0 && age < 18) ages.push(age);
    });
  }

  return ages.length > 0 ? ages : null;
}

// ─────────────────────────────────────────────
// VERIFY WEBHOOK
// ─────────────────────────────────────────────
router.get('/whatsapp', (req, res) => {
  const mode      = req.query['hub.mode'];
  const token     = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    console.log('Webhook verified');
    res.status(200).send(challenge);
  } else {
    res.sendStatus(403);
  }
});

// ─────────────────────────────────────────────
// INCOMING MESSAGE
// ─────────────────────────────────────────────
router.post('/whatsapp', async (req, res) => {
  res.status(200).send('OK');

  try {
    const body = req.body;

    if (!body?.entry?.[0]?.changes?.[0]?.value?.messages) {
      const value = body?.entry?.[0]?.changes?.[0]?.value;
      if (value?.statuses) {
        // Read receipts / delivery updates — ignore silently
      } else {
        logger.warn('Webhook: unexpected payload shape', {
          keys: Object.keys(value || {}).join(','),
        });
      }
      return;
    }

    const message       = body.entry[0].changes[0].value.messages[0];
    const phoneNumberId = body.entry[0].changes[0].value.metadata.phone_number_id;

    // ── DEDUP: WhatsApp can redeliver the same message ─────
    // Insert-first: the primary key rejects a second delivery atomically.
    if (message.id) {
      const { error: dedupErr } = await supabase
        .from('processed_message_ids')
        .insert({ message_id: message.id });

      if (dedupErr?.code === '23505') {
        logger.info('Webhook: duplicate message_id — ignoring', { messageId: message.id });
        return;
      }
      if (dedupErr) {
        // Don't block bookings if the dedup table is down
        logger.warn('Webhook: dedup insert failed', { messageId: message.id, error: dedupErr.message });
      }
    }

    const identity = _resolveIdentity(body, message);

    if (!identity.userKey) {
      logger.warn('Webhook: message has no identifiable sender — ignoring', {
        type:      message.type,
        messageId: message.id,
        payload:   JSON.stringify(message).slice(0, 300),
      });
      return;
    }

    logger.info('Incoming WhatsApp message', {
      userKey:   identity.userKey,
      phone:     identity.phone,
      userId:    identity.userId,
      username:  identity.username,
      isBsuid:   identity.isBsuid,
      type:      message.type,
      preview:   message.text?.body?.slice(0, 60),
    });

    const { userKey, phone, userId, username, recipient } = identity;

    // ── TYPING INDICATOR — fire immediately, don't await ──
    if (message.id && (message.type === 'text' || message.type === 'interactive')) {
      whatsappService.sendTypingIndicator(phoneNumberId, message.id).catch(() => {});
    }

    // ── INTERACTIVE REPLIES ────────────────────────────────
    if (message.type === 'interactive') {
      const buttonId = message.interactive?.button_reply?.id
        || message.interactive?.list_reply?.id
        || null;

      if (buttonId && (
        buttonId.startsWith('disruption_alt_') ||
        buttonId.startsWith('disruption_keep_')
      )) {
        logger.info('Disruption tap received', { buttonId, userKey });
        disruptionFlow.handleAlternativeTap(buttonId, userKey).catch(err => {
          logger.error('DisruptionFlow tap handler failed', { buttonId, error: err.message });
        });
        return;
      }

      if (buttonId) {
        const photoMatch = buttonId.match(/^photo_(\d+)$/);
        if (photoMatch) {
          const idx    = parseInt(photoMatch[1], 10);
          const cached = await packageCache.get(userKey);
          const pkg    = cached?.packages?.[idx];
          const imageUrl = pkg?.hotel?.images?.[0];
          if (imageUrl) {
            await whatsappService.sendImage(phoneNumberId, recipient, imageUrl, pkg.hotel.name || null);
          } else {
            await whatsappService.sendText(phoneNumberId, recipient,
              "Sorry, that photo isn't available anymore — try searching again."
            );
          }
          return;
        }
      }

      const handledByBooking = await whatsappBookingFlow.handleMessage({
        phoneNumberId, from: userKey, text: null, interactive: message.interactive,
      });
      if (handledByBooking) return;

      await whatsappService.sendText(phoneNumberId, recipient, "Thanks! Tell me where you'd like to go next ✈️");
      return;
    }

    // ── CONTACTS WEBHOOK ───────────────────────────────────
    if (message.type === 'contacts') {
      const sharedPhone = message.contacts?.[0]?.phones?.[0]?.phone;
      if (sharedPhone && userId) {
        logger.info('Webhook: user shared phone number via contact button', { userKey, sharedPhone });
        await supabase
          .from('whatsapp_contacts')
          .update({ phone: sharedPhone, updated_at: new Date().toISOString() })
          .eq('user_id', userId);
      }
      return;
    }

    // ── AUDIO / VOICE NOTES ────────────────────────────────
        if (message.type === 'audio') {
      const agencyId = await _resolveAgency(phoneNumberId);
      const audioResult = await handleAudioMessage({
        message, phoneNumberId, recipient, userKey,
        agencyId,
        contact: null,
      });
      if (audioResult?.transcript) {
        const prompt = audioResult.transcript;
        const voiceContact = await _getOrCreateContact({ phone, userId, username, agencyId });

        // ── FIRST-EVER MESSAGE (voice) ─────────────────────
        if (voiceContact.justCreated) {
          await whatsappService.sendText(phoneNumberId, recipient,
            `Hey there! 👋 Welcome to Rove.\nThink of me as your personal travel guy, I'll sort out your transportation, stays and transfers\n\nBefore we get into it though, what's your name? I'd rather not just call you "traveler" the whole time`
          );
          return;
        }

        // ── AWAITING NAME (voice) ──────────────────────────
        if (voiceContact.awaiting_name) {
          const extractedName = _extractName(prompt);
          if (extractedName) {
            await _saveContactName({ phone, userId, name: extractedName });
            await whatsappService.sendText(phoneNumberId, recipient,
              `Good to meet you, ${extractedName}! Alright — tell me about the trip you're dreaming up. Where to, when, how many of you, and roughly what budget you're working with. I'll handle the rest.`
            );
            return;
          }
          await _clearAwaitingName({ phone, userId });
        }

        const memCtx = await conversationMemory.getConversationContext(userKey, agencyId);
        const result = await conversation.orchestrate(prompt, agencyId, {
          conversationHistory: memCtx.conversationHistory,
          previousParams:      memCtx.previousParams,
          channel:             'whatsapp',
          phone:               phone || userKey,
          messageId:           message.id,
          sessionKey:          userKey,
          userName:            voiceContact?.name || username || null,
        });
        conversationMemory.saveTurn(userKey, agencyId, {
          userMessage:    prompt,
          engineResponse: result.text,
          tripParams:     result.tripParams,
          packages:       result.packages || [],
          sessionId:      result.sessionId,
        }).catch(() => {});
        await _sendGated({ agencyId, phoneNumberId, recipient, userKey, result, prompt });
      }
      return;
    }

    // ── TRIP REMIX: screenshot or flyer ────────────────────
    if (message.type === 'image' && process.env.TRIP_REMIX_ENABLED === 'true'
      && !(await whatsappBookingFlow.hasActiveSession(userKey))) {
      try {
        const agencyId = await _resolveAgency(phoneNumberId);
        const details = await tripRemixFlow.readImage(await _downloadImage(message.image.id));
        if (details) {
          const send = (msg) => whatsappService.sendText(phoneNumberId, recipient, msg);
          const remixAgency = await _getAgencyRow(agencyId);
          const handled = await tripRemixFlow.handle({
            userKey, agencyId, send, fromImage: true,
            show: _showRemix({ phoneNumberId, recipient, userKey }),
            prompt: `${message.image.caption || ''}\nTrip seen:\n${details}`,
            gate: tripRemixFlow.needsApproval(remixAgency)
              ? (result, prompt) => approvalGate.check({
                agencyRow: remixAgency, result, userKey, channel: 'whatsapp', phone: recipient, send, prompt,
              })
              : undefined,
          });
          if (handled?.buildPrompt) {
            await send("Pulling live options for your trip...");
            await _buildRemix({ phoneNumberId, recipient, userKey, agencyId, phone, contact: null,
              agencyRow: remixAgency, prompt: handled.buildPrompt });
            if (handled.note) await send(handled.note);
          }
          if (handled) return;
        }
      } catch (err) {
        logger.error('TripRemix: image failed', { userKey, error: err.message });
      }
    }

        // ── NON-TEXT MESSAGES ──────────────────────────────────
    if (message.type !== 'text') {
      await whatsappService.sendText(phoneNumberId, recipient,
        "Hi! I can help you plan a trip. Just describe what you're looking for — destination, dates, number of travelers and your budget."
      );
      return;
    }

    const prompt = message.text.body;
    const agencyId = await _resolveAgency(phoneNumberId);

    // ── GET OR CREATE CONTACT ──────────────────────────────
    const contact = await _getOrCreateContact({ phone, userId, username, agencyId });

    // ── FIRST-EVER MESSAGE ─────────────────────────────────
    if (contact.justCreated) {
      await whatsappService.sendText(phoneNumberId, recipient,
        `Hey there! 👋 Welcome to Rove.\nThink of me as your personal travel guy, I'll sort out your transportation, stays and transfers\n\nBefore we get into it though, what's your name? I'd rather not just call you "traveler" the whole time`
      );
      return;
    }

    // ── AWAITING NAME ──────────────────────────────────────
    if (contact.awaiting_name) {
      const extractedName = _extractName(prompt);
      if (extractedName) {
        await _saveContactName({ phone, userId, name: extractedName });
        await whatsappService.sendText(phoneNumberId, recipient,
          `Good to meet you, ${extractedName}! Alright — tell me about the trip you're dreaming up. Where to, when, how many of you, and roughly what budget you're working with. I'll handle the rest.`
        );
        return;
      }
      await _clearAwaitingName({ phone, userId });
    }

   // ── DROP-OFF RECOVERY ──────────────────────────────────
    const resumePending = _pendingResumeChoice.get(userKey);
    if (resumePending && Date.now() < resumePending.expiresAt) {
      _pendingResumeChoice.delete(userKey);
      const choice = prompt.trim();
      const wantsResume = choice === '1' || /\b(resume|continue|pick up|yes|go on)\b/i.test(choice);

      if (wantsResume && resumePending.dropOff.hasPreviousSearch) {
        const { cachedPackages, previousDestination } = resumePending.dropOff;
        if (cachedPackages?.length > 0) {
          const destPhrase = previousDestination ? ` for ${_titleCase(previousDestination)}` : '';
          await whatsappService.sendText(phoneNumberId, recipient,
            `Welcome back! Here are the options you were looking at${destPhrase}:`
          );
          await whatsappService.sendPackages(phoneNumberId, recipient, cachedPackages);
          await whatsappService.sendText(phoneNumberId, recipient,
            `Reply with the option number to book, or tell me any changes you'd like.`
          );
          await packageCache.save(userKey, cachedPackages, resumePending.dropOff.previousParams);
          await conversationMemory.upsertContact(userKey, agencyId, { drop_off_at: new Date().toISOString() });
          return;
        }
      }

      await conversationMemory.clearConversation(userKey, agencyId);
      await whatsappBookingFlow.clearSession(userKey);
      await whatsappService.sendText(phoneNumberId, recipient,
        "Fresh start! Tell me about your next trip — where to, when, and how many of you?"
      );
      return;
    }

    // ═══════════ NEW: TRAVELER HISTORY QUERY (start) ═══════════
    if (
      prompt.trim().split(/\s+/).length <= 10 &&
      HISTORY_QUERY_PATTERN.test(prompt) &&
      !HISTORY_EXCLUDE_PATTERN.test(prompt) &&
      !(await whatsappBookingFlow.hasActiveSession(userKey))
    ) {
      logger.info('Webhook: history query detected', { userKey, preview: prompt.slice(0, 60) });

      try {
        const ids = [...new Set([phone, userKey].filter(Boolean))];

        const [bookingsRes, profileRes, searchesRes] = await Promise.all([
          supabase
            .from('bookings')
            .select('destination, departure_date, total_price, currency, booking_ref, status')
            .in('guest_phone', ids)
            .order('created_at', { ascending: false })
            .limit(5),
          supabase
            .from('traveler_taste_profiles')
            .select('*')
            .eq('traveler_phone', phone || userKey)
            .maybeSingle(),
          supabase
            .from('trip_searches')
            .select('destination, nights, created_at')
            .in('traveler_phone', ids)
            .not('destination', 'is', null)
            .order('created_at', { ascending: false })
            .limit(15),
        ]);

        if (bookingsRes.error) logger.warn('History: bookings query failed', { error: bookingsRes.error.message });
        if (profileRes.error)  logger.warn('History: profile query failed',  { error: profileRes.error.message });
        if (searchesRes.error) logger.warn('History: searches query failed', { error: searchesRes.error.message });

        const searches = searchesRes.data?.length
          ? searchesRes.data
          : (contact?.previous_params?.destination ? [{ destination: contact.previous_params.destination }] : []);

        await whatsappService.sendTravelerHistory(phoneNumberId, recipient, {
          bookings: bookingsRes.data || [],
          searches,
          profile:  profileRes.data || null,
          name:     contact?.name || username || null,
        });
      } catch (err) {
        logger.error('Webhook: history query failed', { userKey, error: err.message });
        await whatsappService.sendText(phoneNumberId, recipient,
          "I couldn't pull your history right now. Try again in a moment."
        );
      }
      return;
    }
    // ═══════════ NEW: TRAVELER HISTORY QUERY (end) ═════════════

    if (!_looksLikeFreshTripRequest(prompt)) {
      const dropOff = await conversationMemory.checkDropOff(userKey, agencyId);
      if (dropOff.isDropOff) {
        const welcomeMsg = conversationMemory.buildDropOffWelcome({
          minutesAway:         dropOff.minutesAway,
          previousDestination: dropOff.previousDestination,
          hasPreviousSearch:   dropOff.hasPreviousSearch,
        });
        await whatsappService.sendText(phoneNumberId, recipient, welcomeMsg);

        if (dropOff.hasPreviousSearch) {
          _pendingResumeChoice.set(userKey, { dropOff, agencyId, expiresAt: Date.now() + 5 * 60 * 1000 });
        } else {
          await conversationMemory.upsertContact(userKey, agencyId, { drop_off_at: new Date().toISOString() });
        }
        return;
      }
    }

    // ── SHARE A TRIP / FRIEND OPENS A SHARED TRIP ──────────
    if (await _handleShare({ phoneNumberId, recipient, userKey, agencyId, prompt })) return;

    // ── POST-BOOKING CANCEL FLOW ───────────────────────────
    const handledByCancel = await whatsappCancelFlow.handleMessage({
      phoneNumberId, from: userKey, text: prompt, agencyId,
    });
    if (handledByCancel) return;

    // ── FLIGHT CHANGE FLOW ─────────────────────────────────
    const handledByChange = await whatsappChangeFlow.handleMessage({
      phoneNumberId, from: userKey, text: prompt,
    });
    if (handledByChange) return;

    // ── CONTROL WORD GUARD + MID-BOOKING CANCEL ────────────
    const CONTROL_WORDS = /^(stop|quit|exit|abort|nevermind|never mind|forget it|reset|clear|acha|hapana|no thanks)$/i;
    const isNakedCancel = /^cancel$/i.test(prompt.trim());
    const hasBookingSession = await whatsappBookingFlow.hasActiveSession(userKey);

    if (CONTROL_WORDS.test(prompt.trim()) || (isNakedCancel && !hasBookingSession)) {
      await conversationMemory.clearConversation(userKey, agencyId);
      await conversationMemory.clearLegFlow(userKey, agencyId);
      await whatsappBookingFlow.clearSession(userKey);
      tripRemixFlow.clear(userKey, agencyId);
      await whatsappService.sendText(phoneNumberId, recipient,
        "All cleared! Send me a destination whenever you're ready ✈️"
      );
      return;
    }

    if (isNakedCancel && hasBookingSession) {
      await conversationMemory.cancelMidBooking(userKey, agencyId);
      await whatsappService.sendText(phoneNumberId, recipient,
        "Booking cancelled — no problem at all. Your previous search results are still available if you'd like to pick a different option, or just tell me where you'd like to go!"
      );
      const cached = await packageCache.get(userKey);
      if (cached?.packages?.length > 0) {
        await whatsappService.sendPackages(phoneNumberId, recipient, cached.packages);
        await whatsappService.sendText(phoneNumberId, recipient,
          `Reply with the option number (1-${cached.packages.length}) to book, or describe what you'd like instead.`
        );
      }
      return;
    }

    // ── TRIP REMIX ("I saw this trip, make it cheaper") ────
    // Skipped mid-booking. No agent approval unless TRIP_REMIX_APPROVAL=true.
    if (!hasBookingSession) {
      const remixAgency = await _getAgencyRow(agencyId);
      if (remixAgency) {
        const send = (msg) => whatsappService.sendText(phoneNumberId, recipient, msg);
        const remixed = await tripRemixFlow.handle({
          userKey, agencyId, prompt, send,
          show: _showRemix({ phoneNumberId, recipient, userKey }),
          gate: tripRemixFlow.needsApproval(remixAgency)
            ? (result, fullPrompt) => approvalGate.check({
              agencyRow: remixAgency, result, userKey, channel: 'whatsapp',
              phone: recipient, send, prompt: fullPrompt,
            })
            : undefined,
        });
        if (remixed?.buildPrompt) {
          await send("Pulling live options for that one...");
          await _buildRemix({ phoneNumberId, recipient, userKey, agencyId, phone, contact,
            agencyRow: remixAgency, prompt: remixed.buildPrompt });
          if (remixed.note) await send(remixed.note);
        }
        if (remixed) return;
      }
    }

    // ── ACTIVE BOOKING SESSION ─────────────────────────────
    const _looksLikeFreshSearch = (text) => {
      const t = text.trim();
      // Passenger / contact detail blocks are answers, never new searches
      // (a DOB like "21 May 1990" would otherwise match the month+digit rule below)
      if (PASSENGER_DETAIL_LINE.test(t) || CONTACT_DETAIL_LINE.test(t)) return false;
      if (/^(new booking|new search|start over|restart|cancel)$/i.test(t)) return true;
      if (/\b(to|from)\b.{3,}/i.test(t) && t.split(/\s+/).length >= 4) return true;
      if (/\d+\s*nights?\b/i.test(t)) return true;
      if (/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s+\d/i.test(t)) return true;
      if (/\d+\s*(st|nd|rd|th)\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(t)) return true;
      return false;
    };

    if (_looksLikeFreshSearch(prompt)) {
      if (hasBookingSession) {
        logger.info('Booking session: clearing stale session — fresh search detected', { userKey, preview: prompt.slice(0, 80) });
        await whatsappBookingFlow.clearSession(userKey);
      }
    } else {
      const handledByBooking = await whatsappBookingFlow.handleMessage({
        phoneNumberId, from: userKey, text: prompt, interactive: null,
      });
      if (handledByBooking) return;
    }

    // ═══════════════════════════════════════════════════════
    // LEG FLOW STATE MACHINE
    // ═══════════════════════════════════════════════════════
    const activeLegFlow = await conversationMemory.loadLegFlow(userKey, agencyId);
    if (activeLegFlow) {
      const handled = await _handleLegFlowMessage({
        phoneNumberId, recipient, userKey, agencyId, prompt, activeLegFlow,
      });
      if (handled) return;
    }

    // ── PACKAGE SELECTION (1 / 2 / 3 / 4) ─────────────────
    const selectionMatch = prompt.trim().match(/^(?:option\s*)?([1-4])$/i);
    if (selectionMatch) {
      const cached = await packageCache.get(userKey);
      if (cached?.packages?.length > 0) {
        const idx = parseInt(selectionMatch[1], 10) - 1;
        const selectedPackage = cached.packages[idx];
        if (selectedPackage) {
          // Remix estimates have no real fare or room behind them
          if (selectedPackage.isEstimate) {
            await whatsappService.sendText(phoneNumberId, recipient,
              "That one is an estimate, so I can't book it directly. Send me the route and dates and I'll search live prices."
            );
            return;
          }
          // ── REC: log package_viewed feedback ──────────────
          recLog(_logFeedback, supabase, {
            sessionId:   cached.previousParams?.sessionId || userKey,
            phone:       phone || userKey,
            agencyId,
            packageId:   selectedPackage.packageId || `pkg_${idx}`,
            outcome:     'clicked',
            priceKes:    selectedPackage.summary?.totalPrice,
            destination: selectedPackage.summary?.route?.split(' to ')?.[1] || cached.previousParams?.destination,
          });

          if (cached.isStale) {
            await whatsappService.sendText(phoneNumberId, recipient,
              "One moment — just double-checking that's still available before we begin..."
            );
          }
          await conversationMemory.saveSelectedPackage(userKey, agencyId, selectedPackage);

          const isTrain = selectedPackage?.summary?.transportType === 'train'
                       || selectedPackage?.transport?.transportType === 'train';

          if (isTrain) {
            const trainBookingService = require('../services/trainBookingService');
            const bookingRef = `BDL-${Date.now()}`;
            await whatsappService.sendText(phoneNumberId, recipient, `🚆 Booking your SGR ticket now — one moment...`);
            const trainResult = await trainBookingService.book({ bookingRef, agencyId, tripParams: cached.previousParams || {} });
            if (trainResult.success) {
              const refLine = trainResult.krcRef ? `\n\n📋 *KRC Reference: ${trainResult.krcRef}*` : '';
              await whatsappService.sendText(phoneNumberId, recipient,
                `✅ Your SGR ticket has been submitted!${refLine}\n\n📱 *Check your phone* — M-Pesa will prompt you to pay KES ${selectedPackage.summary?.totalPrice?.toLocaleString() || ''}. Enter your PIN within 2 minutes to confirm.\n\nYou'll receive an SMS from Kenya Railways once the payment goes through. Show that SMS at the station to collect your ticket.`
              );
            } else {
              await whatsappService.sendText(phoneNumberId, recipient,
                `⚠️ We couldn't auto-book your SGR ticket this time.\n\nBook directly at: *metickets.krc.co.ke*\nOr call KRC: *0709 388 887*\n\nYour trip details are saved — reply if you need help.`
              );
            }
            return;
          }

          await whatsappBookingFlow.startBooking({ phoneNumberId, from: userKey, agencyId, selectedPackage });
          return;
        }
      }
      await whatsappService.sendText(phoneNumberId, recipient,
        "I don't have a recent list of options for you anymore — could you search again? For example: \"Nairobi to Zanzibar, 3 nights\"."
      );
      return;
    }

    // ── STRAY PASSENGER DETAILS ────────────────────────────
    if (PASSENGER_DETAIL_LINE.test(prompt.trim())) {
      if (!hasBookingSession) {
        await whatsappService.sendText(phoneNumberId, recipient,
          "It looks like you're sending traveler details, but I don't have an active booking for you right now. Please search for a trip first, then reply with the option number to start booking."
        );
        return;
      }
    }

    // ── LOAD CONVERSATION CONTEXT ──────────────────────────
    const memCtx = await conversationMemory.getConversationContext(userKey, agencyId);

    // ── STALE PARAMS GUARD ─────────────────────────────────
    if (memCtx.previousParams?.destination) {
      const { isFreshTripPrompt, parsePrompt } = require('../orchestration/promptParser');
      if (isFreshTripPrompt(prompt)) {
        const quickParse = await parsePrompt(prompt, null);
        const newDest = (quickParse.destination || '').toLowerCase();
        const oldDest = (memCtx.previousParams.destination || '').toLowerCase();
        if (newDest && newDest !== oldDest) {
          logger.info('Webhook: new destination detected — clearing stale previousParams', {
            userKey, newDest, oldDest,
          });
          memCtx.previousParams = null;
        }
      }
    }
    // ── END STALE PARAMS GUARD ─────────────────────────────

    // ── ASKED FOR CHEAPER DETECTION ────────────────────────
    const { detectCheaperRequest } = require('../orchestration/promptParser');
    if (detectCheaperRequest(prompt)) {
      const cached = await packageCache.get(userKey);
      recLog(_logEvent, supabase, phone || userKey, agencyId, userKey, 'asked_for_cheaper', {
        current_price_kes: cached?.packages?.[0]?.summary?.totalPrice || null,
        destination:       memCtx.previousParams?.destination || null,
        raw_text:          prompt.slice(0, 200),
      });
    }

    // ═══════════════════════════════════════════════════════
    // CHILD AGE INTERCEPTION
    // ═══════════════════════════════════════════════════════
    if (memCtx.previousParams?.pendingChildAgeCapture) {
      const childAges = _parseChildAgeAnswer(prompt);
      if (childAges) {
        logger.info('Webhook: child age captured from reply', { userKey, childAges });

        const resumedParams = {
          ...memCtx.previousParams,
          childAges,
          children:               Math.max(memCtx.previousParams.children || 0, childAges.length),
          needsChildAge:          false,
          pendingChildAgeCapture: false,
        };

        await whatsappService.sendText(phoneNumberId, recipient, _pickAcknowledgment(contact?.name));

        const result = await orchestrationEngine.orchestrate(null, agencyId, {
          conversationHistory: memCtx.conversationHistory,
          previousParams:      resumedParams,
          skipParsing:         true,
          channel:             'whatsapp',
          phone:               phone || userKey,
        });

        await conversationMemory.saveTurn(userKey, agencyId, {
          userMessage:    prompt,
          engineResponse: result.text,
          tripParams:     result.tripParams,
          packages:       result.packages || [],
          sessionId:      result.sessionId,
        });

        recLog(_writeProfile, phone || userKey, agencyId, supabase);

        await _sendGated({ agencyId, phoneNumberId, recipient, userKey, result });
        return;
      }

      logger.info('Webhook: pendingChildAgeCapture set but reply was not an age — falling through', {
        userKey, preview: prompt.slice(0, 60),
      });
    }

    // ── ORIGIN CLARIFICATION RESUME ───────────────────────
    if (!memCtx.previousParams?._awaitingClarification && memCtx.previousParams?.needsOriginClarification && !memCtx.previousParams?.origin) {
      const candidateOrigin = prompt.trim();
      const looksLikePlace =
        candidateOrigin.split(/\s+/).length <= 3 &&
        !/\d+\s*nights?\b/i.test(candidateOrigin) &&
        !/\bto\b.{3,}/i.test(candidateOrigin) &&
        !/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s+\d/i.test(candidateOrigin) &&
        !/\b(next\s+(week|month|year)|this\s+(week|month|weekend)|tomorrow|today)\b/i.test(candidateOrigin) &&
        !/^\d{1,2}[\/-]\d{1,2}([\/-]\d{2,4})?$/.test(candidateOrigin) &&
        !/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(candidateOrigin);

      if (looksLikePlace) {
        logger.info('Clarification resume: injecting origin from reply', {
          userKey, origin: candidateOrigin, previousDestination: memCtx.previousParams.destination,
        });
        await whatsappService.sendText(phoneNumberId, recipient, _pickAcknowledgment(contact?.name));

        const resumedParams = {
          ...memCtx.previousParams,
          origin: candidateOrigin.replace(/\.$/, '').trim(),
          needsOriginClarification: false,
        };

        const result = await orchestrationEngine.orchestrate(null, agencyId, {
          conversationHistory: memCtx.conversationHistory,
          previousParams:      resumedParams,
          skipParsing:         true,
          channel:             'whatsapp',
          phone:               phone || userKey,
        });

        await conversationMemory.saveTurn(userKey, agencyId, {
          userMessage: prompt, engineResponse: result.text, tripParams: result.tripParams,
          packages: result.packages || [], sessionId: result.sessionId,
        });

        recLog(_writeProfile, phone || userKey, agencyId, supabase);

        await _sendGated({ agencyId, phoneNumberId, recipient, userKey, result });
        return;
      }
    }

    // ── MID-CONVERSATION MODIFY ────────────────────────────
    if (memCtx.selectedPackage) {
      const intent = orchestrationEngine._detectIntent(prompt, memCtx.previousParams);
      const hasAdjustments = Object.keys(intent.adjustments || {}).length > 0;
      if (intent.isFollowUp && hasAdjustments) {
        const modifyResult = await conversationMemory.handleModify(userKey, agencyId, intent, memCtx.previousParams);
        if (modifyResult.action === 'patch') {
          const pkg = modifyResult.updatedPackage;
          const nights = intent.adjustments.nights;
          await conversationMemory.saveTurn(userKey, agencyId, {
            userMessage: prompt, engineResponse: `Updated to ${nights} nights`,
            tripParams: modifyResult.updatedParams, packages: [pkg],
          });
          const modifyResult2 = { packages: [pkg], tripParams: modifyResult.updatedParams,
            text: `Updated to *${nights} nights* — here's your revised package:` };
          const modifyHeld = await _sendGated({ agencyId, phoneNumberId, recipient, userKey, result: modifyResult2 });
          if (!modifyHeld) {
            await whatsappService.sendText(phoneNumberId, recipient, "Reply *book* to proceed, or tell me anything else you'd like to change.");
          }
          return;
        }
      }
    }

    // ── NORMAL ORCHESTRATION ───────────────────────────────
    if (activeLegFlow) {
      logger.info('LegFlow: user sent fresh search — clearing active flow', { userKey });
      await conversationMemory.clearLegFlow(userKey, agencyId);
    }

    // ── PENDING REQUEST SHORT-CIRCUIT ─────────────────────
    // If a manual-mode agency already has a pending request for this traveler
    // and this doesn't look like a fresh search, just remind them and stop.
    const agencyRowEarly = await _getAgencyRow(agencyId);
    if (agencyRowEarly && approvalGate.isManual(agencyRowEarly) && !_looksLikeFreshTripRequest(prompt)) {
      const pending = await approvalGate.getPending(agencyRowEarly.id, userKey);
      if (pending) {
        await whatsappService.sendText(phoneNumberId, recipient, approvalGate.STILL_HOLDING_MSG);
        return;
      }
    }

    await whatsappService.sendText(phoneNumberId, recipient, _pickAcknowledgment(contact?.name));
    logger.info('Webhook: calling orchestrationEngine...', { userKey, prompt: prompt.slice(0, 80) });

    // ── TRIPLY ROUTING ─────────────────────────────────────
    // agencyRow is already fetched above via _getAgencyRow; alias it here
    // so the rest of this block is unchanged.
    const agencyRow = agencyRowEarly || await supabase
      .from('agencies')
      .select('id, integration_type, approval_mode')
      .eq('id', agencyId)
      .single().then(r => r.data);

    let result;

    if (agencyRow?.integration_type === 'triply') {
      const triplyConversationManager = require('../services/triplyConversationManager');
      result = await triplyConversationManager.handle(prompt, agencyId, {
        conversationHistory: memCtx.conversationHistory,
        previousParams:      memCtx.previousParams,
        channel:             'whatsapp',
        phone:               phone || userKey,
        sendWhatsApp:        (to, msg) => whatsappService.sendText(phoneNumberId, to, msg),
      });

      conversationMemory.saveTurn(userKey, agencyId, {
        userMessage:    prompt,
        engineResponse: result.text,
        tripParams:     result.tripParams,
        packages:       result.packages || [],
        sessionId:      result.sessionId,
      }).catch(err => logger.error('Webhook: saveTurn failed (non-blocking)', { error: err.message, userKey }));

      if (agencyRow?.approval_mode === 'manual' && result.needsClarification) {
        await whatsappService.sendText(phoneNumberId, recipient, result.text);
      }

      return;

    } else {
      result = await conversation.orchestrate(prompt, agencyId, {
        conversationHistory: memCtx.conversationHistory,
        previousParams:      memCtx.previousParams,
        channel:             'whatsapp',
        phone:               phone || userKey,
        messageId:           message.id,
        sessionKey:          userKey,
        userName:            contact?.name || username || null,
      });
    }
    logger.info('Webhook: orchestration returned', {
      userKey,
      hasText:            !!result.text,
      textLength:         result.text?.length,
      packagesCount:      result.packages?.length,
      tripResultsCount:   result.tripResults?.length,
      isClassifiedTrip:   result.isClassifiedTrip,
      needsClarification: result.needsClarification,
      needsChildAge:      result.tripParams?.needsChildAge,
    });

    // ── CHILD AGE INTERCEPTION — after orchestration parse ─
    if (result.tripParams?.needsChildAge && !result.tripParams?.childAges?.length) {
      logger.info('Webhook: needsChildAge detected — asking before search', { userKey });

      const childCount = result.tripParams.children || 1;
      const question = childCount > 1
        ? `How old are the children? (e.g. "6 and 8")`
        : `How old is the child?`;

      await conversationMemory.saveTurn(userKey, agencyId, {
        userMessage:    prompt,
        engineResponse: question,
        tripParams: {
          ...result.tripParams,
          pendingChildAgeCapture: true,
        },
        packages:  [],
        sessionId: result.sessionId,
      });

      await whatsappService.sendText(phoneNumberId, recipient, question);
      return;
    }

    // ── SEND RESULTS (fire-and-forget memory save) ─────────
    conversationMemory.saveTurn(userKey, agencyId, {
      userMessage:    prompt,
      engineResponse: result.text,
      tripParams:     result.tripParams,
      packages:       result.packages || [],
      sessionId:      result.sessionId,
    }).catch(err => logger.error('Webhook: saveTurn failed (non-blocking)', { error: err.message, userKey }));

    recLog(_writeProfile, phone || userKey, agencyId, supabase);

    // ── TRAIN WARM-UP ──────────────────────────────────────
    if (result.packages?.length > 0) {
      const hasTrain = result.packages.some(p =>
        p.summary?.transportType === 'train' || p.transport?.transportType === 'train'
      );
      if (hasTrain && result.tripParams?.origin && result.tripParams?.destination) {
        const trainBookingService = require('../services/trainBookingService');
        const pendingRef = `TRN-${Date.now()}`;
        trainBookingService.warmUp(result.tripParams, pendingRef);
        logger.info('Train warm-up triggered', { userKey, pendingRef });
      }
    }

    await _sendGated({ agencyId, phoneNumberId, recipient, userKey, result });

    // ── WISH DETECTION (fire-and-forget) ──────────────────
    try {
      const tripWishService = require('../services/tripWishService');
      tripWishService.detectAndSave({
        prompt,
        phone:   phone || userKey,
        agencyId,
        userKey,
      }).catch(err => logger.warn('wish detectAndSave failed', { error: err.message }));
    } catch (_) {}

  } catch (error) {
    logger.error('WhatsApp webhook error', { error: error.message, stack: error.stack });
  }
});

// ── Trip Remix helpers ────────────────────────────────────
async function _downloadImage(mediaId) {
  const headers = { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` };
  const meta = await axios.get(`https://graph.facebook.com/v21.0/${mediaId}`, { headers, timeout: 10000 });
  const file = await axios.get(meta.data.url, {
    headers, timeout: 20000, responseType: 'arraybuffer', maxContentLength: 3 * 1024 * 1024,
  });
  return `data:${meta.data.mime_type};base64,${Buffer.from(file.data).toString('base64')}`;
}

// Package cards for a one-city remix; saved so "1" books it like any search result
function _showRemix({ phoneNumberId, recipient, userKey }) {
  return async ({ packages, tripParams, text, note }) => {
    await whatsappService.sendText(phoneNumberId, recipient, text);
    await whatsappService.sendPackages(phoneNumberId, recipient, packages);
    await packageCache.save(userKey, packages, tripParams);
    if (note) await whatsappService.sendText(phoneNumberId, recipient, note);
  };
}

async function _buildRemix({ phoneNumberId, recipient, userKey, agencyId, phone, contact, agencyRow, prompt }) {
  const result = await conversation.orchestrate(prompt, agencyId, {
    conversationHistory: [], previousParams: null, channel: 'whatsapp',
    phone: phone || userKey, sessionKey: userKey, userName: contact?.name || null,
  });
  await conversationMemory.saveTurn(userKey, agencyId, {
    userMessage: prompt, engineResponse: result.text, tripParams: result.tripParams,
    packages: result.packages || [], sessionId: result.sessionId,
  });
  const args = { phoneNumberId, recipient, userKey, result };
  if (tripRemixFlow.needsApproval(agencyRow)) await _sendGated({ ...args, agencyId, prompt });
  else await _sendOrchestrationResult(args);
}

// ─────────────────────────────────────────────
// SEND ORCHESTRATION RESULT
// ─────────────────────────────────────────────
async function _sendOrchestrationResult({ phoneNumberId, recipient, userKey, result }) {

  if (result.needsClarification) {
    logger.info('Webhook: sending clarification', { userKey, textPreview: result.text?.slice(0, 60) });
    await whatsappService.sendText(phoneNumberId, recipient, result.text);
    return;
  }

  // ── CLASSIFIED TRIP → LEG FLOW ─────────────────────────
  if (result.isClassifiedTrip && result.tripResults?.length > 0) {
    const actionableLegs = result.tripResults.filter(r => r.packages?.length > 0);
    if (actionableLegs.length === 0) {
      await whatsappService.sendText(phoneNumberId, recipient,
        "I searched your whole trip but couldn't find options for any of the legs. Try adjusting your dates or destinations."
      );
      return;
    }

    const tripGroups = [];
    let currentGroup = [];
    for (const leg of actionableLegs) {
      if (leg.role === 'arrival' && currentGroup.length > 0) {
        tripGroups.push(currentGroup);
        currentGroup = [leg];
      } else {
        currentGroup.push(leg);
      }
    }
    if (currentGroup.length > 0) tripGroups.push(currentGroup);

    if (tripGroups.length > 1) {
      for (let t = 0; t < tripGroups.length; t++) {
        const group = tripGroups[t];
        const dest = group[0]?.label?.split('→')[1]?.trim() || `Trip ${t + 1}`;
        const groupPackages = group.flatMap(r => r.packages);

        await whatsappService.sendText(phoneNumberId, recipient,
          `✈️ *Trip ${t + 1} — ${_titleCase(dest)}*\n━━━━━━━━━━━━━━━━`
        );

        if (group.length === 1) {
          await whatsappService.sendPackages(phoneNumberId, recipient, group[0].packages);
          await packageCache.save(userKey, groupPackages, result.tripParams);
          await whatsappService.sendText(phoneNumberId, recipient,
            `Reply *1*${group[0].packages.length > 1 ? `–*${group[0].packages.length}*` : ''} to select your option for this trip.`
          );
        } else {
          const flow = await conversationMemory.startLegFlow(userKey, result.agencyId || null, {
            legs: group, tripParams: result.tripParams,
          });
          if (flow) {
            await whatsappService.sendText(phoneNumberId, recipient,
              `I'll walk you through *${group.length} legs* for this trip. Pick an option for each leg.`
            );
            await _sendCurrentLeg(phoneNumberId, recipient, flow);
          } else {
            await whatsappService.sendPackages(phoneNumberId, recipient, groupPackages);
            await packageCache.save(userKey, groupPackages, result.tripParams);
          }
        }

        if (t < tripGroups.length - 1) {
          await new Promise(resolve => setTimeout(resolve, 1000));
          await whatsappService.sendText(phoneNumberId, recipient,
            `─────────────────\nNow let's sort *Trip ${t + 2}*:`
          );
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      }

      const allPackages = actionableLegs.flatMap(r => r.packages);
      await packageCache.save(userKey, allPackages, result.tripParams);
      return;
    }

    const allPackages = actionableLegs.flatMap(r => r.packages);
    await packageCache.save(userKey, allPackages, result.tripParams);

    if (actionableLegs.length === 1) {
      await whatsappService.sendText(phoneNumberId, recipient, result.text);
      await whatsappService.sendPackages(phoneNumberId, recipient, actionableLegs[0].packages);
      await whatsappService.sendText(phoneNumberId, recipient,
        `Reply with the option number (1-${actionableLegs[0].packages.length}) to book.`
      );
      return;
    }

    const flow = await conversationMemory.startLegFlow(userKey, result.agencyId || null, {
      legs: actionableLegs, tripParams: result.tripParams,
    });
    if (!flow) {
      await whatsappService.sendText(phoneNumberId, recipient, result.text);
      await whatsappService.sendPackages(phoneNumberId, recipient, allPackages);
      return;
    }

    const totalLegs = flow.legs.length;
    const tripSummary = result.tripParams?.destination || 'your trip';
    await whatsappService.sendText(phoneNumberId, recipient,
      `✅ Found options for all *${totalLegs} legs* of your trip to *${_titleCase(tripSummary)}*.\n\nI'll walk you through one leg at a time.`
    );
    await _sendCurrentLeg(phoneNumberId, recipient, flow);
    return;
  }

  // ── MULTI-TRIP RESULTS ─────────────────────────────────
  if (result.tripResults && result.tripResults.length > 1) {
    logger.info('Webhook: sending multi-trip results', { userKey, tripCount: result.tripResults.length });
    const allPackages = [];
    for (let i = 0; i < result.tripResults.length; i++) {
      const trip = result.tripResults[i];
      const introLine = i === 0
        ? `Here are options for *Trip 1 — ${trip.label}*:`
        : `And here are options for *Trip ${i + 1} — ${trip.label}*:`;
      await whatsappService.sendText(phoneNumberId, recipient, introLine);
      if (trip.packages?.length > 0) {
        await whatsappService.sendPackages(phoneNumberId, recipient, trip.packages);
        allPackages.push(...trip.packages);
      } else {
        await whatsappService.sendText(phoneNumberId, recipient, `Sorry, I couldn't find any options for ${trip.label}.`);
      }
    }
    if (allPackages.length > 0) {
      await packageCache.save(userKey, allPackages, result.tripParams);
      await whatsappService.sendText(phoneNumberId, recipient,
        `Reply with the option number (1-${allPackages.length}) to book any of the above.`
      );
    }
    return;
  }

  // ── SINGLE-TRIP RESULTS ────────────────────────────────
  logger.info('Webhook: sending single-trip results', { userKey, hasText: !!result.text, packages: result.packages?.length });

  const textToSend = result.text || "Here are some options I found for you:";
  await whatsappService.sendText(phoneNumberId, recipient, textToSend);

  if (result.packages?.length > 0) {
    logger.info('Webhook: sending packages', { userKey, count: result.packages.length });
    await whatsappService.sendPackages(phoneNumberId, recipient, result.packages);
    await packageCache.save(userKey, result.packages, result.tripParams);
    await whatsappService.sendText(phoneNumberId, recipient,
      `Reply with the option number (1-${result.packages.length}) to book that option.`
    );
  } else {
    logger.warn('Webhook: no packages to send', { userKey, resultKeys: Object.keys(result) });
  }
}

// ═════════════════════════════════════════════════════════════
// LEG FLOW MESSAGE HANDLER
// ═════════════════════════════════════════════════════════════
async function _handleLegFlowMessage({ phoneNumberId, recipient, userKey, agencyId, prompt, activeLegFlow }) {
  const flow = activeLegFlow;
  const trimmed = prompt.trim();

  const isAbandonment = /\b(start over|new search|fresh start|forget it|cancel|restart|different trip)\b/i.test(trimmed);
  if (isAbandonment) {
    await conversationMemory.clearLegFlow(userKey, agencyId);
    return false;
  }

  const currentLeg = flow.legs[flow.currentLegIndex];
  if (!currentLeg) {
    await conversationMemory.clearLegFlow(userKey, agencyId);
    return false;
  }

  if (/\b(show all|all legs|whole trip|see all|overview)\b/i.test(trimmed)) {
    const remaining = flow.legs.slice(flow.currentLegIndex);
    await whatsappService.sendText(phoneNumberId, recipient,
      `You're on leg *${flow.currentLegIndex + 1} of ${flow.legs.length}*. Here's what's coming:\n\n` +
      remaining.map((l, i) => `*${flow.currentLegIndex + i + 1}.* ${l.roleLabel || l.label}`).join('\n') +
      `\n\nReply with your option choice (1–${currentLeg.packages.length}) to continue.`
    );
    return true;
  }

  const selectionMatch = trimmed.match(/^(?:option\s*)?([1-4])$/i);
  if (selectionMatch) {
    const optionNum = parseInt(selectionMatch[1], 10);
    const selectedPackage = currentLeg.packages[optionNum - 1];
    if (!selectedPackage) {
      await whatsappService.sendText(phoneNumberId, recipient,
        `I only have ${currentLeg.packages.length} option${currentLeg.packages.length > 1 ? 's' : ''} for this leg. Reply *1*${currentLeg.packages.length > 1 ? `–*${currentLeg.packages.length}*` : ''} to choose.`
      );
      return true;
    }

    const updatedFlow = await conversationMemory.saveLegSelection(userKey, agencyId, {
      legIndex: flow.currentLegIndex, selectedPackage,
    });
    if (!updatedFlow) {
      await whatsappService.sendText(phoneNumberId, recipient, "Something went wrong saving your choice — please try again.");
      return true;
    }

    const legPrice = selectedPackage.summary?.totalPrice || 0;
    const legCurrency = selectedPackage.summary?.currency || 'KES';
    await whatsappService.sendText(phoneNumberId, recipient,
      `✅ Lovely choice — *Option ${optionNum}* selected for *${currentLeg.roleLabel || currentLeg.label}* (${legCurrency} ${legPrice.toLocaleString()})`
    );

    if (!updatedFlow.active) {
      const allSelected = Object.values(updatedFlow.selections).map(s => s.package);
      await packageCache.save(userKey, allSelected, updatedFlow.tripParams);
      const finalSummary = conversationMemory.buildFinalLegSummary(updatedFlow);
      await whatsappService.sendText(phoneNumberId, recipient, finalSummary);
      await conversationMemory.clearLegFlow(userKey, agencyId);
      return true;
    }

    const summaryBlock = conversationMemory.getLegFlowSummary(updatedFlow);
    if (summaryBlock) await whatsappService.sendText(phoneNumberId, recipient, summaryBlock);
    await new Promise(resolve => setTimeout(resolve, 800));
    await _sendCurrentLeg(phoneNumberId, recipient, flow);
    return true;
  }

  const looksLikeModification = /\b(cheaper|different|another|change|morning|evening|upgrade|luxury|budget|hotel|flight|bus)\b/i.test(trimmed);
  if (looksLikeModification) {
    await whatsappService.sendText(phoneNumberId, recipient,
      `Here are the options again for *${currentLeg.roleLabel || currentLeg.label}* — reply with *1*${currentLeg.packages.length > 1 ? `–*${currentLeg.packages.length}*` : ''} to choose:`
    );
    await whatsappService.sendLegPackages(phoneNumberId, recipient, {
      leg: currentLeg, legIndex: flow.currentLegIndex, totalLegs: flow.legs.length, runningTotalKES: flow.runningTotalKES || 0,
    });
    return true;
  }

  const looksLikeFreshSearch = trimmed.split(/\s+/).length > 6
    || /\bto\b.{2,30}\bfrom\b/i.test(trimmed)
    || /\d+\s*nights?\b/i.test(trimmed);

  if (looksLikeFreshSearch) {
    logger.info('LegFlow: message looks like fresh search — abandoning flow', { userKey, preview: trimmed.slice(0, 80) });
    await conversationMemory.clearLegFlow(userKey, agencyId);
    return false;
  }

  await whatsappService.sendText(phoneNumberId, recipient,
    `We're working through your trip leg by leg. Reply with *1*${currentLeg.packages.length > 1 ? `–*${currentLeg.packages.length}*` : ''} to pick an option for *${currentLeg.roleLabel || currentLeg.label}*.\n\nSay "show all" to see all remaining legs, or "start over" for a new search.`
  );
  return true;
}

// ─────────────────────────────────────────────
// SEND CURRENT LEG
// ─────────────────────────────────────────────
async function _sendCurrentLeg(phoneNumberId, recipient, flow) {
  const leg = flow.legs[flow.currentLegIndex];
  if (!leg) return;
  await whatsappService.sendLegPackages(phoneNumberId, recipient, {
    leg, legIndex: flow.currentLegIndex, totalLegs: flow.legs.length, runningTotalKES: flow.runningTotalKES || 0,
  });
}

// ─────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────

function _looksLikeFreshTripRequest(text) {
  const t = text.trim().toLowerCase();
  if (
    /\b(plan|book|find|search|looking for|help me|i want|i'd like|i would like|can you help)\b/.test(t) &&
    /\b(trip|travel|flight|hotel|holiday|vacation|visit|go to|fly to)\b/.test(t)
  ) return true;
  if (/\bto\b.{3,}/i.test(t) && t.split(/\s+/).length >= 4) return true;
  if (/\d+\s*nights?\b/i.test(t)) return true;
  if (/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s+\d/i.test(t)) return true;
  return false;
}

function _resolveIdentity(body, message) {
  const value    = body.entry[0].changes[0].value;
  const contacts = value.contacts || [];

  const phone     = message.from || contacts[0]?.wa_id || null;
  const rawUserId = message.from_user_id || contacts[0]?.user_id || null;
  const userId    = rawUserId || null;
  const username  = contacts[0]?.profile?.username || contacts[0]?.profile?.name || null;
  const userKey   = userId || phone || null;
  const isBsuid   = !phone && !!rawUserId;
  const recipient = phone || rawUserId || null;

  return { phone, userId, rawUserId, username, userKey, isBsuid, recipient };
}

async function _resolveAgency(phoneNumberId) {
  try {
    const { data } = await supabase
      .from('agencies')
      .select('id')
      .eq('whatsapp_phone_number_id', phoneNumberId)
      .single();
    if (data) return data.id;
  } catch (err) {
    logger.warn('Could not resolve agency from phone number', { phoneNumberId });
  }
  return process.env.DEFAULT_AGENCY_ID || 'azaki-adventures';
}

// ── Agency row cache (60 s TTL) — avoids an extra DB hit per message ──────
const _agencyRowCache = new Map();
async function _getAgencyRow(agencyId) {
  const hit = _agencyRowCache.get(agencyId);
  if (hit && Date.now() - hit.at < 60_000) return hit.row;
  const { data } = await supabase
    .from('agencies')
    .select('id, integration_type, approval_mode')
    .eq('id', agencyId)
    .maybeSingle();
  _agencyRowCache.set(agencyId, { row: data || null, at: Date.now() });
  return data || null;
}

// ── Gated sender — ALL result paths that produce packages go through here ─
// Checks the approval gate; if not held, calls _sendOrchestrationResult.
async function _sendGated({ agencyId, phoneNumberId, recipient, userKey, result, prompt }) {
  const agencyRow = await _getAgencyRow(agencyId);
  const held = await approvalGate.check({
    agencyRow,
    result,
    userKey,
    channel: 'whatsapp',
    phone:   recipient,
    send:    (msg) => whatsappService.sendText(phoneNumberId, recipient, msg),
    prompt,
  });
  if (!held) await _sendOrchestrationResult({ phoneNumberId, recipient, userKey, result });
  return held;
}

async function _getOrCreateContact({ phone, userId, username, agencyId }) {
  if (phone && !userId && username) {
    const { data: anonymousContact, error: mergeErr } = await supabase
      .from('whatsapp_contacts')
      .select('*')
      .eq('username', username)
      .is('phone', null)
      .not('user_id', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (mergeErr) logger.error('whatsapp_contacts merge lookup failed', { error: mergeErr.message, username });

    if (anonymousContact) {
      logger.info('whatsapp_contacts: merging anonymous user_id contact with new phone', {
        userId: anonymousContact.user_id, phone,
      });
      const { error: updateErr } = await supabase
        .from('whatsapp_contacts')
        .update({ phone, agency_id: agencyId || anonymousContact.agency_id })
        .eq('id', anonymousContact.id);

      if (updateErr) {
        logger.error('whatsapp_contacts merge update failed', { error: updateErr.message });
      } else {
        return { ...anonymousContact, phone, agency_id: agencyId || anonymousContact.agency_id, justCreated: false };
      }
    }
  }

  if (phone) {
    const { data: byPhone, error: phoneErr } = await supabase
      .from('whatsapp_contacts')
      .select('*')
      .eq('phone', phone)
      .maybeSingle();

    if (phoneErr) logger.error('whatsapp_contacts lookup by phone failed', { error: phoneErr.message, phone });

    if (byPhone) {
      if (userId && !byPhone.user_id) {
        supabase.from('whatsapp_contacts').update({ user_id: userId }).eq('phone', phone)
          .then(() => {}).catch(err => logger.error('whatsapp_contacts user_id backfill failed', { error: err.message }));
      }
      if (!byPhone.agency_id && agencyId) {
        supabase.from('whatsapp_contacts').update({ agency_id: agencyId }).eq('phone', phone)
          .then(() => {}).catch(err => logger.error('whatsapp_contacts agency_id backfill failed', { error: err.message }));
      }
      return { ...byPhone, justCreated: false };
    }
  }

  if (userId) {
    const { data: byUserId, error: userIdErr } = await supabase
      .from('whatsapp_contacts')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle();

    if (userIdErr) logger.error('whatsapp_contacts lookup by user_id failed', { error: userIdErr.message, userId });

    if (byUserId) {
      if (phone && !byUserId.phone) {
        supabase.from('whatsapp_contacts').update({ phone }).eq('user_id', userId)
          .then(() => {}).catch(err => logger.error('whatsapp_contacts phone backfill failed', { error: err.message }));
      }
      if (!byUserId.agency_id && agencyId) {
        supabase.from('whatsapp_contacts').update({ agency_id: agencyId }).eq('user_id', userId)
          .then(() => {}).catch(err => logger.error('whatsapp_contacts agency_id backfill failed', { error: err.message }));
      }
      return { ...byUserId, justCreated: false };
    }
  }

  const insertPayload = {
    phone:         phone || null,
    user_id:       userId || null,
    username:      username || null,
    name:          username || null,
    awaiting_name: !username,
    agency_id:     agencyId || null,
  };

  const { data: inserted, error: insertError } = await supabase
    .from('whatsapp_contacts')
    .insert(insertPayload)
    .select()
    .single();

  if (insertError) {
    logger.error('whatsapp_contacts insert failed', { error: insertError.message, phone, userId });
    return { justCreated: false, awaiting_name: false, name: username || null, conversation_history: [], previous_params: null };
  }

  return { ...inserted, justCreated: true, awaiting_name: !username, name: username || null };
}

async function _saveContactName({ phone, userId, name }) {
  const query = supabase.from('whatsapp_contacts').update({
    name, awaiting_name: false, updated_at: new Date().toISOString(),
  });
  if (phone) {
    const { error } = await query.eq('phone', phone);
    if (error) logger.error('whatsapp_contacts name save by phone failed', { error: error.message, phone });
  } else if (userId) {
    const { error } = await query.eq('user_id', userId);
    if (error) logger.error('whatsapp_contacts name save by user_id failed', { error: error.message, userId });
  }
}

async function _clearAwaitingName({ phone, userId }) {
  const query = supabase.from('whatsapp_contacts').update({
    awaiting_name: false, updated_at: new Date().toISOString(),
  });
  if (phone) {
    const { error } = await query.eq('phone', phone);
    if (error) logger.error('whatsapp_contacts awaiting_name clear by phone failed', { error: error.message, phone });
  } else if (userId) {
    const { error } = await query.eq('user_id', userId);
    if (error) logger.error('whatsapp_contacts awaiting_name clear by user_id failed', { error: error.message, userId });
  }
}

const ACKNOWLEDGMENT_MESSAGES = [
  "Let me take care of this for you 🔍 One moment...",
  "Leave it with me, pulling together some great options...",
  "Let's find you something good. Give me a moment...",
  "On it! Lining up the best options for you...",
  "Say less, searching now. One moment...",
  "Perfect, let me see what I can find for you...",
];

const NAMED_ACKNOWLEDGMENTS = [
  (n) => n + ", leave it with me. Finding you something good...",
  (n) => "Let me take care of this for you, " + n + ". One moment...",
  (n) => "On it, " + n + "! Lining up your options now...",
];

function _pickAcknowledgment(name) {
  const pool = ACKNOWLEDGMENT_MESSAGES.slice();
  const first = name ? String(name).trim().split(/\s+/)[0] : '';
  if (first) NAMED_ACKNOWLEDGMENTS.forEach(f => pool.push(f(first)));
  return pool[Math.floor(Math.random() * pool.length)];
}

function _extractName(text) {
  let cleaned = text.trim();
  cleaned = cleaned.replace(/^(it'?s|i'?m|i am|my name is|call me|this is|am)\s+/i, '').trim();
  cleaned = cleaned.replace(/[.!]+$/, '').trim();
  if (!cleaned) return null;
  const looksLikeTripPrompt = /\d|\bto\b|\bfrom\b|\bnight|\bday|\bbudget|\btrip\b|\bbook\b|\bflight|\bhotel/i.test(cleaned);
  if (looksLikeTripPrompt) return null;
  if (cleaned.split(/\s+/).length > 4) return null;
  if (cleaned.length > 40) return null;
  return cleaned.split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

function _titleCase(str) {
  if (!str) return '';
  return String(str).replace(/\b\w/g, c => c.toUpperCase());
}

// ─────────────────────────────────────────────
// SHARE A TRIP
//   "share"      -> a link the traveler can forward; the friend sees the same options
//   "TRIP-<code>" -> a friend who arrives from a shared link's WhatsApp button
// Returns true when the message was handled.
// ─────────────────────────────────────────────
const SHARE_CMD  = /^(share|share (this|these|it|the trip|the options)|share (this |these |the )?(trip|options)( with (a |my )?(friend|partner|family))?|send (this|these|it|the options) to (a |my )?(friend|partner|wife|husband|family))[.!\s]*$/i;
const SHARE_CODE = /\bTRIP-([A-Za-z0-9_-]{16,64})\b/;

async function _handleShare({ phoneNumberId, recipient, userKey, agencyId, prompt }) {
  const text = String(prompt || '').trim();
  if (!text) return false;

  try {
    const code = text.length <= 80 ? SHARE_CODE.exec(text) : null;
    if (code) {
      const view = await shareService.getPublicShare(code[1]);
      if (!view) {
        await whatsappService.sendText(phoneNumberId, recipient,
          "That trip link has expired. Ask your friend to share it again, or tell me where you'd like to go ✈️");
        return true;
      }
      await whatsappService.sendText(phoneNumberId, recipient,
        shareService.formatSummary(view, `${shareService.publicBase()}/s/${code[1]}`));
      return true;
    }

    if (!SHARE_CMD.test(text)) return false;
    if (await whatsappBookingFlow.hasActiveSession(userKey)) return false;

    const result = await shareService.createShare({
      cacheKey: userKey, agencyId, channel: 'whatsapp', notifyTo: recipient,
    });
    if (!result.ok) {
      await whatsappService.sendText(phoneNumberId, recipient,
        result.code === 'NO_RECENT_SEARCH'
          ? "Let's find some options first. Tell me where you'd like to go, then say \"share\" and I'll make a link you can send."
          : "I couldn't make a share link just now. Please try again in a moment.");
      return true;
    }
    await whatsappService.sendText(phoneNumberId, recipient,
      `Here's a link you can forward to anyone:\n${result.url}\n\n` +
      `They'll see these same options and can tell me which one they like. I'll message you when they do. The link works for 7 days.`);
    return true;
  } catch (err) {
    logger.error('Webhook: share handler failed', { userKey, error: err.message });
    return false;
  }
}

module.exports = router;
