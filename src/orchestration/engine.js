const { v4: uuidv4 } = require("uuid");
const supabase = require("../utils/supabase");
const { logger } = require("../utils/logger");
const { parseDateExpression } = require("../utils/dateResolver");
const { parsePrompt, resolveCountryToCity, resolveSafariDestination, isFreshTripPrompt, scoreFreshPrompt, extractname, wordsToDigits } = require("./promptParser");
const { rankPackages } = require("./packageRanker");
const { toKES, sumToKES, CANONICAL_CURRENCY } = require("../utils/currency");
const destinationIntel = require("../services/destinationIntel");
const tracking = require("../services/trackingService");
const travelerIntelligence = require("../services/travelerIntelligence");
const tripMonitoringService = require("../services/tripMonitoringService");
const tripStage = require("./tripStage");
const { classifyKnowledge, answerKnowledge } = require("../services/destinationAdvisor");

const cachedSearch = require('../services/cachedSearch');
const searchCache = require('../services/searchSessionCache');
const { getAccessibleOptions, formatAccessibilityResponse } = require('../services/accessibilityService');

let scorePackages = null;
try {
  scorePackages = require('../services/recommendationScorer').scorePackages;
} catch (e) {
  logger.warn('recommendationScorer not loaded — using rankPackages only', { error: e.message });
}

let routeLearning = null;
try {
  routeLearning = require("../services/routeLearningService");
} catch (e) {
  logger.warn("RouteLearningService not loaded — route graph disabled", { error: e.message });
}

let clearanceBuffer = null;
try {
  clearanceBuffer = require("../services/clearanceBufferService");
} catch (e) {
  logger.warn("ClearanceBufferService not loaded", { error: e.message });
}

let hotelbedsTransfers = null;
try {
  hotelbedsTransfers = require("../adapters/hotelbedsTransfers");
} catch (e) {
  logger.warn("HotelBeds Transfers adapter not loaded — falling back to static transfer rates only", { error: e.message });
}

let supplierAdapter = null;
try {
  supplierAdapter = require("../adapters");
} catch (e) {
  console.log("ADAPTER LOAD ERROR:", e.message);
  console.log("ADAPTER LOAD STACK:", e.stack);
  logger.warn("Supplier adapter not loaded — bus/live inventory unavailable", { error: e.message });
}

const PASSENGER_DATA_PATTERN = /^[\s\S]*?\b(name\s*:|dob\s*:|date\s+of\s+birth\s*:|gender\s*:|passport\s*:|nationality\s*:|seat\s*:|meal\s+pref)/im;

function diffDays(dateA, dateB) {
  return Math.round((new Date(dateB) - new Date(dateA)) / 86400000);
}

function rollForward(dateStr) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const d = new Date(dateStr);
  while (d < today) {
    d.setFullYear(d.getFullYear() + 1);
  }
  return d.toISOString().slice(0, 10);
}

class OrchestrationEngine {

  static SUPPLIER_TIMEOUT_MS = Number(process.env.SUPPLIER_TIMEOUT_MS) || 10000;

  static EA_BUS_CITIES = new Set([
    'nairobi', 'mombasa', 'kisumu', 'nakuru', 'eldoret', 'thika', 'malindi',
    'kampala', 'entebbe',
    'dar es salaam', 'arusha', 'mwanza',
    'kigali',
    'addis ababa',
    'juba',
  ]);

  _withTimeout(promise, fallback, label) {
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        logger.warn('Supplier call timed out — using fallback', {
          label, ms: OrchestrationEngine.SUPPLIER_TIMEOUT_MS,
        });
        resolve(fallback);
      }, OrchestrationEngine.SUPPLIER_TIMEOUT_MS);
    });

    const tracked = Promise.resolve(promise).then(
      (v) => { clearTimeout(timer); return v; },
      (e) => { clearTimeout(timer); throw e; },
    );

    return Promise.race([tracked, timeout]);
  }

  // ─────────────────────────────
  // MAIN ORCHESTRATE
  // ─────────────────────────────
  async orchestrate(prompt, agencyId, context = {}) {
    const sessionId = uuidv4();
    const { conversationHistory = [], previousParams = null, skipParsing = false } = context;

    logger.info("Orchestration started", { agencyId, prompt });
    logger.info(`[${sessionId}] Started`, { agencyId, prompt });

    try {
      const { data: agencyRow } = await supabase
        .from('agencies')
        .select('mode, api_key')
        .eq('id', agencyId)
        .single();

      if (agencyRow?.mode === 'hotel_direct') {
        const hotelDirectEngine = require('./hotelDirectEngine');
        return hotelDirectEngine.orchestrate(prompt, agencyRow.api_key, context);
      }
    } catch (routingErr) {
      logger.warn('Hotel direct routing check failed — continuing as agency engine', {
        agencyId, error: routingErr.message,
      });
    }

    try {

      // ── FIX 1: FAQ / KNOWLEDGE GATE ──────────────────────────────────────
      // Runs before ANY parsing so knowledge questions never hit the slot-filler
      const FAQ_ENTRIES = [
        {
          patterns: [/\bafcon\b/i, /\bafrica\s*cup\b/i, /\bcaf\s*(championship|tournament)\b/i],
          answer: `AFCON 2027 will be hosted across Kenya, Uganda and Tanzania — official dates haven't been confirmed yet. Tell me when you're thinking of travelling and I'll price flights and hotels around that. Which city are you eyeing — Nairobi, Mombasa, Kisumu?`
        },
      ];

      for (const faq of FAQ_ENTRIES) {
        if (faq.patterns.some(p => p.test(prompt))) {
          const partialParams = previousParams
            ? { ...previousParams, _awaitingClarification: undefined, _awaitingHotelFollowUp: undefined }
            : {};
          return {
            sessionId,
            text: faq.answer,
            packages: [],
            needsClarification: true,
            tripParams: partialParams,
            intent: null,
            conversationHistory,
            generatedAt: new Date().toISOString(),
          };
        }
      }
      // ── END FIX 1 ─────────────────────────────────────────────────────────


            if (/^\s*(start\s+(a\s*)?fresh|start\s+over|reset|new\s+trip)\s*[.!]?\s*$/i.test(prompt)) {
        return {
          sessionId,
          text: "No problem, let's start fresh. Where would you like to go, and from which city?",
          packages: [],
          needsClarification: true,
          tripParams: {},
          intent: null,
          conversationHistory: [],
          generatedAt: new Date().toISOString(),
        };
      }

      // ── SKIP PARSING ──────────────────────────────────────────────────────
      if (skipParsing && previousParams) {
        const tripParams = { ...previousParams, agencyId };
        const intent = {
          isFollowUp:          false,
          adjustments:         {},
          productScope:        previousParams._pendingProductScope ||
                               { needsTransport: true, needsHotel: true, needsTransfers: true },
          wantsCheapest:       false,
          wantsAffordableSort: false,
          wantsSuggestDates:   false,
        };
        logger.info('Engine: skipParsing=true — using patched params directly', {
          origin:      tripParams.origin,
          destination: tripParams.destination,
        });
        return await this._continueOrchestration(
          tripParams, agencyId, '', conversationHistory, sessionId, intent, context.channel, context.phone
        );
      }

      // ── ITINERARY EDIT GATE ──────────────────────────────────────────────
      // "make the mara 3 nights", "drop the second nairobi", "add zanzibar after the mara"
      // Deterministic: no LLM, no restart. Falls through (null) for anything that is not an edit.
      const _edit = require('./itineraryEditGate').tryEdit(prompt, previousParams);
      
    if (_edit) {
        const _scope = previousParams._pendingProductScope ||
          { needsTransport: true, needsHotel: true, needsTransfers: true };
        const _intent = { isFollowUp: true, adjustments: {}, productScope: _scope,
          wantsCheapest: false, wantsAffordableSort: false, wantsSuggestDates: false };

        if (_edit.kind === 'ask' || _edit.kind === 'error') {
          return this._buildClarificationResponse({
            sessionId, prompt,
            question: _edit.kind === 'ask' ? _edit.question : _edit.message,
            tripParams: _edit.kind === 'ask'
              ? { ...previousParams, _pendingEditChoice: _edit.pendingChoice }
              : previousParams,
            intent: _intent, conversationHistory, awaitingClarification: null,
          });
        }

        const _res = await this._continueOrchestration(
          { ..._edit.tripParams, agencyId, _itineraryDiff: _edit.diff },
          agencyId, prompt, conversationHistory, sessionId, _intent, context.channel, context.phone
        );
        if (_res && typeof _res.text === 'string') _res.text = `${_edit.message}\n\n${_res.text}`;
        if (_res) {
          _res.itineraryDiff = _edit.diff;
          _res.itineraryEdit = { message: _edit.message, op: _edit.op };
        }
        return _res;
      }
      // ── END ITINERARY EDIT GATE ──────────────────────────────────────────

      // ── STAGE GATE ───────────────────────────────────────────────────────────
      // "Thinking about Zanzibar next year, not sure when" is not a search request.
      // Answer the question, keep the trip as a dateless wish, and never invent a date.
      const _stage = tripStage.classify(prompt, previousParams);

      if (_stage.mode === 'advise') {
        const _awaitingDate = previousParams?._awaitingClarification?.type === 'departure_date' && previousParams.destination;
        const _parsed = _awaitingDate ? { ...previousParams } : await parsePrompt(prompt, null);
        const _dest = _parsed.destination || previousParams?.destination || null;

        if (_dest) {
          const _advice = tripStage.buildAdvice(_dest, { reason: _stage.reason, month: _stage.month });
          const _wish = {
            ..._parsed,
            agencyId,
            destination: _dest,
            departureDate: null,
            returnDate: null,
            trips: null, stops: null, legs: [], isMultiDestination: false,
            needsOriginClarification: !_parsed.origin && !_parsed.isHotelOnly,
            _stage: 'dreaming',
            _dateCertainty: _stage.dateCertainty,
            _awaitingHotelFollowUp: undefined, _hotelFollowUpSetAt: undefined, _lastFlightPackages: undefined,
            _tripStore: previousParams?._tripStore || _parsed._tripStore || {},
          };
          // TODO: also save _wish to the trip-wish / nudge store so a later nudge can say "still thinking about Zanzibar?"
          logger.info('Engine: stage gate — advising instead of searching', { reason: _stage.reason, destination: _dest });
          tracking.logTurn({
            sessionId, agencyId, channel: context.channel || 'widget', phone: context.phone || null,
            userMessage: prompt, engineResponse: _advice, packagesCount: 0, needsClarification: true,
            tripParams: _wish, packages: [],
          });
          return this._buildClarificationResponse({
            sessionId, prompt, question: _advice, tripParams: _wish, intent: null,
            conversationHistory, awaitingClarification: null,
          });
        }
      }


      // ── KNOWLEDGE GATE ───────────────────────────────────────────────────────
      // Handles visa, budget, activities, safety, seasons questions while the
      // traveller is still in dreaming mode. Never calls a supplier.
      {
        const _kq = classifyKnowledge(prompt, previousParams);
        if (_kq.type && _kq.type !== 'ready') {
          const _answer = await answerKnowledge(_kq, prompt, conversationHistory);
          if (_answer) {
            const _wish = previousParams
              ? { ...previousParams, _stage: 'dreaming' }
              : { agencyId, destination: _kq.destination, departureDate: null, returnDate: null, _stage: 'dreaming' };
            logger.info('Engine: knowledge gate — answering destination question', { type: _kq.type, destination: _kq.destination });
            return this._buildClarificationResponse({
              sessionId, prompt, question: _answer, tripParams: _wish, intent: null,
              conversationHistory, awaitingClarification: null,
            });
          }
        }
      }

      // ── STAGE FOLLOW-UP ──────────────────────────────────────────────────────
      // They were dreaming and have now named a window ("June", "mid March, from Nairobi, 4 nights").
      // Merge with the saved wish and search, instead of treating it as a "change my dates" edit.
      if (!_stage.mode && previousParams?._stage === 'dreaming' && previousParams.destination && tripStage.hasWindow(prompt)) {
        const _fresh = await parsePrompt(prompt, null);
        const _sameDest = !_fresh.destination || String(_fresh.destination).toLowerCase() === String(previousParams.destination).toLowerCase();
        const _merged = {
          ..._fresh,
          agencyId,
          destination: _fresh.destination || previousParams.destination,
          origin: _fresh.origin || (_sameDest ? previousParams.origin : null) || null,
          _stage: 'narrowing',
          _tripStore: previousParams._tripStore || {},
          _channel: context.channel || 'widget',
          _sendWhatsApp: context.sendWhatsApp || null,
          bypassCache: !!context.bypassCache,
        };
        for (const k of ['nights', 'passengers', 'children', 'childAges', 'budget', 'budgetKES']) {
          const v = _merged[k];
          const empty = v == null || (Array.isArray(v) && v.length === 0) || (k === 'passengers' && v <= 1) || (k === 'children' && !v);
          if (empty && _sameDest && previousParams[k] != null) _merged[k] = previousParams[k];
        }
        _merged.needsOriginClarification = !_merged.origin && !_merged.isHotelOnly;
        const _stageIntent = {
          isFollowUp: false, adjustments: {},
          productScope: { needsTransport: true, needsHotel: true, needsTransfers: true },
          wantsCheapest: false, wantsAffordableSort: false, wantsSuggestDates: false,
        };
        return await this._continueOrchestration(
          _merged, agencyId, prompt, conversationHistory, sessionId, _stageIntent, context.channel, context.phone
        );
      }

      // ── PASSENGER DATA GUARD ──────────────────────────────────────────────
      if (PASSENGER_DATA_PATTERN.test(prompt) && previousParams?.destination) {
        logger.info('Engine: passenger data detected — routing to booking handler', {
          preview: prompt.slice(0, 80),
        });
        return {
          sessionId,
          text: `Got your details! I have everything I need for the trip to ${this._titleCase(previousParams.destination)}. Would you like me to confirm the booking now?`,
          packages:           previousParams._lastFlightPackages || [],
          needsClarification: false,
          tripParams:         previousParams,
          isPassengerData:    true,
          intent:             null,
          conversationHistory,
          generatedAt:        new Date().toISOString(),
        };
      }

      // ── FIX 2: HOTEL FOLLOW-UP GATE — clear on non-yes/no ────────────────
      if (previousParams?._awaitingHotelFollowUp) {
        const lower = (prompt || '').toLowerCase().trim();

        // ── CORRECTION DETECTION ───────────────────────────────
        const correctionMatch =
          lower.match(/i\s+said\s+([a-z][a-z\s]{1,25}?)(?:\s+no[t]?\s+\w+)?$/i) ||
          lower.match(/^([a-z][a-z\s]{1,25}?)\s+not?\s+\w+/i);

        if (correctionMatch) {
          const correctedDest = correctionMatch[1].trim();
          if (correctedDest.length >= 3) {
            logger.info('Engine: destination correction in hotel follow-up — re-routing', {
              correctedDest, wasDest: previousParams.destination,
            });
            const { parsePrompt, resolveCountryToCity } = require('./promptParser');
            const freshParams = await parsePrompt(prompt, null);
            freshParams.destination = resolveCountryToCity(correctedDest);
            freshParams.agencyId = agencyId;
            freshParams._awaitingHotelFollowUp = undefined;
            const freshIntent = this._detectIntent(prompt, null);
            freshIntent.productScope = { needsTransport: true, needsHotel: true, needsTransfers: true };
            return await this._continueOrchestration(
              freshParams, agencyId, prompt, conversationHistory, sessionId, freshIntent, context.channel, context.phone
            );
          }
        }

        const isYes = /^(yes|y|sure|ok|okay|yep|yeah|yah|add|include|ndio|sawa)$/i.test(lower);
        const isNo  = /^(no|n|nope|nah|skip|just the flight|flight only|hapana|book it)$/i.test(lower)
          || (/\b(no|not|just\s+(?:the\s+)?flight)\b/i.test(lower) && lower.length < 50);

        // FIX 2A: TTL — expire the gate after 5 minutes
        const setAt   = previousParams._hotelFollowUpSetAt;
        const expired = setAt && (Date.now() - setAt) > 5 * 60 * 1000;

        // FIX 2B: Anything that isn't yes/no (or expired) clears the gate and routes normally
        if (!isYes && !isNo || expired) {
          logger.info('Engine: hotel follow-up gate cleared — routing normally', {
            reason: expired ? 'ttl_expired' : 'non_yes_no_message',
            prompt: prompt.slice(0, 80),
          });
          const cleanParams = {
            ...previousParams,
            _awaitingHotelFollowUp: undefined,
            _hotelFollowUpSetAt:    undefined,
            _lastFlightPackages:    undefined,
          };
          const freshIntent = this._detectIntent(prompt, cleanParams);
          if (freshIntent.isFollowUp) Object.assign(cleanParams, this._adjustParams(cleanParams, freshIntent));
          return await this._continueOrchestration(
            cleanParams, agencyId, prompt, conversationHistory,
            sessionId, freshIntent, context.channel, context.phone
          );
        }

        if (isYes) {
          const hotelParams = {
            ...previousParams,
            _awaitingHotelFollowUp: undefined,
          };
          const hotelIntent = {
            isFollowUp:          true,
            adjustments:         {},
            productScope:        { needsTransport: true, needsHotel: true, needsTransfers: true },
            wantsCheapest:       false,
            wantsAffordableSort: false,
            wantsSuggestDates:   false,
          };
          return await this._continueOrchestration(
            hotelParams, agencyId, prompt, conversationHistory, sessionId, hotelIntent, context.channel, context.phone
          );
        }

        if (isNo) {
          const dest = this._titleCase(previousParams.destination || '');
          return {
            sessionId,
            text: `No problem, just the flight to ${dest}. Pick the option you like above and I'll get it booked for you.`,
            packages:            previousParams._lastFlightPackages || [],
            needsClarification:  false,  // FIX 6: was missing, caused duplicate messages
            tripParams:          { ...previousParams, _awaitingHotelFollowUp: undefined },
            intent:              null,
            conversationHistory,
            generatedAt:         new Date().toISOString(),
          };
        }
      }
      // ── END FIX 2 ─────────────────────────────────────────────────────────

      if (previousParams?._awaitingClarification) {
        return await this._resumeClarification(prompt, agencyId, previousParams, conversationHistory, sessionId, context.channel, context.phone);
      }

      // ── WHATSAPP CROSS-CHANNEL RESTORATION ───────────────────────────────
      const phone = context.phone || null;
      if (phone && !previousParams && context.channel === 'whatsapp') {
        let pendingItinerarySvc = null;
        try { pendingItinerarySvc = require('../services/pendingItineraryService'); } catch(e) {}

        if (pendingItinerarySvc) {
          const msgClass = pendingItinerarySvc.classifyMessage(prompt);

          if (msgClass === 'greeting') {
            const saved = await pendingItinerarySvc.restore({ phone, agencyId });
            if (saved) {
              let nudgeMessage = null;
              if (pendingItinerarySvc.shouldCheckPrices(saved)) {
                const nudges = await pendingItinerarySvc.checkPrices(saved);
                nudgeMessage = pendingItinerarySvc.formatNudgeMessage(nudges, saved.currency);
              }
              const restorePrompt = pendingItinerarySvc.buildRestorePrompt(saved);
              const fullText = [nudgeMessage, restorePrompt].filter(Boolean).join('\n\n');

              return {
                sessionId,
                text:                fullText,
                packages:            [],
                needsClarification:  true,
                tripParams:          { ...saved.trip_params, _pendingItineraryId: saved.id, _awaitingRestoreConfirm: true },
                intent:              null,
                conversationHistory,
                generatedAt:         new Date().toISOString(),
                _pendingItinerary:   saved,
              };
            }
          } else if (msgClass === 'resume_request') {
            const saved = await pendingItinerarySvc.restore({ phone, agencyId });
            if (saved && saved.leg_flow) {
              return {
                sessionId,
                text:               `Got it — here's your saved trip to ${saved.destination ? saved.destination.charAt(0).toUpperCase() + saved.destination.slice(1) : 'your destination'}. Pick up where you left off:`,
                packages:           [],
                needsClarification: false,
                tripParams:         saved.trip_params,
                intent:             null,
                conversationHistory,
                generatedAt:        new Date().toISOString(),
                isClassifiedTrip:   true,
                tripResults:        saved.leg_flow?.legs || [],
                _pendingItinerary:  saved,
                _restored:          true,
              };
            }
          } else if (msgClass === 'new_trip' && previousParams?._pendingItineraryId) {
            await pendingItinerarySvc.markAbandoned(previousParams._pendingItineraryId).catch(() => {});
          }
        }
      }

      if (previousParams?._awaitingRestoreConfirm) {
        const lower = (prompt || '').toLowerCase().trim();
        const isYes = /^(yes|y|1|sure|ok|okay|continue|yep|yeah|yah|ndio|sawa|karibu)$/i.test(lower);
        const isNo  = /^(no|n|2|nope|fresh|new|start over|nah|hapana)$/i.test(lower);

        if (isYes && previousParams._pendingItinerary) {
          const saved = previousParams._pendingItinerary;
          return {
            sessionId,
            text:               `Welcome back! Here's your saved trip — let's continue:`,
            packages:           [],
            needsClarification: false,
            tripParams:         saved.trip_params,
            intent:             null,
            conversationHistory,
            generatedAt:        new Date().toISOString(),
            isClassifiedTrip:   true,
            tripResults:        saved.leg_flow?.legs || [],
            _pendingItinerary:  saved,
            _restored:          true,
          };
        }

        if (isNo) {
          if (previousParams._pendingItineraryId) {
            try {
              const svc = require('../services/pendingItineraryService');
              await svc.markAbandoned(previousParams._pendingItineraryId);
            } catch(e) {}
          }
        }
      }

      const intent = this._detectIntent(prompt, previousParams);

            if (
        intent.isFollowUp && previousParams && intent._weakFollowUp &&
        Object.keys(intent.adjustments || {}).length === 0 &&
        !intent.wantsCheapest && !intent.wantsAffordableSort && !intent.wantsSuggestDates
      ) {
        return this._buildClarificationResponse({
          sessionId, prompt,
          question: `I'm not sure what to change. You can tell me new dates ("December 5th"), nights ("4 nights"), travellers, budget ("cheaper"), or "add a hotel".`,
          tripParams: previousParams, intent, conversationHistory, awaitingClarification: null,
        });
      }

      let tripParams;

      if (intent.isFollowUp && previousParams) {
        tripParams = this._adjustParams(previousParams, intent);
        tripParams.agencyId = agencyId;
        if (tripParams.destination) tripParams.destination = resolveCountryToCity(tripParams.destination);
        if (tripParams.origin)      tripParams.origin      = resolveCountryToCity(tripParams.origin);

        if (previousParams?._tripStore) {
          tripParams._tripStore = previousParams._tripStore;
        }
        console.log("FOLLOW-UP DETECTED — adjusted params:", tripParams);

        // ── FIX 5: DESTINATION SWITCH vs DESTINATION CHANGE ─────────────────
        const isDestinationSwitch = !!(intent.adjustments?._keepOrigin && intent.adjustments?.destination);

                 const adjKeys = Object.keys(intent.adjustments || {});
const skipFreshParse = adjKeys.length > 0 &&
  adjKeys.every(k => ['dates', 'nights', 'passengers', 'budget', 'seatPreference', 'timePreference', 'requestedModes', 'outboundTransportMode', 'wantsTrain'].includes(k));
if (isDestinationSwitch) {
  // "let's try Zanzibar" — keep Nairobi as origin, swap destination only
  logger.info('Engine: destination switch — keeping origin, swapping destination', {
    previous: (previousParams.destination || '').toLowerCase(),
    new:      (intent.adjustments.destination || '').toLowerCase(),
    origin:   previousParams.origin,
  });
  tripParams.destination = resolveCountryToCity(intent.adjustments.destination);
  tripParams.origin      = previousParams.origin;
  // Clear stale date/hotel state but keep pax/budget/nights
  tripParams._awaitingHotelFollowUp = undefined;
  tripParams._lastFlightPackages    = undefined;

        } else if (/\b(?:to|from)\s+[a-z]{3,}/i.test(prompt)) {
          // Original destination-changed / multi-trip override logic
          const freshParse = await parsePrompt(prompt, null);
          const freshDest  = (freshParse.destination || '').toLowerCase().trim();
          const prevDest   = (tripParams.destination  || '').toLowerCase().trim();

          const _fo = (freshParse.origin || '').toLowerCase().trim();
          const _po = (tripParams.origin || '').toLowerCase().trim();
          const destinationChanged = !!((freshDest && prevDest && freshDest !== prevDest) || (_fo && _po && _fo !== _po));
          const isMultiTripOverride = Array.isArray(freshParse.trips) && freshParse.trips.length > 1 &&
            !freshParse.trips.some(t => (t.destination || '').toLowerCase() === prevDest);

          if (destinationChanged || isMultiTripOverride) {
            logger.info('Engine: follow-up override — destination changed or multi-trip detected', {
              previous: prevDest,
              new:      freshDest,
              reason:   destinationChanged ? 'destination_changed' : 'multi_trip',
            });
            tripParams = { ...freshParse, agencyId };
            intent.isFollowUp = false;
          }
        }
        // ── END FIX 5 ──────────────────────────────────────────────────────

      } else {
        const sessionWithStore = previousParams
          ? { ...previousParams, _tripStore: previousParams._tripStore || {} }
          : null;
        tripParams = await parsePrompt(prompt, sessionWithStore);
        tripParams.agencyId = agencyId;

        tripParams._tripStore = tripParams._tripStore || sessionWithStore?._tripStore || {};
        console.log("FRESH SEARCH — parsed params:", tripParams);
      }

      console.log("INTENT:", intent);
      console.log("PARSED TRIP PARAMS:", tripParams);

      tripParams._channel      = context.channel || 'widget';
      tripParams._sendWhatsApp = context.sendWhatsApp || null;
      tripParams.bypassCache   = !!context.bypassCache;

      return await this._continueOrchestration(tripParams, agencyId, prompt, conversationHistory, sessionId, intent, context.channel, context.phone);

    } catch (error) {
      logger.error("Engine failure — returning graceful fallback instead of throwing", {
        sessionId, error: error.message, stack: error.stack,
      });

      tracking.alert({
        type:     'engine_crash',
        severity: 'error',
        title:    'Engine error — traveler got no results',
        detail:   error.message,
        context:  { prompt: typeof prompt === 'string' ? prompt.slice(0, 500) : null, agencyId, stack: error.stack },
        agencyId,
        sessionId,
      });
      return {
        sessionId,
        text: "I had trouble putting that together. Could you tell me in a short line where you'd like to go and which city you're travelling from? For example: \"Nairobi to Zanzibar, 3 nights\".",
        packages: [],
        needsClarification: true,
        tripParams: previousParams
  ? { ...previousParams, _awaitingClarification: undefined, _awaitingHotelFollowUp: undefined }
  : {},
        intent: null,
        conversationHistory,
        generatedAt: new Date().toISOString(),
        degraded: true,
      };
    }
  }

  // ─────────────────────────────
  // SINGLE-DESTINATION SEARCH
  // ─────────────────────────────
  async _runSingleDestinationSearch(tripParams, sessionId, prompt, intent = null, context = {}) {
    this._validateTripParams(tripParams);

    this._ensureFutureDates(tripParams);

    let datesWereAssumed = false;

    if (!tripParams.departureDate) {
      datesWereAssumed = true;
    this._ensureFutureDates(tripParams);
      const d = new Date();
      d.setDate(d.getDate() + 1);
      tripParams.departureDate = d.toISOString().split('T')[0];
      console.log(`[DATE FALLBACK] No departureDate — using ${tripParams.departureDate}`);
    }
    if (!tripParams.returnDate) {
      const nights = tripParams.nights || 7;
      const dep = new Date(tripParams.departureDate);
      dep.setDate(dep.getDate() + nights);
      tripParams.returnDate = dep.toISOString().split('T')[0];
      if (!tripParams.nights) tripParams.nights = nights;
      console.log(`[DATE FALLBACK] No returnDate — using ${tripParams.returnDate} (${nights} nights${!tripParams.nights ? ' default' : ''})`);
    }

    tripParams._datesWereAssumed = datesWereAssumed;

    const resolvedIntent = intent || this._detectIntent(prompt, null);
    tripParams.wantsCheapest = !!resolvedIntent.wantsCheapest;
    tripParams.wantsAffordableSort = !!resolvedIntent.wantsAffordableSort;

    // ── ACCESSIBILITY BRANCH ──────────────────────────────────────────────
    if (tripParams.useAccessibleHotelInventory) {
      const dest = (tripParams.destination || '').toLowerCase();
      const accessibleResults = await getAccessibleOptions(dest, {
        types: tripParams.accessibleHotelOnly
          ? ['hotel']
          : ['hotel', 'transfer', 'airport_assistance'],
      });

      if (tripParams.accessibleHotelOnly) {
        return {
          text: formatAccessibilityResponse(dest, accessibleResults),
          packages: [],
        };
      }

      tripParams._accessibleResults = accessibleResults;
    }

    // ── ROUTE GRAPH HINTS ─────────────────────────────────────────────────
    let routeHints = null;
    if (routeLearning) {
      try {
        routeHints = await routeLearning.lookupRoutes(
          tripParams.origin,
          tripParams.destination,
          tripParams.budget
        );
        if (routeHints.optimalRadius) {
          tripParams._optimalHotelRadius = routeHints.optimalRadius;
          logger.info('RouteLearning: applying optimal hotel radius', {
            destination: tripParams.destination,
            radius: routeHints.optimalRadius,
          });
        }
      } catch (err) {
        logger.warn('RouteLearning: lookupRoutes failed — continuing without hints', { error: err.message });
      }
    }

    const _tSearch = Date.now();
    const destinationAccess = await this._resolveDestinationAccess(tripParams.destination);

    const skipFlight = (routeHints?.skipFlight || false) || resolvedIntent.productScope?.needsTransport === false;
    if (skipFlight) {
      logger.info('RouteLearning: skipping flight search — low confidence on this route', {
        origin: tripParams.origin, destination: tripParams.destination,
      });
    }

    const pre = context?.prefetched;
    const [
      outboundResult, outboundBuses, outboundTrains,
      returnResult, returnBuses, returnTrains,
      hotelResults
    ] = pre ? [
      { results: pre.outbound, connectsVia: pre.outConnects || null, connectingLegBookable: true },
      [], [],
      { results: pre.ret, connectsVia: null, connectingLegBookable: true },
      [], [], pre.hotels,
    ] : await Promise.all([
      skipFlight
        ? Promise.resolve({ results: [], connectsVia: null, connectingLegBookable: true })
        : this._searchFlightsWithHubFallback(tripParams, 'outbound', destinationAccess),
      this._searchBusesWithStaticFallback(tripParams, 'outbound', destinationAccess),
      this._searchTrain(tripParams, 'outbound', destinationAccess),
      tripParams.returnDate
        ? (skipFlight
            ? Promise.resolve({ results: [], connectsVia: null, connectingLegBookable: true })
            : this._searchFlightsWithHubFallback(tripParams, 'return', destinationAccess))
        : Promise.resolve({ results: [], connectsVia: null, connectingLegBookable: true }),
      tripParams.returnDate ? this._searchBusesWithStaticFallback(tripParams, 'return', destinationAccess) : Promise.resolve([]),
      tripParams.returnDate ? this._searchTrain(tripParams, 'return', destinationAccess) : Promise.resolve([]),
      this._searchHotels(tripParams),
    ]);

    console.log(`[TIMING] single-dest supplier search (${tripParams.destination}): ${Date.now() - _tSearch}ms`);

    if (routeLearning && !pre) {
      const flightCount = outboundResult.results.length;
      const hotelCount  = hotelResults.length;
      const durationMs  = Date.now() - _tSearch;

      Promise.all([
        routeLearning.logOutcome({
          origin:       tripParams.origin,
          destination:  tripParams.destination,
          mode:         'flight',
          supplier:     'duffel',
          resultsCount: flightCount,
          agencyId:     tripParams.agencyId,
          durationMs,
        }),
        routeLearning.logOutcome({
          origin:       tripParams.origin,
          destination:  tripParams.destination,
          mode:         'hotel',
          supplier:     'hotelbeds',
          resultsCount: hotelCount,
          radiusUsed:   tripParams._optimalHotelRadius || 30,
          agencyId:     tripParams.agencyId,
          durationMs,
        }),
      ]).catch(err => logger.warn('RouteLearning: logOutcome failed', { error: err.message }));
    }

    let outboundTransport = [...outboundResult.results, ...outboundBuses, ...outboundTrains];
    let returnTransport   = [...returnResult.results,   ...returnBuses,   ...returnTrains];
    let hotels = hotelResults;

    if (tripParams._accessibleResults) {
      const { hotels: accessHotels, transfers: accessTransfers, airportAssistance } = tripParams._accessibleResults;
      if (accessHotels.length > 0) {
        hotels = accessHotels.map(h => ({
          name:         h.name,
          location:     h.location,
          pricePerNight: h.price_from || 0,
          currency:     h.currency || 'KES',
          accessibilityFeatures: h.accessibility_features || [],
          accessibleRooms: h.accessible_rooms || null,
          notes:        h.notes || null,
          source:       'accessible_travel',
          _isAccessible: true,
        }));
      }
      tripParams._accessibleTransfers = accessTransfers || [];
      tripParams._accessibleAirportAssistance = airportAssistance || [];
    }

    outboundTransport = this._dedupeEquivalentFlights(outboundTransport);
    returnTransport    = this._dedupeEquivalentFlights(returnTransport);

    if (!pre && context?.cache && !tripParams.bypassCache && !outboundResult.results.searchFailed) {
      const key = tripParams._cacheKey || (tripParams._cacheKey = searchCache.newKey());
      searchCache.put(key, tripParams, {
        outbound: outboundTransport, ret: returnTransport, hotels,
        outConnects: outboundResult.connectsVia, hadTransport: !skipFlight,
      });
    }
    outboundTransport = this._applyTimePreference(outboundTransport, tripParams.timePreference);

    if (routeHints?.compoundRoutes?.length > 0) {
      logger.info('RouteLearning: found compound routes', {
        count: routeHints.compoundRoutes.length,
        destination: tripParams.destination,
      });
      tripParams._compoundRoutes = routeHints.compoundRoutes;
    }

    console.log("FINAL OUTBOUND TRANSPORT:", outboundTransport.length, outboundResult.connectsVia ? `(via ${outboundResult.connectsVia})` : '');
    console.log("FINAL RETURN TRANSPORT:",   returnTransport.length, returnResult.connectsVia ? `(via ${returnResult.connectsVia})` : '');
    console.log("FINAL HOTELS:",             hotels.length);
    console.log("HOTEL SUPPLIERS:", hotels.slice(0, 4).map(h => `${h.name} [${h.supplier}]`));

    const _allOutbound = outboundTransport; // [flight-alternatives]
    let unavailableProviderNote = null;
    let unavailableHotelNote = null;

    if (tripParams.preferredTransportProvider) {
      const obFiltered  = this._filterByProvider(outboundTransport, tripParams.preferredTransportProvider);
      const retFiltered = returnTransport.length > 0 ? this._filterByProvider(returnTransport, tripParams.preferredTransportProvider) : returnTransport;

      const obHasMatch  = obFiltered.length > 0;
      const retHasMatch = returnTransport.length === 0 || retFiltered.length > 0;

      if (obHasMatch && retHasMatch) {
        outboundTransport = obFiltered;
        returnTransport   = retFiltered;
      } else {
        const _alt0 = require('./alternativesPlanner').suggestFlightAlternatives({ provider: tripParams.preferredTransportProvider, time: tripParams.preferredTime, flights: _allOutbound });
        unavailableProviderNote = _alt0 ? _alt0.text : (`${tripParams.preferredTransportProvider} isn't available on this route, so here are the available options instead.`);
        if (_alt0) outboundTransport = [..._alt0.options, ...outboundTransport.filter(t => !_alt0.options.includes(t))];
      }
    }

    // [flight-alternatives] an exact-time request that no flight satisfies: offer the closest real options
    if (tripParams.preferredTime && !unavailableProviderNote) {
      const _alt = require('./alternativesPlanner').suggestFlightAlternatives({ provider: tripParams.preferredTransportProvider, time: tripParams.preferredTime, flights: _allOutbound });
      if (_alt) {
        unavailableProviderNote = _alt.text;
        outboundTransport = [..._alt.options, ...outboundTransport.filter(t => !_alt.options.includes(t))];
      }
    }

    if (tripParams.preferredHotel) {
      const hotelsFiltered = this._filterHotelsByName(hotels, tripParams.preferredHotel);
      if (hotelsFiltered.length > 0) {
        hotels = hotelsFiltered;
      } else {
        unavailableHotelNote = `${tripParams.preferredHotel} isn't available for these dates, so here are the available hotels instead.`;
      }
    }

    const _tBuild = Date.now();
    const packages = await this._buildPackages({
      outboundTransport,
      returnTransport,
      hotels,
      tripParams,
      intent: resolvedIntent,
      connectionInfo: {
        outbound: { connectsVia: outboundResult.connectsVia, connectingLegBookable: outboundResult.connectingLegBookable },
        return:   { connectsVia: returnResult.connectsVia,   connectingLegBookable: returnResult.connectingLegBookable },
      },
    });
    console.log(`[TIMING] single-dest package build (${tripParams.destination}): ${Date.now() - _tBuild}ms`);

    let travelerProfile = null;
    try {
      const phone = context?.phone || null;
      travelerProfile = await travelerIntelligence.analyzeAndLearn(tripParams, prompt, phone);
      if (phone) {
        tripParams = await travelerIntelligence.applyToSearchParams(phone, tripParams);
      }
    } catch (err) {
      logger.warn('TravelerIntelligence.analyzeAndLearn failed — ranking without a profile', { error: err.message });
    }

    const allRanked = rankPackages(packages, tripParams, travelerProfile);
    // ── PACKAGE ADVISOR: adapt to what the user asked for (time of day, direct, cheapest, fastest, stars, budget) ──
    const _advisor = require('./packageAdvisor');
    tripParams._prefs = _advisor.mergePrefs(tripParams._prefs, _advisor.parsePreferences(prompt));
    const _hasPrefs = _advisor.hasPrefs(tripParams._prefs);
    const _adv = _advisor.selectPackages(allRanked, tripParams._prefs, { keepOrder: !_hasPrefs });
    let rankedPackages = _adv.packages.length ? _adv.packages : allRanked.slice(0, 4);
    // ── END PACKAGE ADVISOR ──
    if (tripParams.wantsTrain && !rankedPackages.some(p => p.transport?.transportType === 'train')) {
      const trainPkg = allRanked.find(p => p.transport?.transportType === 'train');
      if (trainPkg) rankedPackages[rankedPackages.length - 1] = trainPkg;
    }

    if (scorePackages && context?.phone && !_hasPrefs) {
      try {
        const scored = await scorePackages(rankedPackages, context.phone, supabase, sessionId);
        if (scored.rankedPackages?.length > 0) rankedPackages = scored.rankedPackages;
      } catch (err) {
        logger.warn('recommendationScorer failed — using rankPackages result', { error: err.message });
      }
    }

        console.log('HOTEL SAMPLE:', JSON.stringify(rankedPackages[0]?.hotel, null, 2));

    const unavailableNotes = [unavailableProviderNote, unavailableHotelNote].filter(Boolean).join(' ');

    const dest        = this._titleCase(tripParams.destination);
    const depDateFmt  = this._formatDateHuman(tripParams.departureDate);
    const retDateFmt  = tripParams.returnDate ? this._formatDateHuman(tripParams.returnDate) : null;
    const dateNote    = tripParams._datesWereAssumed
      ? ` (no dates given — searched ${depDateFmt}${retDateFmt ? ` to ${retDateFmt}` : ''} as a starting point — reply with your actual dates for accurate prices)`
      : '';

    let responseText;
    if (rankedPackages.length > 0) {
      const dateLabel = ` — ${depDateFmt}${retDateFmt ? ` to ${retDateFmt}` : ''}`;
      const isFlightOnlySearch = rankedPackages.length > 0 && rankedPackages.every(p => p._flightOnly);
      let _intro; // VOICE PATCH
      try { _intro = require('./responseVoice').resultsIntro({ dest, count: rankedPackages.length, dateLabel, adv: _hasPrefs ? _adv : null, history: conversationHistory, seed: sessionId }); }
      catch (_) { _intro = this._warmResultsIntro(dest, rankedPackages.length, dateLabel) + (_hasPrefs && _adv.intro ? ' ' + _adv.intro : ''); }
      responseText = _intro + (unavailableNotes ? ' ' + unavailableNotes : '') + dateNote;
      { const _lines = _advisor.describeOptions(rankedPackages); if (_lines) responseText += '\n\n' + _lines; }

      if (tripParams._accessibleTransfers?.length > 0) {
        const t = tripParams._accessibleTransfers[0];
        responseText += `\n\n♿ *Accessible Transfer included:* ${t.name} — KES ${Number(t.price_from).toLocaleString()} ${t.price_unit}. Powered by Accessible Travel Kenya.`;
      }
      if (tripParams._accessibleAirportAssistance?.length > 0) {
        responseText += `\n✈️ *Airport assistance available* from Accessible Travel Kenya — reply ASSIST for details.`;
      }

      const hasReturnDate = !!(tripParams.returnDate);
      if (isFlightOnlySearch && hasReturnDate) {
        const nights = tripParams.nights || Math.round((new Date(tripParams.returnDate) - new Date(tripParams.departureDate)) / 86400000);
        responseText += `\n\nWould you also like me to find hotels in ${dest} for your ${nights} night${nights !== 1 ? 's' : ''}? Reply *yes* to add a hotel, or *no* to book just the flight.`;
      }

      const excursionNote = this._buildExcursionNote(tripParams.activityRequests);
      if (excursionNote) responseText += `\n\n${excursionNote}`;

      if (outboundTransport.filter(t => t.transportType === 'flight').length === 0 && tripParams._compoundRoutes?.length > 0) {
        const compound = tripParams._compoundRoutes[0];
        responseText += `\n\n_💡 No direct flights found. There's also a ${compound.notes || 'multi-leg route'} available — reply "show me the route" for details._`;
      }
    } else {
      if (tripParams._compoundRoutes?.length > 0 && routeLearning) {
        const compound  = tripParams._compoundRoutes[0];
        const formatted = routeLearning.formatCompoundRoute(compound);
        responseText = `No direct flights found for ${dest}. Here's an alternative route:\n\n${formatted}`;
        return { text: responseText, packages: [] };
      }

      const altResults = await this._searchAlternativeDates(tripParams, sessionId);

      if (altResults.length > 0) {
        const best = altResults[0];
        responseText = `Nothing available ${depDateFmt ? `on ${depDateFmt} ` : ''}for ${dest}. ` +
          `How about *${this._formatDateHuman(best.departureDate)}*? ` +
          `I found ${best.packages.length} option${best.packages.length > 1 ? 's' : ''} then.`;
        return {
          text: responseText,
          packages: best.packages,
          suggestedDate: best.departureDate,
          tripParams: { ...tripParams, departureDate: best.departureDate, returnDate: best.returnDate },
        };
      }

      const suggestions = await this._suggestAvailableDestinations(tripParams.agencyId, tripParams.destination);
      const origin = this._titleCase(tripParams.origin || '');
      responseText = suggestions.length > 0
        ? `No flights found${origin ? ` from ${origin}` : ''} to ${dest}${depDateFmt ? ` on ${depDateFmt}` : ''}. I can look at one of these instead: ${suggestions.join(', ')}. Or give me different dates and I'll try again.`
        : `No flights found${origin ? ` from ${origin}` : ''} to ${dest}${depDateFmt ? ` on ${depDateFmt}` : ''}. Try a different date — what works for you?`;
    }

        if (tripParams._changeNote) { responseText = `${tripParams._changeNote}\n\n${responseText}`; tripParams._changeNote = undefined; }
    return { text: responseText, packages: rankedPackages };
  }

  _localHour(t) {
    const s = String(t || '');
    const x = /T(\d{2}):/.exec(s) || /^(\d{1,2}):\d{2}/.exec(s);
    return x ? +x[1] : null;
  }

  _applyTimePreference(list, band) {
    if (!band) return list;
    const ok = h => band === 'morning' ? h >= 5 && h < 12
      : band === 'afternoon' ? h >= 12 && h < 17
      : band === 'evening' ? h >= 17 && h < 21
      : band === 'night' ? (h >= 21 || h < 5) : true;
    return list.filter(f => (f.transportType || 'flight') !== 'flight'
      || this._localHour(f.departureTime) == null || ok(this._localHour(f.departureTime)));
  }

  _warmResultsIntro(dest, count, dateLabel) {
    const s = count > 1 ? "s" : "";
    const pool = [
      "Leave it with me. I found " + count + " option" + s + " for " + dest + dateLabel + "." + (count > 1 ? " The first one is my pick." : ""),
      "Let's get you to " + dest + "! Here " + (count > 1 ? "are " : "is ") + count + " option" + s + dateLabel + ".",
      dest + ", lovely choice. I've lined up " + count + " option" + s + dateLabel + ".",
      "Good news, I've found " + count + " option" + s + " for " + dest + dateLabel + ".",
    ];
    return pool[Math.floor(Math.random() * pool.length)];
  }

  _warmTripIntro() {
    try { return require('./responseVoice').tripIntro({ seed: String(Date.now()) }); } catch (_) { /* fall through to the old pool */ }   // VOICE PATCH
    const pool = [
      "Here's your complete trip, leg by leg. I've taken care of the planning.",
      "Leave it with me. Your whole trip is below, broken down leg by leg.",
      "Let's build this together. Here's your trip, one leg at a time.",
    ];
    return pool[Math.floor(Math.random() * pool.length)];
  }

  _dedupeEquivalentFlights(transportList) {
    if (!Array.isArray(transportList) || transportList.length === 0) return transportList;

    const bestByKey = new Map();
    const passthrough = [];

    for (const item of transportList) {
      const isFlight = (item.transportType || 'flight') === 'flight';
      if (!isFlight) { passthrough.push(item); continue; }

      const key = this._flightDedupeKey(item);
      if (!key) { passthrough.push(item); continue; }

      const existing = bestByKey.get(key);
      if (!existing) { bestByKey.set(key, item); continue; }

      // FIX 7: normalize both prices to KES before comparing
      // Previously compared raw numbers across currencies (USD vs KES)
      const existingKES = this._toKESSync(Number(existing.price ?? Infinity), existing.currency);
      const itemKES     = this._toKESSync(Number(item.price     ?? Infinity), item.currency);

      if (itemKES < existingKES) {
        logger.info('Deduped equivalent flight across suppliers — kept cheaper', {
          key, keptSupplier: item.supplier, keptPrice: itemKES,
          droppedSupplier: existing.supplier, droppedPrice: existingKES,
        });
        bestByKey.set(key, item);
      } else {
        logger.info('Deduped equivalent flight across suppliers — kept cheaper', {
          key, keptSupplier: existing.supplier, keptPrice: existingKES,
          droppedSupplier: item.supplier, droppedPrice: itemKES,
        });
      }
    }

    return [...bestByKey.values(), ...passthrough];
  }

  // FIX 7 helper: synchronous rough KES conversion for deduplication only
  // Use the async toKES util for display/totals — this is for ordering only
  _toKESSync(price, currency) {
    if (!price || !isFinite(price)) return price;
    const rates = { USD: 130, EUR: 142, GBP: 166, ZAR: 7, TZS: 0.05, UGX: 0.035 };
    if (!currency || currency === 'KES') return price;
    return price * (rates[currency.toUpperCase()] || 1);
  }

  _flightDedupeKey(flight) {
    if (!flight.departureTime) return null;
    const airline = String(flight.airlineCode || flight.airline || '').toLowerCase().trim();
    if (!airline) return null;
    const flightNumber = String(flight.flightNumber || '').trim();
    if (flightNumber) return `${airline}|${flightNumber}|${flight.departureTime}`;
    const origin = String(flight.originIata || flight.origin || '').toLowerCase().trim();
    const dest   = String(flight.destIata   || flight.destination || '').toLowerCase().trim();
    if (!origin || !dest) return null;
    return `${airline}|${origin}-${dest}|${flight.departureTime}`;
  }

  async _suggestAvailableDestinations(agencyId, exclude = null) {
    try {
      const { data, error } = await supabase
        .from('hotels')
        .select('location, city, destination, name')
        .eq('agency_id', agencyId)
        .limit(200);

      if (error || !Array.isArray(data)) return [];

      const ex   = exclude ? this._normalize(exclude) : null;
      const seen  = new Set();
      const places = [];

      for (const row of data) {
        const place = row.location || row.city || row.destination;
        if (!place) continue;
        const norm = this._normalize(place);
        if (!norm || norm === ex || seen.has(norm)) continue;
        seen.add(norm);
        places.push(this._titleCase(place));
        if (places.length >= 4) break;
      }
      return places;
    } catch (err) {
      logger.error('suggestAvailableDestinations failed', { error: err.message });
      return [];
    }
  }

  _filterByProvider(transportList, preferredProvider) {
    const target       = this._normalize(preferredProvider);
    if (!target) return transportList;
    const targetTokens = target.split(' ').filter(Boolean);
    const aliasTargets = this._expandProviderAliases(target);

    return transportList.filter(t => {
      const providerName = this._normalize(t.airline || t.provider || '');
      const providerCode = this._normalize(t.airlineCode || '');
      if (providerName && ((target.length >= 3 && providerName.includes(target)) || (providerName.length >= 3 && target.includes(providerName)))) return true;   // PROVIDER PATCH: 2-letter queries match codes, not names
      // PROVIDER PATCH: "jambo jet" should match "Jambojet" (spacing differs between users and suppliers)
      { const _c = (s) => String(s).replace(/ /g, '');
        if (providerName && _c(target).length >= 4 && _c(providerName).length >= 4 && (_c(providerName).includes(_c(target)) || _c(target).includes(_c(providerName)))) return true; }
      if (providerCode && (providerCode === target || targetTokens.includes(providerCode))) return true;   // PROVIDER PATCH
      const providerTokens = providerName.split(' ').filter(Boolean);
      if (targetTokens.length > 0 && providerTokens.length > 0) {
        const [shorter, longer] = targetTokens.length <= providerTokens.length
          ? [targetTokens, providerTokens]
          : [providerTokens, targetTokens];
        if (shorter.every(tok => longer.includes(tok))) return true;
      }
      if (aliasTargets.some(alias => providerName.includes(alias) || providerCode === alias)) return true;
      return false;
    });
  }

  static PROVIDER_ALIASES = {
    'kq': 'kenya airways', 'ek': 'emirates', 'qr': 'qatar airways',
    'et': 'ethiopian airlines', 'ww': 'wow air', 'sa': 'south african airways',
    'rw': 'rwandair', 'pw': 'precision air', 'kl': 'klm',
    'jw': 'jw marriott', 'sw': 'swiss',
    'jm': 'jambojet', 'p2': 'air kenya', 'f2': 'safarilink aviation', '5h': 'fly540', 'tc': 'air tanzania',   // PROVIDER PATCH
  };

  _expandProviderAliases(normalizedTarget) {
    const aliases  = OrchestrationEngine.PROVIDER_ALIASES;
    const expanded = [];
    if (aliases[normalizedTarget]) expanded.push(this._normalize(aliases[normalizedTarget]));
    for (const [code, fullName] of Object.entries(aliases)) {
      if (this._normalize(fullName) === normalizedTarget) expanded.push(code);
    }
    return expanded;
  }

  _filterHotelsByName(hotelList, preferredHotel) {
    const target       = this._normalize(preferredHotel);
    if (!target) return hotelList;
    const targetTokens = target.split(' ').filter(Boolean);
    const aliasTargets = this._expandProviderAliases(target);

    return hotelList.filter(h => {
      const hotelName = this._normalize(h.name || '');
      if (hotelName && (hotelName.includes(target) || target.includes(hotelName))) return true;
      const hotelTokens = hotelName.split(' ').filter(Boolean);
      if (targetTokens.length > 0 && hotelTokens.length > 0) {
        const [shorter, longer] = targetTokens.length <= hotelTokens.length
          ? [targetTokens, hotelTokens]
          : [hotelTokens, targetTokens];
        if (shorter.every(tok => longer.includes(tok))) return true;
      }
      if (aliasTargets.some(alias => hotelName.includes(alias))) return true;
      return false;
    });
  }

  _classifyTripLegs(trips) {
    if (!trips || trips.length === 0) return [];

    const homeOrigin    = this._normalizeCity(trips[0].origin);
    const visitedCities = new Map();

    const classified = trips.map((leg, index) => {
      const dest        = this._normalizeCity(leg.destination);
      const isLastLeg   = index === trips.length - 1;
      const isOrigin    = dest === homeOrigin;
      const hasNights   = (leg.nights ?? 0) > 0;
      const alreadySeen = visitedCities.has(dest);

      let role;
      if (isLastLeg && (isOrigin || leg._returnLeg)) {
        role = 'departure';
      } else if (index === 0) {
        role = 'arrival';
        visitedCities.set(dest, index);
      } else if (!hasNights && !isOrigin) {
        role = 'stopover';
      } else if (alreadySeen) {
        role = 'return_stay';
      } else {
        role = 'internal';
        visitedCities.set(dest, index);
      }

      return {
        ...leg,
        _role:            role,
        _firstVisitIndex: alreadySeen ? visitedCities.get(dest) : index,
        _isRevisit:       alreadySeen,
      };
    });

    const lastClassified = classified[classified.length - 1];
    const lastDest       = this._normalizeCity(lastClassified.destination);

    if (lastClassified._role !== 'departure' && lastDest !== homeOrigin) {
      const lastNights  = lastClassified.nights || 0;
      const lastDepDate = lastClassified.departureDate;

      let syntheticDate = null;
      if (lastDepDate) {
        const d = new Date(lastDepDate);
        d.setDate(d.getDate() + lastNights);
        syntheticDate = d.toISOString().split('T')[0];
      }

      const fallbackDate = trips[0]?.returnDate || null;

      classified.push({
        origin:           lastClassified.destination,
        destination:      trips[0].origin,
        departureDate:    syntheticDate || fallbackDate,
        returnDate:       null,
        nights:           0,
        _role:            'departure',
        _synthetic:       true,
        _firstVisitIndex: classified.length,
        _isRevisit:       false,
      });

      logger.info('OrchestrationEngine: auto-injected synthetic departure leg', {
        from: lastClassified.destination,
        to:   trips[0].origin,
        date: syntheticDate || fallbackDate,
      });
    }

    return classified;
  }

  _normalizeCity(name) {
    return (name || '').toLowerCase().trim().replace(/[^a-z\s]/g, '').trim();
  }

  _resolveInternalTransportModes(origin, destination) {
    const o = this._normalizeCity(origin);
    const d = this._normalizeCity(destination);

    // Safari / bush destinations — road transfer only, no flight search needed
    const SAFARI_GROUND = [
      'masai mara', 'maasai mara', 'amboseli', 'tsavo', 'samburu',
      'ngorongoro', 'serengeti', 'tarangire', 'lake nakuru', 'ol pejeta',
      'laikipia', 'meru', 'selous', 'ruaha', 'bwindi', 'queen elizabeth',
      'mikumi', 'nyerere', 'murchison',
    ];
    if (SAFARI_GROUND.some(s => d.includes(s) || o.includes(s))) return ['ground'];

    const KNOWN_RAIL = [
      ['nairobi', 'mombasa'],
      ['barcelona', 'madrid'],   ['madrid', 'barcelona'],
      ['london', 'paris'],       ['paris', 'london'],
      ['tokyo', 'osaka'],        ['osaka', 'tokyo'],
      ['amsterdam', 'brussels'], ['brussels', 'amsterdam'],
      ['new york', 'washington'],['washington', 'new york'],
      ['berlin', 'frankfurt'],   ['frankfurt', 'berlin'],
      ['rome', 'florence'],      ['florence', 'rome'],
    ];

    const KNOWN_BUS = [
      ['nairobi', 'mombasa'],   ['nairobi', 'kampala'],
      ['nairobi', 'arusha'],    ['nairobi', 'dar es salaam'],
      ['mombasa', 'dar es salaam'],
      ['barcelona', 'madrid'],  ['madrid', 'barcelona'],
      ['london', 'edinburgh'],  ['edinburgh', 'london'],
    ];

    const hasRail = KNOWN_RAIL.some(([a, b]) => (o.includes(a) && d.includes(b)) || (o.includes(b) && d.includes(a)));
    const hasBus  = KNOWN_BUS.some(([a, b])  => (o.includes(a) && d.includes(b)) || (o.includes(b) && d.includes(a)));

    const modes = ['flight'];
    if (hasRail) modes.push('train');
    if (hasBus)  modes.push('bus');
    return modes;
  }

  async _orchestrateClassifiedTrip(tripParams, agencyId, prompt, conversationHistory, sessionId, intent, channel, phone) {
    const resolvedTrips = (tripParams.trips || []).map((t, i) => {
      const inferredOrigin = t.origin
        ? t.origin
        : (i === 0
            ? tripParams.origin
            : (tripParams.trips[i - 1]?.destination || tripParams.origin));
      return { ...t, origin: inferredOrigin || t.origin };
    });
    const classifiedLegs = this._classifyTripLegs(resolvedTrips);

    console.log('CLASSIFIED LEGS:', classifiedLegs.map(l => ({
      origin: l.origin, destination: l.destination,
      role: l._role, nights: l.nights, date: l.departureDate,
      synthetic: l._synthetic || false,
    })));

    const cityHotelMemory = new Map();
    const legResults = [];

    for (const leg of classifiedLegs) {
      if (leg._role === 'stopover') {
        console.log(`SKIP stopover: ${leg.origin} → ${leg.destination}`);
        continue;
      }

      const role             = leg._role;
      const needsFlight      = ['arrival', 'internal', 'return_stay', 'departure'].includes(role) && !!leg.destination;
      const needsHotel       = ['arrival', 'internal', 'return_stay'].includes(role);
      const needsArrTransfer = ['arrival', 'internal'].includes(role);
      const needsDepTransfer = ['arrival', 'internal', 'return_stay', 'departure'].includes(role);

      const destNorm  = this._normalizeCity(leg.destination);
      const isRevisit = leg._isRevisit;

      const legParams = {
        ...tripParams,
        trips:              undefined,
        isMultiDestination: false,
        legs:               undefined,
        origin:             leg.origin      || tripParams.origin,
        destination:        leg.destination,
        departureDate:      leg.departureDate,
        returnDate:         leg.returnDate,
        hotelCheckIn:       leg.checkIn || null,
        nights:             leg.nights,
      };

      let outboundFlights = [];
      let outboundBuses   = [];
      let outboundTrains  = [];

      if (needsFlight) {
        const transportModes = this._resolveInternalTransportModes(leg.origin, leg.destination);
        const destAccess     = await this._resolveDestinationAccess(leg.destination);

        const isGroundOnly = transportModes.includes('ground');

        const [flightResult, buses, trains] = await Promise.all([
          isGroundOnly
            ? Promise.resolve({ results: [], connectsVia: null, connectingLegBookable: true })
            : this._searchFlightsWithHubFallback(legParams, 'outbound', destAccess),
          transportModes.includes('bus')   ? this._searchBusesWithStaticFallback(legParams, 'outbound', destAccess) : Promise.resolve([]),
          transportModes.includes('train') ? this._searchTrain(legParams, 'outbound', destAccess)                   : Promise.resolve([]),
        ]);

        outboundFlights = this._dedupeEquivalentFlights(flightResult.results);
        outboundBuses   = isGroundOnly
          ? [{
              transportType: 'bus',
              provider:      'Safari Vehicle',
              description:   `Land Cruiser / Safari Van — ${leg.origin} to ${leg.destination}`,
              origin:        leg.origin,
              destination:   leg.destination,
              departureTime: null,
              arrivalTime:   null,
              price:         18000,
              currency:      'KES',
              priceKES:      18000,
              _groundTransfer: true,
              _safariVehicle:  true,
            }]
          : buses;
        outboundTrains  = trains;

        if (routeLearning) {
          routeLearning.logOutcome({
            origin:       leg.origin,
            destination:  leg.destination,
            mode:         'flight',
            supplier:     'duffel',
            resultsCount: outboundFlights.length,
            agencyId:     tripParams.agencyId,
          }).catch(() => {});
        }
      }

      let returnFlights = [];
      if (role === 'arrival') {
        const departureLeg = null; // return flight is sold in the departure leg only (no double charge)

        if (departureLeg) {
          const returnOrigin      = departureLeg.origin;
          const returnDestination = departureLeg.destination;
          const returnDate        = departureLeg.departureDate || tripParams.returnDate;

          const returnParams = {
            ...legParams,
            origin:        returnOrigin,
            destination:   returnDestination,
            departureDate: returnDate,
            returnDate:    null,
          };

          console.log(`RETURN FLIGHT SEARCH: ${returnOrigin} → ${returnDestination} on ${returnDate}`);

          const returnAccess = await this._resolveDestinationAccess(returnDestination);
          const retResult    = await this._searchFlightsWithHubFallback(returnParams, 'outbound', returnAccess);
          returnFlights      = this._dedupeEquivalentFlights(retResult.results);

          console.log(`RETURN FLIGHTS FOUND: ${returnFlights.length}`);

          if (routeLearning) {
            routeLearning.logOutcome({
              origin:       returnOrigin,
              destination:  returnDestination,
              mode:         'flight',
              supplier:     'duffel',
              resultsCount: returnFlights.length,
              agencyId:     tripParams.agencyId,
            }).catch(() => {});
          }
        } else {
          console.log('RETURN FLIGHT: no departure leg found — skipping');
        }
      }

      let hotels = [];

      if (needsHotel) {
        if (isRevisit && cityHotelMemory.has(destNorm)) {
          const remembered = cityHotelMemory.get(destNorm);
          hotels = remembered ? [remembered] : [];
          console.log(`HOTEL MEMORY: reusing "${remembered?.name}" for return stay in ${leg.destination}`);
        } else {
          hotels = await this._searchHotels(legParams);
          if (hotels.length > 0) cityHotelMemory.set(destNorm, hotels[0]);

          if (routeLearning) {
            routeLearning.logOutcome({
              origin:       leg.origin,
              destination:  leg.destination,
              mode:         'hotel',
              supplier:     'hotelbeds',
              resultsCount: hotels.length,
              radiusUsed:   legParams._optimalHotelRadius || 30,
              agencyId:     tripParams.agencyId,
            }).catch(() => {});
          }
        }
      }

      const primaryTransport = [...outboundFlights, ...outboundTrains, ...outboundBuses][0] || null;
      const selectedHotel    = hotels[0] || null;
      let transfers          = [];

      if (needsArrTransfer && primaryTransport && selectedHotel) {
        transfers = await this._buildTransferLegs(legParams, primaryTransport, selectedHotel);
      } else if (needsDepTransfer && primaryTransport) {
        const rate      = await this._getTransferRate(legParams);
        const originHub = primaryTransport.originAirport || `${this._titleCase(leg.origin)} Airport`;
        transfers = [{
          legType:     'departure',
          provider:    rate?.provider || 'Bodrless Standard Transfer',
          description: `Hotel → ${originHub}`,
          pickup:      'Hotel',
          dropoff:     originHub,
          price:       rate?.price ?? 1500,
          currency:    rate?.currency || 'KES',
        }];
      }

      const allOutbound = [...outboundFlights, ...outboundTrains, ...outboundBuses];
      const packages    = await this._buildLegPackages({
        role,
        outboundTransport: allOutbound,
        returnTransport:   returnFlights,
        hotels,
        transfers,
        tripParams:        legParams,
        isRevisit,
      });

      legResults.push({
        role,
        /* [carryover-sig] */ origin: leg.origin || null, destination: leg.destination || null, departureDate: leg.departureDate || null, nights: leg.nights == null ? 0 : leg.nights,
        label:     `${leg.origin} → ${leg.destination}`,
        roleLabel: { arrival: '✈️ Outbound + Hotel + Transfers', internal: '🔀 Next Leg', return_stay: '🏨 Return Stay', departure: '✈️ Return Flight' }[role] || role,
        isRevisit,
        packages,
        text: this._buildLegResponseText(role, leg, packages, isRevisit) + this._legAdvisory(role, leg, primaryTransport),
      });
    }

    const allPackages = legResults.flatMap(r => r.packages);
    const totalCount  = allPackages.length;

    const updatedHistory = [
      ...conversationHistory,
      { role: 'user', content: prompt },
      {
        role:         'assistant',
        content:      `Built ${legResults.length} classified legs — ${totalCount} packages total`,
        params:       tripParams,
        packageCount: totalCount,
      },
    ].slice(-10);

    this._logSearch({
      sessionId, agencyId, prompt,
      tripParams:       { ...tripParams, destination: legResults.map(r => r.label).join(' → ') },
      packagesReturned: totalCount,
      packages:         allPackages,
      channel:          channel || 'widget',
    }).catch(err => logger.error('Failed to log classified trip search', { error: err.message }));

    tracking.logTurn({
      sessionId, agencyId,
      channel:            channel || 'widget',
      phone:              phone   || null,
      userMessage:        prompt,
      engineResponse:     `Classified trip — ${legResults.length} legs`,
      packagesCount:      totalCount,
      needsClarification: false,
      tripParams,
      packages:           allPackages,
    });

    const excursionNote   = this._buildExcursionNote(tripParams.activityRequests);
    const safariLodgeNote = tripParams._safariLodgeNeeded
      ? `_🏕️ I've added **${tripParams._safariDestination}** as a 2-night safari leg with a lodge — reply "show me lodge options" if you'd like to see alternatives or adjust the nights._`
      : null;

    const noteParts    = [excursionNote, safariLodgeNote].filter(Boolean);
    const responseText = [this._warmTripIntro(), ...noteParts].join('\n\n');

    return {
      sessionId,
      text:                responseText,
      packages:            allPackages,
      tripResults:         legResults,
      tripParams,
      intent,
      conversationHistory: updatedHistory,
      generatedAt:         new Date().toISOString(),
      isClassifiedTrip:    true,
    };
  }

  // [breakdown-kes] adds a KES breakdown (flights / hotel / transfers) to every leg package
  async _buildLegPackages(args) {
    const pkgs = await this._buildLegPackagesRaw(args);
    for (const p of (pkgs || [])) {
      try {
        if (!p || !p.summary) continue;
        const nights = Number(p.summary.nights) || 0;
        const money = async (amt, cur) => (Number(amt) > 0 ? Number(await toKES(Number(amt), cur || 'KES')) || 0 : 0);
        const flightsKES = (p.transport && !p.transport.priceOnRequest ? await money(p.transport.price, p.transport.currency) : 0)
                         + (p.returnTransport && !p.returnTransport.priceOnRequest ? await money(p.returnTransport.price, p.returnTransport.currency) : 0);
        const hotelKES = p.hotel ? await money((Number(p.hotel.pricePerNight) || 0) * (nights || 1), p.hotel.currency) : 0;
        let transfersKES = 0;
        for (const x of (p.transfers || [])) transfersKES += await money(x.price, x.currency);
        p.summary.breakdown = { flightsKES: Math.round(flightsKES), hotelKES: Math.round(hotelKES), transfersKES: Math.round(transfersKES) };
      } catch (e) { console.error('[breakdown] failed', e && e.message); }
    }
    return pkgs;
  }

  async _buildLegPackagesRaw({ role, outboundTransport, returnTransport, hotels, transfers, tripParams, isRevisit }) {
    const hasOutbound = outboundTransport.length > 0;
    const hasReturn   = returnTransport.length   > 0;
    const hasHotels   = hotels.length            > 0;

    if (!hasOutbound && !hasHotels) return [];

    if (role === 'departure') {
      return Promise.all(outboundTransport.slice(0, 4).map(async (t) => {
        const priceKES   = await toKES(t.price, t.currency || 'KES');
        const transKES   = transfers.reduce((s, x) => s + (x.price || 0), 0);
        const totalPrice = priceKES + transKES;
        return {
          packageId: uuidv4(),
          _legRole:  'departure',
          summary: {
            route:          `${tripParams.origin} → ${tripParams.destination}`,
            passengers:     tripParams.passengers || 1,
            nights:         0,
            totalPrice,
            pricePerPerson: Math.round(totalPrice / (tripParams.passengers || 1)),
            currency:       CANONICAL_CURRENCY,
            transportType:  t.transportType || 'flight',
          },
          transport:       this._formatTransportDisplay(t, tripParams.origin, tripParams.destination),
          returnTransport: null,
          hotel:           null,
          transfers,
          status:          'available',
        };
      }));
    }

    if (role === 'arrival') {
      const maxOpts = Math.max(hasOutbound ? outboundTransport.length : 0, hasHotels ? hotels.length : 0, 1);
      const built   = await Promise.all(
        Array.from({ length: Math.min(maxOpts, 4) }, (_, i) => i).map(async (i) => {
          const ob    = hasOutbound ? outboundTransport[i % outboundTransport.length] : null;
          const ret   = hasReturn   ? returnTransport[i % returnTransport.length]     : null;
          const hotel = hasHotels   ? hotels[i % hotels.length]                       : null;
          if (!ob && !hotel) return null;

          const nights = tripParams.nights || 1;
          const obKES  = ob?.priceOnRequest  ? 0 : await toKES(ob?.price  || 0, ob?.currency  || 'KES');
          const retKES = ret?.priceOnRequest ? 0 : await toKES(ret?.price || 0, ret?.currency || 'KES');
          const htlKES = await toKES((hotel?.pricePerNight || 0) * nights, hotel?.currency || 'KES');
          const trnKES = transfers.reduce((s, x) => s + (x.price || 0), 0);
          const totalPrice = obKES + retKES + htlKES + trnKES;

          return {
            packageId: uuidv4(),
            _legRole:  'arrival',
            summary: {
              route:          `${tripParams.origin} → ${tripParams.destination}`,
              passengers:     tripParams.passengers || 1,
              nights,
              totalPrice,
              pricePerPerson: Math.round(totalPrice / (tripParams.passengers || 1)),
              currency:       CANONICAL_CURRENCY,
              transportType:  ob?.transportType || 'flight',
              priceCaveat:    ob?.priceOnRequest || ret?.priceOnRequest
                ? 'Total excludes bus/operator fare — contact them directly for pricing.'
                : null,
            },
            transport:       ob  ? this._formatTransportDisplay(ob,  tripParams.origin,      tripParams.destination) : null,
            returnTransport: ret ? this._formatTransportDisplay(ret, tripParams.destination, tripParams.origin)      : null,
            hotel,
            transfers,
            status: 'available',
          };
        })
      );
      return built.filter(Boolean);
    }

    const maxOpts = Math.max(hasOutbound ? outboundTransport.length : 0, hasHotels ? hotels.length : 0, 1);
    const built   = await Promise.all(
      Array.from({ length: Math.min(maxOpts, 4) }, (_, i) => i).map(async (i) => {
        const ob    = hasOutbound ? outboundTransport[i % outboundTransport.length] : null;
        const hotel = hasHotels   ? hotels[i % hotels.length]                       : null;
        if (!ob && !hotel) return null;

        const nights = tripParams.nights || 1;
        const obKES  = ob?.priceOnRequest ? 0 : await toKES(ob?.price || 0, ob?.currency || 'KES');
        const htlKES = await toKES((hotel?.pricePerNight || 0) * nights, hotel?.currency || 'KES');
        const trnKES = transfers.reduce((s, x) => s + (x.price || 0), 0);
        const totalPrice = obKES + htlKES + trnKES;

        return {
          packageId:  uuidv4(),
          _legRole:   role,
          _isRevisit: isRevisit,
          summary: {
            route:          `${tripParams.origin} → ${tripParams.destination}`,
            passengers:     tripParams.passengers || 1,
            nights,
            totalPrice,
            pricePerPerson: Math.round(totalPrice / (tripParams.passengers || 1)),
            currency:       CANONICAL_CURRENCY,
            transportType:  ob?.transportType || 'flight',
            hotelNote:      isRevisit
              ? `Same hotel as your first stay in ${this._titleCase(tripParams.destination)} — reply "different hotel" if you'd like other options.`
              : null,
          },
          transport:       ob    ? this._formatTransportDisplay(ob, tripParams.origin, tripParams.destination) : null,
          returnTransport: null,
          hotel,
          transfers,
          status: 'available',
        };
      })
    );
    return built.filter(Boolean);
  }

  // [itinerary-builder] timing advice per leg (early arrival, late departure)
  _legAdvisory(role, leg, transport) {
    try {
      if (!transport || (transport.transportType || 'flight') !== 'flight') return '';
      const ab = require('./arrivalBuffer');
      const ea = OrchestrationEngine.EA_BUS_CITIES;
      const intl = !(ea.has(this._normalizeCity(leg.origin)) && ea.has(this._normalizeCity(leg.destination)));
      const adv = role === 'arrival' ? ab.hotelCheckInAdvisory({ arrivalISO: transport.arrivalTime, international: intl })
        : role === 'departure' ? ab.departureAdvisory({ departureISO: transport.departureTime, international: intl }) : null;
      return adv && adv.message ? '\n\n_⏰ ' + adv.message + '_' : '';
    } catch (e) { return ''; }
  }

  _buildLegResponseText(role, leg, packages, isRevisit) {
    const origin = this._titleCase(leg.origin || '');
    const dest   = this._titleCase(leg.destination);
    const count  = packages.length;
    const depFmt = this._formatDateHuman(leg.departureDate);

    switch (role) {
      case 'arrival':
        return `**Leg 1 — ${origin} → ${dest}** (${depFmt})\n` +
               `Here are ${count} package${count !== 1 ? 's' : ''} including your outbound flight, hotel in ${dest}, and transfers. ` +
               `Your flight home is shown as the final leg.`;
      case 'internal': {
        const _safariDests = ['masai mara','maasai mara','amboseli','tsavo','samburu','serengeti','ngorongoro','tarangire','ol pejeta','laikipia'];
        const _isSafari = _safariDests.some(s => (leg.destination||'').toLowerCase().includes(s));
        const _transportNote = _isSafari ? 'safari vehicle (land cruiser / van)' : 'transport';
        return `**${origin} → ${dest}** (${depFmt})\n` +
               `${count} option${count !== 1 ? 's' : ''} for getting to ${dest} — includes ${_transportNote}, lodge, and transfers.`;
      }
      case 'return_stay':
        return isRevisit
          ? `**Back to ${dest}** (${depFmt})\n` +
            `${count} transport option${count !== 1 ? 's' : ''} back to ${dest}. ` +
            `I've kept the same hotel from your first stay — reply "different hotel" if you'd prefer other options.`
          : `**${origin} → ${dest}** (${depFmt})\n` +
            `${count} option${count !== 1 ? 's' : ''} including transport and hotel for your stay in ${dest}.`;
      case 'departure': {
        const _remoteOrigins = ['nairobi','mombasa','kampala','dar es salaam','kigali','addis ababa','london','dubai','new york','washington','houston'];
        const _isRemote = !_remoteOrigins.includes((leg.origin || '').toLowerCase());
        const _connNote = _isRemote ? ` These connect through Nairobi — your transfer to Wilson or JKIA is included.` : '';
        return `**Return flight — ${origin} → ${dest}** (${depFmt})\n` +
               `${count} flight option${count !== 1 ? 's' : ''} back home.${_connNote} Transfer from your hotel to the airport is included.`;
      }
      default:
        return `${origin} → ${dest}: ${count} option${count !== 1 ? 's' : ''}.`;
    }
  }

  _splitIntoIndependentTrips(trips) {
    if (!trips || trips.length <= 1) return [trips];

    const groups = [];
    let currentGroup = [trips[0]];

    for (let i = 1; i < trips.length; i++) {
      const prev = trips[i - 1];
      const curr = trips[i];

      const prevEnd   = this._normalizeCity(prev.destination);
      const currStart = this._normalizeCity(curr.origin);

      const prevReturnDate = prev.returnDate || prev.departureDate;
      const currDepartDate = curr.departureDate;
      const dayGap = prevReturnDate && currDepartDate
        ? Math.round((new Date(currDepartDate) - new Date(prevReturnDate)) / 86400000)
        : 0;

      const originBreaks = prevEnd && currStart && prevEnd !== currStart;
      const hasLargeGap  = dayGap > 3;

      if (originBreaks || hasLargeGap) {
        groups.push(currentGroup);
        currentGroup = [curr];
      } else {
        currentGroup.push(curr);
      }
    }

    if (currentGroup.length > 0) groups.push(currentGroup);
    return groups;
  }

  _classifyMultiDestinationLegs(tripParams) {
    const legs   = tripParams.legs || [];
    const groups = [];
    let currentContinuousRun = [];
    let previousDestination  = tripParams.origin || null;

    for (let i = 0; i < legs.length; i++) {
      const leg        = legs[i];
      const isFirstLeg = i === 0;

      if (isFirstLeg) {
        currentContinuousRun.push(leg);
        previousDestination = leg.destination;
        continue;
      }

      const statedOrigin = leg.origin ? this._normalize(leg.origin) : null;
      const prevDest     = previousDestination ? this._normalize(previousDestination) : null;

      if (!statedOrigin) return { needsClarification: { destination: leg.destination } };

      if (statedOrigin === prevDest) {
        currentContinuousRun.push(leg);
        previousDestination = leg.destination;
        continue;
      }

      if (currentContinuousRun.length > 0) {
        groups.push(
          currentContinuousRun.length === 1
            ? { type: 'independent', leg: currentContinuousRun[0] }
            : { type: 'continuous', legs: currentContinuousRun }
        );
      }
      currentContinuousRun = [{ ...leg, origin: leg.origin }];
      previousDestination  = leg.destination;
    }

    if (currentContinuousRun.length > 0) {
      groups.push(
        currentContinuousRun.length === 1
          ? { type: 'independent', leg: currentContinuousRun[0] }
          : { type: 'continuous', legs: currentContinuousRun }
      );
    }

    for (const group of groups) {
      if (group.type === 'independent' && !group.leg.origin) {
        group.leg = { ...group.leg, origin: tripParams.origin };
      }
    }

    return { groups };
  }

  async _orchestrateMultiDestination(tripParams, sessionId) {
    const origin = tripParams.origin || 'nairobi';

    const resolvedLegs = await Promise.all(
      tripParams.legs.map(async (leg) => {
        const intel = await destinationIntel.resolve(leg.destination);
        return { ...leg, intel, isAirstripDestination: intel?.isAirstripDestination || false };
      })
    );

    const stops    = this._buildStopSequence(origin, resolvedLegs, tripParams.departureDate);
    const lastStop = stops[stops.length - 1];
    const _tTransitions = Date.now();

    const transitionPairs = stops.map((toStop, i) => {
      const fromStop = i === 0
        ? { destination: origin, checkOut: stops[0]?.checkIn || tripParams.departureDate, isAirstripDestination: false }
        : stops[i - 1];
      return { fromStop, toStop };
    });

    const [transitions, returnTransition] = await Promise.all([
      Promise.all(transitionPairs.map(({ fromStop, toStop }) =>
        this._resolveTransition(fromStop, toStop, tripParams)
      )),
      this._resolveTransition(
        lastStop,
        { destination: origin, checkIn: lastStop.checkOut, isAirstripDestination: false },
        tripParams
      ),
    ]);

    console.log(`[TIMING] multi-dest transitions (${stops.length} stops + return): ${Date.now() - _tTransitions}ms`);

    const legResults = await Promise.all(
      stops.map(async (stop, i) => {
        const legTripParams = {
          ...tripParams,
          origin:        transitions[i]?.from || origin,
          destination:   stop.destination,
          departureDate: stop.checkIn,
          returnDate:    stop.checkOut,
          nights:        stop.nights,
        };

        const hotels        = await this._searchHotels(legTripParams);
        const cheapestHotel = this._pickCheapest(hotels, h => h.pricePerNight);

        return {
          destination:           stop.destination,
          nights:                stop.nights,
          checkIn:               stop.checkIn,
          checkOut:              stop.checkOut,
          isBufferLeg:           stop.isBufferLeg || false,
          isAirstripDestination: stop.isAirstripDestination || false,
          hotel:                 cheapestHotel || null,
          allHotels:             hotels,
          legTripParams,
          transfers:             null,
        };
      })
    );

    for (let i = 0; i < legResults.length; i++) {
      const leg    = legResults[i];
      leg.transportIn = this._formatTransportDisplay(transitions[i]?.transport, transitions[i]?.from, transitions[i]?.to);
      leg.connectsVia  = transitions[i]?.connectsVia  || null;
      leg.bufferNight  = transitions[i]?.bufferNight  || false;
    }

    await Promise.all(
      legResults.map(async (leg, i) => {
        if (leg.isBufferLeg) return;
        leg.transfers = await this._buildTransferLegs(leg.legTripParams, transitions[i]?.transport, leg.hotel);
      })
    );

    const finalReturnTransport = this._formatTransportDisplay(returnTransition?.transport, returnTransition?.from, returnTransition?.to);

    const returnTransfers = lastStop && returnTransition?.transport
      ? await this._buildTransferLegs(
          { ...tripParams, origin: lastStop.destination, destination: origin, agencyId: tripParams.agencyId },
          returnTransition.transport,
          legResults[legResults.length - 1]?.hotel
        )
      : [];

    const transportCosts = [...transitions, returnTransition].map(t => ({ amount: t?.transport?.price, currency: t?.transport?.currency || 'KES' }));
    const hotelCosts     = legResults.map(leg => ({ amount: (leg.hotel?.pricePerNight || 0) * leg.nights, currency: leg.hotel?.currency || 'KES' }));
    const transferCosts  = [
      ...legResults.flatMap(leg => (leg.transfers || []).map(t => ({ amount: t.price, currency: t.currency || 'KES' }))),
      ...returnTransfers.map(t => ({ amount: t.price, currency: t.currency || 'KES' })),
    ];

    const totalPrice  = await sumToKES([...transportCosts, ...hotelCosts, ...transferCosts]);
    const totalNights = legResults.reduce((sum, leg) => sum + (leg.nights || 0), 0);
    const routeLabel  = [origin, ...stops.map(s => s.destination)].join(' → ');
    const cleanLegs   = legResults.map(({ legTripParams: _drop, allHotels: _drop2, ...rest }) => rest);

    return {
      packageId:          uuidv4(),
      isMultiDestination: true,
      summary: {
        route:          routeLabel,
        totalNights,
        totalPrice,
        pricePerPerson: Math.round(totalPrice / (tripParams.passengers || 1)),
        currency:       CANONICAL_CURRENCY,
        passengers:     tripParams.passengers || 1,
      },
      legs:            cleanLegs,
      returnTransport: finalReturnTransport,
      returnTransfers,
      status:          'available',
    };
  }

  _buildStopSequence(origin, resolvedLegs, departureDate) {
    const stops = [];
    let cursorDate = departureDate || this._defaultStartDate();

    for (let i = 0; i < resolvedLegs.length; i++) {
      const current  = resolvedLegs[i];
      const previous = i === 0 ? null : resolvedLegs[i - 1];
      const needsBuffer = previous && (previous.isAirstripDestination || current.isAirstripDestination);

      if (needsBuffer) {
        const bufferCheckOut = this._addDaysStr(cursorDate, 1);
        stops.push({ destination: origin, checkIn: cursorDate, checkOut: bufferCheckOut, nights: 1, isBufferLeg: true, isAirstripDestination: false });
        cursorDate = bufferCheckOut;
      }

      const checkOut = this._addDaysStr(cursorDate, (current.nights ?? current.stayNights ?? 1));
      stops.push({ destination: current.destination, checkIn: cursorDate, checkOut, nights: current.nights, isAirstripDestination: current.isAirstripDestination, intel: current.intel });
      cursorDate = checkOut;
    }

    return stops;
  }

  async _resolveTransition(fromStop, toStop, tripParams) {
    const fromIsAirstrip = fromStop.isAirstripDestination;
    const toIsAirstrip   = toStop.isAirstripDestination;
    const hubOrigin      = tripParams.origin || 'nairobi';

    if (fromIsAirstrip || toIsAirstrip) {
      const transport = await this._searchCheapestDirect(fromStop.destination, toStop.destination, fromStop.checkOut, tripParams);
      return { from: fromStop.destination, to: toStop.destination, transport, connectsVia: hubOrigin, bufferNight: true };
    }

    const direct = await this._searchCheapestDirect(fromStop.destination, toStop.destination, fromStop.checkOut, tripParams);
    if (direct) return { from: fromStop.destination, to: toStop.destination, transport: direct, connectsVia: null, bufferNight: false };

    logger.info('MultiDest: no direct route — trying via origin hub', { from: fromStop.destination, to: toStop.destination, hub: hubOrigin });

    const [_legToHub, legFromHub] = await Promise.all([
      this._searchCheapestDirect(fromStop.destination, hubOrigin, fromStop.checkOut, tripParams),
      this._searchCheapestDirect(hubOrigin, toStop.destination, fromStop.checkOut, tripParams),
    ]);

    return { from: fromStop.destination, to: toStop.destination, transport: legFromHub || null, connectsVia: hubOrigin, bufferNight: false, connectingLegBookable: !!_legToHub };
  }

  async _searchCheapestDirect(fromCity, toCity, date, tripParams) {
    if (!date) return null;
    if (!fromCity || !toCity) {
      logger.warn('_searchCheapestDirect: skipping — fromCity or toCity is null', { fromCity, toCity });
      return null;
    }
    try {
      const params = {
        origin:        fromCity,
        destination:   toCity,
        departureDate: date,
        passengers:    tripParams.passengers || 1,
        cabinClass:    tripParams.cabinClass || 'economy',
        tripType:      'one_way',
        channel:       'engine',
      };
      const result  = await cachedSearch.flights(params, null);
      const results = result.results || [];
      return this._pickCheapest(this._dedupeEquivalentFlights(results), r => r.price);
    } catch (err) {
      logger.error('MultiDest: transition search failed', { from: fromCity, to: toCity, error: err.message });
      return null;
    }
  }

  _pickCheapest(items, priceFn) {
    if (!items || items.length === 0) return null;
    return items.reduce((cheapest, item) => {
      if (!cheapest) return item;
      return (priceFn(item) || Infinity) < (priceFn(cheapest) || Infinity) ? item : cheapest;
    }, null);
  }

  _addDaysStr(dateStr, days) {
    const n = Number(days);
    const d = new Date(String(dateStr).slice(0, 10) + 'T00:00:00Z');
    if (!dateStr || Number.isNaN(d.getTime()) || !Number.isFinite(n)) throw new Error('_addDaysStr invalid input: date=' + dateStr + ' days=' + days);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  _defaultStartDate() {
    const date = new Date();
    date.setDate(date.getDate() + 14);
    return date.toISOString().split('T')[0];
  }

  _validateMultiDestinationParams(params) {
    params.legs = (params.legs || []).map(l => ({ ...l, nights: l.nights ?? l.stayNights }));
    if (!Array.isArray(params.legs) || params.legs.length < 2) throw new Error("Multi-destination trip requires at least 2 legs");
    for (const leg of params.legs) {
      if (!leg.destination) throw new Error("Each leg requires a destination");
    }
  }

  _buildClarificationResponse({ sessionId, prompt, question, tripParams, intent, conversationHistory, awaitingClarification }) {
    // VOICE PATCH: say it the way a person would, using what the user already told us
    try {
      question = require('./responseVoice').rephraseQuestion(question, {
        type: awaitingClarification && awaitingClarification.type,
        dest: tripParams && tripParams.destination, legDest: awaitingClarification && awaitingClarification.destination,
        prefs: tripParams && tripParams._prefs, prompt, history: conversationHistory, seed: sessionId,
      });
    } catch (_) { /* keep the original wording */ }
    // CLARIFY PATCH: keep what the user asked for ("evening", "cheapest", "direct"...) while we ask our question
    let _keptPrefs = tripParams && tripParams._prefs;
    try { const _adv = require('./packageAdvisor'); _keptPrefs = _adv.mergePrefs(_keptPrefs, _adv.parsePreferences(prompt)); } catch (_) {}
    const taggedParams = { ...tripParams, _awaitingClarification: awaitingClarification, _pendingProductScope: intent?.productScope || null, ...(_keptPrefs && Object.keys(_keptPrefs).length ? { _prefs: _keptPrefs } : {}) };
    return {
      sessionId, text: question, packages: [], needsClarification: true, tripParams: taggedParams, intent,
      conversationHistory: [...conversationHistory, { role: 'user', content: prompt }, { role: 'assistant', content: question, params: taggedParams, packageCount: 0 }].slice(-10),
      generatedAt: new Date().toISOString(),
    };
  }

  _needsChildAgeClarification(tripParams) {
    const children = tripParams.children || 0;
    if (children <= 0) return null;
    const ages = Array.isArray(tripParams.childAges) ? tripParams.childAges : [];
    if (ages.length >= children) return null;
    const missing  = children - ages.length;
    const question = children === 1
      ? `How old is the child travelling? I need their age to price the hotel correctly.`
      : ages.length === 0
        ? `How old are the ${children} children travelling? I need each child's age to price the hotel correctly (e.g. "5 and 8").`
        : `I still need ${missing === 1 ? "the remaining child's age" : `${missing} more children's ages`}. How old ${missing === 1 ? 'is' : 'are'} they?`;
    return { question, missing };
  }

  _detectFlexibleDateAnswer(text) {
    if (!text) return null;
    const t = text.toLowerCase().trim();

    // Generic "flexible / not sure" answers never become a date. The stage gate (tripStage) handles them first.

    const MONTHS = {
      jan:1, january:1, feb:2, february:2, mar:3, march:3,
      apr:4, april:4, may:5, jun:6, june:6, jul:7, july:7,
      aug:8, august:8, sep:9, sept:9, september:9,
      oct:10, october:10, nov:11, november:11, dec:12, december:12,
    };

    const monthRangeMatch = t.match(
      /(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s*(?:or|\/|and|to|-)\s*(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)/i
    );
    if (monthRangeMatch) {
      const monthStr = monthRangeMatch[1].toLowerCase().replace(/[^a-z]/g, '').slice(0, 3);
      const month    = MONTHS[monthStr];
      if (month) {
        const now = new Date();
        let year = now.getFullYear();
        if (new Date(year, month - 1, 1) < now) year++;
        return { earliestDate: `${year}-${String(month).padStart(2, '0')}-01` };
      }
    }

    const singleMonthMatch = t.match(
      /^(?:in|around|during|sometime\s+in|maybe|perhaps|probably|likely)?\s*(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s*$|\s+(?:or|maybe|ish|time)?$)/i
    );
    if (singleMonthMatch) {
      const monthStr = singleMonthMatch[1].toLowerCase().replace(/[^a-z]/g, '').slice(0, 3);
      const month    = MONTHS[monthStr];
      if (month) {
        const now = new Date();
        let year = now.getFullYear();
        if (new Date(year, month - 1, 1) < now) year++;
        return { earliestDate: `${year}-${String(month).padStart(2, '0')}-01` };
      }
    }

    return null;
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // RESUME CLARIFICATION
  // ─────────────────────────────────────────────────────────────────────────────
  async _resumeClarification(prompt, agencyId, previousParams, conversationHistory, sessionId, channel, phone = null) {
    const marker = previousParams._awaitingClarification;
    const answer = String(prompt || '').trim().toLowerCase();

    if (PASSENGER_DATA_PATTERN.test(prompt) && previousParams?.destination) {
      logger.info('_resumeClarification: passenger data detected — routing to booking handler', {
        preview: prompt.slice(0, 80),
      });
      return {
        sessionId,
        text: `Got your details! I have everything I need for the trip to ${this._titleCase(previousParams.destination)}. Would you like me to confirm the booking now?`,
        packages:           previousParams._lastFlightPackages || [],
        needsClarification: false,
        tripParams:         previousParams,
        isPassengerData:    true,
        intent:             null,
        conversationHistory,
        generatedAt:        new Date().toISOString(),
      };
    }

    // FIX 3: In the departure_date clarification handler, check for knowledge questions
    // before attempting to parse the answer as a date
    if (marker?.type === 'departure_date') {
      const looksLikeQuestion = /^(when|what|where|who|how|why|is|are|does|will|can)\b/i.test(answer);
      if (looksLikeQuestion) {
        logger.info('_resumeClarification: answer looks like a question — re-asking for date', {
          answer: answer.slice(0, 80),
        });
        return this._buildClarificationResponse({
          sessionId, prompt,
          question: `I didn't quite catch that — what date are you thinking? Something like "20 November" or just "November" works perfectly.`,
          tripParams: { ...previousParams },
          intent: {
            isFollowUp:   false,
            adjustments:  {},
            productScope: previousParams._pendingProductScope || { needsTransport: true, needsHotel: true, needsTransfers: true },
          },
          conversationHistory,
          awaitingClarification: { type: 'departure_date' },
        });
      }
    }

    const looksLikeFreshPrompt = isFreshTripPrompt(prompt);

    if (looksLikeFreshPrompt) {
      logger.info('Clarification answer looks like a fresh prompt — re-parsing', {
        preview:    prompt.slice(0, 120),
        freshScore: scoreFreshPrompt(prompt).toFixed(2),
      });
      const freshTripParams = await parsePrompt(prompt, previousParams);
      freshTripParams.agencyId = agencyId;
      if (previousParams._prefs && !freshTripParams._prefs) freshTripParams._prefs = previousParams._prefs;
      const freshIntent = this._detectIntent(prompt, null);
      if (previousParams._pendingProductScope && previousParams._pendingProductScope.needsHotel === false &&
          freshIntent.productScope && freshIntent.productScope.needsHotel &&
          !/\b(hotels?|stays?|accommodation|packages?|holidays?|trips?)\b/i.test(prompt)) {
        freshIntent.productScope = previousParams._pendingProductScope;   // SCOPE PATCH
      }
      return this._continueOrchestration(
        freshTripParams, agencyId, prompt, conversationHistory, sessionId, freshIntent, channel, phone
      );
    }

    const neutralIntent = {
      isFollowUp:   false,
      adjustments:  {},
      productScope: previousParams._pendingProductScope || { needsTransport: true, needsHotel: true, needsTransfers: true },
    };

    if (!answer) {
      const question = marker?.type === 'destination'
        ? `Sorry, I didn't catch that — where would you like to travel to?`
        : marker?.type === 'child_age'
          ? `Sorry, I didn't catch that — how old ${(previousParams.children || 0) === 1 ? 'is the child' : 'are the children'} travelling?`
          : `Sorry, I didn't catch that — where will you be departing from?`;
      return this._buildClarificationResponse({ sessionId, prompt, question, tripParams: previousParams, intent: neutralIntent, conversationHistory, awaitingClarification: marker });
    }

    if (marker?.type === 'destination') {
      // "nairobi to capetown" / "from nairobi to cape town": that's a route, not a place called "Nairobi To Capetown"
      const _route = /^(?:from\s+)?([a-z][a-z .'-]*?)\s+to\s+([a-z][a-z .'-]*)$/i.exec(answer);
      if (_route && !/^(go|travel|fly|visit|i'?d|i'?m|i want|i would|want|going|flying)\b/i.test(_route[1].trim())) {
        const _tp = { ...previousParams };
        delete _tp._awaitingClarification;
        _tp.origin = this._titleCase(_route[1].trim());
        _tp.destination = _route[2].trim();
        return this._continueOrchestration(_tp, agencyId, prompt, conversationHistory, sessionId, neutralIntent, channel, phone);
      }

      if (answer.split(/\s+/).length > 3) {
        const fresh = await parsePrompt(prompt, previousParams);
        fresh.agencyId = agencyId;
        if (previousParams._prefs && !fresh._prefs) fresh._prefs = previousParams._prefs;
        delete fresh._awaitingClarification;
        if (fresh.destination) {
          return this._continueOrchestration(fresh, agencyId, prompt, conversationHistory, sessionId, neutralIntent, channel, phone);
        }
        return this._buildClarificationResponse({
          sessionId, prompt,
          question: "Which city or country would you like to travel to?",
          tripParams: previousParams, intent: neutralIntent, conversationHistory,
          awaitingClarification: marker,
        });
      }

      const cleanedDest = answer.replace(/^(i'?d like to |i'?d love to |i'?m |i want to |i would like to )?(go to |travel to |visit |fly to |to )?/i, '').trim() || answer;
      const tripParams  = { ...previousParams };
      delete tripParams._awaitingClarification;
      tripParams.destination = cleanedDest;
      return this._continueOrchestration(tripParams, agencyId, prompt, conversationHistory, sessionId, neutralIntent, channel, phone);
    }

    if (marker?.type === 'departure_date') {
      const tripParams = { ...previousParams };
      delete tripParams._awaitingClarification;

            const dx = parseDateExpression(answer);
      if (dx) {
        tripParams.departureDate = dx.departureDate;
        if (dx.returnDate) {
          tripParams.returnDate = dx.returnDate;
          tripParams.nights = diffDays(dx.departureDate, dx.returnDate);
        } else if (tripParams.nights) {
          tripParams.returnDate = this._addDaysStr(dx.departureDate, tripParams.nights);
        } else {
          tripParams.returnDate = null;
        }
        if (!tripParams.origin && !tripParams.isHotelOnly) {
          const dest = tripParams.destination ? this._titleCase(tripParams.destination) : 'your destination';
          return this._buildClarificationResponse({
            sessionId, prompt,
            question: `Got it — and where will you be departing from for ${dest}?`,
            tripParams: { ...tripParams },
            intent: neutralIntent,
            conversationHistory,
            awaitingClarification: { type: 'single_origin' },
          });
        }
        return this._continueOrchestration(tripParams, agencyId, prompt, conversationHistory, sessionId, neutralIntent, channel, phone);
      }

      const flexibleAnswer = this._detectFlexibleDateAnswer(answer);
      if (flexibleAnswer) {
        logger.info('Flexible date answer detected — routing to suggest-dates flow', { answer, earliestDate: flexibleAnswer.earliestDate });
        const flexIntent     = { ...neutralIntent, wantsSuggestDates: true };
        tripParams.departureDate = flexibleAnswer.earliestDate;
        return this._continueOrchestration(tripParams, agencyId, prompt, conversationHistory, sessionId, flexIntent, channel, phone);
      }

      return this._buildClarificationResponse({
        sessionId, prompt,
        question: `I didn't quite catch that — what date are you thinking? Something like "20 July", "early August", or even just "July" works perfectly.`,
        tripParams: { ...previousParams }, intent: neutralIntent, conversationHistory,
        awaitingClarification: { type: 'departure_date' },
      });
    }

    if (marker?.type === 'child_age') {
      const tripParams = { ...previousParams };
      delete tripParams._awaitingClarification;
      const existing = Array.isArray(tripParams.childAges) ? [...tripParams.childAges] : [];
      const children  = tripParams.children || 0;
      const newAges   = (answer.match(/\d{1,2}/g) || []).map(n => parseInt(n, 10)).filter(n => Number.isFinite(n) && n >= 0 && n < 18);
      tripParams.childAges = existing.concat(newAges).slice(0, children);
      if (tripParams.childAges.length < children) {
        const gate = this._needsChildAgeClarification(tripParams);
        return this._buildClarificationResponse({ sessionId, prompt, question: gate ? gate.question : `Please tell me the remaining child age(s).`, tripParams, intent: neutralIntent, conversationHistory, awaitingClarification: { type: 'child_age' } });
      }
      return this._continueOrchestration(tripParams, agencyId, prompt, conversationHistory, sessionId, neutralIntent, channel, phone);
    }

    if (marker?.type === 'stopover_nights') {
      const tripParams = { ...previousParams };
      delete tripParams._awaitingClarification;

      const isSameDay = /\b(day\s*trip|just\s+(?:a\s+)?day|day\s+visit|transit|no\s+nights?)\b/i.test(answer);
      const nightsMatch = answer.match(/(\d+)\s*nights?/) || answer.match(/^(\d+)$/);
      const resolvedNights = isSameDay ? 0 : (nightsMatch ? parseInt(nightsMatch[1], 10) : null);

      if (resolvedNights === null) {
        return this._buildClarificationResponse({
          sessionId, prompt,
          question: `Sorry, I didn't catch that — how many nights in ${this._titleCase(marker.destination)}? Or say "day trip" if it's a same-day visit.`,
          tripParams: { ...previousParams },
          intent: neutralIntent,
          conversationHistory,
          awaitingClarification: marker,
        });
      }

      // Patch the resolved nights into the matching trip leg.
      // nights > 0 → classifier re-classifies as 'internal' next pass,
      // triggering hotel + flight search for that city.
      if (Array.isArray(tripParams.trips)) {
        tripParams.trips = tripParams.trips.map(t =>
          this._normalizeCity(t.destination) === this._normalizeCity(marker.destination)
            ? { ...t, nights: resolvedNights }
            : t
        );
      }

      logger.info('Engine: stopover nights resolved', {
        destination: marker.destination,
        resolvedNights,
        isSameDay,
      });

      return this._continueOrchestration(
        tripParams, agencyId, prompt, conversationHistory, sessionId, neutralIntent, channel, phone
      );
    }

    const cleanedAnswer  = answer.replace(/^(i'?ll be |i'?m |coming |departing |leaving )?(coming |departing |leaving )?from\s+/i, '').replace(/^(it'?s|i'?m|i am)\s+/i, '').trim();
    if (marker?.type === 'single_origin' || marker?.type === 'overall_origin') {
      const dx = parseDateExpression(answer);
      if (dx || /\b\d{1,2}(?:st|nd|rd|th)?\b/.test(cleanedAnswer)) {
        const kept = { ...previousParams };
        delete kept._awaitingClarification;
        if (dx) {
          kept.departureDate = dx.departureDate;
          if (dx.returnDate) kept.returnDate = dx.returnDate;
        }
        return this._buildClarificationResponse({
          sessionId, prompt,
          question: `Noted${dx ? ' the date' : ''}. Which city will you be departing from?`,
          tripParams: kept, intent: neutralIntent, conversationHistory,
          awaitingClarification: marker,
        });
      }
    }

    const resolvedOrigin = cleanedAnswer || answer;
    let tripParams = { ...previousParams };
    delete tripParams._awaitingClarification;

    if (marker?.type === 'single_origin' || marker?.type === 'overall_origin') {
      tripParams.origin = resolvedOrigin;
      tripParams.needsOriginClarification = false;
    } else if (marker?.type === 'leg_origin' && Array.isArray(tripParams.legs)) {
      const targetIdx = tripParams.legs.findIndex(l => this._normalize(l.destination) === this._normalize(marker.destination));
      if (targetIdx !== -1) tripParams.legs = tripParams.legs.map((leg, i) => i === targetIdx ? { ...leg, origin: resolvedOrigin } : leg);
      if (!tripParams.origin) tripParams.origin = resolvedOrigin;
      tripParams.needsOriginClarification = false;
    }

    return this._continueOrchestration(tripParams, agencyId, prompt, conversationHistory, sessionId, neutralIntent, channel, phone);
  }

  _buildExcursionNote(activityRequests) {
    if (!Array.isArray(activityRequests) || activityRequests.length === 0) return null;
    const labels = {
      snorkelling: 'snorkelling', scuba_diving: 'scuba diving', sunset_cruise: 'sunset/dhow cruise',
      spice_tour: 'spice tour', stone_town_tour: 'Stone Town tour', jozani_forest: 'Jozani Forest tour',
      dolphin_tour: 'dolphin tour', kitesurfing: 'kitesurfing', surfing: 'surfing', hiking: 'hiking',
      gorilla_trekking: 'gorilla trekking', spice_garden: 'spice garden visit', cultural_tour: 'cultural tour',
      cooking_class: 'cooking class', spa: 'spa', boat_trip: 'boat trip', sandbank_trip: 'sandbank picnic',
      kayaking: 'kayaking', prison_island: 'Prison Island trip', day_trip: 'day trip',
    };
    const named = activityRequests.map(a => labels[a] || a.replace(/_/g, ' ')).filter(Boolean);
    if (named.length === 0) return null;
    const list = named.length === 1
      ? named[0]
      : named.slice(0, -1).join(', ') + ' and ' + named[named.length - 1];
    return `_💡 You mentioned ${list} — these are in-destination excursions and can be arranged locally once you arrive. Let me know if you'd like recommendations._`;
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // CONTINUE ORCHESTRATION
  // ─────────────────────────────────────────────────────────────────────────────
  async _continueOrchestration(tripParams, agencyId, prompt, conversationHistory, sessionId, intent, channel, phone = null) {
    tripParams.agencyId = agencyId;

        if (tripParams.isHotelOnly) {
      intent = { ...(intent || {}), productScope: { needsTransport: false, needsHotel: true, needsTransfers: false } };
    }
    if (intent?.productScope) tripParams._pendingProductScope = intent.productScope;

    // [itinerary-builder] multi-stop prompts: build every date deterministically from stops
    if (Array.isArray(tripParams.stops) && tripParams.stops.length && intent?.productScope?.needsTransport !== false) {
      const { buildItinerary } = require('./itineraryBuilder');
      const _ask = (question, type) => this._buildClarificationResponse({
        sessionId, prompt, question, tripParams, intent, conversationHistory,
        awaitingClarification: type ? { type } : null,
      });
      if (!tripParams.origin) return _ask('Where will you be flying from?', 'single_origin');
      if (!tripParams.departureDate) {
        return _ask(`What date do you leave ${this._titleCase(tripParams.origin)}? A rough date works.`, 'departure_date');
      }
      const _plan = buildItinerary({
        origin: tripParams.origin,
        finalDestination: tripParams.finalDestination || tripParams.origin,
        departureDate: tripParams.departureDate,
        stops: tripParams.stops,
        arrivalOffsetDays: tripParams.arrivalOffsetDays,
      });
      if (!_plan.ok) {
        logger.warn('Itinerary build failed', { errors: _plan.errors });
        return _ask('I want to get the stops right. Could you list each place and how many nights at each? For example: "2 nights Nairobi, 5 nights Maasai Mara, 1 night Nairobi".', null);
      }
      tripParams = {
        ...tripParams, trips: _plan.trips, destination: _plan.trips[0].destination, nights: _plan.trips[0].nights,
        returnDate: _plan.returnDate, isMultiDestination: false, legs: undefined,
        _itineraryBuilt: true, _itineraryAssumptions: _plan.assumptions,
      };
    }

    if (!tripParams._channel) tripParams._channel = channel || 'widget';

    if (phone && !tripParams._phone) {
      tripParams._phone = phone;
    } else if (!phone && tripParams._phone) {
      phone = tripParams._phone;
    }

    const IMPLAUSIBLE_DESTINATION = /^(i |we |help|plan|book|find|yes|no|ok|sure|just|same|the |my |our |a |an )/i;
    const destWordCount = (tripParams.destination || '').trim().split(/\s+/).filter(Boolean).length;

    if (
      tripParams.destination &&
      (
        IMPLAUSIBLE_DESTINATION.test(tripParams.destination.trim()) ||
        destWordCount > 5 ||
        tripParams.destination.length > 40
      )
    ) {
      logger.warn('Engine: implausible destination detected — clearing and asking', {
        destination: tripParams.destination,
      });
      tripParams.destination = null;
    }

    if (!tripParams.destination && !Array.isArray(tripParams.trips)) {
      return this._buildClarificationResponse({
        sessionId,
        prompt,
        question: "I want to get this right — where would you like to travel to?",
        tripParams: { ...tripParams, _awaitingClarification: undefined },
        intent,
        conversationHistory,
        awaitingClarification: { type: 'destination' },
      });
    }

    if (tripParams.safariDestination) {
      const safariDest     = tripParams.safariDestination;
      const safariDestNorm = this._normalizeCity(safariDest);

      const alreadyInTrips = Array.isArray(tripParams.trips) &&
        tripParams.trips.some(t => this._normalizeCity(t.destination) === safariDestNorm);

      if (!alreadyInTrips) {
        logger.info('OrchestrationEngine: injecting safari leg', {
          safariDest, baseDestination: tripParams.destination,
        });

        const safariNights      = 2;
        const mainReturnDate    = tripParams.returnDate;
        const mainDepartureDate = tripParams.departureDate;

        let safariDepDate = null;
        let safariRetDate = null;
        if (mainReturnDate) {
          const ret = new Date(mainReturnDate);
          ret.setDate(ret.getDate() - safariNights);
          safariDepDate = ret.toISOString().split('T')[0];
          safariRetDate = mainReturnDate;
        } else if (mainDepartureDate) {
          const dep = new Date(mainDepartureDate);
          dep.setDate(dep.getDate() + (tripParams.nights || 5));
          safariDepDate = dep.toISOString().split('T')[0];
          const ret = new Date(safariDepDate);
          ret.setDate(ret.getDate() + safariNights);
          safariRetDate = ret.toISOString().split('T')[0];
        }

        const safariOrigin = tripParams.destination || tripParams.origin;
        const safariLeg = {
          origin: safariOrigin, destination: safariDest, nights: safariNights,
          departureDate: safariDepDate, returnDate: safariRetDate,
          needsOriginClarification: false, _safariLeg: true,
        };

        if (Array.isArray(tripParams.trips) && tripParams.trips.length > 0) {
          tripParams.trips = [...tripParams.trips];
          const depIdx = tripParams.trips.findIndex(t => t._role === 'departure' || this._normalizeCity(t.destination) === this._normalizeCity(tripParams.origin || ''));
          if (depIdx > 0) {
            tripParams.trips.splice(depIdx, 0, safariLeg);
          } else {
            tripParams.trips.push(safariLeg);
          }
          const homeLeg = {
            origin: safariDest, destination: tripParams.origin || tripParams.trips[0]?.origin,
            nights: 0, departureDate: safariRetDate, returnDate: null,
            needsOriginClarification: false, _returnLeg: true,
          };
          tripParams.trips = tripParams.trips.filter(t =>
            !(t._returnLeg && this._normalizeCity(t.origin) !== safariDestNorm)
          );
          tripParams.trips.push(homeLeg);
        } else {
          const mainLeg = {
            origin: tripParams.origin, destination: tripParams.destination,
            nights: tripParams.nights ? tripParams.nights - safariNights : 5,
            departureDate: mainDepartureDate, returnDate: safariDepDate,
            needsOriginClarification: false,
          };
          const returnLeg = {
            origin: safariDest, destination: tripParams.origin,
            nights: 0, departureDate: safariRetDate, returnDate: null,
            needsOriginClarification: false, _returnLeg: true,
          };
          tripParams.trips = [mainLeg, safariLeg, returnLeg];
        }

        tripParams._safariLodgeNeeded = true;
        tripParams._safariDestination  = safariDest;

        logger.info('OrchestrationEngine: safari trips[] after injection', {
          legs: tripParams.trips.map(t => `${t.origin}→${t.destination} (${t.departureDate}, ${t.nights}n)`),
        });
      }
    }

    // v3.3: guard against phrase-text city names surviving into trips[]
if (Array.isArray(tripParams.trips) && tripParams.trips.length > 0) {
  const { isPlausibleCityName } = require('./promptParser');
  tripParams.trips = tripParams.trips.filter(t => {
    if (!t.destination || !isPlausibleCityName(t.destination)) {
      logger.warn('Engine: dropping trip leg with phrase text as destination', { destination: t.destination });
      return false;
    }
    return true;
  });
  if (tripParams.trips.length < 2) {
    logger.warn('Engine: trips[] reduced below 2 after sanitization — clearing');
    tripParams.trips = null;
  }
}

    if (Array.isArray(tripParams.trips) && tripParams.trips.length > 1) {
      const classifiedLegs = this._classifyTripLegs(tripParams.trips);
      const roles = classifiedLegs.map(l => l._role);

      const isSimpleRoundTrip =
        roles.length === 2 &&
        roles[0] === 'arrival' &&
        roles[1] === 'departure' &&
        this._normalizeCity(classifiedLegs[0].destination) ===
          this._normalizeCity(tripParams.destination || classifiedLegs[0].destination);

      if (isSimpleRoundTrip) {
        tripParams = {
          ...tripParams,
          origin:             classifiedLegs[0].origin        || tripParams.origin,
          destination:        classifiedLegs[0].destination   || tripParams.destination,
          departureDate:      classifiedLegs[0].departureDate || tripParams.departureDate,
          returnDate:         classifiedLegs[1].departureDate || tripParams.returnDate,
          nights:             classifiedLegs[0].nights        || tripParams.nights,
          trips:              undefined,
          isMultiDestination: false,
        };
        console.log('ROUND-TRIP DETECTED — routing to single-dest search:', {
          origin: tripParams.origin, destination: tripParams.destination,
          departureDate: tripParams.departureDate, returnDate: tripParams.returnDate,
          nights: tripParams.nights,
        });
      } else {
        const independentGroups = this._splitIntoIndependentTrips(tripParams.trips);

        if (independentGroups.length > 1) {
          logger.info('OrchestrationEngine: detected independent trips — splitting', {
            groupCount: independentGroups.length,
            groups: independentGroups.map(g =>
              g.map(l => `${l.origin}→${l.destination} (${l.departureDate})`).join(', ')
            ),
          });

          const groupResults = await Promise.all(
            independentGroups.map(group => {
              const groupParams = {
                ...tripParams,
                trips:         group,
                destination:   group[0].destination,
                origin:        group[0].origin,
                departureDate: group[0].departureDate,
                returnDate:    group[group.length - 1].departureDate || group[group.length - 1].returnDate,
                nights:        group.reduce((s, l) => s + (l.nights || 0), 0),
              };
              return this._orchestrateClassifiedTrip(
                groupParams, agencyId, prompt, conversationHistory, sessionId, intent, channel, phone
              );
            })
          );

          const allPackages = groupResults.flatMap(r => r.packages || []);
          const allResults  = groupResults.flatMap(r => r.tripResults || []);

          return {
            sessionId,
            text:                `Here are your ${independentGroups.length} separate trips broken down by leg:`,
            packages:            allPackages,
            tripResults:         allResults,
            tripParams,
            intent,
            conversationHistory,
            generatedAt:         new Date().toISOString(),
            isClassifiedTrip:    true,
          };
        }

        return await this._orchestrateClassifiedTrip(tripParams, agencyId, prompt, conversationHistory, sessionId, intent, channel, phone);
      }
    }

    if (tripParams.isMultiDestination) {
      try {
        this._validateMultiDestinationParams(tripParams);
      } catch (validationErr) {
        logger.warn('Multi-destination validation failed — attempting graceful salvage', { error: validationErr.message });
        const usableLeg = (tripParams.legs || []).find(l => l && l.destination);
        if (usableLeg) {
          tripParams = { ...tripParams, isMultiDestination: false, legs: undefined, destination: usableLeg.destination, nights: usableLeg.nights || tripParams.nights || 3, origin: usableLeg.origin || tripParams.origin || null };
        } else {
          return this._buildClarificationResponse({
            sessionId, prompt,
            question: "I couldn't quite follow the trip you described. Could you list the places you'd like to visit and how many nights at each? For example: \"3 nights Maasai Mara then 4 nights Mombasa\".",
            tripParams: { ...tripParams, _awaitingClarification: undefined }, intent, conversationHistory, awaitingClarification: null,
          });
        }
      }
    }

    if (tripParams.isMultiDestination) {
      if (tripParams.needsOriginClarification && intent?.productScope?.needsTransport !== false) {
        return this._buildClarificationResponse({ sessionId, prompt, question: `Where will you be departing from for your trip?`, tripParams, intent, conversationHistory, awaitingClarification: { type: 'overall_origin' } });
      }

      const classification = this._classifyMultiDestinationLegs(tripParams);
      if (classification.needsClarification) {
        return this._buildClarificationResponse({ sessionId, prompt, question: `Where will you be departing from for ${this._titleCase(classification.needsClarification.destination)}?`, tripParams, intent, conversationHistory, awaitingClarification: { type: 'leg_origin', destination: classification.needsClarification.destination } });
      }

      const tripResults = [];
      let previousLegEndDate = tripParams.departureDate || this._defaultStartDate();

      for (const group of classification.groups) {
        if (group.type === 'continuous') {
          const groupParams = { ...tripParams, legs: group.legs, isMultiDestination: true };
          const itinerary   = await this._orchestrateMultiDestination(groupParams, sessionId);
          tripResults.push({ text: `I put together a ${itinerary.summary.totalNights}-night itinerary across ${itinerary.legs.length} stops.`, packages: [itinerary], label: itinerary.summary.route });
          const lastStop = itinerary.legs[itinerary.legs.length - 1];
          if (lastStop?.checkOut) previousLegEndDate = lastStop.checkOut;
        } else {
          const dateWasAssumed   = !group.leg.departureDate;
          const legDepartureDate = group.leg.departureDate || previousLegEndDate;
          const legReturnDate    = this._addDaysStr(legDepartureDate, group.leg.nights || 1);
          const legParams        = { ...tripParams, isMultiDestination: false, legs: undefined, origin: group.leg.origin, destination: group.leg.destination, departureDate: legDepartureDate, returnDate: legReturnDate, nights: group.leg.nights };
          const result           = await this._runSingleDestinationSearch(legParams, sessionId, prompt, null, { phone });
          const assumptionNote   = dateWasAssumed ? ` (I've scheduled this for ${legDepartureDate} to ${legReturnDate}, right after your previous trip — let me know if you meant different dates.)` : '';
          tripResults.push({ text: result.text + assumptionNote, packages: result.packages, label: legParams.destination });
          previousLegEndDate = legReturnDate;
        }
      }

      const updatedHistory = [...conversationHistory, { role: 'user', content: prompt }, { role: 'assistant', content: `Built ${tripResults.length} trip result(s): ${tripResults.map(t => t.label).join(', ')}`, params: tripParams, packageCount: tripResults.reduce((sum, t) => sum + t.packages.length, 0) }].slice(-10);
      this._logSearch({ sessionId, agencyId, prompt, tripParams: { ...tripParams, destination: tripResults.map(t => t.label).join(' + ') }, packagesReturned: tripResults.length, channel: channel || 'widget' }).catch(err => logger.error('Failed to log search', { error: err.message }));
      return { sessionId, text: tripResults.length === 1 ? tripResults[0].text : `I found ${tripResults.length} separate trips in your message.`, packages: tripResults.flatMap(t => t.packages), tripResults, tripParams, intent, conversationHistory: updatedHistory, generatedAt: new Date().toISOString() };
    }

    if (!tripParams.destination) {
      return this._buildClarificationResponse({ sessionId, prompt, question: "I want to get this right — where would you like to travel to?", tripParams: { ...tripParams, _awaitingClarification: undefined }, intent, conversationHistory, awaitingClarification: { type: 'destination' } });
    }

    if (tripParams.needsOriginClarification && intent?.productScope?.needsTransport !== false) {
      return this._buildClarificationResponse({ sessionId, prompt, question: `Where will you be departing from for ${tripParams.destination ? this._titleCase(tripParams.destination) : 'your trip'}?`, tripParams, intent, conversationHistory, awaitingClarification: { type: 'single_origin' } });
    }

    const childAgeGate = this._needsChildAgeClarification(tripParams);
    if (childAgeGate) {
      return this._buildClarificationResponse({ sessionId, prompt, question: childAgeGate.question, tripParams, intent, conversationHistory, awaitingClarification: { type: 'child_age' } });
    }

    if (!tripParams.departureDate && !intent?.wantsSuggestDates && intent?.productScope?.needsTransport !== false && tripParams.destination && !tripParams._awaitingClarification) {
      return this._buildClarificationResponse({ sessionId, prompt, question: `When are you looking to travel to ${this._titleCase(tripParams.destination)}? Even a rough date or month works — I'll find what's available around then.`, tripParams, intent, conversationHistory, awaitingClarification: { type: 'departure_date' } });
    }

    if (intent?.wantsSuggestDates && tripParams.destination && !tripParams.departureDate) {
      const altResults = await this._searchAlternativeDates({ ...tripParams, departureDate: new Date().toISOString().split('T')[0] }, sessionId);
      if (altResults.length > 0) {
        const best = altResults[0];
        const text = `Here's what I'd suggest — flights to ${this._titleCase(tripParams.destination)} look good from *${this._formatDateHuman(best.departureDate)}*${best.returnDate ? ` to ${this._formatDateHuman(best.returnDate)}` : ''}. Here are the best options for those dates:`;
        const updatedHistory = [...conversationHistory, { role: 'user', content: prompt }, { role: 'assistant', content: text, params: { ...tripParams, departureDate: best.departureDate }, packageCount: best.packages.length }].slice(-10);
        return { sessionId, text, packages: best.packages, tripParams: { ...tripParams, departureDate: best.departureDate, returnDate: best.returnDate }, intent, conversationHistory: updatedHistory, generatedAt: new Date().toISOString() };
      }
      return { sessionId, text: `I couldn't find flights to ${this._titleCase(tripParams.destination)} in the next few weeks. What dates are you flexible on? Give me a rough window and I'll find you something.`, packages: [], needsClarification: true, tripParams, intent, conversationHistory, generatedAt: new Date().toISOString() };
    }

    let prefetched = null;
    if (intent?.isFollowUp && tripParams._cacheKey) {
      const e = searchCache.get(tripParams._cacheKey, tripParams);
      const needT = intent.productScope?.needsTransport !== false;
      if (e && (!needT || e.hadTransport)) {
        prefetched = { outbound: e.outbound, ret: e.ret, hotels: e.hotels, outConnects: e.outConnects };
      }
    }
    const singleResult = await this._runSingleDestinationSearch(
      tripParams, sessionId, prompt, intent, { phone, prefetched, cache: true });

    const updatedHistory = [...conversationHistory, { role: 'user', content: prompt }, { role: 'assistant', content: `Found ${singleResult.packages.length} packages`, params: tripParams, packageCount: singleResult.packages.length }].slice(-10);

    this._logSearch({ sessionId, agencyId, prompt, tripParams, packagesReturned: singleResult.packages.length, packages: singleResult.packages, channel: channel || 'widget' }).catch(err => logger.error('Failed to log search', { error: err.message }));

    tracking.logTurn({ sessionId, agencyId, channel: channel || 'widget', phone: phone || null, userMessage: prompt, engineResponse: singleResult.text, packagesCount: singleResult.packages.length, needsClarification: false, tripParams, packages: singleResult.packages });

    if (singleResult.packages.length === 0) {
      tracking.alert({ type: 'zero_results', severity: 'warning', title: `No results for "${tripParams.destination || 'unknown destination'}"`, detail: `Prompt: "${prompt.slice(0, 200)}"`, context: { prompt, destination: tripParams.destination, origin: tripParams.origin, tripParams }, agencyId, sessionId, channel: channel || 'widget' });
    }

    const isTransportOnly = singleResult.packages.length > 0 && singleResult.packages.every(p => p._flightOnly);
    const isTrainOnly = singleResult.packages.length > 0 && singleResult.packages.every(p =>
      p.transport?.transportType === 'train' && !p.hotel
    );

    // FIX 2 stamp: record when the hotel follow-up gate was set
    const taggedParams = (isTransportOnly || isTrainOnly)
      ? {
          ...tripParams,
          _awaitingHotelFollowUp: true,
          _hotelFollowUpSetAt:    Date.now(),
          _lastFlightPackages:    singleResult.packages,
        }
      : tripParams;

    return {
      sessionId,
      text:                singleResult.text,
      packages:            singleResult.packages,
      tripParams:          taggedParams,
      intent,
      conversationHistory: updatedHistory,
      generatedAt:         new Date().toISOString(),
    };
  }

  async _logSearch({ sessionId, agencyId, prompt, tripParams, packagesReturned, packages = [], channel }) {
    try {
      const preferredProvider = tripParams.preferredTransportProvider ? tripParams.preferredTransportProvider.toLowerCase().trim() : null;
      let preferredMode = null;
      if (preferredProvider) {
        if (tripParams.outboundTransportMode) preferredMode = tripParams.outboundTransportMode;
        else if (tripParams.requiresFlight) preferredMode = 'flight';
        else if (tripParams.requiresBus) preferredMode = 'bus';
      }
      let preferredFulfilled = null;
      if (preferredProvider && packages.length > 0) {
        const normalize = s => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const target = normalize(preferredProvider);
        preferredFulfilled = packages.some(pkg => {
          const t = pkg.transport;
          if (!t) return false;
          return normalize(t.airline || '').includes(target) || target.includes(normalize(t.airline || '')) || normalize(t.airlineCode || '').includes(target) || normalize(t.provider || '').includes(target);
        });
      }
      await supabase.from('trip_searches').insert({ id: uuidv4(), agency_id: agencyId, session_id: sessionId, traveler_phone: tripParams._phone || null, prompt, destination: tripParams.destination || null, origin: tripParams.origin || null, passengers: tripParams.passengers || 1, budget: tripParams.budget || null, nights: tripParams.nights || null, packages_returned: packagesReturned, channel, converted: false, preferred_transport_provider: preferredProvider, preferred_transport_mode: preferredMode, preferred_fulfilled: preferredFulfilled, created_at: new Date().toISOString() });
    } catch (err) {
      logger.error('trip_searches insert failed', { error: err.message });
    }
  }

  async saveBooking({ agencyId, guestName, guestPhone, guestEmail,
                    tripParams, selectedPackage, supplierBookingReference,
                    supplierName, channel = 'widget', passengers = [] }) {

    const isTrain = selectedPackage?.transport?.transportType === 'train'
                 || selectedPackage?.summary?.transportType === 'train';

    if (isTrain) {
      const bookingRef = `BDL-${Date.now()}`;
      const trainBookingService = require('./trainBookingService');

      const { data: booking } = await supabase.from('bookings').insert({
        id: require('uuid').v4(), booking_ref: bookingRef, agency_id: agencyId,
        guest_name: guestName, guest_phone: guestPhone, guest_email: guestEmail,
        destination: tripParams.destination, origin: tripParams.origin,
        nights: tripParams.nights || null, passengers: tripParams.passengers || 1,
        total_price: selectedPackage.summary?.totalPrice || 0, currency: 'KES',
        status: 'pending', booking_status: 'pending', payment_status: 'pending',
        supplier_status: 'pending', channel, trip_params: tripParams,
        flight_details: selectedPackage.transport || null, created_at: new Date().toISOString(),
      }).select().single();

      if (passengers.length > 0) {
        await supabase.from('passenger_manifest').insert(
          passengers.map(p => ({
            id: require('uuid').v4(), booking_ref: bookingRef, agency_id: agencyId,
            first_name: p.firstName || p.first_name, last_name: p.lastName || p.last_name,
            national_id: p.nationalId || p.national_id || null,
            passport_number: p.passportNumber || p.passport_number || null,
            phone: p.phone || guestPhone, email: p.email || guestEmail,
            transport_provider: 'SGR', created_at: new Date().toISOString(),
          }))
        );
      }

      const result = await trainBookingService.book({ bookingRef, agencyId, tripParams });

      if (!result.success) {
        logger.error('Train booking agent failed', { bookingRef, error: result.error });
        return {
          bookingRef, bookingId: booking?.id, trainBookingFailed: true,
          error: result.error,
          manualFallback: `We couldn't auto-book your SGR ticket. Please book directly at metickets.krc.co.ke or call 0709 388 887.`,
        };
      }

      return { bookingRef, bookingId: booking?.id, krcRef: result.krcRef, trainBooked: true, message: result.message };
    }

    const bookingRef = `BDL-${Date.now()}`;
    try {
      const { data: booking, error: bookingError } = await supabase.from('bookings').insert({ id: uuidv4(), booking_ref: bookingRef, agency_id: agencyId, guest_name: guestName, guest_phone: guestPhone, guest_email: guestEmail, destination: tripParams.destination, origin: tripParams.origin, nights: tripParams.nights || null, passengers: tripParams.passengers || 1, total_price: selectedPackage.summary?.totalPrice || 0, currency: selectedPackage.transport?.currency || 'KES', status: 'confirmed', booking_status: 'confirmed', payment_status: 'pending', supplier_status: 'confirmed', supplier_booking_reference: supplierBookingReference, channel, flight_details: selectedPackage.transport || null, hotel_details: selectedPackage.hotel || null, transfer_details: selectedPackage.transfers || null, trip_params: tripParams, created_at: new Date().toISOString() }).select().single();
      if (bookingError) { logger.error('Booking insert failed', { error: bookingError.message }); throw bookingError; }

      if (passengers.length > 0) {
        const manifestRows = passengers.map(p => ({ id: uuidv4(), booking_id: booking.id, booking_ref: bookingRef, agency_id: agencyId, first_name: p.firstName || p.first_name, last_name: p.lastName || p.last_name, date_of_birth: p.dateOfBirth || p.date_of_birth || null, nationality: p.nationality || null, passport_number: p.passportNumber || p.passport_number || null, passport_expiry: p.passportExpiry || p.passport_expiry || null, national_id: p.nationalId || p.national_id_number || p.national_id || null, gender: p.gender || null, passenger_type: p.type || 'adult', phone: p.phone || guestPhone, email: p.email || guestEmail, seat_number: p.seatNumber || p.seat_number || null, special_requests: p.specialRequests || null, supplier: supplierName || 'travelduqa', created_at: new Date().toISOString() }));
        const { error: manifestError } = await supabase.from('passenger_manifest').insert(manifestRows);
        if (manifestError) logger.error('Passenger manifest insert failed', { error: manifestError.message });
      }

      if (tripParams.sessionId) await supabase.from('trip_searches').update({ converted: true }).eq('session_id', tripParams.sessionId);

      logger.info('Booking saved', { bookingRef, agencyId });

      if (routeLearning && selectedPackage.transport) {
        routeLearning.logSelection({
          origin: tripParams.origin, destination: tripParams.destination,
          mode: selectedPackage.transport.transportType || 'flight',
          supplier: selectedPackage.transport.supplier || 'duffel',
          selectedOption: 1,
        }).catch(() => {});
      }

      tripMonitoringService.createTripFromBooking({ id: booking.id, booking_ref: bookingRef, agency_id: agencyId, guest_name: guestName, guest_phone: guestPhone, guest_email: guestEmail, origin: tripParams.origin || null, destination: tripParams.destination || null, departure_date: tripParams.departureDate || null, return_date: tripParams.returnDate || null, flight_details: selectedPackage.transport || null, hotel_details: selectedPackage.hotel || null, transfer_details: selectedPackage.transfers || null, trip_params: tripParams, supplier_booking_reference: supplierBookingReference, passengers: tripParams.passengers || 1 }).catch(err => logger.error('Trip monitoring creation failed — booking is still confirmed', { bookingRef, error: err.message }));

      return { bookingRef, bookingId: booking.id };
    } catch (err) {
      logger.error('saveBooking failed', { error: err.message });
      throw err;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // FIX 3 + 4: INTENT DETECTION — full rewrite
  // ─────────────────────────────────────────────────────────────────────────────
  _detectIntent(prompt, previousParams) {
    const lower = wordsToDigits((prompt || '').toLowerCase().trim());

    // ── SCOPE CHANGE PATTERNS — always follow-ups ─────────────────────────
    const SCOPE_CHANGES = [
      {
        pattern: /\bonly\s+(?:need|want)?\s*flights?\b|\bjust\s+(?:the\s+)?flights?\b|\bflight[s]?\s+only\b|\bno\s+(?:hotel|accommodation|room|transfer)s?\b|\bdon'?t\s+(?:need|want)\s+(?:a\s+)?hotel\b|\bwithout\s+(?:a\s+)?hotel\b|\bi\s+only\s+n\w+ed\s+flights?\b|\bi\s+only\s+need\s+flights?\b/i,
        scope: { needsTransport: true, needsHotel: false, needsTransfers: false },
      },
      {
        pattern: /\badd\s+(?:a\s+)?hotel\b|\binclude\s+(?:a\s+)?hotel\b|\bwith\s+(?:a\s+)?hotel\b|\bwith\s+accommodation\b/i,
        scope: { needsTransport: true, needsHotel: true, needsTransfers: true },
      },
      {
        pattern: /\bhotel\s+only\b|\bjust\s+(?:a\s+)?hotel\b|\bonly\s+(?:need|want)\s+(?:a\s+)?hotel\b|\baccommodation\s+only\b/i,
        scope: { needsTransport: false, needsHotel: true, needsTransfers: false },
      },
    ];

    // ── DEFINITE FRESH SEARCH — only when new destination named ──────────
    const DEFINITE_FRESH = [
      /\bfrom\s+[a-z]{3,}\s+to\s+[a-z]{4,}\b/i,
      /\bplan\s+(?:me\s+)?a\s+trip\s+to\s+[a-z]{4,}\b/i,
      /\bbook\s+(?:me\s+)?a\s+(?:trip|flight)\s+to\s+[a-z]{4,}\b/i,
      /\btrip\s+to\s+[a-z]{4,}\b/i,
      /\bfly(?:ing)?\s+to\s+[a-z]{4,}\b/i,
      /\btravel(?:ling)?\s+to\s+[a-z]{4,}\b/i,
      /\bi\s+(?:want|need|would\s+like)\s+to\s+(?:go\s+to|visit|fly\s+to)\s+[a-z]{4,}\b/i,
      /\bgoing\s+to\s+[a-z]{4,}\b/i,
      /\bi\s+have\s+\d+\s+(?:business\s+)?trips?\b/i,
      /\b(?:find|get|book|need|want|looking\s+for)\s+(?:me\s+)?(?:a\s+)?hotels?\s+(?:in|at|near)\s+[a-z]{3,}/i,
    ];

    // ── DESTINATION SWITCH — follow-up with new destination, keep origin ──
    const DESTINATION_SWITCH = [
      /\blet'?s\s+(?:try|do|go\s+(?:to|with))\s+([a-z][a-z\s]{2,20}?)(?:\s+instead|$|\?)/i,
      /\bwhat\s+about\s+([a-z][a-z\s]{2,20}?)(?:\s+instead|\s+then|$|\?)/i,
      /\bhow\s+about\s+([a-z][a-z\s]{2,20}?)(?:\s+instead|\s+then|$|\?)/i,
      /\bactually\s+(?:let'?s\s+(?:do|go\s+to)|make\s+it|try)\s+([a-z][a-z\s]{2,20}?)(?:\s+instead|$|\?)/i,
      /\bswitch\s+to\s+([a-z][a-z\s]{2,20}?)(?:\s+instead|$|\?)/i,
      /\bchange\s+(?:it\s+)?to\s+([a-z][a-z\s]{2,20}?)(?:$|\?)/i,
      /\binstead\s+(?:of\s+[a-z\s]{2,20}?,?\s*)?(?:let'?s\s+(?:do|go\s+to)|try)\s+([a-z][a-z\s]{2,20}?)(?:$|\?)/i,
    ];

     const _extractAdjustments = (t) => {
      const adj = {};
      if (/cheaper|less expensive|lower budget|affordable|bei nafuu|budget option/i.test(t)) adj.budget = 'low';
      else if (/luxury|high end|premium|bei ya juu/i.test(t)) adj.budget = 'luxury';
      else if (/mid budget|moderate|reasonable/i.test(t)) adj.budget = 'mid';
      const nightsMatch = t.match(/(\d+)\s*nights?/);
      if (nightsMatch) adj.nights = parseInt(nightsMatch[1]);
            if (!nightsMatch) {
        const d = t.match(/(\d+)\s*days?\b(?!\s*(?:later|after))/);
        if (d) adj.nights = Math.max(1, parseInt(d[1], 10) - 1);
      }
      const m = [];
      if (/\b(flights?|fly|flying)\b/.test(t)) m.push('flight');
      if (/\b(sgr|train|madaraka)\b/.test(t))  m.push('train');
      if (/\b(bus(?:es)?|coach)\b/.test(t))    m.push('bus');
      if (m.length) {
        adj.requestedModes = m;
        adj.outboundTransportMode = m.length === 1 ? m[0] : null;
        adj.wantsTrain = m.includes('train');
      }
      const passMatch = t.match(/(\d+)\s*(people|persons|passengers|of us|travelers?)/);
      if (passMatch) adj.passengers = parseInt(passMatch[1]);
      if (/window seat/i.test(t)) adj.seatPreference = 'window';
      if (/aisle seat/i.test(t)) adj.seatPreference = 'aisle';
      if (/morning/i.test(t)) adj.timePreference = 'morning';
      if (/\bevening\b|\bat night\b|\bnight flight\b/i.test(t)) adj.timePreference = 'evening';
      const _al = t.match(/\b(kenya airways|kq|emirates|qatar airways|ethiopian|rwandair|turkish|klm|lufthansa|british airways|air france)\b/);
      if (_al) adj.preferredTransportProvider = _al[1];
      if (/\bany airline\b|\ball airlines\b/.test(t)) adj.preferredTransportProvider = null;
      if (/\bafternoon\b/.test(t)) adj.timePreference = 'afternoon';
      if (/\bany ?time\b/.test(t)) adj.timePreference = null;
      if (/\bupgrade\b|\bbetter hotel\b|\bnicer\b/.test(t)) adj.budget = 'high';
      if (!nightsMatch && /\bmore nights\b/.test(t)) adj.nights = (previousParams?.nights || 3) + 1;
      const dx = parseDateExpression(t, { currentDeparture: previousParams?.departureDate || null });
      if (dx) adj.dates = dx;
      return adj;
    };

    const wantsCheapest       = /\b(cheapest|lowest[\s-]?price|lowest[\s-]?fare|best[\s-]?price)\b/i.test(lower);
    const wantsAffordableSort = /\bcheap\b|cheaper|less expensive|lower budget|affordable|bei nafuu/i.test(lower);
    const wantsSuggestDates   = /\b(suggest|recommend|propose|what|any good)\s+(dates?|times?|days?)\b/i.test(lower)
      || /\bwhen\s+(should|can|is good)\b/i.test(lower);

    // 1. No previous params → always fresh
    if (!previousParams) {
      return {
        isFollowUp:          false,
        adjustments:         _extractAdjustments(lower),
        productScope:        this._buildProductScope(lower),
        wantsCheapest,
        wantsAffordableSort,
        wantsSuggestDates,
      };
    }

    // 2. Scope changes → always follow-up, keep destination + origin
    for (const { pattern, scope } of SCOPE_CHANGES) {
      if (pattern.test(lower)) {
        return {
          isFollowUp:          true,
          adjustments:         _extractAdjustments(lower),
          productScope:        scope,
          wantsCheapest,
          wantsAffordableSort,
          wantsSuggestDates,
        };
      }
    }

    // 3. Destination switch → follow-up, swap destination, keep origin
    for (const pattern of DESTINATION_SWITCH) {
      const match = lower.match(pattern);
      if (match) {
        const candidate = (match[1] || '').trim();
        const TRANSPORT_WORDS = new Set(['flight','flights','fly','flying','train','sgr','madaraka','bus','buses','coach','ferry','drive','car']);
            if (TRANSPORT_WORDS.has(candidate.toLowerCase())) break;
            if (candidate.length >= 3 && !/^(that|this|it|there|here|same|different|the|a|an|flight|flights|train|sgr|madaraka|bus|fly)$/i.test(candidate) && !parseDateExpression(candidate)) {
          logger.info('Engine: destination switch detected', {
            candidate,
            previousDest: previousParams.destination,
            previousOrigin: previousParams.origin,
          });
          return {
            isFollowUp:          true,
            adjustments:         {
              ..._extractAdjustments(lower),
              destination: resolveCountryToCity(candidate),
              _keepOrigin: true,
            },
            productScope:        previousParams._pendingProductScope ||
                                 { needsTransport: true, needsHotel: true, needsTransfers: true },
            wantsCheapest,
            wantsAffordableSort,
            wantsSuggestDates,
          };
        }
      }
    }

    // 4. Definite fresh structure — only treat as fresh if destination actually changed
    const isFreshStructure = DEFINITE_FRESH.some(p => p.test(lower));
    if (isFreshStructure) {
    const destMatch = lower.match(/\bto\s+([a-z][a-z\s]{2,20}?)(?:\s+(?:from|for|on|in)|[,.]|$)/i)
        || lower.match(/\bvisit\s+([a-z][a-z\s]{2,20}?)(?:\s+(?:from|for|on|in)|[,.]|$)/i)
        || lower.match(/\bhotels?\s+(?:in|at|near)\s+([a-z][a-z\s]{2,20}?)(?:\s+(?:from|for|on)|\s+\d|[,.]|$)/i);
      const mentionedDest = destMatch ? destMatch[1].trim() : null;
      const prevDest      = (previousParams.destination || '').toLowerCase().trim();

      if (mentionedDest && mentionedDest !== prevDest) {
        return {
          isFollowUp:          false,
          adjustments:         _extractAdjustments(lower),
          productScope:        this._buildProductScope(lower),
          wantsCheapest,
          wantsAffordableSort,
          wantsSuggestDates,
        };
      }

      // Same destination with trip structure = follow-up
      return {
        isFollowUp:          true,
        adjustments:         _extractAdjustments(lower),
        productScope:        (() => { const s = this._buildProductScope(lower); return s.needsTransport ? (previousParams._pendingProductScope || s) : s; })(),
        wantsCheapest,
        wantsAffordableSort,
        wantsSuggestDates,
      };
    }

        // fresh "X to Y" route => new trip (prevents stale origin/destination bleed-over)
    const _route = lower.match(/\b([a-z][a-z ]{2,20}?)\s+to\s+([a-z][a-z ]{2,25}?)(?=\s+(?:on|for|in|from|with|\d)|[,.!?]|$)/i);
    if (_route && lower.split(/\s+/).length >= 4
        && !/^(back|up|swap|switch|change|move|push|shift|set|make|put|bring|keep|do|go|try|add|due|next|close)\b/.test(_route[1].trim())
        && !/\b(flight|flights|train|bus|buses|seat|hotel|option|class|airline)\b/.test(_route[1])
        && !/^(flight|flights|train|bus|sgr|kq|the|a|an|my|\d)/.test(_route[2].trim())
        && !parseDateExpression(_route[2])) {
      return { isFollowUp: false, adjustments: _extractAdjustments(lower),
               productScope: this._buildProductScope(lower), wantsCheapest, wantsAffordableSort, wantsSuggestDates };
    }

    // 4b. Date change ("december 5th", "dec 5 to 12", "mid january", "a week later")
    const _adj = _extractAdjustments(lower);
    if (_adj.dates && lower.split(/\s+/).filter(Boolean).length <= 14) {
      return {
        isFollowUp:          true,
        adjustments:         _adj,
        productScope:        previousParams._pendingProductScope ||
                             { needsTransport: true, needsHotel: true, needsTransfers: true },
        wantsCheapest,
        wantsAffordableSort,
        wantsSuggestDates,
      };
    }

    // 5. Explicit adjustment signals → follow-up
    const hasAdjustment = !!(
      lower.match(/cheaper|expensive|luxury|more nights|fewer nights|\d+\s*nights?/i) ||
      lower.match(/more people|\d+\s*(?:people|pax|adults?)/i) ||
      lower.match(/window|aisle|morning|evening|earlier|later/i) ||
      lower.match(/different hotel|another hotel|change hotel/i) ||
      lower.match(/different flight|another airline|change flight/i) ||
      lower.match(/breakfast|all inclusive|full board/i) ||
      lower.match(/(?<![a-z])bus(?:es)?\b/i) ||
      lower.match(/\btrain\b|\bsgr\b/i)
    );

    if (hasAdjustment) {
      return {
        isFollowUp:          true,
        adjustments:         _extractAdjustments(lower),
        productScope:        previousParams._pendingProductScope ||
                             { needsTransport: true, needsHotel: true, needsTransfers: true },
        wantsCheapest,
        wantsAffordableSort,
        wantsSuggestDates,
      };
    }

    // 6. Short message with previous context → treat as follow-up
    const wordCount = lower.split(/\s+/).filter(Boolean).length;
    if (wordCount <= 8 && previousParams.destination) {
      return {
        isFollowUp:          true,
        _weakFollowUp:       true,
        adjustments:         _extractAdjustments(lower),
        productScope:        previousParams._pendingProductScope ||
                             { needsTransport: true, needsHotel: true, needsTransfers: true },
        wantsCheapest,
        wantsAffordableSort,
        wantsSuggestDates,
      };
    }

    // 7. Default → fresh search
    return {
      isFollowUp:          false,
      adjustments:         _extractAdjustments(lower),
      productScope:        this._buildProductScope(lower),
      wantsCheapest,
      wantsAffordableSort,
      wantsSuggestDates,
    };
  }

  // ── NEW HELPER: derive product scope from prompt ──────────────────────────
  _buildProductScope(lower) {
    // SCOPE PATCH: a specific ask gets exactly that. Mentioning a hotel or a trip/package keeps the full package.
    {
      const _hotelWords     = /\b(hotels?|stays?|lodges?|accommodation|resorts?|rooms?|airbnb|put me in|staying at)\b/i.test(lower);
      const _packageWords   = /\b(packages?|holidays?|vacations?|getaways?|honeymoon|safari|itinerary|everything|all[- ]inclusive|transfers?)\b|(?<!round[- ])(?<!one[- ]way )\btrips?\b/i.test(lower);
      const _transportWords = /\b(flights?|fly|flying|airfare|air ?tickets?|plane|bus(?:es)?|coach|train|sgr|madaraka)\b/i.test(lower);
      if (_transportWords && !_hotelWords && !_packageWords) {
        return { needsTransport: true, needsHotel: false, needsTransfers: false };
      }
    }
    // END SCOPE PATCH
    const hasHotelInPrompt = /\b(hotel|stay|lodge|put me in|staying at)\b/i.test(lower);
    const flightExclusive  = !hasHotelInPrompt &&
      /\bonly\s+(?:a\s+)?flights?\b|\bflights?\s+only\b|\bjust\s+(?:a\s+)?flights?\b/i.test(lower);
        const hotelExclusive   =
      (/\bhotel\s+only\b|\bjust\s+(?:a\s+)?hotel\b|\baccommodation\s+only\b|\b(?:find|get|book|need|want|looking\s+for)\s+(?:me\s+)?(?:a\s+)?hotels?\b/i.test(lower))
      && !/\b(flights?|sgr|train|bus(?:es)?|fly)\b/i.test(lower);
    const busExclusive     =
      /\bonly\s+(?:a\s+)?bus(?:es)?\b|\bbus(?:es)?\s+only\b/i.test(lower);
        const trainExclusive   =
      /\b(train|sgr|madaraka)\b/i.test(lower) && !hasHotelInPrompt &&
      !/\b(plan|trip|package|holiday|vacation)\b/i.test(lower);
    if (flightExclusive || busExclusive || trainExclusive) {
      return { needsTransport: true, needsHotel: false, needsTransfers: false };
    }
    if (hotelExclusive) {
      return { needsTransport: false, needsHotel: true, needsTransfers: false };
    }
    return { needsTransport: true, needsHotel: true, needsTransfers: true };
  }

  // ── FIX 4: _adjustParams handles destination switch + origin preservation ──
  _adjustParams(previousParams, intent) {
    const adjusted    = { ...previousParams };
    delete adjusted._missingFields; delete adjusted._freshScore; delete adjusted._parsedBy; delete adjusted._confidence;
    const { adjustments } = intent;

    if (adjustments.budget         !== undefined) adjusted.budget         = adjustments.budget;
    if (adjustments.nights         !== undefined) adjusted.nights         = adjustments.nights;
    if (adjustments.passengers     !== undefined) adjusted.passengers     = adjustments.passengers;
    if (adjustments.transportMode  !== undefined) adjusted.transportMode  = adjustments.transportMode;
    if (adjustments.seatPreference !== undefined) adjusted.seatPreference = adjustments.seatPreference;
    if (adjustments.timePreference !== undefined) adjusted.timePreference = adjustments.timePreference;
    if (adjustments.preferredTransportProvider !== undefined) adjusted.preferredTransportProvider = adjustments.preferredTransportProvider;
    if (adjustments.requestedModes) {
      adjusted.requestedModes        = adjustments.requestedModes;
      adjusted.outboundTransportMode = adjustments.outboundTransportMode;
      adjusted.returnTransportMode   = null;
      adjusted.transportMode         = undefined;
      adjusted.wantsTrain            = !!adjustments.wantsTrain;
    }

        if (adjustments.dates) {
      const { departureDate, returnDate, approx } = adjustments.dates;
      const nights = returnDate ? diffDays(departureDate, returnDate) : (adjusted.nights || 7);
      adjusted.departureDate     = departureDate;
      adjusted.nights            = nights;
      adjusted.returnDate        = returnDate || this._addDaysStr(departureDate, nights);
      adjusted._datesWereAssumed = false;
      adjusted._changeNote =
        `Moved your trip to ${this._formatDateHuman(adjusted.departureDate)} – ${this._formatDateHuman(adjusted.returnDate)} (${nights} nights)` +
        (approx ? ` — I picked that date for your month, tell me if you meant another.` : '.');
    } else if (adjustments.nights !== undefined && adjusted.departureDate) {
      adjusted.returnDate = this._addDaysStr(adjusted.departureDate, adjustments.nights);
    }

    if (adjustments.destination !== undefined) {
      adjusted.destination     = adjustments.destination;
      adjusted.destinationCode = undefined;

      if (adjustments._keepOrigin) {
        // Destination switch: keep origin, clear only destination-specific state
        // Origin stays exactly as it was in previousParams
        adjusted._awaitingHotelFollowUp = undefined;
        adjusted._lastFlightPackages    = undefined;
        // Keep departureDate and nights — user probably wants same dates
      } else {
        // Full destination change: clear date/hotel state
        adjusted.departureDate          = null;
        adjusted.returnDate             = null;
        adjusted.nights                 = null;
        adjusted._awaitingHotelFollowUp = undefined;
        adjusted._lastFlightPackages    = undefined;
      }
    }

    return adjusted;
  }

  _normalize(text) {
    return String(text || "").toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
  }

  _matchesDestination(item, destination) {
    if (!destination) return true;
    const search   = this._normalize(destination);
    const combined = this._normalize(`${item.destination || ""} ${item.location || ""} ${item.city || ""} ${item.country || ""} ${item.name || ""} ${item.hotel_name || ""} ${item.provider || ""} ${item.route || ""} ${item.notes || ""}`);
    if (combined.includes(search)) return true;
    return search.split(" ").some(word => word.length > 2 && combined.includes(word));
  }

  _matchesFlightDestination(flight, destination) {
    if (!destination) return true;
    const search    = this._normalize(destination);
    const flightDest = this._normalize(flight.destination || "");
    if (flightDest.includes(search)) return true;
    return search.split(" ").some(word => word.length > 2 && flightDest.includes(word));
  }

  static REGIONAL_HUBS = ['nairobi', 'mombasa', 'kampala', 'dar es salaam', 'addis ababa', 'kigali'];

  async _resolveDestinationAccess(destination) {
    if (!destination) return null;
    try {
      return await destinationIntel.resolve(destination);
    } catch (err) {
      logger.warn('DestinationIntel resolution failed — falling back to direct-airport assumption', { destination, error: err.message });
      return null;
    }
  }

  async _searchFlightsWithHubFallback(tripParams, leg = 'outbound', destinationAccess = null) {
    const direct = await this._searchFlights(tripParams, leg, destinationAccess);
    if (direct.length > 0) return { results: direct, connectsVia: null, connectingLegBookable: true };

    const origin      = ((leg === 'return' ? tripParams.destination : tripParams.origin) || '').toLowerCase();
    const destination = ((leg === 'return' ? tripParams.origin      : tripParams.destination) || '').toLowerCase();
    const candidateHubs = OrchestrationEngine.REGIONAL_HUBS.filter(hub => hub !== origin && hub !== destination);

    const fromHubResults = await Promise.all(
      candidateHubs.map((hub) => {
        const hubToDestParams = leg === 'return' ? { ...tripParams, destination: hub, origin: tripParams.destination } : { ...tripParams, origin: hub };
        return this._searchFlights(hubToDestParams, leg, destinationAccess)
          .then(results => ({ hub, results }))
          .catch(err => { logger.error('Hub fallback leg search failed', { hub, leg, error: err.message }); return { hub, results: [] }; });
      })
    );

    const winner = fromHubResults.find(r => r.results.length > 0);
    if (winner) {
      const originToHubParams = leg === 'return' ? { ...tripParams, origin: tripParams.destination, destination: winner.hub } : { ...tripParams, destination: winner.hub };
      const legToHub = await this._searchFlights(originToHubParams, leg);
      console.log(`HUB FALLBACK (${leg}): ${origin} -> ${winner.hub} -> ${destination} | toHub: ${legToHub.length}, fromHub: ${winner.results.length}`);
      return { results: winner.results, connectsVia: winner.hub, connectingLegBookable: legToHub.length > 0 };
    }

    return { results: [], connectsVia: null, connectingLegBookable: true };
  }

  async _searchFlights(tripParams, leg = 'outbound', destinationAccess = null) {
    const searchOrigin      = leg === 'return' ? tripParams.destination : tripParams.origin;
    const searchDestination = leg === 'return' ? tripParams.origin      : tripParams.destination;

    if (!searchOrigin || !searchDestination) {
      logger.warn('_searchFlights: skipping — origin or destination is null', {
        leg, origin: searchOrigin, destination: searchDestination,
      });
      return [];
    }

    const mode = leg === 'return'
      ? (tripParams.returnTransportMode || tripParams.outboundTransportMode || tripParams.transportMode || 'flight')
      : (tripParams.outboundTransportMode || tripParams.transportMode || 'flight');
    if (mode === 'bus' || mode === 'train') return [];

    let effectiveOrigin      = searchOrigin;
    let effectiveDestination = searchDestination;

    let hubLanding = null;
    const airAccess = destinationAccess?.accessByMode?.air;
    if (airAccess?.hubName && (airAccess.transferRequired || !airAccess.directService)) {
      hubLanding = { name: airAccess.hubName, code: airAccess.hubCode || null, distanceKm: airAccess.transferDistanceKm || null, realDestination: tripParams.destination };
      if (leg === 'return') effectiveOrigin = airAccess.hubName;
      else effectiveDestination = airAccess.hubName;
    } else if (airAccess && !airAccess.hubName && !airAccess.directService) {
      logger.info('DestinationIntel: no air route known for destination, skipping flight search', { destination: tripParams.destination, leg });
      return [];
    }

    let searchDate = leg === 'return' ? tripParams.returnDate : tripParams.departureDate;
    if (!searchDate) {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      searchDate = tomorrow.toISOString().split('T')[0];
      console.log(`[FLIGHT FALLBACK] No date for ${leg} — using ${searchDate}`);
    }

    let failed = false;
    const results = [];

    try {
      const flightParams = {
        origin:         effectiveOrigin,
        destination:    effectiveDestination,
        departureDate:  searchDate,
        returnDate:     null,
        passengers:     tripParams.passengers || 1,
        cabinClass:     tripParams.cabinClass || tripParams.transportClass || 'economy',
        tripType:       'one_way',
        timePreference: null,
        children:       tripParams.children || 0,
        childAges:      Array.isArray(tripParams.childAges) ? tripParams.childAges : [],
        channel:        tripParams._channel || 'engine',
      };

      const sendFn = (tripParams._channel === 'whatsapp' && tripParams._sendWhatsApp)
        ? tripParams._sendWhatsApp
        : null;

      const cacheResult = await cachedSearch.flights({ ...flightParams, bypassCache: !!tripParams.bypassCache }, sendFn);
        failed = !!cacheResult.searchFailed;
      const liveFlights = cacheResult.results || [];

      logger.info(`CachedSearch flights (${leg})`, {
        route:     `${effectiveOrigin}->${effectiveDestination}`,
        count:     liveFlights.length,
        fromCache: cacheResult.fromCache,
        cacheAge:  cacheResult.cacheAge,
      });

      results.push(...(hubLanding ? liveFlights.map(f => ({ ...f, hubLanding })) : liveFlights));
    } catch (err) {
      logger.error(`Flight search failed (${leg})`, { error: err.message });
      failed = true;
    }

if (failed) results.searchFailed = true;

    console.log(`ALL FLIGHTS (${leg}):`, results.length);
    return results;
  }

  _busEligibleForLeg(tripParams, leg, destinationAccess) {
    const explicitLegMode = leg === 'return'
      ? (tripParams.returnTransportMode || tripParams.outboundTransportMode || tripParams.transportMode || null)
      : (tripParams.outboundTransportMode || tripParams.transportMode || null);
    const mode = explicitLegMode || 'flight';
    const busAccess = destinationAccess?.accessByMode?.bus;
    const isDestinationIntelDirectRoute = busAccess?.directService === true;
    const canBypassOnKnownRoute = explicitLegMode === null && isDestinationIntelDirectRoute;
    return !((mode === 'flight' || mode === 'train') && !canBypassOnKnownRoute);
  }

  async _searchBuses(tripParams, leg = 'outbound', destinationAccess = null) {
    const busOrigin = ((leg === 'return' ? tripParams.destination : tripParams.origin) || '').toLowerCase().trim();
    const busDest   = ((leg === 'return' ? tripParams.origin : tripParams.destination) || '').toLowerCase().trim();

    if (!busOrigin || !busDest) {
      logger.warn('_searchBuses: skipping — origin or destination is null', { leg, busOrigin, busDest });
      return [];
    }

    const eaCities  = OrchestrationEngine.EA_BUS_CITIES;
    const eitherCityIsEA = [...eaCities].some(c => busOrigin.includes(c) || busDest.includes(c));
    if (!eitherCityIsEA) { logger.info('IABIRI: skipping bus search — neither city is in EA network', { busOrigin, busDest }); return []; }
    if (!this._busEligibleForLeg(tripParams, leg, destinationAccess)) return [];

    const explicitLegMode = leg === 'return'
      ? (tripParams.returnTransportMode || tripParams.outboundTransportMode || tripParams.transportMode || null)
      : (tripParams.outboundTransportMode || tripParams.transportMode || null);
    const mode = explicitLegMode || 'flight';

    const busRoutes = [
      ['nairobi', 'mombasa'], ['nairobi', 'kampala'], ['nairobi', 'dar es salaam'],
      ['nairobi', 'kigali'], ['mombasa', 'dar es salaam'], ['nairobi', 'arusha'],
      ['nairobi', 'kisumu'], ['nairobi', 'nakuru'], ['nairobi', 'eldoret'],
      ['mombasa', 'nairobi'], ['kisumu', 'nairobi'], ['nakuru', 'nairobi'],
    ];

    const searchOrigin      = leg === 'return' ? tripParams.destination : tripParams.origin;
    const searchDestination = leg === 'return' ? tripParams.origin      : tripParams.destination;
    const searchDate        = leg === 'return' ? tripParams.returnDate  : tripParams.departureDate;

    const o = (searchOrigin      || '').toLowerCase();
    const d = (searchDestination || '').toLowerCase();

    const isKnownBusRoute = busRoutes.some(([a, b]) => (o.includes(a) && d.includes(b)) || (o.includes(b) && d.includes(a)));
    const busAccess = destinationAccess?.accessByMode?.bus;
    const isDestinationIntelDirectRoute = busAccess?.directService === true;
    const isBusRoute = isKnownBusRoute || isDestinationIntelDirectRoute;

    if (!isBusRoute && mode !== 'bus') return [];
    if (!supplierAdapter || !searchDate) return [];

    const busSearchAs = busAccess?.searchAs || null;
    const iabiriSearchOrigin      = busSearchAs && leg === 'return' ? busSearchAs : searchOrigin;
    const iabiriSearchDestination = busSearchAs && leg !== 'return' ? busSearchAs : searchDestination;

    try {
      const busParams = {
        origin:         iabiriSearchOrigin,
        destination:    iabiriSearchDestination,
        date:           searchDate,
        passengers:     tripParams.passengers || 1,
        timePreference: tripParams.timePreference || null,
        channel:        tripParams._channel || 'engine',
      };

      const sendFn = (tripParams._channel === 'whatsapp' && tripParams._sendWhatsApp)
        ? tripParams._sendWhatsApp
        : null;

      const cacheResult = await cachedSearch.buses(busParams, sendFn);
      const buses       = cacheResult.results || [];

      logger.info(`CachedSearch buses (${leg})`, {
        route:     `${iabiriSearchOrigin}->${iabiriSearchDestination}`,
        count:     buses.length,
        fromCache: cacheResult.fromCache,
      });

      return buses.map(bus => ({
        supplier: bus.supplier || 'iabiri', transportType: 'bus', tripId: bus.tripId, busId: bus.busId, routeId: bus.routeId, token: bus.token, sourceCityId: bus.sourceCityId, destCityId: bus.destCityId, airline: bus.provider, provider: bus.provider, busType: bus.busType, departureTime: bus.departureTime, arrivalTime: bus.arrivalTime, duration: bus.duration,
        origin:      busSearchAs ? this._titleCase(leg === 'return' ? tripParams.destination : tripParams.origin) : bus.origin,
        destination: busSearchAs ? this._titleCase(leg === 'return' ? tripParams.origin : tripParams.destination) : bus.destination,
        routeNote:   busSearchAs ? `This service runs ${this._titleCase(tripParams.origin)} ↔ ${this._titleCase(busSearchAs)} and stops at ${this._titleCase(tripParams.destination)} along the way — request that ${leg === 'return' ? 'boarding' : 'drop-off'} point when you book.` : null,
        price: bus.price, currency: bus.currency || 'KES', availableSeats: bus.availableSeats, totalSeats: bus.totalSeats, amenities: bus.amenities || [], cancellationPolicy: bus.cancellationPolicy || 'Non-refundable', isDelayed: bus.isDelayed || false,
      }));
    } catch (err) {
      logger.error(`bus search failed (${leg})`, { error: err.message });
      return [];
    }
  }

  static STATIC_BUS_OPERATORS = [
    { provider: 'Buscar', busType: null },
    { provider: 'Dreamline', busType: 'Marcopolo G7' },
    { provider: 'Mash', busType: 'Mash Polo' },
  ];

  _staticBusCorridor(tripParams, destinationAccess) {
    const origin = (tripParams.origin      || '').toLowerCase().trim();
    const dest   = (tripParams.destination || '').toLowerCase().trim();
    if ((origin === 'nairobi' && dest === 'mombasa') || (origin === 'mombasa' && dest === 'nairobi')) return { routeOrigin: 'nairobi', routeHub: 'mombasa', stopsAt: null };
    const busAccess = destinationAccess?.accessByMode?.bus;
    if (busAccess?.searchAs === 'malindi') return { routeOrigin: 'nairobi', routeHub: 'malindi', stopsAt: tripParams.destination };
    return null;
  }

  async _searchStaticBusOperators(tripParams, leg = 'outbound', destinationAccess = null) {
    if (!this._busEligibleForLeg(tripParams, leg, destinationAccess)) return [];
    const corridor = this._staticBusCorridor(tripParams, destinationAccess);
    if (!corridor) return [];
    const displayOrigin      = leg === 'return' ? tripParams.destination : tripParams.origin;
    const displayDestination = leg === 'return' ? tripParams.origin      : tripParams.destination;
    return OrchestrationEngine.STATIC_BUS_OPERATORS.map(op => ({
      supplier: 'static_bus_catalog', transportType: 'bus', provider: op.provider, airline: op.provider, busType: op.busType,
      origin: this._titleCase(displayOrigin), destination: this._titleCase(displayDestination),
      departureTime: null, arrivalTime: null, price: null, priceOnRequest: true, currency: 'KES', canBook: false,
      availableSeats: null, totalSeats: null, amenities: [], cancellationPolicy: null, isDelayed: false,
      routeNote: corridor.stopsAt
        ? `${op.provider}${op.busType ? ` (${op.busType})` : ''} runs ${this._titleCase(corridor.routeOrigin)} \u2194 ${this._titleCase(corridor.routeHub)} and stops at ${this._titleCase(corridor.stopsAt)} along the way. Contact ${op.provider} directly to confirm schedule and fare \u2014 live booking here is pending the Travler/IABIRI integration for this route.`
        : `Contact ${op.provider}${op.busType ? ` (${op.busType})` : ''} directly to confirm current schedule and fare \u2014 live booking here is pending the Travler/IABIRI integration for this route.`,
    }));
  }

  async _searchBusesWithStaticFallback(tripParams, leg = 'outbound', destinationAccess = null) {
    const liveResults = await this._searchBuses(tripParams, leg, destinationAccess);
    if (liveResults.length > 0) return liveResults;
    try { return await this._searchStaticBusOperators(tripParams, leg, destinationAccess); }
    catch (err) { logger.warn('Static bus operator catalog fallback failed', { error: err.message }); return []; }
  }

  static SGR_SCHEDULE = [
    { departureTime: '08:00', serviceName: 'SGR Intercounty',               stopsNote: 'Stops at multiple stations along the route' },
    { departureTime: '15:00', serviceName: 'SGR Madaraka Express (Direct)',  stopsNote: 'Stops only at Voi' },
    { departureTime: '22:00', serviceName: 'SGR Madaraka Express (Direct)',  stopsNote: 'Stops only at Voi' },
  ];
  static SGR_FARES            = { economy: 1500, first_class: 4500, premium: 12000 };
  static SGR_STATION_COORDS   = { nairobi: { lat: -1.354561, lng: 36.898430 }, mombasa: { lat: -4.025278, lng: 39.578333 } };
  static BUS_TERMINAL_COORDS  = { mombasa: { lat: -4.0435, lng: 39.6682 } };

  async _searchTrain(tripParams, leg = 'outbound', destinationAccess = null) {
    const mode = leg === 'return'
      ? (tripParams.returnTransportMode || tripParams.outboundTransportMode || tripParams.transportMode || null)
      : (tripParams.outboundTransportMode || tripParams.transportMode || null);
    if (mode === 'flight' || mode === 'bus') return [];

    let hubLanding = null;
    const trainAccess = destinationAccess?.accessByMode?.train;
    if (trainAccess?.hubName && (trainAccess.transferRequired || !trainAccess.directService)) {
      hubLanding = { name: trainAccess.hubName, code: null, distanceKm: trainAccess.transferDistanceKm || null, realDestination: tripParams.destination };
    }

    const effectiveDestination = hubLanding ? hubLanding.name : tripParams.destination;
    const o = (tripParams.origin || '').toLowerCase().trim();
    const d = (effectiveDestination || '').toLowerCase().trim();
    const isSgrCorridor = (o === 'nairobi' && d === 'mombasa') || (o === 'mombasa' && d === 'nairobi');
    if (!isSgrCorridor) return [];

    const explicitTrainRequest = mode === 'train' || !!tripParams.trainClass || !!tripParams.wantsTrain;
    const isBudgetSearch = tripParams.budget === 'low';
    if (!explicitTrainRequest && !isBudgetSearch) return [];

    const classesToShow = (tripParams.trainClass && tripParams.trainClass !== 'sgr') ? [tripParams.trainClass] : ['economy'];
    const searchDate    = leg === 'return' ? tripParams.returnDate : tripParams.departureDate;
    const displayOrigin      = leg === 'return' ? effectiveDestination : tripParams.origin;
    const displayDestination = leg === 'return' ? tripParams.origin    : effectiveDestination;

    const entries = [];
    for (const schedule of OrchestrationEngine.SGR_SCHEDULE) {
      for (const cls of classesToShow) {
        const fare = OrchestrationEngine.SGR_FARES[cls];
        if (!fare) continue;
        entries.push({ supplier: 'sgr_static', transportType: 'train', origin: this._titleCase(displayOrigin), destination: this._titleCase(displayDestination), departureTime: schedule.departureTime, arrivalTime: null, serviceName: schedule.serviceName, stopsNote: schedule.stopsNote, trainClass: cls, price: fare, currency: 'KES', canBook: false, travelDate: searchDate, hubLanding });
      }
    }
    return entries;
  }

  async _searchHotels(tripParams) {
    const results = [];
    let checkIn = tripParams.hotelCheckIn || tripParams.departureDate;
    if (!checkIn) {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      checkIn = tomorrow.toISOString().split('T')[0];
      console.log(`[HOTEL FALLBACK] No departureDate — using ${checkIn}`);
    }

    try {
      const nights   = tripParams.nights || 1;
      const checkOut = tripParams.hotelCheckIn ? this._addDaysStr(checkIn, nights) : (tripParams.returnDate || this._addDaysStr(checkIn, nights));

      const hotelParams = {
        destination: tripParams.destination,
        checkIn,
        checkOut,
        nights,
        adults:     tripParams.adults != null ? tripParams.adults : (tripParams.passengers || 1),
        children:   tripParams.children || 0,
        childAges:  Array.isArray(tripParams.childAges) ? tripParams.childAges : [],
        passengers: tripParams.passengers || 1,
        budget:     tripParams.budget     || null,
        rooms:      tripParams.rooms      || 1,
        roomType:   tripParams.roomType   || null,
        channel:    tripParams._channel   || 'engine',
      };

      const sendFn = (tripParams._channel === 'whatsapp' && tripParams._sendWhatsApp)
        ? tripParams._sendWhatsApp
        : null;

            const cacheResult = await cachedSearch.hotels({ ...hotelParams, bypassCache: !!tripParams.bypassCache }, sendFn);
      const liveHotels  = cacheResult.results || [];

      logger.info('CachedSearch hotels', {
        destination: tripParams.destination,
        count:       liveHotels.length,
        fromCache:   cacheResult.fromCache,
        cacheAge:    cacheResult.cacheAge,
      });

      results.push(...liveHotels);
    } catch (err) {
      logger.error('Hotel search failed', { error: err.message });
    }

    let finalHotels = results;
    if (tripParams.budget || tripParams.budgetKES) {
      finalHotels = await this._filterHotelsByBudget(finalHotels, tripParams.budget, tripParams.budgetKES);
    }

    if (tripParams.propertyType && finalHotels.length > 0) {
      const pt     = (tripParams.propertyType || '').toLowerCase();
      const byType = finalHotels.filter(h => {
        const name = (h.name        || '').toLowerCase();
        const desc = (h.description || h.category || h.type || '').toLowerCase();
        return name.includes(pt) || desc.includes(pt);
      });
      if (byType.length > 0) {
        logger.info('PropertyType filter applied', { propertyType: pt, before: finalHotels.length, after: byType.length });
        finalHotels = byType;
      } else {
        logger.info('PropertyType filter found no matches — returning all hotels', { propertyType: pt });
      }
    }

    console.log("MATCHED HOTELS:", finalHotels.length);
    return finalHotels;
  }

  async _filterHotelsByBudget(hotels, budget, budgetKES = null) {
    if (budgetKES && budgetKES > 0) {
      const hotelCeiling = Math.round(budgetKES * 0.6);
      const withKESPrice = await Promise.all(hotels.map(async h => {
        const rawPrice = Number(h.pricePerNight ?? h.price_per_night ?? h.price ?? 0);
        const kesPrice = await toKES(rawPrice, h.currency || 'KES');
        return { hotel: h, kesPrice };
      }));
      const filtered = withKESPrice
        .filter(({ kesPrice }) => kesPrice <= hotelCeiling)
        .map(({ hotel }) => hotel);
      logger.info('_filterHotelsByBudget: budgetKES ceiling applied', {
        budgetKES, hotelCeiling, before: hotels.length, after: filtered.length,
      });
      return filtered.length > 0 ? filtered : hotels;
    }

    const ranges = { low: { min: 0, max: 8000 }, mid: { min: 5000, max: 20000 }, high: { min: 15000, max: 50000 }, luxury: { min: 40000, max: 9999999 } };
    const range  = ranges[budget];
    if (!range) return hotels;
    const withKESPrice = await Promise.all(hotels.map(async h => {
      const rawPrice = Number(h.pricePerNight ?? h.price_per_night ?? h.price ?? 0);
      const kesPrice = await toKES(rawPrice, h.currency || 'KES');
      return { hotel: h, kesPrice };
    }));
    const filtered = withKESPrice.filter(({ kesPrice }) => kesPrice >= range.min && kesPrice <= range.max).map(({ hotel }) => hotel);
    return filtered.length > 0 ? filtered : hotels;
  }

  async _buildTransferLegs(tripParams, transport, hotel = null) {
    if (!transport) return [];
    const mode       = (transport.transportType || 'flight').toLowerCase();
    const originCity = tripParams.origin || 'Nairobi';
    const destCity   = tripParams.destination || transport.destination || 'your destination';
    const hubCity    = transport.hubLanding?.name || destCity;

    let originHub, destHub;
    if (mode === 'bus') { originHub = `${this._titleCase(originCity)} Bus Station`; destHub = `${this._titleCase(hubCity)} Bus Station`; }
    else if (mode === 'train') { originHub = `${this._titleCase(originCity)} Train Station`; destHub = `${this._titleCase(hubCity)} Train Station`; }
    else { originHub = transport.originAirport || `${this._titleCase(originCity)} Airport`; destHub = transport.destAirport || `${this._titleCase(hubCity)} Airport`; }

    const rate = await this._getTransferRate(tripParams);

    let fromType = null, fromCode = null;
    if (mode === 'flight' && transport.destIata) { fromType = 'IATA'; fromCode = transport.destIata; }
    else if (mode === 'train') { const sc = OrchestrationEngine.SGR_STATION_COORDS[(hubCity || '').toLowerCase()]; if (sc) { fromType = 'GPS'; fromCode = `${sc.lat},${sc.lng}`; } }
    else if (mode === 'bus')   { const tc = OrchestrationEngine.BUS_TERMINAL_COORDS[(hubCity || '').toLowerCase()]; if (tc) { fromType = 'GPS'; fromCode = `${tc.lat},${tc.lng}`; } }

    let liveArrival = null, liveArrivalPriceKES = null;
    if (hotelbedsTransfers && fromType && fromCode && hotel?.latitude != null && hotel?.longitude != null) {
      try {
        const outbound = this._toTransferDateTime(transport.arrivalTime) || this._toTransferDateTime(tripParams.departureDate);
        if (outbound) {
          const results = await hotelbedsTransfers.search({ fromType, fromCode, toType: 'GPS', toCode: `${hotel.latitude},${hotel.longitude}`, outbound, adults: tripParams.adults != null ? tripParams.adults : (tripParams.passengers || 1), children: tripParams.children || 0, infants: 0 });
          const picked  = hotelbedsTransfers.pickCheapest(results);
          if (picked) { liveArrivalPriceKES = await toKES(picked.price, picked.currency || 'EUR'); liveArrival = picked; }
        }
      } catch (err) { logger.warn('Live transfer pricing attempt failed — falling back to static rate', { error: err.message }); }
    }

    const arrivalDescription = transport.hubLanding ? `${destHub} → ${this._titleCase(transport.hubLanding.realDestination)} (road transfer${transport.hubLanding.distanceKm ? `, ~${transport.hubLanding.distanceKm}km` : ''})` : `${destHub} → Hotel`;
    const arrivalDropoff     = transport.hubLanding ? `${this._titleCase(transport.hubLanding.realDestination)} (Hotel)` : 'Hotel';

    return [
      { legType: 'departure', provider: rate?.provider || 'Bodrless Standard Transfer', description: `${this._titleCase(originCity)} → ${originHub}`, pickup: this._titleCase(originCity), dropoff: originHub, price: rate?.price ?? 1500, currency: rate?.currency || 'KES' },
      { legType: 'arrival', provider: liveArrival ? `HolidayTaxis${liveArrival.vehicle ? ' — ' + liveArrival.vehicle : ''}` : (rate?.provider || 'Bodrless Standard Transfer'), description: arrivalDescription, pickup: destHub, dropoff: arrivalDropoff, price: liveArrival ? liveArrivalPriceKES : (rate?.price ?? 1500), currency: 'KES', live: liveArrival ? { supplier: liveArrival.supplier, rateKey: liveArrival.rateKey, transferType: liveArrival.transferType, estimatedMinutes: liveArrival.estimatedMinutes, luggageAllowance: liveArrival.luggageAllowance, cancellationPolicies: liveArrival.cancellationPolicies, originalPrice: liveArrival.price, originalCurrency: liveArrival.currency } : null },
    ];
  }

  _toTransferDateTime(value) {
    if (!value) return null;
    try {
      const d = new Date(value);
      if (isNaN(d.getTime())) return null;
      const pad = n => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch { return null; }
  }

  _titleCase(str) {
    if (!str) return '';
    return String(str).replace(/\b\w/g, c => c.toUpperCase());
  }

  async _getTransferRate(tripParams) {
    const { data, error } = await supabase.from("transfers").select("*").eq("agency_id", tripParams.agencyId);
    if (error) { console.error("TRANSFER RATE ERROR:", error); return null; }
    let rows = data || [];
    if (rows.length === 0) {
      const { data: defaultRows, error: defaultError } = await supabase.from("transfers").select("*").is("agency_id", null);
      if (defaultError) console.error("DEFAULT TRANSFER RATE ERROR:", defaultError);
      else rows = defaultRows || [];
    }
    const matched = rows.find(t => this._matchesDestination(t, tripParams.destination)) || rows[0];
    if (!matched) return null;
    return { provider: matched.provider || matched.name || null, price: Number(matched.price || matched.amount || 1500), currency: matched.currency || 'KES' };
  }

  _formatTransportDisplay(t, fallbackOrigin, fallbackDest) {
    if (!t) return null;
    const base = { transportType: t.transportType || 'flight', airline: t.airline || t.provider || "Transport", flightNumber: t.flightNumber || null, departureTime: t.priceOnRequest ? (t.departureTime || null) : (t.departureTime || "08:00"), arrivalTime: t.priceOnRequest ? (t.arrivalTime || null) : (t.arrivalTime || "12:00"), origin: t.origin || fallbackOrigin, destination: t.destination || fallbackDest, price: t.priceOnRequest ? null : (t.price || 0), priceOnRequest: t.priceOnRequest || false, supplier: t.supplier || 'supabase' };

    if (t.transportType === 'bus') {
      return { ...base, provider: t.provider, busType: t.busType, busId: t.busId, tripId: t.tripId, routeId: t.routeId, token: t.token, sourceCityId: t.sourceCityId, destCityId: t.destCityId, availableSeats: t.availableSeats, totalSeats: t.totalSeats, amenities: t.amenities || [], cancellationPolicy: t.cancellationPolicy, currency: t.currency || 'KES', isDelayed: t.isDelayed || false, canBook: t.canBook !== undefined ? t.canBook : true, policySummary: t.priceOnRequest ? 'Not yet bookable through Bodrless \u2014 contact the operator directly to confirm schedule, fare, and seat availability.' : (t.cancellationPolicy || 'Cancellation policy not specified'), baggageSummary: null, routeNote: t.routeNote || null };
    }

    if (t.transportType === 'train') {
      return { ...base, supplier: t.supplier || 'sgr_static', provider: t.serviceName || 'SGR', trainClass: t.trainClass || null, serviceName: t.serviceName || null, stopsNote: t.stopsNote || null, currency: t.currency || 'KES', canBook: t.canBook || false, hubLanding: t.hubLanding || null, policySummary: t.canBook ? 'Bookable via SGR' : 'Not yet bookable through Bodrless — purchase directly via SGR (Madaraka Express) at the station or their booking portal. Price shown is the standard published fare.', baggageSummary: null };
    }

    return { ...base, seats: t.seats || null, airlineCode: t.airlineCode || null, airlineLogo: t.airlineLogo || null, cabinClass: t.cabinClass || null, checkedBags: t.checkedBags || null, carryOn: t.carryOn || null, stops: t.stops ?? null, duration: t.duration || null, currency: t.currency || 'KES', offerId: t.offerId || null, resultId: t.resultId || null, expiresAt: t.expiresAt || null, canBook: t.canBook || false, canHold: t.canHold || false, isReturn: t.isReturn || false, returnLeg: t.returnLeg || null, passengerIds: t.passengerIds || [], originIata: t.originIata || null, destIata: t.destIata || null, isRefundable: t.isRefundable ?? null, refundPenalty: t.refundPenalty ?? null, refundPenaltyCurrency: t.refundPenaltyCurrency ?? null, requiresInstantPayment: t.requiresInstantPayment ?? null, paymentRequiredBy: t.paymentRequiredBy ?? null, baggageSummary: this._formatBaggageSummary(t.checkedBags, t.carryOn), policySummary: this._formatFlightPolicySummary(t.canBook, t.canHold, t.isRefundable, t.refundPenalty, t.refundPenaltyCurrency), hubLanding: t.hubLanding || null, ...(t.supplier === 'travelport' ? { catalogOfferingsId: t.catalogOfferingsId || null, catalogOfferingId: t.catalogOfferingId || null, productIds: t.productIds || [], contentSource: t.contentSource || null, flightNumbers: t.flightNumbers || null, via: t.via || [], carriers: t.carriers || [], fareBasis: t.fareBasis || null, brandName: t.brandName || null } : {}) }; // TRAVELPORT-WIRING
  }

  _formatBaggageSummary(checkedBags, carryOn) {
    const checked = Number(checkedBags) || 0;
    const carry   = Number(carryOn)     || 0;
    if (checked === 0 && carry === 0) return 'No checked or carry-on baggage included';
    const parts = [];
    if (checked > 0) parts.push(`${checked} checked bag${checked > 1 ? 's' : ''}`);
    if (carry   > 0) parts.push(`${carry} carry-on${carry > 1 ? 's' : ''}`);
    return parts.join(', ');
  }

  _formatFlightPolicySummary(canBook, canHold, isRefundable = null, refundPenalty = null, refundPenaltyCurrency = null) {
    const bookingNote = canHold ? 'Hold available' : canBook ? 'Instant booking only' : 'Booking availability unconfirmed';
    if (isRefundable === true) {
      const penaltyNote = (refundPenalty != null && refundPenalty > 0) ? ` (${refundPenaltyCurrency || ''} ${refundPenalty.toLocaleString()} penalty applies)`.replace('  ', ' ') : ' (no penalty)';
      return `✅ Refundable${penaltyNote} · ${bookingNote}`;
    }
    if (isRefundable === false) return `❌ Non-refundable · ${bookingNote}`;
    return `${bookingNote} · Refund status not confirmed by the airline — check before booking if this matters to you`;
  }

  async _buildPackages({ outboundTransport, returnTransport, hotels, tripParams, intent, connectionInfo }) {
    const scope       = intent?.productScope || { needsTransport: true, needsHotel: true, needsTransfers: true };
    const hasOutbound = outboundTransport.length > 0;
    const hasReturn   = returnTransport.length   > 0;
    const hasHotels   = hotels.length            > 0;

    if (!hasOutbound && !hasHotels) { console.log("NO INVENTORY FOUND"); return []; }

    if (scope.needsTransport && !scope.needsHotel && !scope.needsTransfers) {
      let flightPackages;

      if (hasOutbound && hasReturn) {
        flightPackages = await Promise.all(outboundTransport.map(async (ob, i) => {
          const ret        = returnTransport[i % returnTransport.length];
          const obKES      = await toKES(ob.price,  ob.currency  || 'KES');
          const retKES     = await toKES(ret.price, ret.currency || 'KES');
          const totalPrice = obKES + retKES;
          return {
            packageId: uuidv4(),
            summary: {
              route:          `${tripParams.origin || 'Nairobi'} to ${tripParams.destination}`,
              passengers:     tripParams.passengers || 1,
              nights:         0,
              totalPrice,
              pricePerPerson: Math.round(totalPrice / (tripParams.passengers || 1)),
              currency:       CANONICAL_CURRENCY,
              transportType:  ob.transportType || 'flight',
            },
            transport:       this._formatTransportDisplay(ob,  tripParams.origin,      tripParams.destination),
            returnTransport: this._formatTransportDisplay(ret, tripParams.destination, tripParams.origin),
            hotel:     null,
            transfers: null,
            status:    'available',
            _flightOnly: true,
          };
        }));
      } else {
        const transportList = hasOutbound ? outboundTransport : returnTransport;
        flightPackages = await Promise.all(transportList.map(async t => {
          const totalPrice = await toKES(t.price, t.currency || 'KES');
          return {
            packageId: uuidv4(),
            summary: {
              route:          `${tripParams.origin || 'Nairobi'} to ${tripParams.destination}`,
              passengers:     tripParams.passengers || 1,
              nights:         0,
              totalPrice,
              pricePerPerson: Math.round(totalPrice / (tripParams.passengers || 1)),
              currency:       CANONICAL_CURRENCY,
              transportType:  t.transportType || 'flight',
            },
            transport:       this._formatTransportDisplay(t, tripParams.origin, tripParams.destination),
            returnTransport: null,
            hotel:     null,
            transfers: null,
            status:    'available',
            _flightOnly: true,
          };
        }));
      }

      return flightPackages;
    }

    const packages  = [];
    const maxItems  = Math.max(scope.needsTransport ? outboundTransport.length : 0, scope.needsHotel ? hotels.length : 0, 1);

    const built = await Promise.all(
      Array.from({ length: maxItems }, (_, i) => i).map(async (i) => {
        const ob    = hasOutbound && scope.needsTransport ? outboundTransport[i % outboundTransport.length] : null;
        const ret   = hasReturn   && scope.needsTransport ? returnTransport[i % returnTransport.length]    : null;
        const hotel = hasHotels   && scope.needsHotel     ? hotels[i % hotels.length]                      : null;
        if (!ob && !hotel) return null;

        const nights               = tripParams.nights || 1;
        const transferLegs         = scope.needsTransfers ? await this._buildTransferLegs(tripParams, ob, hotel) : [];
        const transferTotal        = transferLegs.reduce((sum, leg) => sum + (leg.price || 0), 0);
        const transferCurrency     = transferLegs[0]?.currency || 'KES';
        const obAmount             = ob?.priceOnRequest  ? 0 : ob?.price;
        const retAmount            = ret?.priceOnRequest ? 0 : ret?.price;
        const hasPriceOnRequestLeg = !!(ob?.priceOnRequest || ret?.priceOnRequest);

        const totalPrice = await sumToKES([
          { amount: obAmount,                             currency: ob?.currency    || 'KES' },
          { amount: retAmount,                            currency: ret?.currency   || 'KES' },
          { amount: (hotel?.pricePerNight || 0) * nights, currency: hotel?.currency || 'KES' },
          { amount: transferTotal,                        currency: transferCurrency },
        ]);

        return {
          packageId: uuidv4(),
          summary: { route: `${tripParams.origin || 'Anywhere'} to ${tripParams.destination}`, passengers: tripParams.passengers, nights: tripParams.nights || 0, totalPrice, pricePerPerson: Math.round(totalPrice / (tripParams.passengers || 1)), currency: CANONICAL_CURRENCY, mealPlan: tripParams.mealPlan || hotel?.mealPlan || null, seatPreference: tripParams.seatPreference || null, transportType: ob?.transportType || 'none', priceCaveat: hasPriceOnRequestLeg ? "This total excludes the fare for the bus operator shown below \u2014 contact them directly to confirm price, then add it to this total." : null, occupancy: { adults: tripParams.adults != null ? tripParams.adults : (tripParams.passengers || 1), children: tripParams.children || 0, childAges: Array.isArray(tripParams.childAges) ? tripParams.childAges : [], checkIn: tripParams.departureDate || null, checkOut: tripParams.returnDate || null, nights: tripParams.nights || 0 } },
          transport:       this._formatTransportDisplay(ob,  tripParams.origin,      tripParams.destination),
          returnTransport: this._formatTransportDisplay(ret, tripParams.destination, tripParams.origin),
          hotel, transfers: transferLegs,
          connectionAdvisory: this._buildConnectionAdvisory(tripParams, connectionInfo),
          hubTransferNote: ob?.hubLanding ? `This trip ${ob.transportType === 'train' ? 'arrives at' : 'flies into'} ${this._titleCase(ob.hubLanding.name)} — the road transfer to ${this._titleCase(ob.hubLanding.realDestination)} is included below.` : null,
          status: "available",
        };
      })
    );

    packages.push(...built.filter(Boolean));
    return packages;
  }

  _buildConnectionAdvisory(tripParams, connectionInfo) {
    if (!connectionInfo) return null;
    const outboundNote = (connectionInfo.outbound?.connectsVia && !connectionInfo.outbound?.connectingLegBookable) ? `You'll need to arrange your own way from ${this._titleCase(tripParams.origin)} to ${this._titleCase(connectionInfo.outbound.connectsVia)} first (no direct flight/bus available) — then the booked leg below covers ${this._titleCase(connectionInfo.outbound.connectsVia)} to ${this._titleCase(tripParams.destination)}.` : null;
    const returnNote   = (connectionInfo.return?.connectsVia  && !connectionInfo.return?.connectingLegBookable)  ? `On your return, you'll need to arrange your own way from ${this._titleCase(connectionInfo.return.connectsVia)} back to ${this._titleCase(tripParams.origin)} after your booked flight lands.` : null;
    if (!outboundNote && !returnNote) return null;
    return [outboundNote, returnNote].filter(Boolean).join(' ');
  }

  async _searchAlternativeDates(tripParams, sessionId) {
    const offsets = [3, 7, 14];
    const results = [];
    for (const offset of offsets) {
      try {
        const altDep    = this._addDaysStr(tripParams.departureDate, offset);
        const nights    = tripParams.nights || 7;
        const altRet    = this._addDaysStr(altDep, nights);
        const altParams = { ...tripParams, departureDate: altDep, returnDate: altRet, _datesWereAssumed: false, _isAltDateSearch: true };
        const [outbound, hotels] = await Promise.all([this._searchFlightsWithHubFallback(altParams, 'outbound'), this._searchHotels(altParams)]);
        if (outbound.results.length > 0 || hotels.length > 0) {
          const packages = await this._buildPackages({ outboundTransport: this._dedupeEquivalentFlights(outbound.results), returnTransport: [], hotels, tripParams: altParams, intent: { productScope: { needsTransport: true, needsHotel: true, needsTransfers: true } }, connectionInfo: { outbound: { connectsVia: outbound.connectsVia, connectingLegBookable: outbound.connectingLegBookable }, return: { connectsVia: null, connectingLegBookable: true } } });
          if (packages.length > 0) { results.push({ departureDate: altDep, returnDate: altRet, packages: packages.slice(0, 3) }); break; }
        }
      } catch (err) {
        logger.warn('_searchAlternativeDates: attempt failed', { offset, error: err.message });
      }
    }
    return results;
  }

    _formatDateHuman(dateStr) {
    if (!dateStr) return null;
    try {
      const d = new Date(dateStr + 'T00:00:00');
      const opts = { weekday: 'short', day: 'numeric', month: 'short' };
      if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
      return d.toLocaleDateString('en-GB', opts);
    } catch { return dateStr; }
  }

  _parseDateAnswer(text) {
    return parseDateExpression(text)?.departureDate || null;
  }

 _validateTripParams(params) {
    if (!params.destination) throw new Error("Missing destination");
  }

  _ensureFutureDates(p) {
    const today = new Date().toISOString().slice(0, 10);
    if (p.departureDate && p.departureDate < today) {
      const old = p.departureDate;
      const n = p.nights || (p.returnDate ? diffDays(old, p.returnDate) : 7);
      p.departureDate = rollForward(old);
      p.nights = n;
      p.returnDate = this._addDaysStr(p.departureDate, n);
      p._changeNote = `${this._formatDateHuman(old)} has passed, so I searched ${this._formatDateHuman(p.departureDate)} instead.`;
    }
  }
}

module.exports = new OrchestrationEngine();
