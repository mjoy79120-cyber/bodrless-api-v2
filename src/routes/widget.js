const express = require('express');
const router  = express.Router();

router.get('/', (req, res) => {
  const hex   = (v, d) => /^#?[0-9a-f]{6}$/i.test(v || '') ? '#' + v.replace('#', '') : d;
  const clean = (v, d, n = 60) => v ? String(v).replace(/[<>"'`\\${}]/g, '').slice(0, n) : d;

  const mode        = req.query.mode || 'agency';
  const isHotelMode = mode === 'hotel_direct';
  const rawKey      = req.query.key || (isHotelMode ? 'sarova' : 'epic-travels');
  const agencyKey   = /^[a-z0-9_-]{1,40}$/i.test(rawKey) ? rawKey : 'epic-travels';
  const agencyName  = clean(req.query.name, isHotelMode ? 'Sarova Hotels' : 'Epic Travels', 40);
  const embedTarget = req.query.embed ? String(req.query.embed).replace(/[^\w-]/g, '') : null;
  const apiBase     = process.env.API_BASE_URL || 'https://bodrless-api-v2.onrender.com';

  const theme   = req.query.theme === 'dark' ? 'dark' : 'light';
  const primary = hex(req.query.primary, agencyKey === 'epic-travels' ? '#202038' : '#1E2A5E');
  const accent  = hex(req.query.accent,  agencyKey === 'epic-travels' ? '#E03020' : '#B8964A');
  const CFG = {
    name:  agencyName,
    theme,
    logo:  /^https:\/\//.test(req.query.logo || '') ? String(req.query.logo).slice(0, 300) : '',
    title: clean(req.query.title, 'Welcome to ' + agencyName, 80),
    intro: clean(req.query.intro, 'Where would you like to go?', 120),
    chips: (req.query.chips ? String(req.query.chips).split('|') : [
      'Nairobi to Zanzibar', 'Cape Town 5 nights', 'Masai Mara safari', 'Kigali, Rwanda'
    ]).map(c => clean(c, '', 40)).filter(Boolean).slice(0, 6),
    greetingMode: isHotelMode ? 'concierge' : (req.query.mode === 'safari' ? 'safari' : 'travel'),
  };

  if (isHotelMode && !req.query.key) {
    console.warn('[BODRLESS] hotel_direct widget loaded without ?key= — defaulting to sarova');
  }

  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');

  // ── STYLES ──────────────────────────────────────────────────────────────
  const styles = `
#bodrless-widget-root{--et-navy:${primary};--et-gold:${accent};--et-red:#C0392B;--et-white:#FFFFFF;--et-cream:#F7F5F1;--et-border:#E7E2D9;--et-muted:#8B857C;--et-green:#27ae60;--et-ink:#1B2240;}
#bodrless-chat{background:var(--et-white);z-index:999999;display:none;flex-direction:column;border-radius:20px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.18);font-family:'Inter',system-ui,Arial,sans-serif;-webkit-font-smoothing:antialiased;}
#bodrless-chat.open{display:flex;}
#bodrless-chat.floating{position:fixed;bottom:90px;right:24px;width:480px;height:min(680px,calc(100vh - 120px));}
#bodrless-chat.embedded{position:relative;width:100%;height:min(720px,calc(100vh - 40px));min-height:520px;}
@media(max-width:560px){#bodrless-chat.floating{width:calc(100vw - 16px);right:8px;bottom:80px;height:calc(100vh - 100px);}}
@keyframes bounce{0%,60%,100%{transform:translateY(0);opacity:.5;}30%{transform:translateY(-5px);opacity:1;}}
@keyframes et-nudge{0%,100%{transform:translateY(0);}50%{transform:translateY(-5px);}}
#et-header{background:var(--et-navy);padding:16px 20px;display:flex;align-items:center;justify-content:space-between;flex-shrink:0;}
#et-header-left{display:flex;align-items:center;gap:12px;}
#et-header-text h3{font-size:14px;color:white;margin:0 0 1px 0;font-weight:600;}
#et-header-text p{font-size:10px;color:rgba(255,255,255,0.5);margin:0;letter-spacing:1px;text-transform:uppercase;}
#et-close{background:rgba(255,255,255,0.08);border:none;color:rgba(255,255,255,0.7);width:28px;height:28px;border-radius:50%;cursor:pointer;font-size:14px;display:flex;align-items:center;justify-content:center;}
#et-close:hover{background:rgba(255,255,255,0.18);}
#bodrless-messages{flex:1;padding:20px 16px;overflow-y:auto;display:flex;flex-direction:column;gap:12px;background:var(--et-cream);}
/* [flexfix] children of the chat column keep their height */
#bodrless-messages > *{flex-shrink:0;}
.msg{padding:11px 15px;border-radius:16px;max-width:82%;font-size:13.5px;line-height:1.55;}
.user{background:var(--et-navy);color:white;margin-left:auto;border-bottom-right-radius:4px;}
.bot{background:var(--et-white);color:#2A2A2A;border:1px solid var(--et-border);border-bottom-left-radius:4px;box-shadow:0 1px 4px rgba(0,0,0,0.05);}
.typing{background:var(--et-white);border:1px solid var(--et-border);padding:12px 16px;border-radius:16px;display:flex;align-items:center;gap:10px;width:fit-content;max-width:82%;}
.typing-dots{display:flex;gap:5px;align-items:center;flex-shrink:0;}
.typing-dots span{width:6px;height:6px;background:var(--et-navy);border-radius:50%;animation:bounce 1.2s infinite;}
.typing-dots span:nth-child(2){animation-delay:0.2s;background:var(--et-gold);}
.typing-dots span:nth-child(3){animation-delay:0.4s;}
.typing-label{font-size:12.5px;color:var(--et-muted);font-style:italic;transition:opacity 0.25s ease;}
.et-welcome{background:var(--et-white);border-radius:14px;padding:20px;border:1px solid var(--et-border);}
.et-welcome-eyebrow{font-size:10px;font-weight:600;letter-spacing:3px;text-transform:uppercase;color:var(--et-gold);margin-bottom:10px;}
.et-welcome-title{font-size:18px;font-weight:600;color:var(--et-navy);margin-bottom:8px;line-height:1.3;}
.et-welcome-body{font-size:13px;color:#5A5A5A;line-height:1.65;margin-bottom:18px;}
.et-divider{height:1px;background:var(--et-border);margin:4px 0 16px 0;}
.et-prompts-label{font-size:10px;font-weight:600;letter-spacing:2px;text-transform:uppercase;color:var(--et-muted);margin-bottom:12px;}
.et-starter{width:100%;background:var(--et-cream);border:1px solid var(--et-border);border-radius:12px;padding:14px 16px;text-align:left;cursor:pointer;transition:all 0.2s;margin-bottom:8px;display:block;}
.et-starter:hover{background:var(--et-navy);border-color:var(--et-navy);}
.et-starter:hover .st-title,.et-starter:hover .st-body{color:white;}
.et-starter:hover .st-body{color:rgba(255,255,255,0.7);}
.st-title{font-size:13px;font-weight:600;color:var(--et-navy);margin-bottom:3px;}
.st-body{font-size:12px;color:var(--et-muted);line-height:1.45;}

.leg-section{border:1px solid var(--et-border);border-radius:14px;overflow:hidden;margin-bottom:12px;background:var(--et-white);box-shadow:0 2px 8px rgba(0,0,0,0.05);}
.leg-header{padding:10px 14px;display:flex;align-items:center;justify-content:space-between;cursor:pointer;user-select:none;}
.leg-header.arrival{background:#1E2A5E;}.leg-header.departure{background:#2d3f82;}.leg-header.internal{background:#34495e;}.leg-header.return_stay{background:#2c3e50;}.leg-header.stopover{background:#7f8c8d;}
.leg-header-left{display:flex;align-items:center;gap:10px;}
.leg-icon{font-size:16px;}
.leg-title{font-size:13px;font-weight:700;color:white;}
.leg-subtitle{font-size:10px;color:rgba(255,255,255,0.65);margin-top:1px;}
.leg-status{font-size:11px;font-weight:600;padding:3px 10px;border-radius:20px;}
.leg-status.locked{background:var(--et-green);color:white;}.leg-status.active{background:var(--et-gold);color:white;}.leg-status.pending{background:rgba(255,255,255,0.15);color:rgba(255,255,255,0.7);}
.leg-selected-summary{padding:10px 14px;background:#f0f4ff;border-bottom:1px solid var(--et-border);display:flex;align-items:center;justify-content:space-between;}
.leg-selected-detail{font-size:12px;color:var(--et-navy);font-weight:500;flex:1;}
.leg-change-btn{font-size:11px;color:var(--et-gold);font-weight:600;cursor:pointer;border:none;background:none;padding:4px 8px;border-radius:8px;flex-shrink:0;}
.leg-change-btn:hover{background:rgba(184,150,74,0.1);}
.leg-body{padding:0;}.leg-body.collapsed{display:none;}
.upsell-section{background:var(--et-white);border:1px solid var(--et-border);border-radius:14px;overflow:hidden;margin-top:8px;}
.upsell-section-header{background:linear-gradient(135deg,#1E2A5E,#2d3f82);padding:12px 16px;}
.upsell-section-title{color:white;font-size:13px;font-weight:700;margin-bottom:2px;}
.upsell-section-sub{color:rgba(255,255,255,0.65);font-size:11px;}
.upsell-grid{padding:12px;display:flex;flex-direction:column;gap:8px;}
.upsell-card{border:1px solid var(--et-border);border-radius:12px;padding:12px;background:var(--et-cream);display:flex;align-items:center;justify-content:space-between;gap:10px;}
.upsell-card.selected{border-color:var(--et-green);background:#E8F8EE;}
.upsell-card-left{flex:1;}
.upsell-badge{font-size:10px;font-weight:700;color:var(--et-gold);letter-spacing:0.5px;margin-bottom:4px;text-transform:uppercase;}
.upsell-name{font-size:13px;font-weight:600;color:var(--et-navy);margin-bottom:2px;}
.upsell-desc{font-size:11px;color:var(--et-muted);line-height:1.4;}
.upsell-price{font-size:12px;font-weight:700;color:var(--et-navy);margin-top:4px;}
.upsell-add-btn{background:var(--et-navy);color:white;border:none;padding:7px 14px;border-radius:20px;cursor:pointer;font-size:11px;font-weight:600;flex-shrink:0;transition:all 0.2s;}
.upsell-add-btn:hover{background:var(--et-gold);}
.upsell-add-btn.added{background:var(--et-green);}
.upsell-add-btn.removed{background:var(--et-cream);color:var(--et-navy);border:1.5px solid var(--et-border);}
.transfer-prompt{background:var(--et-white);border:1px solid var(--et-gold);border-radius:14px;padding:14px 16px;margin-top:8px;}
.transfer-prompt h4{font-size:13px;font-weight:700;color:var(--et-navy);margin:0 0 6px 0;}
.transfer-prompt p{font-size:12px;color:var(--et-muted);margin:0 0 10px 0;}
.transfer-options{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px;}
.transfer-option{padding:6px 12px;border-radius:20px;border:1.5px solid var(--et-border);background:var(--et-cream);font-size:12px;cursor:pointer;color:var(--et-navy);transition:all 0.2s;}
.transfer-option.selected{background:var(--et-navy);color:white;border-color:var(--et-navy);}
.transfer-confirm-btn{background:var(--et-gold);color:white;border:none;padding:9px 20px;border-radius:20px;cursor:pointer;font-size:12px;font-weight:600;width:100%;}
.transfer-skip{display:block;text-align:center;font-size:11px;color:var(--et-muted);cursor:pointer;margin-top:8px;background:none;border:none;width:100%;}
.multi-prop-bar{background:var(--et-navy);border-radius:14px;padding:12px 16px;margin-bottom:8px;position:sticky;top:0;z-index:10;}
.multi-prop-bar-title{color:white;font-size:12px;font-weight:700;margin-bottom:8px;}
.multi-prop-slots{display:flex;gap:8px;flex-wrap:wrap;}
.multi-prop-slot{flex:1;min-width:120px;background:rgba(255,255,255,0.08);border:1.5px solid rgba(255,255,255,0.2);border-radius:10px;padding:8px 10px;}
.multi-prop-slot.done{background:rgba(39,174,96,0.2);border-color:var(--et-green);}
.multi-prop-slot-name{font-size:10px;color:rgba(255,255,255,0.6);margin-bottom:3px;}
.multi-prop-slot-status{font-size:12px;font-weight:600;color:white;}
.multi-prop-slot.done .multi-prop-slot-status{color:#6ee8a0;}
.multi-prop-checkout-btn{width:100%;margin-top:10px;padding:11px;border-radius:20px;background:var(--et-gold);color:white;border:none;font-size:13px;font-weight:700;cursor:pointer;display:none;transition:all 0.2s;}
.multi-prop-checkout-btn.visible{display:block;}
.multi-prop-checkout-btn:hover{opacity:0.88;}
.package{background:var(--et-white);border:1px solid var(--et-border);border-radius:14px;overflow:visible;box-shadow:0 2px 12px rgba(0,0,0,0.06);margin-bottom:8px;}
.pkg-header{background:var(--et-navy);padding:10px 14px;display:flex;justify-content:space-between;align-items:center;border-radius:14px 14px 0 0;}
.pkg-title{color:white;font-size:13px;font-weight:600;}
.pkg-route{background:rgba(255,255,255,0.15);color:white;font-size:10px;font-weight:600;padding:3px 8px;border-radius:20px;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.pkg-body{padding:12px 14px;}
.pkg-row{display:flex;flex-direction:column;padding:8px 0;border-bottom:1px solid var(--et-border);}
.pkg-row:last-child{border-bottom:none;}
.pkg-label{font-size:10px;font-weight:700;color:var(--et-gold);text-transform:uppercase;letter-spacing:0.5px;margin-bottom:3px;}
.pkg-name{font-size:13px;font-weight:600;color:var(--et-navy);margin-bottom:2px;}
.pkg-sub{font-size:11px;color:var(--et-muted);line-height:1.4;}
.pkg-footer{padding:10px 14px;background:#FAFAF8;display:flex;justify-content:space-between;align-items:center;border-top:1px solid var(--et-border);border-radius:0 0 14px 14px;}
.pkg-price{font-size:20px;font-weight:700;color:var(--et-navy);line-height:1;}
.pkg-price small{font-size:10px;color:var(--et-muted);display:block;font-weight:400;margin-top:2px;}
.select-btn{background:var(--et-gold);color:white;border:none;padding:10px 20px;border-radius:20px;cursor:pointer;font-size:12px;font-weight:600;transition:opacity 0.2s;}
.select-btn:hover{opacity:0.88;}.select-btn.selected{background:var(--et-green);}.select-btn:disabled{opacity:0.6;cursor:not-allowed;}
.book{background:var(--et-gold);color:white;border:none;padding:10px 20px;border-radius:20px;cursor:pointer;font-size:12px;font-weight:600;letter-spacing:0.3px;transition:opacity 0.2s;}
.book:hover{opacity:0.88;}.book:disabled{opacity:0.6;cursor:not-allowed;}
.trip-summary{background:var(--et-white);border:2px solid var(--et-navy);border-radius:16px;overflow:hidden;margin-top:8px;}
.trip-summary-header{background:var(--et-navy);padding:14px 16px;}
.trip-summary-title{color:white;font-size:15px;font-weight:700;margin-bottom:2px;}
.trip-summary-sub{color:rgba(255,255,255,0.65);font-size:11px;}
.trip-summary-legs{padding:12px 16px;}
.ts-leg{padding:10px 0;border-bottom:1px solid var(--et-border);}
.ts-leg:last-child{border-bottom:none;}
.ts-leg-label{font-size:11px;font-weight:700;color:var(--et-gold);text-transform:uppercase;letter-spacing:0.5px;margin-bottom:6px;}
.ts-leg-detail{font-size:13px;color:var(--et-navy);font-weight:600;margin-bottom:2px;}
.ts-leg-sub{font-size:11px;color:var(--et-muted);}
.ts-leg-price{font-size:13px;font-weight:700;color:var(--et-navy);margin-top:4px;}
.trip-summary-total{padding:12px 16px;background:#f0f4ff;border-top:2px solid var(--et-navy);}
.ts-total-price{font-size:22px;font-weight:700;color:var(--et-navy);}
.ts-total-sub{font-size:11px;color:var(--et-muted);margin-top:2px;}
.deposit-breakdown{background:var(--et-cream);border-radius:10px;padding:12px;margin:10px 0;}
.deposit-row{display:flex;justify-content:space-between;font-size:12px;padding:3px 0;color:#3A3A3A;}
.deposit-row.total{font-weight:700;color:var(--et-navy);font-size:13px;border-top:1px solid var(--et-border);margin-top:6px;padding-top:8px;}
.deposit-row.balance{color:var(--et-muted);}
.summary-actions{padding:12px 16px;display:flex;flex-direction:column;gap:8px;}
.summary-action-btn{width:100%;padding:12px 16px;border-radius:20px;cursor:pointer;font-size:13px;font-weight:600;border:none;transition:all 0.2s;}
.summary-action-btn.primary{background:var(--et-navy);color:white;}
.summary-action-btn.primary:hover{background:var(--et-gold);}
.summary-action-btn.secondary{background:var(--et-cream);color:var(--et-navy);border:1.5px solid var(--et-border);}
.summary-action-btn.secondary:hover{background:var(--et-navy);color:white;border-color:var(--et-navy);}
.restore-banner{background:linear-gradient(135deg,#1E2A5E,#2d3f82);border-radius:14px;padding:14px 16px;color:white;}
.restore-banner h4{font-size:14px;font-weight:700;margin:0 0 6px 0;}
.restore-banner p{font-size:12px;color:rgba(255,255,255,0.75);margin:0 0 12px 0;line-height:1.5;}
.restore-banner-actions{display:flex;gap:8px;}
.restore-btn{flex:1;padding:9px 12px;border-radius:20px;font-size:12px;font-weight:600;cursor:pointer;border:none;}
.restore-btn.yes{background:var(--et-gold);color:white;}.restore-btn.no{background:rgba(255,255,255,0.12);color:white;border:1px solid rgba(255,255,255,0.25);}
.price-nudge{border-radius:10px;padding:10px 12px;margin:4px 0;font-size:12px;line-height:1.5;}
.price-nudge.down{background:#E8F8EE;color:#1B7A3D;border:1px solid #A8D8B8;}
.price-nudge.up{background:#FFF8EC;color:#B05A00;border:1px solid #E8C96D;}
.cancel-policy{display:flex;align-items:center;gap:6px;font-size:11px;padding:8px 10px;border-radius:8px;margin-top:4px;}
.cancel-policy.refundable{background:#E8F8EE;color:#1B7A3D;}.cancel-policy.non-refundable{background:#FFF0F0;color:#A02020;}.cancel-policy.neutral{background:#F0EDE8;color:#5A4A3A;}
.hl{padding:7px 10px;border-radius:8px;font-size:11px;font-weight:600;margin-top:6px;}
.hl-good{background:#E8F8EE;color:#1B7A3D;}.hl-warn{background:#FFF3E0;color:#B05A00;}.hl-neutral{background:#F0EDE8;color:#5A4A3A;}
#bodrless-input-area{display:flex;border-top:1px solid var(--et-border);background:var(--et-white);padding:12px;gap:8px;flex-shrink:0;}
#bodrless-input{flex:1;padding:10px 14px;border:1.5px solid var(--et-border);border-radius:20px;outline:none;font-size:13px;background:var(--et-cream);color:#2A2A2A;font-family:'Inter',Arial,sans-serif;}
#bodrless-input:focus{border-color:var(--et-navy);}
#bodrless-input::placeholder{color:var(--et-muted);font-size:12px;}
#bodrless-send{background:var(--et-navy);color:white;border:none;width:40px;height:40px;border-radius:50%;cursor:pointer;font-size:15px;display:flex;align-items:center;justify-content:center;flex-shrink:0;transition:background 0.2s;}
#bodrless-send:hover{background:var(--et-gold);}
.name-form{background:var(--et-white);border:1px solid var(--et-border);border-radius:14px;padding:16px;margin-top:8px;}
.name-form p{font-size:12px;color:var(--et-navy);margin:0 0 12px 0;font-weight:500;}
.name-input{width:100%;padding:9px 12px;border:1.5px solid var(--et-border);border-radius:10px;outline:none;font-size:12px;color:#2A2A2A;box-sizing:border-box;margin-bottom:10px;font-family:'Inter',Arial,sans-serif;background:var(--et-cream);}
.name-input:focus{border-color:var(--et-navy);}
.dob-row{display:flex;gap:6px;margin-bottom:10px;}
.dob-row select{flex:1;padding:9px 4px;border:1.5px solid var(--et-border);border-radius:10px;outline:none;font-size:12px;color:#2A2A2A;background:white;}
.field-label{font-size:10px;color:var(--et-muted);margin-bottom:4px;font-weight:600;letter-spacing:0.3px;}
.confirm-btn{background:var(--et-navy);color:white;border:none;padding:11px 18px;border-radius:20px;cursor:pointer;font-size:12px;font-weight:600;width:100%;transition:background 0.2s;}
.confirm-btn:hover{background:var(--et-gold);}
.trust-badge{display:flex;align-items:center;justify-content:center;gap:6px;margin-top:10px;font-size:10px;color:var(--et-muted);}
.price-alert{background:#FFF8EC;border:1px solid #E8C96D;border-radius:12px;padding:12px;margin-top:8px;}
.price-alert p{font-size:12px;color:#5A4A1A;margin:0 0 10px 0;line-height:1.5;}
.price-alert-actions{display:flex;gap:8px;}
.price-approve{flex:1;background:var(--et-navy);color:white;border:none;padding:9px 14px;border-radius:20px;cursor:pointer;font-size:12px;font-weight:600;}
.price-cancel{flex:1;background:white;color:var(--et-navy);border:1.5px solid var(--et-border);padding:9px 14px;border-radius:20px;cursor:pointer;font-size:12px;}
.bodrless-powered{text-align:center;padding:8px 0 4px;font-size:10px;color:var(--et-muted);letter-spacing:0.5px;}
.bodrless-powered a{color:var(--et-muted);text-decoration:none;font-weight:600;}
.bodrless-powered a:hover{color:var(--et-navy);}

#bodrless-widget-root{--et-ease:cubic-bezier(.22,1,.36,1);--et-spring:cubic-bezier(.34,1.4,.64,1);}
@keyframes et-rise{from{opacity:0;transform:translateY(10px) scale(.985);}to{opacity:1;transform:translateY(0) scale(1);}}
.msg,.typing,.package,.leg-section,.trip-summary,.et-welcome,.upsell-section,.name-form,.restore-banner,.price-alert,.multi-prop-bar,.et-starter{animation:et-rise .38s var(--et-ease) both;}
.msg.user{transform-origin:bottom right;}
.msg.bot,.typing{transform-origin:bottom left;}

.et-hero h4{animation:et-rise .45s var(--et-ease) both;}
.et-hero p{animation:et-rise .45s .06s var(--et-ease) both;}
.et-chip-grid .et-chip{opacity:0;animation:et-rise .4s var(--et-ease) forwards;}
.et-chip-grid .et-chip:nth-child(1){animation-delay:.10s}
.et-chip-grid .et-chip:nth-child(2){animation-delay:.16s}
.et-chip-grid .et-chip:nth-child(3){animation-delay:.22s}
.et-chip-grid .et-chip:nth-child(4){animation-delay:.28s}
.et-chip-grid .et-chip:nth-child(5){animation-delay:.34s}
.et-chip-grid .et-chip:nth-child(6){animation-delay:.40s}
.et-name-row{animation:et-rise .4s .45s var(--et-ease) both;}

#bodrless-chat{opacity:0;transform:translateY(18px) scale(.96);transform-origin:bottom right;pointer-events:none;transition:opacity .3s var(--et-ease),transform .3s var(--et-ease);}
#bodrless-chat.open{opacity:1;transform:translateY(0) scale(1);pointer-events:auto;}
#bodrless-chat.embedded{transform-origin:center bottom;}

#bodrless-send{transition:transform .16s var(--et-spring),background .2s,filter .2s;}
#bodrless-send:active{transform:scale(.86);}
.et-chip,.et-starter,.et-suggestion,.select-btn,.book,.confirm-btn,.upsell-add-btn,.summary-action-btn,.restore-btn,.transfer-option,.transfer-confirm-btn,.multi-prop-checkout-btn,.price-approve,.price-cancel{transition:transform .16s var(--et-spring),background .2s,border-color .2s,opacity .2s,color .2s,box-shadow .2s;}
.et-chip:active,.et-starter:active,.et-suggestion:active,.select-btn:active,.book:active,.confirm-btn:active,.upsell-add-btn:active{transform:scale(.965);}

.package,.upsell-card{transition:transform .22s var(--et-ease),box-shadow .22s var(--et-ease),border-color .2s,background .2s,opacity .2s;}
.package:hover{transform:translateY(-2px);box-shadow:0 10px 28px rgba(27,34,64,.10);}
.upsell-card:hover{transform:translateY(-1px);box-shadow:0 6px 16px rgba(27,34,64,.08);}

#bodrless-messages::-webkit-scrollbar{width:6px;}
#bodrless-messages::-webkit-scrollbar-thumb{background:var(--et-border);border-radius:3px;}
#bodrless-messages::-webkit-scrollbar-track{background:transparent;}

@media (prefers-reduced-motion:reduce){#bodrless-widget-root *,#bodrless-widget-root *::before,#bodrless-widget-root *::after{animation:none!important;transition:none!important;opacity:1!important;transform:none!important;}}

#et-header{padding:14px 18px;background:var(--et-navy);}
.et-logo{width:40px;height:40px;border-radius:12px;background:#fff;color:var(--et-navy);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:18px;overflow:hidden;flex-shrink:0;}
.et-logo img{width:100%;height:100%;object-fit:contain;padding:4px;box-sizing:border-box;}
#et-header-text h3{font-size:15px;letter-spacing:-.01em;}
#et-header-text p{display:flex;align-items:center;gap:6px;font-size:11px;letter-spacing:0;text-transform:none;color:rgba(255,255,255,.7);}
.et-dot{width:7px;height:7px;border-radius:50%;background:#4ade80;display:inline-block;}

#bodrless-messages{scrollbar-width:thin;scrollbar-color:var(--et-border) transparent;}
.et-hero{margin:auto 0;padding:4px 2px 12px;}
.et-hero h4{font-size:24px;line-height:1.2;letter-spacing:-.02em;margin:0 0 8px;color:var(--et-ink);font-weight:700;}
.et-hero p{font-size:13.5px;line-height:1.55;color:var(--et-muted);margin:0 0 18px;max-width:34ch;}
.et-chip-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;}
.et-chip{background:var(--et-white);border:1px solid var(--et-border);border-radius:12px;padding:12px 14px;font:500 13px/1.3 'Inter',Arial,sans-serif;color:var(--et-ink);text-align:left;cursor:pointer;transition:border-color .15s,transform .15s;}
.et-chip:hover{border-color:var(--et-gold);transform:translateY(-1px);}
.et-chip:focus-visible,#bodrless-send:focus-visible{outline:2px solid var(--et-gold);outline-offset:2px;}
.et-name-row{display:block;margin-top:16px;}
.et-name-input{width:100%;box-sizing:border-box;background:transparent;border:none;border-bottom:1px solid var(--et-border);padding:8px 2px;font:400 13px 'Inter',Arial,sans-serif;color:var(--et-ink);outline:none;}
.et-name-input::placeholder{color:var(--et-muted);}
.et-name-input:focus{border-bottom-color:var(--et-gold);}

.msg{font-size:14px;}
.bot{box-shadow:none;}
#bodrless-input-area{padding:12px 14px 6px;border-top:none;}
#bodrless-input{padding:12px 16px;border:1px solid var(--et-border);font-size:14px;}
#bodrless-input:focus{border-color:var(--et-gold);box-shadow:0 0 0 3px rgba(184,150,74,.18);}
#bodrless-send{background:var(--et-gold);}
#bodrless-send:hover{filter:brightness(1.08);background:var(--et-gold);}
.bodrless-powered{padding:2px 0 10px;background:var(--et-white);}

#bodrless-chat.dark{--et-white:#1a1f33;--et-cream:#12162a;--et-border:rgba(255,255,255,.1);--et-muted:#9aa3b8;--et-ink:#fff;}
.dark .bot,.dark .et-chip{color:#e8eaf2;}
.dark #bodrless-input,.dark .name-input,.dark .dob-row select{background:#12162a;color:#fff;}
.dark .user{background:var(--et-gold);}
.dark .pkg-name,.dark .st-title,.dark .upsell-name,.dark .ts-leg-detail,.dark .ts-leg-price,.dark .ts-total-price,.dark .pkg-price,.dark .deposit-row.total,.dark .leg-selected-detail,.dark .transfer-prompt h4,.dark .name-form p{color:#fff;}
.dark .deposit-row,.dark .transfer-option{color:#c9cfdf;}
.dark .leg-selected-summary,.dark .trip-summary-total,.dark .pkg-footer{background:rgba(255,255,255,.04);}
.dark .upsell-card.selected{background:rgba(39,174,96,.15);}
.dark .hl-neutral,.dark .cancel-policy.neutral{background:rgba(255,255,255,.07);color:#c9cfdf;}
.dark .typing-dots span{background:#fff;}
.dark .typing-dots span:nth-child(2){background:var(--et-gold);}

#bodrless-mic{background:transparent;border:1px solid var(--et-border);width:40px;height:40px;border-radius:50%;cursor:pointer;font-size:16px;flex-shrink:0;color:var(--et-ink);display:flex;align-items:center;justify-content:center;}
#bodrless-mic.rec{background:var(--et-red);border-color:var(--et-red);color:#fff;animation:et-nudge 1s infinite;}
.otp-note{font-size:11px;color:var(--et-muted);text-align:center;margin-top:6px;}
.msg.bot.wish-nudge{background:linear-gradient(135deg,#f0f4ff,#fff);border-color:var(--et-gold);}
.dr-item small{color:var(--et-muted);}
/* ── BODRLESS VISUAL UPGRADE: css ── */
.et-trip-head{border-radius:16px;padding:16px 16px 14px;color:#fff;margin:2px 0 10px;background:linear-gradient(135deg,var(--et-navy) 0%,#2d3f82 60%,var(--et-gold) 170%);position:relative;overflow:hidden;animation:et-rise .4s var(--et-ease) both;}
.et-trip-head::after{content:"";position:absolute;right:-30px;top:-34px;width:140px;height:140px;border-radius:50%;background:rgba(255,255,255,.08);}
.et-trip-eyebrow{font-size:10px;letter-spacing:2px;text-transform:uppercase;opacity:.75;margin-bottom:6px;font-weight:600;}
.et-trip-title{font-size:21px;font-weight:700;letter-spacing:-.02em;line-height:1.2;margin-bottom:10px;position:relative;z-index:1;}
.et-trip-chips{display:flex;flex-wrap:wrap;gap:6px;position:relative;z-index:1;}
.et-trip-chip{background:rgba(255,255,255,.16);border-radius:20px;padding:4px 10px;font-size:11px;font-weight:600;}
.et-hero-img{position:relative;height:150px;background:linear-gradient(135deg,var(--et-navy),#2d3f82);border-radius:14px 14px 0 0;overflow:hidden;}
.et-hero-img img{position:absolute;top:0;left:0;width:100%;height:100%;object-fit:cover;}
.et-hero-img::after{content:"";position:absolute;top:0;left:0;right:0;bottom:0;background:linear-gradient(180deg,rgba(0,0,0,0) 35%,rgba(0,0,0,.62) 100%);pointer-events:none;}
.et-hero-cap{position:absolute;left:12px;right:96px;bottom:10px;z-index:2;color:#fff;font-weight:700;font-size:14px;line-height:1.25;text-shadow:0 1px 6px rgba(0,0,0,.45);}
.et-hero-cap small{display:block;font-weight:500;font-size:11px;opacity:.9;margin-top:2px;}
.et-badge{position:absolute;top:10px;left:10px;z-index:2;background:var(--et-gold);color:#fff;font-size:10px;font-weight:700;letter-spacing:.4px;padding:4px 9px;border-radius:20px;text-transform:uppercase;box-shadow:0 2px 8px rgba(0,0,0,.25);}
.et-pin-btn{position:absolute;right:10px;bottom:10px;z-index:2;background:rgba(255,255,255,.96);color:#1B2240;border:none;border-radius:20px;padding:6px 11px;font:600 11px Inter,Arial,sans-serif;cursor:pointer;}
.package.has-hero .pkg-header{border-radius:0;}
.package.et-flash{box-shadow:0 0 0 3px var(--et-gold),0 10px 28px rgba(27,34,64,.14);}
.et-map{border:1px solid var(--et-border);border-radius:14px;overflow:hidden;margin-bottom:10px;background:var(--et-white);position:relative;z-index:0;isolation:isolate;animation:et-rise .38s var(--et-ease) both;}
.et-map-bar{display:flex;align-items:center;justify-content:space-between;padding:9px 12px;font-size:12px;font-weight:600;color:var(--et-ink);}
.et-map-bar small{color:var(--et-muted);font-weight:500;margin-left:6px;}
.et-map-toggle{background:none;border:none;color:var(--et-gold);font:600 11px Inter,Arial,sans-serif;cursor:pointer;}
.et-map-canvas{height:190px;transition:height .3s var(--et-ease);background:var(--et-cream);}
.et-map.big .et-map-canvas{height:340px;}
.et-map .leaflet-container{font-family:Inter,Arial,sans-serif;}
.et-pin{background:none;border:none;}
.et-pin span{position:absolute;transform:translate(-50%,-100%);background:var(--et-navy);color:#fff;font:700 11px Inter,Arial,sans-serif;padding:5px 9px;border-radius:14px;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,.3);border:2px solid #fff;cursor:pointer;transition:transform .15s,background .15s;}
.et-pin.active span{background:var(--et-gold);transform:translate(-50%,-100%) scale(1.14);}
.et-pin.dot span{width:12px;height:12px;padding:0;border-radius:50%;transform:translate(-50%,-50%);background:var(--et-gold);cursor:default;}
.et-pin.dest span{background:var(--et-gold);}
.dark .leaflet-tile-pane{filter:invert(1) hue-rotate(180deg) brightness(.95) contrast(.9);}
.et-quick{display:flex;flex-wrap:wrap;gap:6px;margin:2px 0 6px;}
.et-quick button{background:var(--et-white);border:1px solid var(--et-border);color:var(--et-ink);border-radius:20px;padding:7px 12px;font:500 12px Inter,Arial,sans-serif;cursor:pointer;animation:et-rise .4s var(--et-ease) both;}
.et-quick button:hover{border-color:var(--et-gold);}

`;

  const widgetCode = `(function () {
function initWidget() {
  if (!document.body) { setTimeout(initWidget, 50); return; }
  if (document.getElementById('bodrless-widget-root')) return;

  var conversationHistory = [];
  var previousParams      = null;
  var sessionId           = null;
  var isHotelMode         = ${String(isHotelMode)};
  var embedTarget         = ${JSON.stringify(embedTarget)};
  var agencyKey           = '${agencyKey}';
  var apiBase             = '${apiBase}';
  var CFG = ${JSON.stringify(CFG)};
  var legFlow             = null;
  var itineraryId         = null;
  var pendingRestoreId    = null;
  var transcript          = [];
  var hasRestoredHistory  = false;

  if (isHotelMode) {
    console.log('[BODRLESS] Hotel widget loaded — group: ' + agencyKey);
  }

  var hotelSelections     = {};
  var hotelLegMeta        = null;
  var selectedUpsells     = {};
  var STORAGE_KEY = 'bodrless_widget_' + agencyKey;

  function persistState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        v: 2, savedAt: Date.now(),
        transcript: transcript.slice(-20),
        conversationHistory, previousParams, sessionId,
        legFlow, itineraryId,
        selectedPkg: selectedPkgHold ? { package: selectedPkgHold.package, savedAt: new Date(selectedPkgHold.savedAt).toISOString() } : null,
      }));
    } catch(e) {}
  }

  function loadPersistedState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var p = JSON.parse(raw);
      if (!p || p.v !== 2) return null;
      if (Date.now() - (p.savedAt || 0) > 24 * 60 * 60 * 1000) return null;
      return p;
    } catch(e) { return null; }
  }

  var style = document.createElement('style');
  style.innerHTML = ${JSON.stringify(styles)};
  document.head.appendChild(style);

  var root    = document.createElement('div'); root.id = 'bodrless-widget-root';
  var chatDiv = document.createElement('div'); chatDiv.id = 'bodrless-chat';
  chatDiv.classList.add(embedTarget ? 'embedded' : 'floating');

  chatDiv.classList.add(CFG.theme);
  if (!document.getElementById('bodrless-font')) {
    var fl = document.createElement('link'); fl.id = 'bodrless-font'; fl.rel = 'stylesheet';
    fl.href = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap';
    document.head.appendChild(fl);
  }
  var header     = document.createElement('div'); header.id = 'et-header';
  var headerLeft = document.createElement('div'); headerLeft.id = 'et-header-left';
  var logoWrap = document.createElement('div'); logoWrap.className = 'et-logo';
  var EPIC_LOGO_B64 = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA4KCw0LCQ4NDA0QDw4RFiQXFhQUFiwgIRokNC43NjMuMjI6QVNGOj1OPjIySGJJTlZYXV5dOEVmbWVabFNbXVn/2wBDAQ8QEBYTFioXFypZOzI7WVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVn/wAARCAA2AHYDASIAAhEBAxEB/8QAGwAAAgIDAQAAAAAAAAAAAAAAAAUEBgECAwf/xAA5EAABAwMCAwYCBwgDAAAAAAABAgMEAAUREiEGEzEUIkFRYXEygRU2dJGhscEjM0JDUnJzs7LC0v/EABkBAQADAQEAAAAAAAAAAAAAAAABAgMEBf/EACERAAICAgICAwEAAAAAAAAAAAABAhEDMRIhBEEiUYFx/9oADAMBAAIRAxEAPwD0miiq9P4ijNz1wHXlQC2cred0jUnw0ddz6jpSgWCs1VzerHne/PE/5T/5rC+JLbDAeZuvbGxstlRBX6FOw3z4eXtU0wWmufOb55Z1p5oTrKM74zjNaxX+0xm3uWtvmJCtK8ah74pWtKl8UPpQ4W1GCjCgASP2ivOoCHVFVO0zbpcbjNiqnhsRlEBQZSSrcj9Kc27tqZbyX5IlR9I0OBCU4UCQpJx47VSM+WkdWXxnitSkrX99/gzoriuSw2CVvNpAVpOVAb+XvUK+CeYSVW59phaVArU4QBp9zVm6VmMMblJR1f2M6K58xLbAW84gAAFS84T71hmQxIBLDzboHUoUFflU2U4vZ1ooooQFFFFAYrx25TrZKQ7qgPonEnU+l/IWvPUpIr1h2Q+ykFbbQBOBhaj/ANarkSwwmblLkPtR5Hala0tvJwlvqTg6fWpUktk8W9I8xqZbnYDLilT4r0kbaUNu6B652zXqP0TbypsJtNtXrJTlODjAz/TWkzhyHLhvMNQILCljSHWx3kHzHdq/NEUdODpLcqyBbDRYYDq0ttFWrQkHpmu6frY79hR/sVS5i4ReGWYdodcaU5gAEEk7nqrCdsk1m7ylw7pMkFCitNvb7rS8EkukAAkevlVHvoIgWCL2q+3Yc99nDhOWV6Se8etP48ZqLb/ox9zmOEOLA1HKk6ickj3HzqrPOKtd0Yim3ympc47Fu4/Ec/xEJ86c2t1MaRczMYeYkNNoClOyC+VJVnGDjzFYxxuK7R6efyIZpfFv1Sr2lQlttujyeEZsp5JLzalFCiT3cAHb3re6oK+Dra88CXtQQFEn4e9j9Kl8LW9mVb1x5a5KSHNSo5JShQ2wSMb7+tWK42eNckNtyC4Gm/hbQrSkeuKyjjco9fR2ZvLjiz1JulK/ytITXh4L4jtMORjsmkLKVfCpW4GfuH30+j2+PGnPyWkhK3kpCkgADbO/4/hUedY4lwjNMyS4stfC7q74+fjXe322PbkKDIWpaviccUVKV5b1tGLUrZ5uXNCWJRi2mlTXp93ZNopVxDd1WW3KliMqQlJwcLCQnOwzn9KnQnzJgx31JCVOtpWUg5wSM4rSjiO9FFFAVzmOOa0KJWAogDcn863AU26FaSjZIzp0+Aqc3bS04VoUnVqJyc75+dZ7AvSE6kBIOQACN8AefpWfFna8sPRxt6itLClEqJdVkk5z3KQ8TW+xw4bklhS2ZSjpbTFewVrPmPzqzMxDHLCB3gHFKOPAaSKgS+GIap8WdBbaiyGXgtRSjurHiCPP1q60cuRpybRU7JBdt3EcFy+MKJlJyytxWrSvwz6+h6ZFXLSlfFbqVpCh2JBwRn+Yqp1wgR7jG5EpGpGoKGDgpI6EHwNQk/Wx37Cj/YqpKCDij67cP/3D/nTPjV2RDsT0uJIXHdTpSVNgZUCcYzjO2T0re48NquF0ZnuXB1DsdWWQltOEb5+dSbzZlXi2ohvy1oRsXFIQMrI6e1WtdECrkyoljXOnXx1kPsMgk5wzuM6fNRG2eud6hW994cXNw23J7UKVFK+XIeJWdjhQ3yk7e9Pp3D6bhYk2yTKcUEFOh0JAIx026HauDfC+LnGnuXOWt9lvlqV3RrHl02FTaBX2Jk6JMu9okTJTs1RQ3DWp5WcKVsR7Agn2NTpciU7xImyNqefjxo+tSVSS2p1RwcqX1OM9KsL1ljvX5i6q/fMtlsJxsc9D7gEj51Eu/DaLhcmrhGmPQZjadPMaAOoexpaAgvMW5Q+BJrN0eDqw8ktnWVkI1DAJ8ak36ROiQbPIbadetrbSTJbZWUk90YyRvj8M9abT+HBOtfYXJ8lSFq1uuLwpTh2x12A26AVv9CSULiuM3JaHGGSwSplKgtGdsjzGBS0Dbhd9iRaeZFlPSWi4op5xJW3v8ByT0oqTZrSzZ4PZmCpWVFa1qxlSj1OB09qKq9kjCiiioAUUUUAVjAznG/TNFFAZooooAooooAooooAooooDFFFFAf/Z';
  var _logoSrc = CFG.logo ? CFG.logo : (agencyKey === 'epic-travels' ? EPIC_LOGO_B64 : '');
  if (_logoSrc) {
    var li = document.createElement('img'); li.src = _logoSrc; li.alt = CFG.name;
    li.style.cssText = 'height:36px;width:auto;display:block;';
    li.onerror = function () { li.remove(); logoWrap.innerText = CFG.name.charAt(0); };
    logoWrap.appendChild(li);
  } else { logoWrap.innerText = CFG.name.charAt(0); }
  var headerText = document.createElement('div'); headerText.id = 'et-header-text';
  var h3 = document.createElement('h3'); h3.innerText = CFG.name;
  var sub = document.createElement('p');
  var dot = document.createElement('i'); dot.className = 'et-dot';
  sub.appendChild(dot); sub.appendChild(document.createTextNode(isHotelMode ? 'Concierge, replies instantly' : 'Online, replies instantly'));
  headerText.appendChild(h3); headerText.appendChild(sub);
  headerLeft.appendChild(logoWrap); headerLeft.appendChild(headerText);
  var closeBtn = document.createElement('button'); closeBtn.id = 'et-close'; closeBtn.innerHTML = '&#215;';
  if (embedTarget) closeBtn.style.display = 'none';
  header.appendChild(headerLeft); header.appendChild(closeBtn);
  var messages  = document.createElement('div'); messages.id = 'bodrless-messages';
  var poweredBy = document.createElement('div'); poweredBy.className = 'bodrless-powered';
  poweredBy.innerHTML = "Powered by <a href='https://bodrless.com' target='_blank'>Bodrless</a>";
  var inputArea = document.createElement('div'); inputArea.id = 'bodrless-input-area';
  var input     = document.createElement('input'); input.id = 'bodrless-input';
  input.placeholder = isHotelMode ? 'How can I help you plan your stay?' : 'Where would you like to go?';
  var sendBtn = document.createElement('button'); sendBtn.id = 'bodrless-send'; sendBtn.innerHTML = '&#10148;';
  inputArea.appendChild(input); inputArea.appendChild(sendBtn);
  // Trip Remix: upload a screenshot or flyer of a trip
  var _pendingImage = null;
  if (!isHotelMode) {
    var photoInput = document.createElement('input'); photoInput.type = 'file'; photoInput.accept = 'image/*'; photoInput.style.display = 'none';
    var photoBtn = document.createElement('button'); photoBtn.type = 'button'; photoBtn.innerText = '📷';
    photoBtn.title = 'Upload a trip you saw';
    photoBtn.style.cssText = 'background:none;border:none;cursor:pointer;font-size:20px;padding:0 4px;';
    photoBtn.onclick = function () { photoInput.click(); };
    photoInput.onchange = function () {
      var file = photoInput.files[0]; photoInput.value = '';
      if (!file) return;
      _shrinkImage(file, function (data) {
        if (!data) { addMsg('I could not read that image. Please try another one.', 'bot'); return; }
        _pendingImage = data; _awaitingName = false;
        var preview = document.createElement('img'); preview.src = data; preview.alt = 'Your uploaded trip';
        preview.style.cssText = 'max-width:60%;max-height:180px;border-radius:14px;margin-left:auto;flex-shrink:0;';
        messages.appendChild(preview); messages.scrollTop = messages.scrollHeight;
        input.value = 'Find me a cheaper version of this trip'; send();
      });
    };
    inputArea.insertBefore(photoBtn, input); inputArea.appendChild(photoInput);
  }
  function _shrinkImage(file, done) {
    var img = new Image(), url = URL.createObjectURL(file);
    img.onerror = function () { URL.revokeObjectURL(url); done(null); };
    img.onload = function () {
      var out = '', size = 1280, quality = 0.8;
      for (var i = 0; i < 8; i++) {
        var scale = Math.min(1, size / Math.max(img.width, img.height));
        var canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        out = canvas.toDataURL('image/jpeg', quality);
        if (out.length <= 90000) break;
        size = Math.round(size * 0.85); quality = Math.max(0.5, quality - 0.05);
      }
      URL.revokeObjectURL(url);
      done(out.length <= 90000 ? out : null);
    };
    img.src = url;
  }
  chatDiv.appendChild(header); chatDiv.appendChild(messages); chatDiv.appendChild(inputArea); chatDiv.appendChild(poweredBy);
  root.appendChild(chatDiv);
  if (embedTarget) {
    var mount = document.getElementById(embedTarget);
    (mount || document.body).appendChild(root);
  } else { document.body.appendChild(root); }

  var welcomeShown = false;
  if (!embedTarget) {
    var triggerBtn = document.createElement('button'); triggerBtn.id = 'bodrless-trigger';
    triggerBtn.style.cssText = [
      'position:fixed','bottom:28px','right:28px','background:${primary}','color:white','border:none',
      'padding:0 22px','height:52px','border-radius:26px','cursor:pointer','font-size:14px','font-weight:600',
      'letter-spacing:-0.01em','box-shadow:0 4px 24px rgba(30,42,94,.35),0 1px 4px rgba(0,0,0,.15)',
      'z-index:999998','font-family:Inter,system-ui,Arial,sans-serif','display:flex','align-items:center',
      'gap:9px','transition:transform .18s,box-shadow .18s'
    ].join(';');
    triggerBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>' + (isHotelMode ? 'Book a Room' : 'Plan your trip');
    triggerBtn.onmouseover = function(){ this.style.transform='translateY(-2px)'; this.style.boxShadow='0 8px 32px rgba(30,42,94,.4),0 2px 6px rgba(0,0,0,.12)'; };
    triggerBtn.onmouseout  = function(){ this.style.transform='translateY(0)'; this.style.boxShadow='0 4px 24px rgba(30,42,94,.35),0 1px 4px rgba(0,0,0,.15)'; };
    document.body.appendChild(triggerBtn);
    setTimeout(function(){ triggerBtn.style.animation='et-nudge 1.8s cubic-bezier(.22,1,.36,1) 2'; }, 1500);
    triggerBtn.onclick = function() {
      triggerBtn.style.display = 'none';
      chatDiv.style.display = 'flex';
      requestAnimationFrame(function() { requestAnimationFrame(function() { chatDiv.classList.add('open'); }); });
      input.focus();
      if (!welcomeShown) { welcomeShown = true; _initView(); }
    };
    closeBtn.onclick = function() {
      chatDiv.classList.remove('open');
      setTimeout(function() { chatDiv.style.display = 'none'; triggerBtn.style.display = 'flex'; }, 280);
    };
  } else { chatDiv.classList.add('open'); }

  function _restorePersistedState() {
    var __r = loadPersistedState();
    if (__r) {
      conversationHistory = __r.conversationHistory || [];
      previousParams      = __r.previousParams      || null;
      sessionId           = __r.sessionId           || null;
      transcript          = __r.transcript          || [];
      legFlow = (__r.legFlow && __r.legFlow._v === 3) ? __r.legFlow : null;
      itineraryId = legFlow ? (__r.itineraryId || null) : null;
      hasRestoredHistory  = transcript.length > 0;
      conversationId      = sessionId || null;
      _loadSelectedPkg(__r);
    }
  }

  function _initView() {
    _restorePersistedState();
    _checkLiveChatConfig();
    if (isHotelMode) { showHotelEntry(); return; }
    if (legFlow && legFlow.legs && legFlow.legs.length > 0) { _showRestoreBanner(); }
    else if (hasRestoredHistory) { replayTranscript(); _loadAndShowWishes(); }
    else { showAgencyWelcome(); }
  }

  function addMsg(text, type) {
    var div = document.createElement('div'); div.className = 'msg ' + type;
    div.innerText = text; messages.appendChild(div); messages.scrollTop = messages.scrollHeight;
    return div;
  }
  var TYPING_MESSAGES = [
    'Putting your trip together…',
    'Building your package…',
    'Searching flights & hotels…',
    'Finding the best options for you…',
    'Checking availability…',
    'Almost there…'
  ];
  var _typingInterval = null;

  function showTyping() {
    if (_typingInterval) { clearInterval(_typingInterval); _typingInterval = null; }
    var old = document.getElementById('et-typing'); if (old) old.remove();
    var d = document.createElement('div'); d.className = 'typing'; d.id = 'et-typing';
    var dots = document.createElement('div'); dots.className = 'typing-dots';
    dots.innerHTML = '<span></span><span></span><span></span>';
    var label = document.createElement('div'); label.className = 'typing-label'; label.id = 'et-typing-label';
    var msgIndex = Math.floor(Math.random() * TYPING_MESSAGES.length);
    label.innerText = TYPING_MESSAGES[msgIndex];
    d.appendChild(dots); d.appendChild(label);
    messages.appendChild(d); messages.scrollTop = messages.scrollHeight;
    _typingInterval = setInterval(function () {
      msgIndex = (msgIndex + 1) % TYPING_MESSAGES.length;
      var lbl = document.getElementById('et-typing-label');
      if (lbl) {
        lbl.style.opacity = '0';
        setTimeout(function () { lbl.innerText = TYPING_MESSAGES[msgIndex]; lbl.style.opacity = '1'; }, 250);
      }
    }, 3500);
  }

  function hideTyping() {
    if (_typingInterval) { clearInterval(_typingInterval); _typingInterval = null; }
    var t = document.getElementById('et-typing'); if (t) t.remove();
  }
  function scrollToEl(el) { if (!el) return; setTimeout(function() { messages.scrollTo({ top: el.offsetTop - 12, behavior: 'smooth' }); }, 80); }
  function fmtTime(iso) { if (!iso) return 'TBC'; try { var d = new Date(iso); if (isNaN(d)) return iso; return d.toLocaleTimeString('en-KE', {hour:'2-digit',minute:'2-digit'}); } catch(e) { return iso; } }
  function fmtPrice(n, cur) { return (cur||'KES')+' '+(Math.round(Number(n)||0)).toLocaleString(); }
  function titleCase(s) { if(!s)return''; return String(s).replace(/\\b\\w/g, function(c){return c.toUpperCase();}); }
  function makeRow(label, name, sub) { var row = document.createElement('div'); row.className = 'pkg-row'; var l = document.createElement('div'); l.className = 'pkg-label'; l.innerText = label; var n = document.createElement('div'); n.className = 'pkg-name'; n.innerText = name; var s = document.createElement('div'); s.className = 'pkg-sub'; s.innerText = sub; row.appendChild(l); row.appendChild(n); row.appendChild(s); return row; }
  function makeHL(text, tone) { var d = document.createElement('div'); d.className = 'hl ' + (tone==='good'?'hl-good':tone==='warn'?'hl-warn':'hl-neutral'); d.innerText = text; return d; }
  function makeCancelBadge(policySummary, isRefundable) { var d = document.createElement('div'); var icon; var cls = 'cancel-policy '; if (isRefundable === true) { cls += 'refundable'; icon = '✅'; } else if (isRefundable === false) { cls += 'non-refundable'; icon = '❌'; } else { cls += 'neutral'; icon = 'ℹ️'; } d.className = cls; d.innerText = icon + '  ' + (policySummary || 'Cancellation policy confirmed at booking.'); return d; }

  function showUpsellSection(pkg, tripParams, onDone) {
    var packageId = pkg.packageId || pkg.hotel && pkg.hotel.propertyId || 'pkg';
    fetch(apiBase + '/api/hotel/upsells', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-hotel-key': agencyKey },
      body: JSON.stringify({ packageId: packageId, package: pkg, tripParams: tripParams }),
    })
    .then(function(r) { return r.json(); })
    .then(function(data) {
      var upsells       = data.upsells || [];
      var transferPrompt = data.transferPrompt || null;
      if (!upsells.length && !transferPrompt) { onDone([], null); return; }
      var section = document.createElement('div'); section.className = 'upsell-section'; section.id = 'upsell-section-' + packageId;
      var hdr = document.createElement('div'); hdr.className = 'upsell-section-header';
      var ht  = document.createElement('div'); ht.className = 'upsell-section-title'; ht.innerText = '✨ Enhance your stay';
      var hs  = document.createElement('div'); hs.className = 'upsell-section-sub';
      var occasion = tripParams && tripParams.preferences && tripParams.preferences[0];
      hs.innerText = occasion ? 'Curated for your ' + occasion : 'Add these to make it memorable';
      hdr.appendChild(ht); hdr.appendChild(hs);
      section.appendChild(hdr);
      var grid = document.createElement('div'); grid.className = 'upsell-grid';
      var addedUpsells = [];
      upsells.forEach(function(u) {
        var card = document.createElement('div'); card.className = 'upsell-card';
        var left = document.createElement('div'); left.className = 'upsell-card-left';
        if (u.badge) { var badge = document.createElement('div'); badge.className = 'upsell-badge'; badge.innerText = u.badge; left.appendChild(badge); }
        var uname = document.createElement('div'); uname.className = 'upsell-name'; uname.innerText = u.name;
        var udesc = document.createElement('div'); udesc.className = 'upsell-desc'; udesc.innerText = u.description || '';
        var uprice = document.createElement('div'); uprice.className = 'upsell-price';
        uprice.innerText = fmtPrice(u.price, u.currency) + (u.priceBasis === 'per_person' ? '/person' : u.priceBasis === 'per_night' ? '/night' : '');
        left.appendChild(uname); left.appendChild(udesc); left.appendChild(uprice);
        var addBtn = document.createElement('button'); addBtn.className = 'upsell-add-btn'; addBtn.innerText = '+ Add';
        var isAdded = false;
        addBtn.onclick = function() {
          isAdded = !isAdded;
          if (isAdded) { addBtn.innerText = '✓ Added'; addBtn.className = 'upsell-add-btn added'; card.classList.add('selected'); addedUpsells.push(u.id); }
          else { addBtn.innerText = '+ Add'; addBtn.className = 'upsell-add-btn'; card.classList.remove('selected'); addedUpsells = addedUpsells.filter(function(id) { return id !== u.id; }); }
        };
        card.appendChild(left); card.appendChild(addBtn);
        grid.appendChild(card);
      });
      section.appendChild(grid);
      var selectedPickup = null;
      if (transferPrompt) {
        var tp = document.createElement('div'); tp.className = 'transfer-prompt';
        var th = document.createElement('h4'); th.innerText = '🚗 ' + transferPrompt.question;
        var tps = document.createElement('p'); tps.innerText = transferPrompt.followUp || 'Where will you be arriving from?';
        var topts = document.createElement('div'); topts.className = 'transfer-options';
        var selectedOptBtn = null;
        transferPrompt.options.forEach(function(opt) {
          var ob = document.createElement('div'); ob.className = 'transfer-option';
          ob.innerText = opt;
          ob.onclick = function() { if (selectedOptBtn) selectedOptBtn.classList.remove('selected'); ob.classList.add('selected'); selectedOptBtn = ob; selectedPickup = opt !== 'No transfer needed' ? opt : null; };
          topts.appendChild(ob);
        });
        var tcBtn = document.createElement('button'); tcBtn.className = 'transfer-confirm-btn';
        tcBtn.innerText = 'Confirm transfer preference';
        tcBtn.onclick = function() { tp.style.display = 'none'; if (selectedPickup) { var note = document.createElement('div'); note.style.cssText = 'background:#E8F8EE;border-radius:10px;padding:10px 12px;font-size:12px;color:#1B7A3D;margin-top:8px;'; note.innerText = '✅ Transfer from ' + selectedPickup + ' added.'; section.appendChild(note); } _showUpsellContinueBtn(section, addedUpsells, selectedPickup, transferPrompt, onDone); };
        var skipBtn = document.createElement('button'); skipBtn.className = 'transfer-skip';
        skipBtn.innerText = 'Skip transfer';
        skipBtn.onclick = function() { tp.style.display = 'none'; _showUpsellContinueBtn(section, addedUpsells, null, null, onDone); };
        tp.appendChild(th); tp.appendChild(tps); tp.appendChild(topts); tp.appendChild(tcBtn); tp.appendChild(skipBtn);
        section.appendChild(tp);
      } else {
        _showUpsellContinueBtn(section, addedUpsells, null, null, onDone);
      }
      messages.appendChild(section);
      scrollToEl(section);
    })
    .catch(function() { onDone([], null); });
  }

  function _showUpsellContinueBtn(section, addedUpsells, pickup, transferData, onDone) {
    var continueBtn = document.createElement('button');
    continueBtn.style.cssText = 'width:100%;margin:12px 0 4px;padding:12px;border-radius:20px;background:var(--et-navy);color:white;border:none;font-size:13px;font-weight:700;cursor:pointer;';
    continueBtn.innerText = 'Continue to details →';
    continueBtn.onclick = function() { section.style.opacity = '0.5'; continueBtn.disabled = true; onDone(addedUpsells, pickup ? { location: pickup, service: transferData } : null); };
    section.appendChild(continueBtn);
    scrollToEl(continueBtn);
  }

  var multiPropBar = null;

  function _showMultiPropBar(legSummaries, checkoutCallback) {
    if (multiPropBar) multiPropBar.remove();
    multiPropBar = document.createElement('div'); multiPropBar.className = 'multi-prop-bar'; multiPropBar.id = 'multi-prop-bar';
    var title = document.createElement('div'); title.className = 'multi-prop-bar-title';
    title.innerText = 'Select a room at each property:';
    var slots = document.createElement('div'); slots.className = 'multi-prop-slots';
    legSummaries.forEach(function(leg, i) {
      var slot = document.createElement('div'); slot.className = 'multi-prop-slot'; slot.id = 'prop-slot-' + i;
      var sn = document.createElement('div'); sn.className = 'multi-prop-slot-name'; sn.innerText = leg.propertyName || ('Property ' + (i+1));
      var ss = document.createElement('div'); ss.className = 'multi-prop-slot-status'; ss.innerText = 'Not selected';
      slot.appendChild(sn); slot.appendChild(ss); slots.appendChild(slot);
    });
    var checkoutBtn = document.createElement('button'); checkoutBtn.className = 'multi-prop-checkout-btn'; checkoutBtn.id = 'multi-checkout-btn';
    checkoutBtn.innerText = '✓ Confirm selections & continue';
    checkoutBtn.onclick = function() { checkoutCallback(); };
    multiPropBar.appendChild(title); multiPropBar.appendChild(slots); multiPropBar.appendChild(checkoutBtn);
    messages.insertBefore(multiPropBar, messages.firstChild);
  }

  function _updateMultiPropSlot(legIndex, propertyName, selected) {
    var slot = document.getElementById('prop-slot-' + legIndex);
    if (!slot) return;
    var ss = slot.querySelector('.multi-prop-slot-status');
    if (selected) { slot.classList.add('done'); if (ss) ss.innerText = '✓ Selected'; }
    else { slot.classList.remove('done'); if (ss) ss.innerText = 'Not selected'; }
    var allDone = Object.keys(hotelSelections).length >= (hotelLegMeta && hotelLegMeta.legCount || 1);
    var cb = document.getElementById('multi-checkout-btn');
    if (cb) cb.className = 'multi-prop-checkout-btn' + (allDone ? ' visible' : '');
  }

  function _showRestoreBanner() {
    var legs = legFlow.legs || [];
    var selCount = Object.keys(legFlow.selections || {}).length;
    var total    = legFlow.runningTotalKES || 0;
    var dest     = legFlow.tripParams && legFlow.tripParams.destination ? titleCase(legFlow.tripParams.destination) : 'your trip';
    var banner = document.createElement('div'); banner.className = 'restore-banner'; banner.id = 'et-restore-banner';
    var h4 = document.createElement('h4'); h4.innerText = '👋 Welcome back!';
    var p  = document.createElement('p');
    p.innerText = 'You have a saved trip to ' + dest + ' — ' + selCount + ' of ' + legs.length + ' legs selected' + (total > 0 ? ' · KES ' + Math.round(total).toLocaleString() + ' so far' : '') + '.';
    var acts = document.createElement('div'); acts.className = 'restore-banner-actions';
    var yesBtn = document.createElement('button'); yesBtn.className = 'restore-btn yes'; yesBtn.innerText = 'Continue trip';
    var noBtn  = document.createElement('button'); noBtn.className  = 'restore-btn no';  noBtn.innerText  = 'Start fresh';
    yesBtn.onclick = function() { banner.remove(); _renderLegFlow(); };
    noBtn.onclick  = function() { banner.remove(); _abandonLegFlow(); showAgencyWelcome(); };
    acts.appendChild(yesBtn); acts.appendChild(noBtn);
    banner.appendChild(h4); banner.appendChild(p); banner.appendChild(acts);
    messages.appendChild(banner); messages.scrollTop = messages.scrollHeight;
  }

  function _abandonLegFlow() {
    if (itineraryId) {
      fetch(apiBase + '/api/trips/itinerary/' + itineraryId + '/abandon', { method: 'POST', headers: {'Content-Type':'application/json','x-api-key': agencyKey} }).catch(function(){});
    }
    if (legFlow && legFlow.runningTotalKES > 0 && visitorToken) {
      wapi('GET', '/otp/status').then(function (d) {
        if (d && d.verified) {
          wapi('POST', '/visitor/abandonment', {
            totalKES: legFlow.runningTotalKES,
            destination: legFlow.tripParams && legFlow.tripParams.destination,
          }).catch(function () {});
        }
      }).catch(function () {});
    }
    legFlow = null; itineraryId = null; persistState();
  }

  var NAME_KEY  = 'bodrless_name_' + agencyKey;
  var guestName = '';
  try { guestName = localStorage.getItem(NAME_KEY) || ''; } catch (e) {}

  var wishList          = [];
  var otpState          = null;
  var selectedPkgHold   = null;
  var PKG_HOLD_TTL      = 60 * 60 * 1000;
  var modifyState       = null;
  var _waLinkOffered    = false;
  var _liveChatEnabled    = false;
  var _liveChatThreadId   = null;
  var _liveChatPollIv     = null;
  var _inLiveChat         = false;
  var _liveChatLinkShown  = false;

  var visitorToken = '';
  try {
    visitorToken = localStorage.getItem('bodrless_visitor') || '';
    if (!visitorToken) {
      var _b = new Uint8Array(12);
      (window.crypto || window.msCrypto).getRandomValues(_b);
      visitorToken = 'v_' + Array.prototype.map.call(_b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
      localStorage.setItem('bodrless_visitor', visitorToken);
    }
  } catch (e) { visitorToken = 'v_anon_' + Math.random().toString(36).slice(2); }
  var conversationId = null;

  function wapi(method, path, body) {
    var opts = { method: method, headers: { 'Content-Type': 'application/json', 'x-visitor-token': visitorToken } };
    if (isHotelMode) opts.headers['x-hotel-key'] = agencyKey; else opts.headers['x-api-key'] = agencyKey;
    if (body) opts.body = JSON.stringify(body);
    return fetch(apiBase + '/api/widget' + path, opts).then(function (r) { return r.json(); });
  }

  function saveName(v) {
    guestName = String(v || '').replace(/[^\\p{L}\\s'-]/gu, '').trim().slice(0, 30);
    try { guestName ? localStorage.setItem(NAME_KEY, guestName) : localStorage.removeItem(NAME_KEY); } catch (e) {}
  }

  var GREETINGS = {
    travel: [
      function(n) { return '🌍 Karibu! Welcome to ' + n + '. Before I start pulling up options for you — what should I call you?'; },
      function(n) { return '✈️ Hey there! ' + n + ' here. I\\'m about to find you something amazing — but first, who am I planning this trip for?'; },
      function(n) { return '👋 Welcome to ' + n + '! Quick one before we dive in — what\\'s your name so I can make this personal?'; },
      function(n) { return '🌟 Hi and welcome to ' + n + '. I\\'d love to help you plan your next adventure — what do I call you?'; },
    ],
    safari: [
      function(n) { return '🦁 Welcome to ' + n + '! The wild is waiting — but first, tell me your name so I know who I\\'s sending on this adventure.'; },
      function(n) { return '🌿 Jambo! ' + n + ' here. Before we start talking safaris, what should I call you?'; },
      function(n) { return '🐘 Hey explorer! Welcome to ' + n + '. What\\'s your name? I want to make sure this trip is built just for you.'; },
    ],
    concierge: [
      function(n) { return '🏨 Good day and welcome to ' + n + '. It\\'s a pleasure to have you. May I ask your name so I can assist you properly?'; },
      function(n) { return '✨ Welcome to ' + n + '. Before I look into availability for you, who shall I say I\\'m helping today?'; },
      function(n) { return '🌸 Hello and welcome to ' + n + '. I\\'m here to take care of everything — what is your name?'; },
    ],
  };

  var NAME_REACTIONS = [
    function(n) { return n + ', great to meet you! 😊 Now — where are you thinking of going?'; },
    function(n) { return 'Love that name! So ' + n + ', what trip can I help you with?'; },
    function(n) { return n + '! Perfect. Where in the world are we sending you?'; },
    function(n) { return 'Nice to meet you ' + n + ' 👋 What destination are you dreaming of?'; },
    function(n) { return n + ', you\\'ve come to the right place. What trip are we planning?'; },
  ];

  function _pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

  function showAgencyWelcome() {
    if (guestName) {
      var heroEl = document.getElementById('et-hero');
      if (heroEl) heroEl.remove();
      var pool = [
        'Welcome back ' + guestName + '! 👋 Where are we going this time?',
        guestName + ', good to have you back! What trip are we planning?',
        'Hey ' + guestName + '! Ready for your next adventure? Tell me where.',
        'Welcome back ' + guestName + ' 🌍 What destination shall we explore?',
      ];
      setTimeout(function () { addMsg(_pick(pool), 'bot'); }, 300);
      _loadAndShowWishes();
      return;
    }

    var hero = document.createElement('div'); hero.className = 'et-hero'; hero.id = 'et-hero';
    var grid = document.createElement('div'); grid.className = 'et-chip-grid';
    CFG.chips.forEach(function (s) {
      var b = document.createElement('button'); b.className = 'et-chip'; b.innerText = s;
      b.onclick = function () {
        var heroEl = document.getElementById('et-hero'); if (heroEl) heroEl.remove();
        if (!guestName) { _pendingChip = s; _askNameFirst(); return; }
        input.value = s; send();
      };
      grid.appendChild(b);
    });
    hero.appendChild(grid);
    messages.appendChild(hero);

    var pool   = GREETINGS[CFG.greetingMode] || GREETINGS.travel;
    var opener = _pick(pool)(CFG.name);
    setTimeout(function () {
      addMsg(opener, 'bot');
      _awaitingName = true;
    }, 400);
  }

  var _awaitingName = false;
  var _pendingChip  = null;

  function _askNameFirst() {
    addMsg('Before I look that up — what\\'s your name so I can keep this personal?', 'bot');
    _awaitingName = true;
  }

  function _offerWhatsAppLink() {
    wapi('GET', '/otp/status').then(function (d) {
      if (d && d.verified) return;
      setTimeout(function () {
        var name = guestName ? guestName + ', want' : 'Want';
        addMsg(name + ' me to send these options and updates to your WhatsApp too? Just drop your number and I\\'ll send a quick confirmation code.', 'bot');
        otpState = { step: 'awaiting_phone' };
      }, 800);
    }).catch(function () {});
  }

  function _handleOtpPhone(text) {
    var raw = text.replace(/[\\s\\-()]/g, '');
    if (!/^\\+?[\\d]{9,15}$/.test(raw)) {
      addMsg('That doesn\\'t look like a valid number — try again with your full number, like 0712345678 or +254712345678.', 'bot');
      return;
    }
    otpState = { step: 'awaiting_code', phone: raw };
    showTyping();
    wapi('POST', '/otp/send', { phone: raw }).then(function (d) {
      hideTyping();
      if (d && d.alreadyVerified) {
        otpState = null;
        addMsg('You\\'re already linked! I\\'ll send updates to your WhatsApp.', 'bot');
        return;
      }
      if (d && d._devCode) {
        addMsg('(Dev mode) Your code is: ' + d._devCode + ' — type it in to verify.', 'bot');
        return;
      }
      addMsg('Perfect! I just sent a 6-digit code to ' + raw + '. Type it in here to confirm.', 'bot');
    }).catch(function () {
      hideTyping(); otpState = null;
      addMsg('Couldn\\'t send the code right now. You can try again later.', 'bot');
    });
  }

  function _handleOtpCode(text) {
    var code = text.replace(/\\s/g, '');
    if (!/^\\d{6}$/.test(code)) {
      addMsg('That doesn\\'t look right — it should be a 6-digit code. Try again?', 'bot');
      return;
    }
    showTyping();
    wapi('POST', '/otp/verify', { phone: otpState.phone, code: code }).then(function (d) {
      hideTyping(); otpState = null;
      if (d && d.ok) {
        var name = guestName ? guestName + ', you\\'re' : 'You\\'re';
        addMsg('✅ ' + name + ' all set! I\\'ll send trip updates and price drops to your WhatsApp from now on.', 'bot');
      } else {
        addMsg('That code didn\\'t match. Want to try again? Just send your number.', 'bot');
      }
    }).catch(function () {
      hideTyping(); otpState = null;
      addMsg('Something went wrong verifying your code. Try again later.', 'bot');
    });
  }

  function _loadSelectedPkg(c) {
    if (!c.selectedPkg) return;
    var age = Date.now() - new Date(c.selectedPkg.savedAt).getTime();
    if (age > PKG_HOLD_TTL) return;
    selectedPkgHold = { package: c.selectedPkg.package, savedAt: new Date(c.selectedPkg.savedAt).getTime() };
  }

  function _loadWishesIntoDrawer(body) {
    if (!body) return;
    wapi('GET', '/wishes').then(function (d) {
      if (!d || !d.wishes || !d.wishes.length) return;
      var section = document.createElement('div');
      var label = document.createElement('div');
      label.style.cssText = 'font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--et-muted);padding:4px 0 8px;';
      label.innerText = 'Saved trip ideas';
      section.appendChild(label);
      d.wishes.forEach(function (w) {
        var it = document.createElement('div'); it.className = 'dr-item';
        var tx = document.createElement('div');
        var tt = document.createElement('div');
        tt.innerText = '🗺️ ' + w.destination + (w.departure_month ? '  ·  ' + w.departure_month : '');
        var sm = document.createElement('small');
        sm.innerText = w.best_price_kes
          ? 'From KES ' + Math.round(w.best_price_kes).toLocaleString() + (w.price_change < -1000 ? '  📉' : '')
          : 'Searching for options…';
        tx.appendChild(tt); tx.appendChild(sm);
        it.onclick = function () { if (window.closeDrawer) closeDrawer(); _openWish(w); };
        it.appendChild(tx); section.appendChild(it);
      });
      body.insertBefore(section, body.children[1] || null);
    }).catch(function () {});
  }

  // ── Email alerts opt-in + pending nudges ────────────────────────────────
  var ALERTS_KEY  = 'bodrless_alerts_declined_' + agencyKey;
  var _alertsEmail = null;   // masked address once alerts are on

  function _alertsDeclinedRecently() {
    try {
      var t = parseInt(localStorage.getItem(ALERTS_KEY) || '0', 10);
      return !!t && (Date.now() - t) < 14 * 24 * 60 * 60 * 1000;
    } catch (e) { return false; }
  }

  function _offerEmailAlerts() {
    if (_alertsEmail || _alertsDeclinedRecently()) return;
    if (document.getElementById('et-alert-card')) return;
    var dest = previousParams && previousParams.destination ? titleCase(previousParams.destination) : '';
    if (!dest) return;

    var card = document.createElement('div'); card.className = 'name-form'; card.id = 'et-alert-card';
    var p = document.createElement('p');
    p.innerText = (guestName ? guestName + ', I' : 'I') + ' can keep an eye on ' + dest + ' for you — flights, hotels, prices dropping, seats and rooms filling up. Drop your email and I will give you a nudge when something changes.';
    var emailIn = document.createElement('input');
    emailIn.className = 'name-input'; emailIn.type = 'email'; emailIn.placeholder = 'Your email'; emailIn.autocomplete = 'email';
    var err = document.createElement('div'); err.style.cssText = 'color:var(--et-red);font-size:11px;margin-bottom:8px;display:none;';
    var go = document.createElement('button'); go.className = 'confirm-btn'; go.innerText = 'Alert me';
    var no = document.createElement('button'); no.className = 'transfer-skip'; no.innerText = 'No thanks';
    var note = document.createElement('div'); note.className = 'otp-note'; note.innerText = 'Only about this trip. Unsubscribe any time from the email.';

    function fail(msg) { go.disabled = false; go.innerText = 'Alert me'; err.innerText = msg; err.style.display = 'block'; }

    go.onclick = function () {
      var v = emailIn.value.trim();
      if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}$/.test(v)) { err.innerText = 'Please enter a valid email.'; err.style.display = 'block'; return; }
      err.style.display = 'none'; go.disabled = true; go.innerText = 'Saving...';
      wapi('POST', '/optin', { email: v, name: guestName || null }).then(function (d) {
        if (d && d.ok) {
          _alertsEmail = d.email || v; card.remove();
          var t = 'Done. I will email you if prices drop or your trip gets close.';
          addMsg(t, 'bot'); transcript.push({ type: 'bot', text: t }); persistState();
        } else if (d && d.error === 'too_many_requests') {
          fail('Too many tries. Please try again later.');
        } else {
          fail('Could not save that. Please try again.');
        }
      }).catch(function () { fail('Network error. Please try again.'); });
    };
    no.onclick = function () {
      try { localStorage.setItem(ALERTS_KEY, String(Date.now())); } catch (e) {}
      card.remove();
    };

    card.appendChild(p); card.appendChild(emailIn); card.appendChild(err);
    card.appendChild(go); card.appendChild(no); card.appendChild(note);
    messages.appendChild(card); messages.scrollTop = messages.scrollHeight;
  }

  function _addWishAction(w) {
    var row = document.createElement('div'); row.className = 'restore-banner-actions'; row.style.margin = '4px 0 8px';
    var b = document.createElement('button'); b.className = 'restore-btn yes'; b.innerText = 'Show me options';
    b.onclick = function () { row.remove(); _openWish(w); };
    row.appendChild(b); messages.appendChild(row); messages.scrollTop = messages.scrollHeight;
  }

  // REPLACES the old _loadAndShowWishes: a nudge written by the scheduler is
  // shown first (then cleared); otherwise the soft reminder as before.
  function _loadAndShowWishes() {
    if (!visitorToken) return;
    wapi('GET', '/wishes').then(function (d) {
      if (!d) return;
      if (d.alerts && d.alerts.email) _alertsEmail = d.alerts.email;
      var wishes = d.wishes || [];
      if (!wishes.length) return;

      var nudged = null;
      for (var i = 0; i < wishes.length; i++) { if (wishes[i].pending_nudge) { nudged = wishes[i]; break; } }
      if (nudged) {
        setTimeout(function () {
          var el = addMsg(nudged.pending_nudge, 'bot'); el.classList.add('wish-nudge');
          transcript.push({ type: 'bot', text: nudged.pending_nudge }); persistState();
          _addWishAction(nudged);
          wapi('POST', '/wishes/' + nudged.id + '/nudge-seen').catch(function () {});
        }, 1500);
        return;
      }

      var w = wishes[0];
      if (w.best_price_kes && w.cache_valid) {
        var name = guestName ? guestName + ', I' : 'I';
        setTimeout(function () {
          addMsg(name + ' still have your ' + w.destination + ' trip idea saved' + (w.departure_month ? ' for ' + w.departure_month : '') + '. From KES ' + Math.round(w.best_price_kes).toLocaleString() + '. Want to pick that up?', 'bot');
          _addWishAction(w);
        }, 1800);
      }
    }).catch(function () {});
  }

  function _openWish(w) {
    addMsg('Let\\'s look at your ' + w.destination + ' trip' + (w.departure_month ? ' for ' + w.departure_month : '') + '!', 'bot');
    showTyping();
    wapi('GET', '/wishes/' + w.id + '/packages').then(function (d) {
      hideTyping();
      if (!d || !d.packages_cached || !d.packages_cached.length) {
        addMsg('Still searching for options — I\\'ll have something shortly. Ask me about ' + w.destination + ' and I\\'ll pull them up now.', 'bot');
        input.value = 'Find me options for ' + w.destination + (w.departure_month ? ' in ' + w.departure_month : '');
        return;
      }
      addMsg('Here\\'s what I found for ' + w.destination + (w.departure_month ? ' in ' + w.departure_month : '') + ':', 'bot');
      d.packages_cached.slice(0, 4).forEach(function (p, i) {
        var card = addPackage(p, i, 0, function(selectedPkg) { selectedPkgHold = { package: selectedPkg, savedAt: Date.now() }; persistState(); showNameFormStandalone(selectedPkg, null); });
        messages.appendChild(card);
      });
      messages.scrollTop = messages.scrollHeight;
    }).catch(function () { hideTyping(); });
  }

  function replayTranscript() {
    var note = document.createElement('div'); note.className = 'msg bot'; note.style.cssText = 'font-style:italic;opacity:0.6;'; note.innerText = '— Continuing where you left off —'; messages.appendChild(note);
    for (var i = 0; i < transcript.length; i++) { var e = transcript[i]; if (!e || !e.type) continue; if (e.type === 'user' || e.type === 'bot') { addMsg(e.text || '', e.type); } else if (e.type === 'packages' && Array.isArray(e.packages)) { e.packages.slice(0,4).forEach(function(p,idx){ addPackage(p, idx, 0, function(selectedPkg) { selectedPkgHold = { package: selectedPkg, savedAt: Date.now() }; persistState(); showNameFormStandalone(selectedPkg, null); }); }); } }
    messages.scrollTop = messages.scrollHeight;
  }

  var LEG_CONFIG = { arrival:{icon:'✈️',label:'Outbound + Hotel + Transfers',cls:'arrival'}, departure:{icon:'🛫',label:'Return Flight',cls:'departure'}, internal:{icon:'🔀',label:'Next Leg',cls:'internal'}, return_stay:{icon:'🏨',label:'Return Stay',cls:'return_stay'}, stopover:{icon:'⏱️',label:'Stopover',cls:'stopover'} };
  var legFlowContainer = null;

  // [carryover-fns] keep the travelers choices when the itinerary is reshaped
  function _recomputeTotal() {
    if (!legFlow) return 0;
    var t = 0, sels = legFlow.selections || {};
    Object.keys(sels).forEach(function(k) {
      var p = sels[k] && sels[k].package;
      t += (p && p.summary && Number(p.summary.totalPrice)) || 0;
    });
    legFlow.runningTotalKES = t;
    return t;
  }
  function _legSig(l) {
    if (!l || !l.departureDate) return null;
    return [l.role || '', String(l.origin || '').toLowerCase(), String(l.destination || '').toLowerCase(), l.departureDate, l.nights == null ? '' : l.nights].join('|');
  }
  function _pkgKey(p) {
    var t = (p && p.transport) || {}, h = (p && p.hotel) || {}, r = (p && p.returnTransport) || {};
    var a = t.airline || t.provider || '', n = h.name || '';
    if (!a && !n) return null;
    return [a, t.flightNumber || '', t.departureTime || '', n, r.flightNumber || ''].join('|').toLowerCase();
  }
  function _pkgLoose(p) {
    var t = (p && p.transport) || {}, h = (p && p.hotel) || {};
    var a = t.airline || t.provider || '', n = h.name || '';
    if (!a && !n) return null;
    return (a + '|' + n).toLowerCase();
  }
  function _pkgDesc(p) {
    var t = (p && p.transport) || {}, h = (p && p.hotel) || {}, parts = [];
    if (t.airline || t.provider) parts.push(t.airline || t.provider);
    if (h.name) parts.push(h.name);
    return parts.join(' + ') || 'your earlier pick';
  }
  function _looseIdx(list, p) {
    var want = _pkgLoose(p), best = null;
    if (!want) return null;
    (list || []).forEach(function(c, i) { if (best === null && _pkgLoose(c) === want) best = i; });
    return best;
  }
  function _carryOverSelections(prev, next) {
    if (!prev || !prev.selections || !prev.legs || !next || !next.legs) return;
    var prevCount = Object.keys(prev.selections).length;
    if (!prevCount) return;
    var po = prev.tripParams && prev.tripParams.origin, no = next.tripParams && next.tripParams.origin;
    if (po && no && String(po).toLowerCase() !== String(no).toLowerCase()) return;
    next.selections = next.selections || {};
    var used = {}, kept = 0;
    // pass 1: same leg (same signature) and the exact same flight/hotel still on offer -> keep it
    next.legs.forEach(function(nl, ni) {
      var ns = _legSig(nl); if (!ns) return;
      for (var oi = 0; oi < prev.legs.length; oi++) {
        if (used[oi] || !prev.selections[oi]) continue;
        if (_legSig(prev.legs[oi]) !== ns) continue;
        var sel = prev.selections[oi], want = _pkgKey(sel.package), pk = null;
        (nl.packages || []).forEach(function(p) { if (!pk && want && _pkgKey(p) === want) pk = p; });
        used[oi] = true;
        if (pk) {
          next.selections[ni] = { packageId: pk.packageId, package: pk, label: nl.label || ('Leg ' + (ni + 1)), role: nl.role || 'internal' };
          kept++;
        } else {
          nl._prev = { package: sel.package, reason: 'unavailable', suggestIdx: _looseIdx(nl.packages, sel.package) };
        }
        break;
      }
    });
    // pass 2: leg moved (dates or nights changed) -> offer the old pick as a one-tap suggestion
    next.legs.forEach(function(nl, ni) {
      if (next.selections[ni] || nl._prev) return;
      var dn = String(nl.destination || '').toLowerCase();
      for (var oi = 0; oi < prev.legs.length; oi++) {
        var ol = prev.legs[oi];
        if (used[oi] || !prev.selections[oi]) continue;
        if (ol.role !== nl.role || String(ol.destination || '').toLowerCase() !== dn) continue;
        used[oi] = true;
        nl._prev = { package: prev.selections[oi].package, reason: 'moved', suggestIdx: _looseIdx(nl.packages, prev.selections[oi].package) };
        break;
      }
    });
    var first = 0;
    while (first < next.legs.length && next.selections[first]) first++;
    next.currentLegIndex = first;
    _recomputeTotal();
    var pend = [];
    next.legs.forEach(function(l, i) { if (!next.selections[i] && l._prev && l._prev.suggestIdx != null) pend.push(i); });
    var msg = 'Kept ' + kept + ' of ' + next.legs.length + ' choices.';
    if (pend.length) msg += ' ' + pend.length + (pend.length === 1 ? ' leg changed' : ' legs changed') + ', your earlier picks are lined up as one-tap suggestions.';
    addMsg(msg, 'bot');
    if (pend.length > 1) {
      var kb = document.createElement('button'); kb.className = 'summary-action-btn secondary'; kb.style.cssText = 'margin:6px 0;';
      kb.innerText = 'Keep similar picks for all ' + pend.length + ' changed legs';
      kb.onclick = function() {
        kb.remove();
        pend.forEach(function(i) {
          var l = legFlow.legs[i];
          if (l && !legFlow.selections[i] && l._prev && l.packages && l.packages[l._prev.suggestIdx]) _selectLegPackage(i, l.packages[l._prev.suggestIdx]);
        });
      };
      messages.appendChild(kb);
    }
  }

  function _renderLegFlow() {
    if (!legFlow || !legFlow.legs) return;
    if (legFlowContainer) legFlowContainer.remove();
    _recomputeTotal(); /* [carryover-render-total] */ legFlowContainer = document.createElement('div'); legFlowContainer.id = 'leg-flow-container';
    // [legflow-total-bar] running total + Continue once every leg is chosen
    var _selN = Object.keys(legFlow.selections || {}).length, _legN = legFlow.legs.length;
    var _bar = document.createElement('div'); _bar.className = 'multi-prop-bar'; _bar.id = 'leg-total-bar';
    var _bt = document.createElement('div'); _bt.className = 'multi-prop-bar-title';
    _bt.innerText = 'Your trip: ' + _selN + ' of ' + _legN + ' legs chosen' + (legFlow.runningTotalKES > 0 ? ' · KES ' + Math.round(legFlow.runningTotalKES).toLocaleString() : '');
    _bar.appendChild(_bt);
    if (_selN >= _legN) {
      var _cb = document.createElement('button'); _cb.className = 'multi-prop-checkout-btn visible'; _cb.innerText = 'Continue → review total & enter details';
      _cb.onclick = function() { try { _showTripSummary(); } catch (e) { console.error('[BODRLESS] trip summary failed', e); showPassengerForm('full'); } };
      _bar.appendChild(_cb);
    }
    legFlowContainer.appendChild(_bar);
    messages.appendChild(legFlowContainer);
    legFlow.legs.forEach(function(leg, idx) { _renderLegSection(leg, idx); });
    messages.scrollTop = messages.scrollHeight;
  }

  function _renderLegSection(leg, idx) {
    var cfg = LEG_CONFIG[leg.role] || { icon: '📍', label: leg.role, cls: 'internal' };
    var sel = legFlow.selections && legFlow.selections[idx];
    var isCurrent = idx === legFlow.currentLegIndex;
    var isLocked  = !!sel;
    var isPending = !isLocked && !isCurrent;
    var section = document.createElement('div'); section.className = 'leg-section'; section.id = 'leg-section-' + idx;
    var hdr = document.createElement('div'); hdr.className = 'leg-header ' + cfg.cls;
    var hdrLeft = document.createElement('div'); hdrLeft.className = 'leg-header-left';
    var icon = document.createElement('span'); icon.className = 'leg-icon'; icon.innerText = cfg.icon;
    var titleWrap = document.createElement('div');
    var title = document.createElement('div'); title.className = 'leg-title'; title.innerText = (idx + 1) + '. ' + (leg.label || leg.roleLabel || cfg.label);
    var subtitle = document.createElement('div'); subtitle.className = 'leg-subtitle'; subtitle.innerText = leg.text ? leg.text.replace(/\\*\\*/g, '').split('\\n')[0] : cfg.label;
    titleWrap.appendChild(title); titleWrap.appendChild(subtitle);
    hdrLeft.appendChild(icon); hdrLeft.appendChild(titleWrap);
    var statusBadge = document.createElement('span'); statusBadge.className = 'leg-status ' + (isLocked ? 'locked' : isCurrent ? 'active' : 'pending');
    statusBadge.innerText = isLocked ? '✓ Selected' : isCurrent ? 'Choose' : 'Pending';
    hdr.appendChild(hdrLeft); hdr.appendChild(statusBadge);
    var body = document.createElement('div'); body.className = 'leg-body'; if (isPending || isLocked) body.classList.add('collapsed');
    if (isLocked) {
      var selBar = document.createElement('div'); selBar.className = 'leg-selected-summary';
      var selDetail = document.createElement('div'); selDetail.className = 'leg-selected-detail';
      var pkg = sel.package; var parts = [];
      if (pkg.transport) parts.push(pkg.transport.airline || pkg.transport.provider || 'Flight');
      if (pkg.hotel)     parts.push(pkg.hotel.name || 'Hotel');
      parts.push('KES ' + Math.round(pkg.summary && pkg.summary.totalPrice || 0).toLocaleString());
      selDetail.innerText = parts.join(' · ');
      var changeBtn = document.createElement('button'); changeBtn.className = 'leg-change-btn'; changeBtn.innerText = '✏️ Change';
      changeBtn.onclick = function(e) { e.stopPropagation(); _unlockLeg(idx); };
      selBar.appendChild(selDetail); selBar.appendChild(changeBtn);
      section.appendChild(hdr); section.appendChild(selBar); section.appendChild(body);
    } else { section.appendChild(hdr); section.appendChild(body); }
    hdr.onclick = function() { if (body.classList.contains('collapsed')) { body.classList.remove('collapsed'); } else if (!isCurrent) { body.classList.add('collapsed'); } };
    var pkgs = leg.packages || [];
    // [carryover-banner] earlier pick for a leg that moved, one tap to keep it
    if (!isLocked && leg._prev && leg._prev.package) {
      var _nb = document.createElement('div'); _nb.className = 'price-nudge up'; _nb.style.margin = '10px 12px 0';
      var _nt = document.createElement('div');
      var _sg = leg._prev.suggestIdx != null ? pkgs[leg._prev.suggestIdx] : null;
      _nt.innerText = (leg._prev.reason === 'unavailable' ? 'Your earlier pick is no longer available as it was. ' : 'This leg moved. ') + 'You had ' + _pkgDesc(leg._prev.package) + '.';
      _nb.appendChild(_nt);
      if (_sg) {
        var _kb = document.createElement('button'); _kb.className = 'select-btn'; _kb.style.cssText = 'margin-top:8px;';
        _kb.innerText = 'Keep it · ' + fmtPrice(_sg.summary && _sg.summary.totalPrice, (_sg.summary && _sg.summary.currency) || 'KES');
        _kb.onclick = function() { _selectLegPackage(idx, _sg); };
        _nb.appendChild(_kb);
      }
      body.appendChild(_nb);
    }
    if (pkgs.length === 0) {
      var noOpts = document.createElement('div'); noOpts.style.cssText = 'padding:14px;font-size:12px;color:var(--et-muted);text-align:center;'; noOpts.innerText = 'No options found for this leg. Reply to search again.'; body.appendChild(noOpts);
    } else {
      var pkgWrap = document.createElement('div'); pkgWrap.style.padding = '12px';
      pkgs.forEach(function(pkg, pkgIdx) {
        var card = addPackage(pkg, pkgIdx, idx, isLocked ? null : function(selectedPkg) { _selectLegPackage(idx, selectedPkg); });
        if (isLocked && sel && pkg.packageId !== sel.packageId) card.style.opacity = '0.45';
        if (isLocked) { var _bk = card.querySelector('.book'); if (_bk) _bk.style.display = 'none'; }
        pkgWrap.appendChild(card);
      });
      body.appendChild(pkgWrap);
    }
    legFlowContainer.appendChild(section);
    return section;
  }

  function _selectLegPackage(legIdx, pkg) {
    if (!legFlow) return;
    if (!legFlow.selections) legFlow.selections = {};
    var leg = legFlow.legs[legIdx];
    legFlow.selections[legIdx] = { packageId: pkg.packageId, package: pkg, label: leg && leg.label || 'Leg ' + (legIdx + 1), role: leg && leg.role || 'internal' };
    _recomputeTotal(); /* [carryover-total-a] */
    var nextIdx = legIdx + 1;
    while (nextIdx < legFlow.legs.length && legFlow.selections[nextIdx]) nextIdx++;
    legFlow.currentLegIndex = nextIdx;
    persistState();
    _syncItineraryToServer();
    _renderLegFlow();
    var allSelected = legFlow.legs.every(function(_, i) { return !!legFlow.selections[i]; });
    if (allSelected) { setTimeout(function() { try { _showTripSummary(); } catch (e) { console.error('[BODRLESS] trip summary failed', e); addMsg('Your trip total is KES ' + Math.round(legFlow.runningTotalKES || 0).toLocaleString() + '. Enter your details to continue.', 'bot'); showPassengerForm('full'); } }, 300); }
    else { setTimeout(function() { var ns = document.getElementById('leg-section-' + legFlow.currentLegIndex); if (ns) scrollToEl(ns); }, 150); }
  }

  function _unlockLeg(legIdx) {
    if (!legFlow || !legFlow.selections) return;
    var sel = legFlow.selections[legIdx];
    /* [carryover-total-b] total is recomputed after the delete */
    delete legFlow.selections[legIdx]; _recomputeTotal();
    legFlow.currentLegIndex = legIdx;
    var summary = document.getElementById('trip-summary-card'); if (summary) summary.remove();
    persistState(); _renderLegFlow();
    setTimeout(function() { _askChangeOptions(legIdx); }, 200);
  }

  function _askChangeOptions(legIdx) {
    var leg = legFlow.legs[legIdx]; var legLabel = leg ? (leg.label || 'Leg ' + (legIdx + 1)) : 'this leg';
    var banner = document.createElement('div'); banner.className = 'restore-banner'; banner.style.background = 'linear-gradient(135deg,#34495e,#2c3e50)';
    var h4 = document.createElement('h4'); h4.innerText = '🔄 Change ' + legLabel;
    var p  = document.createElement('p');  p.innerText = 'Want to see the same options again, or should I search with different criteria?';
    var acts = document.createElement('div'); acts.className = 'restore-banner-actions';
    var sameBtn = document.createElement('button'); sameBtn.className = 'restore-btn yes'; sameBtn.innerText = 'Same options';
    var newBtn  = document.createElement('button'); newBtn.className  = 'restore-btn no';  newBtn.innerText  = 'New search';
    sameBtn.onclick = function() { banner.remove(); var section = document.getElementById('leg-section-' + legIdx); if (section) scrollToEl(section); };
    newBtn.onclick  = function() { banner.remove(); legFlow._awaitingNewSearch = legIdx; addMsg('What should I adjust? (e.g. "cheaper hotel", "different airline")', 'bot'); input.focus(); };
    acts.appendChild(sameBtn); acts.appendChild(newBtn);
    banner.appendChild(h4); banner.appendChild(p); banner.appendChild(acts);
    messages.appendChild(banner); messages.scrollTop = messages.scrollHeight;
  }

  function _showTripSummary() {
    var ex = document.getElementById('trip-summary-card'); if (ex) ex.remove();
    if (!legFlow || !legFlow.selections) return;
    var selections = legFlow.selections; var legs = legFlow.legs;
    var total = legFlow.runningTotalKES || 0; var pax = (legFlow.tripParams && legFlow.tripParams.passengers) || 1; var currency = 'KES';
    var flightsTotal = 0, hotelsTotal = 0, transfersTotal = 0;
    for (var i = 0; i < legs.length; i++) {
      var sel = selections[i]; if (!sel) continue; var pkg = sel.package; if (!pkg) continue; var nights = (pkg.summary && pkg.summary.nights) || 1;
      var _bd = pkg.summary && pkg.summary.breakdown; /* [breakdown-kes] */ if (_bd) { flightsTotal += _bd.flightsKES || 0; hotelsTotal += _bd.hotelKES || 0; transfersTotal += _bd.transfersKES || 0; continue; }
      if (pkg.transport && pkg.transport.price) flightsTotal += Number(pkg.transport.price) || 0;
      if (pkg.returnTransport && pkg.returnTransport.price) flightsTotal   += Number(pkg.returnTransport.price) || 0;
      if (pkg.hotel && pkg.hotel.pricePerNight)             hotelsTotal    += (Number(pkg.hotel.pricePerNight) || 0) * nights;
      var trs = pkg.transfers || []; for (var ti = 0; ti < trs.length; ti++) transfersTotal += Number(trs[ti].price) || 0;
    }
    var hotelDeposit = Math.round(hotelsTotal * 0.30);
    var depositTotal = Math.round(flightsTotal + hotelDeposit);
    var balanceDue   = Math.round(hotelsTotal - hotelDeposit + transfersTotal);
    var card = document.createElement('div'); card.className = 'trip-summary'; card.id = 'trip-summary-card';
    var sh = document.createElement('div'); sh.className = 'trip-summary-header';
    var st = document.createElement('div'); st.className = 'trip-summary-title'; st.innerText = '🎉 Your complete trip';
    var ss = document.createElement('div'); ss.className = 'trip-summary-sub'; ss.innerText = legs.length + ' legs · ' + pax + ' traveler(s)';
    sh.appendChild(st); sh.appendChild(ss);
    var legsDiv = document.createElement('div'); legsDiv.className = 'trip-summary-legs';
    for (var li = 0; li < legs.length; li++) {
      var lsel = selections[li]; if (!lsel) continue; var lleg = legs[li]; var lpkg = lsel.package; var lcfg = LEG_CONFIG[lleg.role] || { icon: '📍' };
      var tsLeg = document.createElement('div'); tsLeg.className = 'ts-leg';
      var tsLabel = document.createElement('div'); tsLabel.className = 'ts-leg-label'; tsLabel.innerText = lcfg.icon + ' ' + (lleg.roleLabel || lleg.label || 'Leg ' + (li + 1));
      var tsDetail = document.createElement('div'); tsDetail.className = 'ts-leg-detail';
      var dParts = []; if (lpkg.transport) dParts.push(lpkg.transport.airline || 'Flight'); if (lpkg.hotel) dParts.push(lpkg.hotel.name || 'Hotel'); tsDetail.innerText = dParts.join(' · ') || lleg.label || '';
      var tsSub = document.createElement('div'); tsSub.className = 'ts-leg-sub'; if (lpkg.summary && lpkg.summary.nights > 0) tsSub.innerText = lpkg.summary.nights + ' nights';
      var tsPrice = document.createElement('div'); tsPrice.className = 'ts-leg-price'; tsPrice.innerText = fmtPrice(lpkg.summary && lpkg.summary.totalPrice || 0, currency);
      var changeLink = document.createElement('button'); changeLink.style.cssText = 'font-size:11px;color:var(--et-gold);font-weight:600;cursor:pointer;border:none;background:none;padding:2px 0;margin-top:4px;display:block;'; changeLink.innerText = '✏️ Change this leg';
      (function(idx) { changeLink.onclick = function() { card.remove(); _unlockLeg(idx); }; })(li);
      tsLeg.appendChild(tsLabel); tsLeg.appendChild(tsDetail); tsLeg.appendChild(tsSub); tsLeg.appendChild(tsPrice); tsLeg.appendChild(changeLink);
      legsDiv.appendChild(tsLeg);
    }
    var totalDiv = document.createElement('div'); totalDiv.className = 'trip-summary-total';
    var totalPrice = document.createElement('div'); totalPrice.className = 'ts-total-price'; totalPrice.innerText = fmtPrice(Math.round(total), currency);
    var totalSub = document.createElement('div'); totalSub.className = 'ts-total-sub'; totalSub.innerText = fmtPrice(Math.round(total / pax), currency) + '/person';
    totalDiv.appendChild(totalPrice); totalDiv.appendChild(totalSub);
    var depBreak = document.createElement('div'); depBreak.className = 'deposit-breakdown';
    var depTitle = document.createElement('div'); depTitle.style.cssText = 'font-size:11px;font-weight:700;color:var(--et-navy);margin-bottom:8px;letter-spacing:0.5px;text-transform:uppercase;'; depTitle.innerText = '💳 Payment breakdown'; depBreak.appendChild(depTitle);
    function makeDepRow(label, amount, cls) { var row = document.createElement('div'); row.className = 'deposit-row' + (cls ? ' ' + cls : ''); var l = document.createElement('span'); l.innerText = label; var a = document.createElement('span'); a.innerText = fmtPrice(amount, currency); row.appendChild(l); row.appendChild(a); depBreak.appendChild(row); }
    makeDepRow('Flights (100%)', Math.round(flightsTotal));
    makeDepRow('Hotel deposit (30%)', hotelDeposit);
    makeDepRow('Deposit total', depositTotal, 'total');
    makeDepRow('Balance before travel', balanceDue, 'balance');
    totalDiv.appendChild(depBreak);
    var actions = document.createElement('div'); actions.className = 'summary-actions';
    var fullPayBtn = document.createElement('button'); fullPayBtn.className = 'summary-action-btn primary'; fullPayBtn.innerText = '💳 Pay in full — ' + fmtPrice(Math.round(total), currency); fullPayBtn.onclick = function() { _startBooking('full'); };
    var depositBtn = document.createElement('button'); depositBtn.className = 'summary-action-btn primary'; depositBtn.style.background = 'var(--et-green)'; depositBtn.innerText = '✅ Pay deposit — ' + fmtPrice(depositTotal, currency); depositBtn.onclick = function() { _startBooking('deposit'); };
    var flightsOnlyBtn = document.createElement('button'); flightsOnlyBtn.className = 'summary-action-btn secondary'; flightsOnlyBtn.innerText = '✈️ Flights only — ' + fmtPrice(Math.round(flightsTotal), currency); flightsOnlyBtn.onclick = function() { _startBooking('flights_only'); };
    var changeBtn2 = document.createElement('button'); changeBtn2.className = 'summary-action-btn secondary'; changeBtn2.innerText = '🔄 Change a leg'; changeBtn2.onclick = function() { card.remove(); _renderLegFlow(); addMsg('Tap ✏️ on any leg to change it.', 'bot'); };
    actions.appendChild(fullPayBtn); actions.appendChild(depositBtn); actions.appendChild(flightsOnlyBtn); actions.appendChild(changeBtn2);
    card.appendChild(sh); card.appendChild(legsDiv); card.appendChild(totalDiv); card.appendChild(actions);
    messages.appendChild(card); messages.scrollTop = messages.scrollHeight;
  }

  function _startBooking(paymentType) {
    if (!legFlow || !legFlow.selections) return;
    var summaryCard = document.getElementById('trip-summary-card'); if (summaryCard) summaryCard.remove();
    addMsg('Great! Just need a few details to confirm your booking.', 'bot');
    showPassengerForm(paymentType);
  }

  function showPassengerForm(paymentType) {
    var ex = document.getElementById('et-name-form'); if (ex) ex.remove();
    var pax = (legFlow && legFlow.tripParams && legFlow.tripParams.passengers) || 1;
    var form = document.createElement('div'); form.className = 'name-form'; form.id = 'et-name-form';
    var fp = document.createElement('p'); fp.innerText = 'Enter details for ' + pax + ' traveler' + (pax > 1 ? 's' : '') + ':'; form.appendChild(fp);
    var pInputs = []; var yr = new Date().getFullYear();
    function buildDob() { var row = document.createElement('div'); row.className = 'dob-row'; var d = document.createElement('select'); d.innerHTML = '<option value="">Day</option>' + Array.from({length:31},function(_,i){return '<option value="'+(i+1)+'">'+(i+1)+'</option>';}).join(''); var m = document.createElement('select'); m.innerHTML = '<option value="">Month</option>' + ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'].map(function(mn,i){return '<option value="'+(i+1)+'">'+mn+'</option>';}).join(''); var y = document.createElement('select'); y.innerHTML = '<option value="">Year</option>' + Array.from({length:100},function(_,i){return yr-i;}).map(function(yy){return '<option value="'+yy+'">'+yy+'</option>';}).join(''); row.appendChild(d); row.appendChild(m); row.appendChild(y); return {row:row,d:d,m:m,y:y}; }
    for (var pi = 0; pi < pax; pi++) {
      var pb = document.createElement('div'); pb.style.cssText = 'margin-bottom:12px;padding-bottom:10px;border-bottom:' + (pi < pax-1 ? '1px solid var(--et-border)' : 'none') + ';';
      if (pax > 1) { var pl = document.createElement('div'); pl.style.cssText = 'font-size:11px;font-weight:700;color:var(--et-navy);margin-bottom:6px;'; pl.innerText = 'Traveler ' + (pi + 1); pb.appendChild(pl); }
      var fn = document.createElement('input'); fn.className = 'name-input'; fn.placeholder = 'First name'; fn.type = 'text'; pb.appendChild(fn);
      var ln = document.createElement('input'); ln.className = 'name-input'; ln.placeholder = 'Last name';  ln.type = 'text'; pb.appendChild(ln);
      var dl = document.createElement('div'); dl.className = 'field-label'; dl.innerText = 'Date of birth'; pb.appendChild(dl);
      var dob = buildDob(); pb.appendChild(dob.row);
      var gs = document.createElement('select'); gs.className = 'name-input'; gs.innerHTML = '<option value="male">Male</option><option value="female">Female</option>'; pb.appendChild(gs);
      var cl = document.createElement('label'); cl.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:11px;color:var(--et-navy);margin-bottom:8px;'; var cc = document.createElement('input'); cc.type = 'checkbox'; cl.appendChild(cc); cl.appendChild(document.createTextNode('This traveler is a child')); pb.appendChild(cl);
      var idl = document.createElement('div'); idl.className = 'field-label'; idl.innerText = 'Passport or National ID'; pb.appendChild(idl);
      var ii = document.createElement('input'); ii.className = 'name-input'; ii.placeholder = 'Passport / ID number'; ii.type = 'text'; pb.appendChild(ii);
      pInputs.push({fn:fn,ln:ln,d:dob.d,m:dob.m,y:dob.y,gs:gs,cc:cc,ii:ii}); form.appendChild(pb);
    }
    var cl2 = document.createElement('div'); cl2.style.cssText = 'font-size:11px;font-weight:700;color:var(--et-navy);margin-bottom:6px;'; cl2.innerText = 'Contact details'; form.appendChild(cl2);
    var phi = document.createElement('input'); phi.className = 'name-input'; phi.placeholder = 'Phone (e.g. 0712345678)'; phi.type = 'tel'; form.appendChild(phi);
    var emi = document.createElement('input'); emi.className = 'name-input'; emi.placeholder = 'Email'; emi.type = 'email'; form.appendChild(emi);
    var em = document.createElement('div'); em.style.cssText = 'color:var(--et-red);font-size:11px;margin-bottom:8px;display:none;'; form.appendChild(em);
    var cfb = document.createElement('button'); cfb.className = 'confirm-btn';
    cfb.innerText = paymentType === 'full' ? 'Confirm & Pay in Full' : paymentType === 'deposit' ? 'Confirm & Pay Deposit' : 'Confirm Flight Bookings';
    cfb.onclick = function() {
      em.style.display = 'none'; var passengers = [];
      for (var k = 0; k < pInputs.length; k++) {
        var pin = pInputs[k]; var f = pin.fn.value.trim(), l = pin.ln.value.trim();
        if (!f || !l) { em.innerText = 'Please fill in all traveler names.'; em.style.display = 'block'; return; }
        var dd = pin.d.value, mm = pin.m.value, yy = pin.y.value;
        if (!dd || !mm || !yy) { em.innerText = 'Please select date of birth for traveler ' + (k+1) + '.'; em.style.display = 'block'; return; }
        var dstr = yy + '-' + String(mm).padStart(2,'0') + '-' + String(dd).padStart(2,'0');
        var idn = pin.ii.value.trim(); if (!pin.cc.checked && !idn) { em.innerText = 'Passport/ID required for traveler ' + (k+1) + '.'; em.style.display = 'block'; return; }
        passengers.push({firstName:f,lastName:l,dateOfBirth:dstr,gender:pin.gs.value,type:pin.cc.checked?'child':'adult',idNumber:idn||null});
      }
      var phone = phi.value.trim(), email = emi.value.trim();
      if (!phone) { em.innerText = 'Phone number is required.'; em.style.display = 'block'; return; }
      if (!email) { em.innerText = 'Email is required.'; em.style.display = 'block'; return; }
      cfb.innerText = 'Processing...'; cfb.disabled = true;
      if (itineraryId) { fetch(apiBase + '/api/trips/itinerary/' + itineraryId + '/attach-phone', { method: 'POST', headers: {'Content-Type':'application/json','x-api-key': agencyKey}, body: JSON.stringify({ phone: phone, agencyId: agencyKey }) }).catch(function(){}); }
      var selectedPackages = [];
      if (legFlow && legFlow.selections) { var sels = legFlow.selections; for (var si = 0; si < legFlow.legs.length; si++) { if (sels[si] && sels[si].package) selectedPackages.push(legFlow.legs.some(function(l){ return l.role === 'departure'; }) && legFlow.legs[si].role !== 'departure' ? Object.assign({}, sels[si].package, { returnTransport: null }) : sels[si].package); } }
      fetch(apiBase + '/api/trips/book-init', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ agencyId: agencyKey, guestName: passengers[0].firstName + ' ' + passengers[0].lastName, guestPhone: phone, guestEmail: email, passengers: passengers, packages: selectedPackages, visitorId: visitorToken, paymentType: paymentType, itineraryId: itineraryId || null, legFlow: legFlow }) })
      .then(function(r){ return r.json().then(function(d){ return {ok:r.ok,data:d}; }); })
      .then(function(res) {
        if (!res.ok || !res.data.success) { em.innerText = (res.data && res.data.error) || 'Booking failed.'; em.style.display = 'block'; cfb.innerText = 'Confirm Booking'; cfb.disabled = false; return; }
        form.remove(); var ref = res.data.bookingRef || (res.data.refs && res.data.refs.join(', '));
        addMsg('🎉 Booking confirmed! Ref: ' + ref + '. Check your phone for the M-Pesa prompt.', 'bot');
        if (paymentType === 'full') { legFlow = null; itineraryId = null; persistState(); }
      })
      .catch(function() { em.innerText = 'Network error. Please try again.'; em.style.display = 'block'; cfb.innerText = 'Confirm Booking'; cfb.disabled = false; });
    };
    form.appendChild(cfb);
    var cancelBtn = document.createElement('button');
    cancelBtn.className = 'summary-action-btn secondary';
    cancelBtn.innerText = '✕ Cancel and go back';
    cancelBtn.style.marginTop = '8px';
    cancelBtn.onclick = function () {
      form.remove();
      if (visitorToken && conversationId) {
        wapi('POST', '/conversations/' + conversationId + '/cancel-booking').catch(function () {});
      }
      addMsg('No problem ' + (guestName || '') + ' — your options are still above. Take your time.', 'bot');
    };
    form.appendChild(cancelBtn);
    var tb = document.createElement('div'); tb.className = 'trust-badge'; tb.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></svg> Secure payment via M-Pesa'; form.appendChild(tb);
    messages.appendChild(form); messages.scrollTop = messages.scrollHeight;
  }

  function _syncItineraryToServer() {
    fetch(apiBase + '/api/trips/itinerary/save', { method: 'POST', headers: {'Content-Type':'application/json','x-api-key': agencyKey}, body: JSON.stringify({ itineraryId: itineraryId, sessionId: sessionId, agencyId: agencyKey, channel: 'widget', tripParams: legFlow && legFlow.tripParams, legFlow: legFlow, status: 'active' }) })
    .then(function(r){ return r.json(); })
    .then(function(d) { if (d && d.itineraryId && !itineraryId) { itineraryId = d.itineraryId; persistState(); } })
    .catch(function(){});
  }

  function addPackage(p, i, legIdx, onSelect) {
    var div = document.createElement('div'); div.className = 'package';
    var t = p.transport || null, rt = p.returnTransport || null, h = p.hotel || null;
    var tr = p.transfers || null, s = p.summary || {};
    var cur = s.currency || 'KES', total = Math.round(s.totalPrice || 0);
    var ppp = Math.round(s.pricePerPerson || 0), nights = s.nights || 0, pax = s.passengers || 1;
    var route = s.route || ((t && t.origin ? t.origin : 'TBC') + ' to ' + (t && t.destination ? t.destination : 'TBC'));
    var ph = document.createElement('div'); ph.className = 'pkg-header';
    var pt = document.createElement('span'); pt.className = 'pkg-title'; pt.innerText = 'Option ' + (i + 1);
    var pr = document.createElement('span'); pr.className = 'pkg-route'; pr.innerText = route;
    ph.appendChild(pt); ph.appendChild(pr);
    var pb = document.createElement('div'); pb.className = 'pkg-body';
    if (t) { var isb = (t.transportType||'').toLowerCase()==='bus', ist = (t.transportType||'').toLowerCase()==='train'; var sub = (t.origin||'TBC')+' → '+(t.destination||'TBC')+' · '+fmtTime(t.departureTime)+' - '+fmtTime(t.arrivalTime); if (t.stops) sub += ' · '+t.stops; if (t.cabinClass) sub += ' · '+t.cabinClass; if (!isb && t.baggageSummary) sub += ' · '+t.baggageSummary; sub += ' · '+fmtPrice(t.price,t.currency); pb.appendChild(makeRow(isb?(/safari vehicle|transfer/i.test(String(t.airline||t.provider||''))?'Road transfer':'Outbound Bus'):ist?'Train':'Outbound Flight',t.airline||t.provider||'TBC',sub)); if (t.policySummary) pb.appendChild(makeHL(t.policySummary,t.isRefundable===true?'good':t.isRefundable===false?'warn':'neutral')); }
    if (rt) { var rsub = (rt.origin||'TBC')+' → '+(rt.destination||'TBC')+' · '+fmtTime(rt.departureTime)+' - '+fmtTime(rt.arrivalTime); if (rt.baggageSummary) rsub += ' · '+rt.baggageSummary; rsub += ' · '+fmtPrice(rt.price,rt.currency); pb.appendChild(makeRow('Return Flight',rt.airline||rt.provider||'TBC',rsub)); }
    if (h) {
      var stars = h.stars ? Array(Math.min(Math.round(h.stars),5)+1).join('★') : '';
      var hsub = (h.location||'TBC'); if (nights > 0) hsub += ' · '+nights+' nights · '+fmtPrice(h.pricePerNight,h.currency)+'/night';
      if (h.images && h.images.length > 0) { var hi = document.createElement('img'); hi.src = h.images[0]; hi.alt = h.name||'Hotel'; hi.style.cssText = 'width:100%;height:140px;object-fit:cover;border-radius:10px;margin-bottom:8px;display:block;'; hi.onerror = function(){ this.style.display='none'; }; pb.appendChild(hi); }
      pb.appendChild(makeRow(h._isAccessible ? '♿ Accessible Hotel' : 'Hotel',(h.name||'TBC')+(stars?' '+stars:''),hsub));
      if (h.mealPlan) pb.appendChild(makeHL('🍽️ '+h.mealPlan.replace(/_/g,' '),'neutral'));
      pb.appendChild(makeHL(h.policySummary||(h.isRefundable===false?'⚠️ Non-refundable':'Refund terms confirmed at booking'),h.isRefundable===false?'warn':h.isRefundable===true||h.policySummary?'good':'neutral'));
      if (h.priceMatchApplied) { pb.appendChild(makeHL('🏷️ Price matched — saving KES '+Math.round(h.priceMatchSaving||0).toLocaleString()+'/night vs '+h.priceMatchOta,'good')); }
    }
    var trl = Array.isArray(tr) ? tr : (tr ? [tr] : []);
    if (trl.length > 0) { var tsub = trl.map(function(x){ return (x.legType==='departure'?'Departure':'Arrival')+': '+(x.description||x.location||'TBC')+' ('+fmtPrice(x.price,x.currency)+')'; }).join(' · ');       pb.appendChild(makeRow(h && h._isAccessible ? '♿ Wheelchair Accessible Vehicle' : 'Transfer', trl[0].provider||'Bodrless Transfer', tsub));
    }
    var pf = document.createElement('div'); pf.className = 'pkg-footer';
    var ppd = document.createElement('div'); ppd.className = 'pkg-price'; ppd.innerText = fmtPrice(total,cur);
    var pps = document.createElement('small'); pps.innerText = fmtPrice(ppp,cur)+'/person · '+pax+' traveller(s)'; ppd.appendChild(pps);
    if (onSelect) {
      var selBtn = document.createElement('button'); selBtn.className = 'select-btn'; selBtn.innerText = 'Choose this option';
      var detailsBtn = document.createElement('button'); detailsBtn.className = 'select-btn'; detailsBtn.style.cssText = 'background:transparent;color:var(--et-navy);border:1.5px solid var(--et-border);margin-right:6px;'; detailsBtn.innerText = 'Details ▾';
      var pkgBodyEl = div.querySelector('.pkg-body');
      var collapsed = true; if (pkgBodyEl) pkgBodyEl.style.display = 'none';
      detailsBtn.onclick = function() { if (!pkgBodyEl) return; collapsed = !collapsed; pkgBodyEl.style.display = collapsed ? 'none' : 'block'; detailsBtn.innerText = collapsed ? 'Details ▾' : 'Details ▲'; };
      selBtn.onclick = function() { selBtn.innerText = 'Selected ✓'; selBtn.className = 'select-btn selected'; selBtn.disabled = true; detailsBtn.style.display = 'none'; onSelect(p);
        selectedPkgHold = { package: p, savedAt: Date.now() };
        if (visitorToken && conversationId) {
          wapi('PUT', '/conversations/' + conversationId + '/state', {
            legFlow: legFlow, itineraryId: itineraryId,
            selectedPkg: { package: p, savedAt: new Date().toISOString() },
          }).catch(function () {});
        }
        persistState();
      };
      pf.appendChild(ppd); pf.appendChild(detailsBtn); pf.appendChild(selBtn);
    } else {
      var bk = document.createElement('button'); bk.className = 'book'; bk.innerText = 'Book Now';
      bk.onclick = function(){ showNameFormStandalone(p, bk); };
      pf.appendChild(ppd); pf.appendChild(bk);
    }
    if (p._cacheResult && p._cacheResult.widget && p._cacheResult.widget.supplierBreakdown) {
      addSupplierComparison(div, p._cacheResult.widget.supplierBreakdown);
    }
    div.appendChild(ph); div.appendChild(pb); div.appendChild(pf);
    return div;
  }

  function showNameFormStandalone(p, bookBtn) {
    var ex = document.getElementById('et-name-form'); if (ex) ex.remove();
    var pc = (p.summary && p.summary.passengers) ? p.summary.passengers : 1;
    var form = document.createElement('div'); form.className = 'name-form'; form.id = 'et-name-form';
    var fp = document.createElement('p'); fp.innerText = 'Enter passenger details:'; form.appendChild(fp);
    var pInputs = []; var yr = new Date().getFullYear();
    function buildDob2() { var row = document.createElement('div'); row.className = 'dob-row'; var d = document.createElement('select'); d.innerHTML = '<option value="">Day</option>' + Array.from({length:31},function(_,i){return '<option value="'+(i+1)+'">'+(i+1)+'</option>';}).join(''); var m = document.createElement('select'); m.innerHTML = '<option value="">Month</option>' + ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'].map(function(mn,i){return '<option value="'+(i+1)+'">'+mn+'</option>';}).join(''); var y = document.createElement('select'); y.innerHTML = '<option value="">Year</option>' + Array.from({length:100},function(_,i){return yr-i;}).map(function(yy){return '<option value="'+yy+'">'+yy+'</option>';}).join(''); row.appendChild(d); row.appendChild(m); row.appendChild(y); return {row:row,d:d,m:m,y:y}; }
    for (var pi2 = 0; pi2 < pc; pi2++) {
      var pb2 = document.createElement('div'); pb2.style.cssText = 'margin-bottom:12px;padding-bottom:10px;border-bottom:'+(pi2<pc-1?'1px solid var(--et-border)':'none')+';';
      if (pc > 1) { var pl2 = document.createElement('div'); pl2.style.cssText='font-size:11px;font-weight:700;color:var(--et-navy);margin-bottom:6px;'; pl2.innerText='Traveler '+(pi2+1); pb2.appendChild(pl2); }
      var fn2=document.createElement('input');fn2.className='name-input';fn2.placeholder='First name';fn2.type='text';pb2.appendChild(fn2);
      var ln2=document.createElement('input');ln2.className='name-input';ln2.placeholder='Last name';ln2.type='text';pb2.appendChild(ln2);
      var dl2=document.createElement('div');dl2.className='field-label';dl2.innerText='Date of birth';pb2.appendChild(dl2);
      var dob2=buildDob2();pb2.appendChild(dob2.row);
      var gs2=document.createElement('select');gs2.className='name-input';gs2.innerHTML='<option value="male">Male</option><option value="female">Female</option>';pb2.appendChild(gs2);
      var cl3=document.createElement('label');cl3.style.cssText='display:flex;align-items:center;gap:6px;font-size:11px;color:var(--et-navy);margin-bottom:8px;';var cc3=document.createElement('input');cc3.type='checkbox';cl3.appendChild(cc3);cl3.appendChild(document.createTextNode('Child'));pb2.appendChild(cl3);
      var idl2=document.createElement('div');idl2.className='field-label';idl2.innerText='Passport / National ID';pb2.appendChild(idl2);
      var ii2=document.createElement('input');ii2.className='name-input';ii2.placeholder='ID number';ii2.type='text';pb2.appendChild(ii2);
      pInputs.push({fn:fn2,ln:ln2,d:dob2.d,m:dob2.m,y:dob2.y,gs:gs2,cc:cc3,ii:ii2}); form.appendChild(pb2);
    }
    var cl4=document.createElement('div');cl4.style.cssText='font-size:11px;font-weight:700;color:var(--et-navy);margin-bottom:6px;';cl4.innerText='Contact';form.appendChild(cl4);
    var phi2=document.createElement('input');phi2.className='name-input';phi2.placeholder='Phone';phi2.type='tel';form.appendChild(phi2);
    var emi2=document.createElement('input');emi2.className='name-input';emi2.placeholder='Email';emi2.type='email';form.appendChild(emi2);
    var em2=document.createElement('div');em2.style.cssText='color:var(--et-red);font-size:11px;margin-bottom:8px;display:none;';form.appendChild(em2);
    var cfb2=document.createElement('button');cfb2.className='confirm-btn';cfb2.innerText='Confirm Booking';
    cfb2.onclick=function(){
      em2.style.display='none'; var pax2=[];
      for(var k=0;k<pInputs.length;k++){var pin=pInputs[k];var f=pin.fn.value.trim(),l=pin.ln.value.trim();if(!f||!l){em2.innerText='Please fill in all names.';em2.style.display='block';return;}var dd=pin.d.value,mm=pin.m.value,yy=pin.y.value;if(!dd||!mm||!yy){em2.innerText='Date of birth required.';em2.style.display='block';return;}var dstr=yy+'-'+String(mm).padStart(2,'0')+'-'+String(dd).padStart(2,'0');var idn=pin.ii.value.trim();if(!pin.cc.checked&&!idn){em2.innerText='ID required.';em2.style.display='block';return;}pax2.push({firstName:f,lastName:l,dateOfBirth:dstr,gender:pin.gs.value,type:pin.cc.checked?'child':'adult',idNumber:idn||null});}
      var phone2=phi2.value.trim(),email2=emi2.value.trim();if(!phone2){em2.innerText='Phone required.';em2.style.display='block';return;}if(!email2){em2.innerText='Email required.';em2.style.display='block';return;}
      cfb2.innerText='Processing...';cfb2.disabled=true;
      fetch(apiBase+'/api/trips/book-init',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({agencyId:agencyKey,guestName:pax2[0].firstName+' '+pax2[0].lastName,guestPhone:phone2,guestEmail:email2,passengers:pax2,package:p,visitorId:visitorToken})})
      .then(function(r){return r.json().then(function(d){return{ok:r.ok,data:d};});})
      .then(function(res){if(!res.ok&&res.data&&res.data.code==='PRICE_CHANGED'){form.remove();showPriceAlert(res.data,{guestName:pax2[0].firstName+' '+pax2[0].lastName,phone:phone2,email:email2,passengers:pax2,pkg:p},bookBtn);return;}if(!res.ok||!res.data.success){em2.innerText=(res.data&&res.data.error)||'Booking failed.';em2.style.display='block';cfb2.innerText='Confirm Booking';cfb2.disabled=false;return;}form.remove();continueToPayment(res.data,{guestName:pax2[0].firstName+' '+pax2[0].lastName,phone:phone2,email:email2,passengers:pax2},bookBtn);})
      .catch(function(){em2.innerText='Network error.';em2.style.display='block';cfb2.innerText='Confirm Booking';cfb2.disabled=false;});
    };
    form.appendChild(cfb2);
    var cancelBtn = document.createElement('button');
    cancelBtn.className = 'summary-action-btn secondary';
    cancelBtn.innerText = '✕ Cancel and go back';
    cancelBtn.style.marginTop = '8px';
    cancelBtn.onclick = function () {
      form.remove();
      if (visitorToken && conversationId) {
        wapi('POST', '/conversations/' + conversationId + '/cancel-booking').catch(function () {});
      }
      addMsg('No problem ' + (guestName || '') + ' — your options are still above. Take your time.', 'bot');
    };
    form.appendChild(cancelBtn);
    var tb2=document.createElement('div');tb2.className='trust-badge';tb2.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></svg> Secure payment via M-Pesa';form.appendChild(tb2);
    messages.appendChild(form);messages.scrollTop=messages.scrollHeight;
  }

  function showPriceAlert(info, ctx, btn) {
    var ex=document.getElementById('et-price-alert');if(ex)ex.remove();
    var d=document.createElement('div');d.className='price-alert';d.id='et-price-alert';
    var p=document.createElement('p');p.innerHTML='Price changed: <span style="text-decoration:line-through;color:var(--et-muted);">'+fmtPrice(info.oldPrice,info.currency)+'</span> → <strong style="color:var(--et-red);">'+fmtPrice(info.newPrice,info.currency)+'</strong>';
    d.appendChild(p);var acts=document.createElement('div');acts.className='price-alert-actions';
    var ap=document.createElement('button');ap.className='price-approve';ap.innerText='Approve new price';
    var ca=document.createElement('button');ca.className='price-cancel';ca.innerText='Cancel';
    acts.appendChild(ap);acts.appendChild(ca);d.appendChild(acts);messages.appendChild(d);messages.scrollTop=messages.scrollHeight;
    ca.onclick=function(){d.remove();addMsg('Booking cancelled — no charge was made.','bot');};
    ap.onclick=function(){ap.disabled=true;ca.disabled=true;ap.innerText='Processing...';fetch(apiBase+'/api/trips/book-init',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({agencyId:agencyKey,guestName:ctx.guestName,guestPhone:ctx.phone,guestEmail:ctx.email,passengers:ctx.passengers,package:ctx.pkg,priceApproved:true,visitorId:visitorToken})}).then(function(r){return r.json().then(function(data){return{ok:r.ok,data:data};});}).then(function(res){d.remove();if(!res.ok||!res.data.success){addMsg((res.data&&res.data.error)||'Booking failed.','bot');return;}continueToPayment(res.data,ctx,btn);}).catch(function(){d.remove();addMsg('Network error.','bot');});};
  }

  function continueToPayment(data, ctx, btn) {
    var ref=data.bookingRef,total=data.totalPrice,cur=data.currency;
    addMsg('Flight held! Ref: '+ref+'. Total: '+cur+' '+total.toLocaleString()+'. Sending M-Pesa prompt to '+ctx.phone+'...','bot');
    fetch(apiBase+'/api/trips/book-pay',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({bookingRef:ref,phone:ctx.phone,amount:total,currency:cur,email:ctx.email,firstName:ctx.passengers[0].firstName,lastName:ctx.passengers[0].lastName})})
    .then(function(r){return r.json().then(function(d){return{ok:r.ok,data:d};});})
    .then(function(pr){if(!pr.ok||!pr.data.success){if(btn){btn.innerText='Payment failed';btn.style.background='var(--et-red)';}addMsg('Flight held but M-Pesa prompt failed. Contact support with ref '+ref+'.','bot');return;}if(btn){btn.innerText='Awaiting payment...';btn.style.background='#f0ad4e';btn.disabled=true;}addMsg('Check your phone and enter your PIN. Ref: '+ref+'.','bot');pollBookingStatus(ref,btn||{innerText:'',style:{}});});
  }

  function pollBookingStatus(ref, btn) {
    var a=0,max=40,iv=setInterval(function(){a++;fetch(apiBase+'/api/trips/booking/'+ref).then(function(r){return r.json();}).then(function(d){if(d.bookingStage==='paid'){clearInterval(iv);btn.innerText='Paid & Confirmed!';btn.style.background='#27ae60';addMsg('Payment received! Booking '+ref+' confirmed.','bot');}else if(d.bookingStage==='failed'||d.status==='cancelled'){clearInterval(iv);btn.innerText='Payment not received';btn.style.background='var(--et-red)';addMsg('Payment not received for '+ref+'.','bot');}else if(a>=max){clearInterval(iv);addMsg('Still waiting on payment for '+ref+'.','bot');}}).catch(function(){});},5000);
  }

  function showHotelEntry() {
    var card=document.createElement('div');card.className='et-welcome';card.id='et-hotel-entry';
    var eyebrow=document.createElement('div');eyebrow.className='et-welcome-eyebrow';eyebrow.innerText='Your Personal Concierge';
    var title=document.createElement('div');title.className='et-welcome-title';title.innerText='Welcome to '+agencyName;
    var body=document.createElement('div');body.className='et-welcome-body';body.innerText="It's a pleasure to have you with us. Tell me the occasion, your preferred dates, and how many guests — I'll find the perfect room and make it special.";
    var ctaBtn=document.createElement('button');ctaBtn.style.cssText='display:block;width:100%;background:var(--et-navy);color:white;border:none;padding:12px 20px;border-radius:20px;cursor:pointer;font-size:13px;font-weight:600;letter-spacing:0.3px;margin-top:4px;transition:background 0.2s;';ctaBtn.innerText='Start Planning';ctaBtn.onmouseover=function(){this.style.background='var(--et-gold)';};ctaBtn.onmouseout=function(){this.style.background='var(--et-navy)';};ctaBtn.onclick=function(){card.remove();setTimeout(function(){showHotelWelcome();input.focus();},300);};
    card.appendChild(eyebrow);card.appendChild(title);card.appendChild(body);card.appendChild(ctaBtn);messages.appendChild(card);messages.scrollTop=messages.scrollHeight;
  }

  function showHotelWelcome() {
    var card=document.createElement('div');card.className='et-welcome';
    var eyebrow=document.createElement('div');eyebrow.className='et-welcome-eyebrow';eyebrow.innerText='Your Personal Concierge';
    var title=document.createElement('div');title.className='et-welcome-title';title.innerText='Welcome to '+agencyName;
    var body=document.createElement('div');body.className='et-welcome-body';body.innerText="It's a pleasure to have you with us. Tell me the occasion, your preferred dates, and how many guests — I'll take care of finding the perfect room and making it special.";
    var divider=document.createElement('div');divider.className='et-divider';
    var promptLabel=document.createElement('div');promptLabel.className='et-prompts-label';promptLabel.innerText='Popular requests';
    var starters=(window.bodrlessStarters&&window.bodrlessStarters.length)?window.bodrlessStarters.slice(0,3):[
      {icon:'💍',title:'Honeymoon Stay',text:"We're honeymooners — what's your most romantic room for 5 nights?"},
      {icon:'👨‍👩‍👧',title:'Family Holiday',text:'Family room for 2 adults and 2 children, full board, arriving next weekend.'},
      {icon:'💼',title:'Business Trip',text:'Single business room for tomorrow night, early check-in if possible.'}
    ];
    card.appendChild(eyebrow);card.appendChild(title);card.appendChild(body);card.appendChild(divider);card.appendChild(promptLabel);
    starters.forEach(function(s){ var btn=document.createElement('button');btn.className='et-starter';var t=document.createElement('div');t.className='st-title';t.innerText=s.icon+'  '+s.title;var b=document.createElement('div');b.className='st-body';b.innerText=s.text;btn.appendChild(t);btn.appendChild(b);btn.onclick=function(){input.value=s.text;send();};card.appendChild(btn); });
    messages.appendChild(card);messages.scrollTop=messages.scrollHeight;
  }

  function addHotelPackage(p, idx, tripParams, isMultiProp, legIndex) {
    var div=document.createElement('div');div.className='package';
    var hotel=p.hotel||{};var summary=p.summary||{};
    var currency=hotel.currency||summary.currency||'KES';var nights=hotel.nights||summary.nights||1;
    var passengers=summary.passengers||1;var baseTotal=hotel.totalRate||(hotel.pricePerNight*nights)||summary.totalPrice||0;
    var pkgH=document.createElement('div');pkgH.className='pkg-header';
    var pt=document.createElement('span');pt.className='pkg-title';pt.innerText='Option '+(idx+1);
    var pr=document.createElement('span');pr.className='pkg-route';pr.innerText=hotel.location||summary.route||'Room';
    pkgH.appendChild(pt);pkgH.appendChild(pr);
    var pkgB=document.createElement('div');pkgB.className='pkg-body';
    var images=hotel.images||[];
    if(images.length>0){var img=document.createElement('img');img.src=images[0];img.alt=hotel.roomType||'Room';img.style.cssText='width:100%;height:160px;object-fit:cover;border-radius:10px;margin-bottom:10px;display:block;';img.onerror=function(){this.style.display='none';};pkgB.appendChild(img);}
    var stars=hotel.stars?Array(Math.min(Math.round(hotel.stars),5)+1).join('★'):'';
    pkgB.appendChild(makeRow('Property',(hotel.propertyName||hotel.name||'TBC')+(stars?' '+stars:''),hotel.location||hotel.address||''));
    pkgB.appendChild(makeRow('Room',hotel.roomType||'Standard Room',''));
    pkgB.appendChild(makeRow('Dates',(hotel.checkIn||'')+' → '+(hotel.checkOut||''),nights+' night'+(nights!==1?'s':'')+' · '+passengers+' guest(s)'));
    if(hotel.mealPlan) pkgB.appendChild(makeHL('🍽️ '+hotel.mealPlan.replace(/_/g,' '),'neutral'));
    pkgB.appendChild(makeCancelBadge(hotel.policySummary,hotel.isRefundable));
    if(hotel.priceMatchApplied) pkgB.appendChild(makeHL('🏷️ Price matched — saving KES '+Math.round(hotel.priceMatchSaving||0).toLocaleString()+'/night','good'));
    var pkgF=document.createElement('div');pkgF.className='pkg-footer';
    var pd=document.createElement('div');pd.className='pkg-price';
    var pm=document.createElement('span');pm.innerText=currency+' '+Math.round(baseTotal).toLocaleString();
    var ps=document.createElement('small');ps.innerText=currency+' '+Math.round(hotel.pricePerNight||0).toLocaleString()+'/night';
    pd.appendChild(pm);pd.appendChild(ps);
    var btnLabel = isMultiProp ? 'Select Room' : 'Reserve';
    var bk=document.createElement('button');bk.className='book';bk.innerText=btnLabel;
    bk.onclick=function(){
      bk.innerText='Selected ✓';bk.style.background='var(--et-green)';bk.disabled=true;
      showUpsellSection(p, tripParams || previousParams || {}, function(addedUpsells, transferInfo) {
        if (isMultiProp) {
          var propId = hotel.propertyId || p.groupSlug || ('prop-' + idx);
          hotelSelections[propId] = { pkg: p, upsells: addedUpsells, transfer: transferInfo };
          _updateMultiPropSlot(legIndex !== undefined ? legIndex : idx, hotel.propertyName || 'Property', true);
          var allDone = hotelLegMeta && Object.keys(hotelSelections).length >= hotelLegMeta.legCount;
          if (allDone) { addMsg('All rooms selected. Enter your details below to complete the reservation.', 'bot'); showHotelGuestFormMulti(); }
        } else {
          showHotelGuestForm(p, bk, addedUpsells, transferInfo);
        }
      });
    };
    pkgF.appendChild(pd);pkgF.appendChild(bk);
    div.appendChild(pkgH);div.appendChild(pkgB);div.appendChild(pkgF);
    messages.appendChild(div);return div;
  }

  function showHotelGuestForm(p, bookBtn, addedUpsells, transferInfo) {
    var ex=document.getElementById('et-hotel-form');if(ex)ex.remove();
    var hotel=p.hotel||{};var summary=p.summary||{};
    var currency=hotel.currency||summary.currency||'KES';var total=summary.totalPrice||hotel.totalRate||0;
    var form=document.createElement('div');form.className='name-form';form.id='et-hotel-form';
    var fp=document.createElement('p');fp.innerText='Complete your reservation:';form.appendChild(fp);
    var ni=document.createElement('input');ni.className='name-input';ni.placeholder='Full name';ni.type='text';form.appendChild(ni);
    var pi=document.createElement('input');pi.className='name-input';pi.placeholder='Phone number';pi.type='tel';form.appendChild(pi);
    var ei=document.createElement('input');ei.className='name-input';ei.placeholder='Email (for voucher)';ei.type='email';form.appendChild(ei);
    var ri=document.createElement('textarea');ri.className='name-input';ri.placeholder='Special requests (optional)';ri.style.cssText='height:56px;resize:none;';form.appendChild(ri);
    var err=document.createElement('div');err.style.cssText='color:var(--et-red);font-size:11px;margin-bottom:8px;display:none;';form.appendChild(err);
    var cb=document.createElement('button');cb.className='confirm-btn';cb.innerText='Confirm Reservation';
    cb.onclick=function(){
      err.style.display='none';var name=ni.value.trim();var phone=pi.value.trim();
      if(!name){err.innerText='Please enter your name.';err.style.display='block';return;}
      if(!phone){err.innerText='Please enter your phone.';err.style.display='block';return;}
      cb.innerText='Processing...';cb.disabled=true;
      fetch(apiBase+'/api/hotel/reserve',{method:'POST',headers:{'Content-Type':'application/json','x-hotel-key':agencyKey},body:JSON.stringify({groupSlug:agencyKey,pkg:p,guestName:name,guestPhone:phone,guestEmail:ei.value.trim()||null,specialRequests:ri.value.trim()||null,addedUpsells:addedUpsells||[],transferInfo:transferInfo||null,channel:'widget'})})
      .then(function(r){return r.json().then(function(d){return{ok:r.ok,data:d};});})
      .then(function(res){if(!res.ok||!res.data.success){err.innerText=(res.data&&res.data.error)||'Reservation failed.';err.style.display='block';cb.innerText='Confirm Reservation';cb.disabled=false;return;}form.remove();addMsg('🏨 Reservation '+res.data.reservationRef+' confirmed. '+currency+' '+Math.round(total).toLocaleString()+' due.','bot');})
      .catch(function(){err.innerText='Network error.';err.style.display='block';cb.innerText='Confirm Reservation';cb.disabled=false;});
    };
    form.appendChild(cb);messages.appendChild(form);messages.scrollTop=messages.scrollHeight;
  }

  function showHotelGuestFormMulti() {
    var ex=document.getElementById('et-hotel-form');if(ex)ex.remove();
    var form=document.createElement('div');form.className='name-form';form.id='et-hotel-form';
    var fp=document.createElement('p');fp.innerText='Enter your details to complete all reservations:';form.appendChild(fp);
    var ni=document.createElement('input');ni.className='name-input';ni.placeholder='Full name';ni.type='text';form.appendChild(ni);
    var pi=document.createElement('input');pi.className='name-input';pi.placeholder='Phone number';pi.type='tel';form.appendChild(pi);
    var ei=document.createElement('input');ei.className='name-input';ei.placeholder='Email (for voucher)';ei.type='email';form.appendChild(ei);
    var ri=document.createElement('textarea');ri.className='name-input';ri.placeholder='Special requests (optional)';ri.style.cssText='height:56px;resize:none;';form.appendChild(ri);
    var err=document.createElement('div');err.style.cssText='color:var(--et-red);font-size:11px;margin-bottom:8px;display:none;';form.appendChild(err);
    var cb=document.createElement('button');cb.className='confirm-btn';cb.innerText='Confirm All Reservations';
    cb.onclick=function(){
      err.style.display='none';var name=ni.value.trim();var phone=pi.value.trim();
      if(!name){err.innerText='Name required.';err.style.display='block';return;}
      if(!phone){err.innerText='Phone required.';err.style.display='block';return;}
      cb.innerText='Processing...';cb.disabled=true;
      var bookings=Object.values(hotelSelections).map(function(sel){ return {pkg:sel.pkg,addedUpsells:sel.upsells||[],transferInfo:sel.transfer||null}; });
      fetch(apiBase+'/api/hotel/reserve-multi',{method:'POST',headers:{'Content-Type':'application/json','x-hotel-key':agencyKey},body:JSON.stringify({groupSlug:agencyKey,bookings:bookings,guestName:name,guestPhone:phone,guestEmail:ei.value.trim()||null,specialRequests:ri.value.trim()||null,channel:'widget'})})
      .then(function(r){return r.json().then(function(d){return{ok:r.ok,data:d};});})
      .then(function(res){
        if(!res.ok||!res.data.success){err.innerText=(res.data&&res.data.error)||'Reservation failed.';err.style.display='block';cb.innerText='Confirm All Reservations';cb.disabled=false;return;}
        form.remove();
        var refs=(res.data.refs||[res.data.reservationRef]).join(', ');
        addMsg('🏨 All reservations confirmed! References: '+refs+'. A voucher will be sent to your email.','bot');
        hotelSelections={};
      })
      .catch(function(){err.innerText='Network error.';err.style.display='block';cb.innerText='Confirm All Reservations';cb.disabled=false;});
    };
    form.appendChild(cb);messages.appendChild(form);messages.scrollTop=messages.scrollHeight;
  }

  function _checkLiveChatConfig() {
    var h = isHotelMode ? {'x-hotel-key': agencyKey} : {'x-api-key': agencyKey};
    fetch(apiBase + '/api/widget/chat/config', { headers: h })
      .then(function(r) { return r.json(); })
      .then(function(d) { _liveChatEnabled = !!(d && d.liveChatEnabled); })
      .catch(function() {});
  }

  function _offerLiveChat() {
    if (!_liveChatEnabled || _liveChatLinkShown || _inLiveChat) return;
    _liveChatLinkShown = true;
    var wrap = document.createElement('div');
    wrap.id = 'et-live-chat-offer';
    wrap.style.cssText = 'text-align:center;padding:2px 0 10px;font-size:11px;color:var(--et-muted);';
    wrap.innerHTML = 'Prefer to speak with someone? '
      + '<button id="et-talk-btn" style="background:none;border:none;color:var(--et-navy);'
      + 'font-size:11px;font-weight:600;cursor:pointer;text-decoration:underline;padding:0;">'
      + 'Talk to a person</button>';
    messages.appendChild(wrap);
    messages.scrollTop = messages.scrollHeight;
    document.getElementById('et-talk-btn').onclick = _startLiveChat;
  }

  function _startLiveChat() {
    var offer = document.getElementById('et-live-chat-offer');
    if (offer) offer.remove();
    showTyping();
    fetch(apiBase + '/api/widget/chat/start', {
      method: 'POST',
      headers: {'Content-Type':'application/json','x-visitor-token': visitorToken,'x-api-key': agencyKey},
      body: JSON.stringify({
  botHistory:    conversationHistory,
  tripParams:    previousParams,
  lastPackages:  [],
  rawTranscript: transcript.map(function(t) {
    if (t.type === 'user')     return { role: 'user', text: t.text };
    if (t.type === 'bot')      return { role: 'bot',  text: t.text };
    if (t.type === 'packages') return { role: 'bot',  text: '📦 ' + ((t.packages || []).length) + ' package option(s) shown' };
    return null;
  }).filter(Boolean),
})  
    })
    .then(function(r) { return r.json(); })
    .then(function(d) {
      hideTyping();
      if (!d.success) { addMsg("Couldn't connect right now — try again shortly.", 'bot'); return; }
      _liveChatThreadId = d.threadId;
      _inLiveChat = true;
      input.placeholder = 'Message the team…';
      var sys = document.createElement('div'); sys.className = 'msg bot';
      sys.style.cssText = 'font-style:italic;color:var(--et-muted);font-size:12px;'
        + 'text-align:center;background:transparent;border:none;box-shadow:none;';
      sys.innerText = '— You\\'re now chatting with the ' + CFG.name + ' team. We\\'ll reply shortly. —';
      messages.appendChild(sys);
      _showBackToAssistantLink();
      _startLiveChatPoll();
      messages.scrollTop = messages.scrollHeight;
    })
    .catch(function() { hideTyping(); addMsg("Couldn't connect right now.", 'bot'); });
  }

  function _showBackToAssistantLink() {
    if (document.getElementById('et-back-to-bot')) return;
    var bar = document.createElement('div'); bar.id = 'et-back-to-bot';
    bar.style.cssText = 'text-align:center;padding:6px;border-top:1px solid var(--et-border);'
      + 'background:var(--et-white);flex-shrink:0;';
    var btn = document.createElement('button');
    btn.style.cssText = 'background:none;border:none;color:var(--et-muted);font-size:11px;cursor:pointer;text-decoration:underline;';
    btn.innerText = '← Back to assistant';
    btn.onclick = _backToAssistant;
    bar.appendChild(btn);
    chatDiv.insertBefore(bar, inputArea);
  }

  function _backToAssistant() {
    if (_liveChatPollIv) { clearInterval(_liveChatPollIv); _liveChatPollIv = null; }
    var bar = document.getElementById('et-back-to-bot'); if (bar) bar.remove();
    _inLiveChat = false;
    input.placeholder = isHotelMode ? 'How can I help you plan your stay?' : 'Where would you like to go?';
    if (_liveChatThreadId) {
      fetch(apiBase + '/api/widget/chat/back', {
        method: 'POST',
        headers: {'Content-Type':'application/json','x-visitor-token': visitorToken,'x-api-key': agencyKey},
        body: JSON.stringify({ threadId: _liveChatThreadId })
      }).catch(function() {});
      _liveChatThreadId = null;
    }
    var sys = document.createElement('div'); sys.className = 'msg bot';
    sys.style.cssText = 'font-style:italic;color:var(--et-muted);font-size:12px;'
      + 'text-align:center;background:transparent;border:none;box-shadow:none;';
    sys.innerText = '— Back with the assistant —';
    messages.appendChild(sys); messages.scrollTop = messages.scrollHeight;
  }

  function _startLiveChatPoll() {
    if (_liveChatPollIv) clearInterval(_liveChatPollIv);
    var lastMsgAt = null;
    _liveChatPollIv = setInterval(function() {
      if (!_liveChatThreadId || !_inLiveChat) { clearInterval(_liveChatPollIv); return; }
      var url = apiBase + '/api/widget/chat/poll?threadId=' + _liveChatThreadId
      + (lastMsgAt ? '&after=' + encodeURIComponent(lastMsgAt) : '');
      fetch(url, { headers: {'x-visitor-token': visitorToken, 'x-api-key': agencyKey} })
      .then(function(r) { return r.json(); })
      .then(function(d) {
        if (!d.success) return;
        if (d.status === 'closed' || d.status === 'timeout') {
          clearInterval(_liveChatPollIv); _inLiveChat = false;
          var bar = document.getElementById('et-back-to-bot'); if (bar) bar.remove();
          input.placeholder = isHotelMode ? 'How can I help you plan your stay?' : 'Where would you like to go?';
        }
        (d.messages || []).forEach(function(msg) {
          if (msg.sender !== 'agent' && msg.sender !== 'system') return;
          var div = document.createElement('div'); div.className = 'msg bot';
          if (msg.sender === 'system') {
            div.style.cssText = 'font-style:italic;color:var(--et-muted);font-size:12px;'
              + 'text-align:center;background:transparent;border:none;box-shadow:none;';
          }
          div.innerText = msg.text || msg.body || ''; messages.appendChild(div);
          if (msg.packages && msg.packages.length) {
            msg.packages.forEach(function(p, i) { messages.appendChild(addPackage(p, i, 0, function(selectedPkg) { selectedPkgHold = { package: selectedPkg, savedAt: Date.now() }; persistState(); showNameFormStandalone(selectedPkg, null); })); });
          }
          messages.scrollTop = messages.scrollHeight;
          if (msg.created_at) lastMsgAt = msg.created_at;
        });
      })
      .catch(function() {});
    }, 5000);
  }

  function send() {
    var text = input.value.trim(); if (!text) return;

    if (_inLiveChat && _liveChatThreadId) {
      addMsg(text, 'user'); input.value = '';
      fetch(apiBase + '/api/widget/chat/send', {
        method: 'POST',
        headers: {'Content-Type':'application/json','x-visitor-token': visitorToken,'x-api-key': agencyKey},
        body: JSON.stringify({ threadId: _liveChatThreadId, text: text })
      }).catch(function() {});
      return;
    }

    if (_awaitingName) {
      _awaitingName = false;
      var heroEl = document.getElementById('et-hero'); if (heroEl) heroEl.remove();
      var rawName = text.trim().split(/\\s+/)[0];
      rawName = rawName.charAt(0).toUpperCase() + rawName.slice(1).toLowerCase();
      if (rawName.length >= 2 && rawName.length <= 30 && /^[a-zA-ZÀ-ÿ'-]+$/.test(rawName)) {
        saveName(rawName);
        addMsg(text, 'user'); transcript.push({ type: 'user', text: text }); persistState();
        input.value = '';
        var reaction = _pick(NAME_REACTIONS)(guestName);
        setTimeout(function () {
          addMsg(reaction, 'bot');
          _loadAndShowWishes();
          if (_pendingChip) {
            var chip = _pendingChip; _pendingChip = null;
            setTimeout(function () { input.value = chip; send(); }, 600);
          }
        }, 350);
        return;
      }
      _awaitingName = false;
    }

    if (otpState) {
      addMsg(text, 'user'); transcript.push({ type: 'user', text: text }); input.value = '';
      if (otpState.step === 'awaiting_phone') { _handleOtpPhone(text); return; }
      if (otpState.step === 'awaiting_code')  { _handleOtpCode(text);  return; }
    }

    var nameEl = document.querySelector('#bodrless-chat .et-name-input');
    if (nameEl && nameEl.value.trim()) saveName(nameEl.value);
    var heroEl = document.getElementById('et-hero'); if (heroEl) heroEl.remove();
    if (isHotelMode && /\b(?:cancel|modify|change|update|manage|view)\b/.test(text.toLowerCase()) && /\b(?:booking|reservation|stay|ref|reference)\b/.test(text.toLowerCase())) {
      addMsg(text,'user');transcript.push({type:'user',text:text});persistState();input.value='';
      addMsg("Of course — please provide your booking reference and the phone number you used.",'bot');return;
    }
    if (legFlow && legFlow._awaitingNewSearch !== undefined && legFlow._awaitingNewSearch !== null) {
      var awaitingLeg = legFlow._awaitingNewSearch; delete legFlow._awaitingNewSearch;
      addMsg(text,'user');transcript.push({type:'user',text:text});persistState();input.value='';
      showTyping();_searchAlternativesForLeg(awaitingLeg,text);return;
    }
    
    var MODIFY_RE = /change|modify|different|cheaper|upgrade|more nights|fewer nights|another hotel|another flight|swap/i;
    if (selectedPkgHold && MODIFY_RE.test(text) && !legFlow) {
      var pkgAge = Date.now() - (selectedPkgHold.savedAt || 0);
      if (pkgAge < PKG_HOLD_TTL) {
        modifyState = { active: true, originalParams: previousParams };
      }
    }
    addMsg(text,'user');transcript.push({type:'user',text:text});persistState();
    input.value='';_clearQuick();showTyping(text);
    var endpoint = isHotelMode ? apiBase+'/api/hotel/orchestrate' : apiBase+'/api/trips/orchestrate';
    var hdrs     = isHotelMode
      ? {'Content-Type':'application/json','x-hotel-key': agencyKey}
      : {'Content-Type':'application/json','x-api-key':  agencyKey};
    var body = isHotelMode
  ? JSON.stringify(Object.assign({prompt:text,groupSlug:agencyKey,sessionId:sessionId,conversationHistory:conversationHistory,previousParams:previousParams,visitorId:conversationId||null}, guestName ? {guestName:guestName} : {}))
  : JSON.stringify({prompt:text,agencyId:agencyKey,channelType:'widget',visitorId:visitorToken,sessionId:sessionId,conversationHistory:_pendingImage?[]:conversationHistory,previousParams:_pendingImage?null:previousParams,travelerName:guestName||null,image:_pendingImage||undefined});
    _pendingImage = null;

    fetch(endpoint,{method:'POST',headers:hdrs,body:body})
    .then(function(r){ return r.json(); })
    .then(function(data){
      hideTyping();

      modifyState = null;
      if(data.sessionId)         { sessionId = data.sessionId; conversationId = conversationId || data.sessionId; }
      if(data.tripParams)          previousParams      = data.tripParams;
      if(data.conversationHistory) conversationHistory = data.conversationHistory;

      if(data.needsClarification){var ct=warmen(data.text||"Could you give me a bit more detail?",data.tripParams||previousParams,0);addMsg(ct,'bot');transcript.push({type:'bot',text:ct});persistState();return;}

// ── HELD STATE ─────────────────────────────────────────────
if (data.held) {
  var heldDiv = document.createElement('div');
  heldDiv.id  = 'et-held-state';
  heldDiv.style.cssText = 'background:linear-gradient(135deg,#1E2A5E,#2d3f82);border-radius:14px;padding:18px 20px;color:white;margin-top:4px;';
  var heldTitle = document.createElement('div');
  heldTitle.style.cssText = 'font-size:14px;font-weight:700;margin-bottom:6px;';
  heldTitle.innerText = '✈️ Your agent is on it!';
  var heldBody = document.createElement('div');
  heldBody.style.cssText = 'font-size:12px;color:rgba(255,255,255,0.8);line-height:1.6;margin-bottom:14px;';
  heldBody.innerText = 'We\\'ve found some great options for your trip. Your ' + CFG.name + ' agent is handpicking the best ones and will send them to you shortly.';
  var heldDots = document.createElement('div');
  heldDots.style.cssText = 'display:flex;align-items:center;gap:8px;';
  var dotsWrap = document.createElement('div'); dotsWrap.className = 'typing-dots';
  dotsWrap.innerHTML = '<span></span><span></span><span></span>';
  var dotsLabel = document.createElement('span');
  dotsLabel.style.cssText = 'font-size:11px;color:rgba(255,255,255,0.6);';
  dotsLabel.innerText = 'Agent reviewing options…';
  heldDots.appendChild(dotsWrap); heldDots.appendChild(dotsLabel);
  heldDiv.appendChild(heldTitle); heldDiv.appendChild(heldBody); heldDiv.appendChild(heldDots);
  messages.appendChild(heldDiv); messages.scrollTop = messages.scrollHeight;
  var _heldPollIv = setInterval(function() {
    fetch(apiBase + '/api/widget/chat/poll-approval?sessionId=' + encodeURIComponent(data.sessionId), {
      headers: { 'x-api-key': agencyKey, 'x-visitor-token': visitorToken }
    })
    .then(function(r) { return r.json(); })
    .then(function(pd) {
      if (!pd.resolved) return;
      clearInterval(_heldPollIv);
      var held = document.getElementById('et-held-state'); if (held) held.remove();
      if (pd.outcome === 'declined') {
        addMsg(pd.message || "Sorry, we couldn't find suitable options right now. Please try a different search.", 'bot');
        return;
      }
      var intro = pd.agentNote ? pd.agentNote : 'Here are the options your agent put together for you:';
      addMsg(intro, 'bot');
      renderResults(pd.packages || [], previousParams, null);
      transcript.push({ type: 'packages', packages: pd.packages || [] });
      messages.scrollTop = messages.scrollHeight; persistState();
    })
    .catch(function() {});
  }, 6000);
  return;
}
// ── END HELD STATE ──────────────────────────────────────────

      var pkgs = data && data.packages ? data.packages : [];
      // [legflow-rebuild] packages carry _legRole + route, so legs can be rebuilt even if tripResults was dropped
      if (!(Array.isArray(data.tripResults) && data.tripResults.length) && Array.isArray(data.packages) && data.packages.length > 1 &&
          data.packages.every(function(p){ return p && p._legRole; })) {
        var _lg = [], _lgIx = {};
        data.packages.forEach(function(p){
          var rt = (p.summary && p.summary.route) || p._legRole, k = p._legRole + '|' + rt;
          if (_lgIx[k] == null) { _lgIx[k] = _lg.length; _lg.push({ role: p._legRole, label: rt, roleLabel: rt, packages: [], text: '' }); }
          _lg[_lgIx[k]].packages.push(p);
        });
        if (_lg.length > 1) { data.tripResults = _lg; data.isClassifiedTrip = true; }
      }
      console.log('[BODRLESS] response', { classified: !!data.isClassifiedTrip, legs: Array.isArray(data.tripResults) ? data.tripResults.length : 0, packages: pkgs.length });
      var isHD = data.isHotelDirect || (pkgs.length > 0 && pkgs[0] && pkgs[0].isHotelDirect);

      if((data.isClassifiedTrip || (Array.isArray(data.tripResults) && data.tripResults.length > 1 && data.tripResults.every(function(r){ return r && r.role; }))) && Array.isArray(data.tripResults)){
        var responseText=data.text||"Here's your trip broken down by leg:";
        var botMsg=addMsg(responseText,'bot');transcript.push({type:'bot',text:responseText});
        var actionableLegs=data.tripResults.filter(function(r){return r.packages&&r.packages.length>0;});
        if(actionableLegs.length>0){
          var _prevFlow=legFlow; legFlow={_v:3,active:true,startedAt:new Date().toISOString(),tripParams:data.tripParams||previousParams,legs:data.tripResults,currentLegIndex:0,selections:{},runningTotalKES:0,_hotelMemory:{}}; try{_carryOverSelections(_prevFlow,legFlow);}catch(ce){console.error('[BODRLESS] carryover failed',ce);} if(Object.keys(legFlow.selections).length>=legFlow.legs.length){setTimeout(function(){try{_showTripSummary();}catch(se){}},450);}
          persistState();_syncItineraryToServer();_renderLegFlow();scrollToEl(botMsg);
          if (data.remixNote) { addMsg(data.remixNote, 'bot'); transcript.push({type:'bot',text:data.remixNote}); }
        }
        return;
      }

      if(isHD){
        if(!pkgs.length){var nt2=(data&&data.text)?data.text:"No rooms available for those dates.";addMsg(nt2,'bot');transcript.push({type:'bot',text:nt2});persistState();return;}
        var rm2=data.text||"Here's what we have available:";
        var botMsg2=addMsg(rm2,'bot');transcript.push({type:'bot',text:rm2});
        var isMulti = data.requiresAllLegsSelected && data.legSummaries && data.legSummaries.length > 1;
        if(isMulti){
          hotelLegMeta = { legCount: data.legCount, legSummaries: data.legSummaries };
          hotelSelections = {};
          _showMultiPropBar(data.legSummaries, function() { showHotelGuestFormMulti(); });
        }
        pkgs.forEach(function(p,i){
          var legIdx = p._legIndex !== undefined ? p._legIndex : null;
          addHotelPackage(p, i, data.tripParams || previousParams, isMulti, legIdx);
        });
        transcript.push({type:'hotel_packages',packages:pkgs});
        scrollToEl(botMsg2);persistState();return;
      }

      if(!pkgs.length){var nt3=(data&&data.text)?data.text:"Hmm, nothing is coming up for those exact dates. Want me to try a day or two either side?";addMsg(nt3,'bot');transcript.push({type:'bot',text:nt3});persistState();return;}
      var rm3=warmen(data.text,data.tripParams||previousParams,pkgs.length);
      var botMsg3=addMsgTyped(rm3,'bot');transcript.push({type:'bot',text:rm3});
      renderResults(pkgs.slice(0,4),data.tripParams||previousParams,botMsg3);
      transcript.push({type:'packages',packages:pkgs.slice(0,4)});
      if (data.remixNote) { addMsg(data.remixNote, 'bot'); transcript.push({type:'bot',text:data.remixNote}); }
      scrollToEl(botMsg3);persistState();

      if (visitorToken && !_waLinkOffered && pkgs && pkgs.length > 0) {
        _waLinkOffered = true;
        setTimeout(_offerEmailAlerts, 1500);
      }
      setTimeout(_offerLiveChat, 2000);
    })
    .catch(function(e){hideTyping();console.log('Widget error:',e);addMsg("Hmm, something hiccuped on my side. Give me a moment and try that again?",'bot');});
  }

  function addSupplierComparison(container, supplierBreakdown) {
    if (!supplierBreakdown || supplierBreakdown.length === 0) return;
    var compDiv = document.createElement('div');
    compDiv.style.cssText = [
      'padding:8px 14px',
      'background:#F9F7F4',
      'border-top:1px solid var(--et-border)',
      'font-size:11px',
      'color:var(--et-muted)',
    ].join(';');
    var label = document.createElement('div');
    label.style.cssText = 'font-weight:700;color:var(--et-navy);margin-bottom:4px;letter-spacing:0.3px;';
    label.innerText = 'Checked ' + supplierBreakdown.length + ' supplier' + (supplierBreakdown.length > 1 ? 's' : '') + ':';
    compDiv.appendChild(label);
    supplierBreakdown.forEach(function(s) {
      var row = document.createElement('div');
      row.style.cssText = 'display:flex;justify-content:space-between;padding:2px 0;';
      var name = document.createElement('span');
      name.innerText = s.supplier.charAt(0).toUpperCase() + s.supplier.slice(1);
      if (s.isBest) name.style.fontWeight = '700';
      var price = document.createElement('span');
      price.innerText = s.priceKes ? 'KES ' + Math.round(s.priceKes).toLocaleString() : '—';
      if (s.isBest) {
        price.style.color = 'var(--et-navy)';
        price.style.fontWeight = '700';
        var badge = document.createElement('span');
        badge.style.cssText = 'background:var(--et-green);color:white;font-size:9px;padding:1px 5px;border-radius:8px;margin-left:4px;font-weight:600;';
        badge.innerText = 'best';
        price.appendChild(badge);
      }
      row.appendChild(name); row.appendChild(price);
      compDiv.appendChild(row);
    });
    container.appendChild(compDiv);
  }

  function _searchAlternativesForLeg(legIdx,adjustmentText){
    var leg=legFlow&&legFlow.legs&&legFlow.legs[legIdx];if(!leg){hideTyping();return;}
    var legParams=legFlow&&legFlow.tripParams?Object.assign({},legFlow.tripParams,{origin:leg.label&&leg.label.split('→')[0]&&leg.label.split('→')[0].trim()||legFlow.tripParams.origin,destination:leg.label&&leg.label.split('→')[1]&&leg.label.split('→')[1].trim()||legFlow.tripParams.destination}):previousParams;
    fetch(apiBase+'/api/trips/orchestrate',{method:'POST',headers:{'Content-Type':'application/json','x-api-key':agencyKey},body:JSON.stringify({prompt:adjustmentText+' for the leg: '+(leg.label||''),agencyId:agencyKey,channelType:'widget',sessionId:sessionId,conversationHistory:conversationHistory,previousParams:legParams})})
    .then(function(r){return r.json();})
    .then(function(data){
      hideTyping();
      if(data.packages&&data.packages.length>0){if(!legFlow._cachedOptions)legFlow._cachedOptions={};if(!legFlow._cachedOptions[legIdx])legFlow._cachedOptions[legIdx]=leg.packages;legFlow.legs[legIdx].packages=data.packages;persistState();addMsg('Updated options for '+(leg.label||'this leg')+':','bot');_renderLegFlow();var section=document.getElementById('leg-section-'+legIdx);if(section)scrollToEl(section);}
      else{addMsg(data.text||'No alternatives found.','bot');if(legFlow._cachedOptions&&legFlow._cachedOptions[legIdx]){var rb=document.createElement('button');rb.className='summary-action-btn secondary';rb.style.cssText='margin:8px 0;padding:10px 16px;border-radius:20px;cursor:pointer;font-size:12px;font-weight:600;border:1.5px solid var(--et-border);background:var(--et-cream);color:var(--et-navy);';rb.innerText='Show original options';rb.onclick=function(){legFlow.legs[legIdx].packages=legFlow._cachedOptions[legIdx];persistState();rb.remove();_renderLegFlow();};messages.appendChild(rb);}}
    })
    .catch(function(){hideTyping();addMsg('Network error.','bot');});
  }

  var micBtn = document.createElement('button');
  micBtn.id = 'bodrless-mic'; micBtn.type = 'button'; micBtn.innerHTML = '&#127908;'; micBtn.title = 'Speak';
  inputArea.insertBefore(micBtn, sendBtn);

  var _rec = null, _chunks = [], _recTimer = null;
  function _stopRec() { if (_rec && _rec.state !== 'inactive') _rec.stop(); }

  micBtn.onclick = function () {
    if (_rec && _rec.state === 'recording') { _stopRec(); return; }
    if (!(navigator.mediaDevices && window.MediaRecorder)) {
      addMsg('Voice is not supported in this browser. Please type instead.', 'bot'); return;
    }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      _chunks = [];
      _rec = new MediaRecorder(stream);
      _rec.ondataavailable = function (e) { if (e.data && e.data.size) _chunks.push(e.data); };
      _rec.onstop = function () {
        clearTimeout(_recTimer);
        stream.getTracks().forEach(function (t) { t.stop(); });
        micBtn.classList.remove('rec');
        var blob = new Blob(_chunks, { type: _rec.mimeType || 'audio/webm' });
        if (blob.size > 1000) _transcribe(blob);
      };
      _rec.start(); micBtn.classList.add('rec');
      _recTimer = setTimeout(_stopRec, 60000);
    }).catch(function () {
      addMsg('I need microphone access to hear you. Allow it in your browser, or just type.', 'bot');
    });
  };

  function _transcribe(blob) {
    showTyping();
    var h = { 'Content-Type': blob.type, 'x-visitor-token': visitorToken };
    if (isHotelMode) h['x-hotel-key'] = agencyKey; else h['x-api-key'] = agencyKey;
    fetch(apiBase + '/api/widget/transcribe', { method: 'POST', headers: h, body: blob })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        hideTyping();
        if (d && d.text) { input.value = d.text; send(); }
        else addMsg("Sorry, I couldn't catch that. Try again or type it.", 'bot');
      })
      .catch(function () { hideTyping(); addMsg('Voice failed. Please type instead.', 'bot'); });
  }
      
  
  // ── BODRLESS VISUAL UPGRADE: map, visual cards, lively replies ────────────
  var LEAFLET_CSS = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css';
  var LEAFLET_JS  = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js';
  var TILE_URL    = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

  // City-centre fallbacks so the map works even when a supplier sends no coordinates.
  var GEO = {
    "nairobi":[-1.2864,36.8172], "nbo":[-1.3192,36.9275], "wilson":[-1.3219,36.8148], "wil":[-1.3219,36.8148],
    "mombasa":[-4.0435,39.6682], "mba":[-4.0348,39.5942],
    "diani":[-4.3151,39.5712], "ukunda":[-4.2933,39.5711], "uka":[-4.2933,39.5711],
    "malindi":[-3.2192,40.1169], "myd":[-3.2293,40.1017], "lamu":[-2.2717,40.9020], "lau":[-2.2524,40.9131],
    "kisumu":[-0.0917,34.7680], "kis":[-0.0861,34.7289], "nanyuki":[0.0167,37.0722],
    "naivasha":[-0.7172,36.4310], "nakuru":[-0.3031,36.0800], "amboseli":[-2.6527,37.2606],
    "masai mara":[-1.4061,35.0087], "maasai mara":[-1.4061,35.0087], "mara":[-1.4061,35.0087], "mre":[-1.4061,35.0087],
    "zanzibar":[-6.1659,39.2026], "znz":[-6.2220,39.2249],
    "dar es salaam":[-6.7924,39.2083], "dar":[-6.7924,39.2083], "dar es salaam airport":[-6.8781,39.2026],
    "arusha":[-3.3869,36.6830], "kilimanjaro":[-3.4294,37.0745], "jro":[-3.4294,37.0745],
    "serengeti":[-2.3333,34.8333], "ngorongoro":[-3.2000,35.5000],
    "kigali":[-1.9441,30.0619], "kgl":[-1.9686,30.1395], "kampala":[0.3476,32.5825],
    "entebbe":[0.0424,32.4435], "ebb":[0.0424,32.4435], "addis ababa":[9.0300,38.7400], "add":[8.9779,38.7993],
    "cape town":[-33.9249,18.4241], "cpt":[-33.9715,18.6021], "johannesburg":[-26.2041,28.0473], "jnb":[-26.1337,28.2420],
    "victoria falls":[-17.9243,25.8572], "vfa":[-18.0959,25.8390], "accra":[5.6037,-0.1870], "lagos":[6.5244,3.3792],
    "dubai":[25.2048,55.2708], "dxb":[25.2532,55.3657], "london":[51.5074,-0.1278], "lhr":[51.4700,-0.4543]
  };
  var _leafletQ = null;

  function _geo(name) {
    if (!name) return null;
    var k = String(name).toLowerCase().replace(/[^a-z ]/g, " ").replace(/ +/g, " ").trim();
    if (!k) return null;
    if (GEO[k]) return GEO[k];
    var keys = Object.keys(GEO);
    for (var i = 0; i < keys.length; i++) { if (keys[i].length > 3 && k.indexOf(keys[i]) !== -1) return GEO[keys[i]]; }
    return null;
  }

  function _num(v) { var n = parseFloat(v); return isFinite(n) ? n : null; }
  function _hotelLL(h) {
    if (!h) return null;
    var c = h.coordinates || h.coords || h.geo || (h.location && typeof h.location === "object" ? h.location : null) || {};
    var lat = _num(h.latitude != null ? h.latitude : h.lat != null ? h.lat : c.latitude != null ? c.latitude : c.lat);
    var lng = _num(h.longitude != null ? h.longitude : h.lng != null ? h.lng : h.lon != null ? h.lon : c.longitude != null ? c.longitude : c.lng != null ? c.lng : c.lon);
    if (lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
    return [lat, lng];
  }

  function _loadLeaflet(ok, fail) {
    if (window.L && window.L.map) { ok(); return; }
    if (_leafletQ) { _leafletQ.push([ok, fail]); return; }
    _leafletQ = [[ok, fail]];
    var css = document.createElement("link"); css.rel = "stylesheet"; css.href = LEAFLET_CSS; document.head.appendChild(css);
    var s = document.createElement("script"); s.src = LEAFLET_JS;
    s.onload  = function () { var q = _leafletQ; _leafletQ = null; q.forEach(function (x) { x[0](); }); };
    s.onerror = function () { var q = _leafletQ; _leafletQ = null; q.forEach(function (x) { if (x[1]) x[1](); }); };
    document.head.appendChild(s);
  }

  function _arc(a, b) {
    var mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, dLat = b[0] - a[0], dLng = b[1] - a[1];
    var c = [mx - dLng * 0.2, my + dLat * 0.2], pts = [];
    for (var i = 0; i <= 24; i++) {
      var t = i / 24, u = 1 - t;
      pts.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]);
    }
    return pts;
  }

  function _shortPrice(n, cur) {
    n = Math.round(Number(n) || 0);
    return (cur || "KES") + " " + (n >= 10000 ? Math.round(n / 1000) + "k" : n >= 1000 ? (n / 1000).toFixed(1).replace(".0", "") + "k" : n);
  }

  function _collectGeo(shown, tp) {
    var t0 = null, i;
    for (i = 0; i < shown.length; i++) { if (shown[i].transport) { t0 = shown[i].transport; break; } }
    var destName = (tp && tp.destination) || (t0 && t0.destination) || "";
    var geo = { destName: destName, origin: _geo(t0 && t0.originIata) || _geo(t0 && t0.origin), dest: _geo(destName) || _geo(t0 && t0.destIata) || _geo(t0 && t0.destination), pins: [] };
    for (i = 0; i < shown.length; i++) {
      var ll = _hotelLL(shown[i].hotel);
      if (ll) geo.pins.push({ i: i, ll: ll, label: _shortPrice(shown[i].hotel.pricePerNight || (shown[i].summary && shown[i].summary.totalPrice), shown[i].hotel.currency || (shown[i].summary && shown[i].summary.currency)) });
    }
    return geo;
  }

  function _buildMapShell(shown, tp) {
    var geo = _collectGeo(shown, tp);
    if (!geo.pins.length && !geo.dest) return null;
    var shell = document.createElement("div"); shell.className = "et-map"; shell._geo = geo;
    var bar = document.createElement("div"); bar.className = "et-map-bar";
    var ttl = document.createElement("span");
    ttl.innerHTML = "&#128506;&#65039; " + (geo.destName ? titleCase(geo.destName) : "Your trip");
    var hint = document.createElement("small"); hint.innerText = geo.pins.length ? "tap a price to jump to it" : "";
    ttl.appendChild(hint);
    var tg = document.createElement("button"); tg.className = "et-map-toggle"; tg.type = "button"; tg.innerText = "Expand";
    bar.appendChild(ttl); bar.appendChild(tg);
    var canvas = document.createElement("div"); canvas.className = "et-map-canvas";
    shell.appendChild(bar); shell.appendChild(canvas); shell._toggle = tg;
    return shell;
  }

  function _initMap(shell, shown, cards) {
    var geo = shell._geo;
    _loadLeaflet(function () {
      var L = window.L, canvas = shell.querySelector(".et-map-canvas");
      var gold = (getComputedStyle(root).getPropertyValue("--et-gold") || "").trim() || "#B8964A";
      var map = L.map(canvas, { scrollWheelZoom: false, tap: false, zoomControl: true });
      L.tileLayer(TILE_URL, { maxZoom: 18, attribution: "&copy; OpenStreetMap contributors" }).addTo(map);
      var pts = [], markers = {};
      function mk(ll, cls, html) { return L.marker(ll, { icon: L.divIcon({ className: "et-pin " + cls, html: "<span>" + html + "</span>", iconSize: [0, 0] }) }).addTo(map); }
      function setActive(idx) {
        Object.keys(markers).forEach(function (k) { var el = markers[k].getElement(); if (el) el.classList.toggle("active", String(k) === String(idx)); });
      }
      function focusCard(idx) {
        var c = cards[idx]; if (!c) return;
        c.scrollIntoView({ behavior: "smooth", block: "center" });
        c.classList.add("et-flash"); setTimeout(function () { c.classList.remove("et-flash"); }, 1500);
      }
      if (geo.origin && geo.dest) {
        mk(geo.origin, "dot", "");
        L.polyline(_arc(geo.origin, geo.dest), { color: gold, weight: 2, opacity: 0.85, dashArray: "6 8" }).addTo(map);
        pts.push(geo.origin);
      }
      if (geo.pins.length) {
        geo.pins.forEach(function (p) {
          var m = mk(p.ll, "", p.label); markers[p.i] = m; pts.push(p.ll);
          m.on("click", function () { setActive(p.i); focusCard(p.i); });
          var c = cards[p.i];
          if (c) { c._showOnMap = function () { map.flyTo(p.ll, Math.max(map.getZoom(), 12), { duration: 0.6 }); setActive(p.i); shell.scrollIntoView({ behavior: "smooth", block: "nearest" }); };
                   if (c._pinBtn) c._pinBtn.style.display = ""; }
        });
      } else if (geo.dest) {
        mk(geo.dest, "dest", titleCase(geo.destName || "Destination")); pts.push(geo.dest);
        cards.forEach(function (c) { if (c._pinBtn) { c._pinBtn.style.display = ""; c._showOnMap = function () { map.flyTo(geo.dest, 9, { duration: 0.6 }); shell.scrollIntoView({ behavior: "smooth", block: "nearest" }); }; } });
      }
      if (pts.length > 1) map.fitBounds(L.latLngBounds(pts).pad(0.3), { maxZoom: 12 }); else map.setView(pts[0], geo.pins.length ? 12 : 9);
      var mobile = L.Browser.mobile; if (mobile) map.dragging.disable();
      shell._toggle.onclick = function () {
        var big = shell.classList.toggle("big");
        shell._toggle.innerText = big ? "Collapse" : "Expand";
        if (mobile) { if (big) map.dragging.enable(); else map.dragging.disable(); }
        setTimeout(function () { map.invalidateSize(); if (pts.length > 1) map.fitBounds(L.latLngBounds(pts).pad(0.3), { maxZoom: 12 }); }, 320);
      };
      setTimeout(function () { map.invalidateSize(); }, 450);
    }, function () { shell.remove(); });
  }

  function _badgesFor(shown) {
    var b = {}, cheapest = 0, i;
    for (i = 1; i < shown.length; i++) {
      var a = shown[i].summary && shown[i].summary.totalPrice, c = shown[cheapest].summary && shown[cheapest].summary.totalPrice;
      if (a && c && a < c) cheapest = i;
    }
    if (shown.length > 1 && cheapest !== 0) { b[0] = "Top pick"; b[cheapest] = "Best price"; }
    else b[0] = shown.length > 1 ? "Top pick \u00b7 Best price" : "Top pick";
    return b;
  }

  function _decorateCard(card, p, i, badge) {
    var h = p.hotel || null, t = p.transport || null;
    if (!h && !t) return;
    var src = h && h.images && h.images[0] ? String(h.images[0]) : "";
    var hero = document.createElement("div"); hero.className = "et-hero-img";
    if (src.indexOf("http") === 0) {
      var im = document.createElement("img"); im.src = src; im.alt = (h && h.name) || "Stay"; im.loading = "lazy";
      im.onerror = function () { im.remove(); }; hero.appendChild(im);
      var old = card.querySelector(".pkg-body img"); if (old) old.remove();
    }
    var cap = document.createElement("div"); cap.className = "et-hero-cap";
    if (h) {
      var stars = h.stars ? Array(Math.min(Math.round(h.stars), 5) + 1).join("\u2605") : "";
      cap.innerText = (h.name || "Your stay") + (stars ? "  " + stars : "");
      var sm = document.createElement("small"); sm.innerText = h.location || ""; cap.appendChild(sm);
    } else {
      cap.innerText = (t.origin || "") + " \u2192 " + (t.destination || "");
      var sm2 = document.createElement("small"); sm2.innerText = t.airline || t.provider || ""; cap.appendChild(sm2);
    }
    hero.appendChild(cap);
    if (badge) { var bd = document.createElement("div"); bd.className = "et-badge"; bd.innerText = badge; hero.appendChild(bd); }
    var pb = document.createElement("button"); pb.type = "button"; pb.className = "et-pin-btn"; pb.innerHTML = "&#128205; Map"; pb.style.display = "none";
    pb.onclick = function () { if (card._showOnMap) card._showOnMap(); };
    hero.appendChild(pb); card._pinBtn = pb;
    card.insertBefore(hero, card.firstChild); card.classList.add("has-hero");
  }

  function _tripHeader(tp, shown) {
    var t0 = shown[0] && shown[0].transport;
    var dest = tp && tp.destination ? titleCase(tp.destination) : (t0 && t0.destination) || "";
    if (!dest) return null;
    var s = shown[0].summary || {}, cur = s.currency || "KES";
    var nights = s.nights || 0, pax = s.passengers || (tp && tp.passengers) || 1, min = 0;
    shown.forEach(function (x) { var v = x.summary && x.summary.totalPrice; if (v && (!min || v < min)) min = v; });
    var d = document.createElement("div"); d.className = "et-trip-head";
    var e = document.createElement("div"); e.className = "et-trip-eyebrow"; e.innerText = guestName ? "Picked for " + guestName : "Your trip";
    var t = document.createElement("div"); t.className = "et-trip-title"; t.innerText = dest;
    var chips = document.createElement("div"); chips.className = "et-trip-chips";
    function chip(txt) { var c = document.createElement("span"); c.className = "et-trip-chip"; c.innerText = txt; chips.appendChild(c); }
    if (nights > 0) chip(nights + (nights === 1 ? " night" : " nights"));
    chip(pax + (Number(pax) === 1 ? " traveller" : " travellers"));
    if (min) chip("From " + cur + " " + Math.round(min).toLocaleString());
    d.appendChild(e); d.appendChild(t); d.appendChild(chips);
    return d;
  }

  function _clearQuick() { var q = messages.querySelectorAll(".et-quick"); for (var i = 0; i < q.length; i++) q[i].remove(); }
  function _showQuick() {
    _clearQuick();
    var wrap = document.createElement("div"); wrap.className = "et-quick";
    ["Something cheaper", "More nights", "Upgrade the hotel", "Different dates"].forEach(function (txt, i) {
      var b = document.createElement("button"); b.type = "button"; b.innerText = txt; b.style.animationDelay = (700 + i * 70) + "ms";
      b.onclick = function () { input.value = txt; send(); };
      wrap.appendChild(b);
    });
    if (!isHotelMode && sessionId) {
      var sb = document.createElement("button"); sb.type = "button"; sb.innerText = "Share with a friend";
      sb.style.animationDelay = (700 + 4 * 70) + "ms";
      sb.onclick = function () { _shareTrip(sb); };
      wrap.appendChild(sb);
    }
    messages.appendChild(wrap);
  }

  // Asks the server for a share link. The server builds the snapshot from its own
  // cache of what this session was shown, so nothing here can be forged.
  function _shareTrip(btn) {
    if (btn.disabled) return;
    var label = btn.innerText;
    btn.disabled = true; btn.innerText = "Creating link...";
    function done() { btn.disabled = false; btn.innerText = label; }
    fetch(apiBase + '/api/share', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': agencyKey },
      body: JSON.stringify({ sessionId: sessionId, agencyId: agencyKey })
    })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      done();
      if (!d || !d.success || !d.url) { addMsg((d && d.error) || "I could not create a share link just now. Please try again.", 'bot'); return; }
      _watchShare(d.token);
      var text = 'Take a look at these trip options and tell me which one you like:';
      if (navigator.share) { navigator.share({ title: 'Trip options', text: text, url: d.url }).catch(function () {}); return; }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(d.url).then(
          function () { addMsg('Link copied. Send it to anyone and they will see these same options: ' + d.url, 'bot'); },
          function () { addMsg('Send this link to anyone: ' + d.url, 'bot'); });
      } else { addMsg('Send this link to anyone: ' + d.url, 'bot'); }
    })
    .catch(function () { done(); addMsg("I could not create a share link just now. Please try again.", 'bot'); });
  }

  // ── Watch a shared link for friends' votes ──
  var _lastShown = [];
  var _shareTimer = null;
  var SHARE_KEY = 'bdl_share_' + agencyKey;
  function _readShare() { try { return JSON.parse(localStorage.getItem(SHARE_KEY) || 'null'); } catch (e) { return null; } }
  function _writeShare(o) { try { if (o) localStorage.setItem(SHARE_KEY, JSON.stringify(o)); else localStorage.removeItem(SHARE_KEY); } catch (e) {} }
  function _stopSharePoll() { if (_shareTimer) { clearInterval(_shareTimer); _shareTimer = null; } }
  function _startSharePoll() {
    if (_shareTimer) return;
    _checkShare();
    _shareTimer = setInterval(_checkShare, 30000);
  }
  function _watchShare(token) {
    if (!token) return;
    _writeShare({ token: token, seen: 0, at: Date.now() });
    _startSharePoll();
  }
  function _checkShare() {
    var w = _readShare();
    if (!w || !w.token || Date.now() - w.at > 7 * 86400000) { _writeShare(null); _stopSharePoll(); return; }
    if (document.hidden) return;
    fetch(apiBase + '/api/share/' + encodeURIComponent(w.token))
      .then(function (r) { if (r.status === 404) { _writeShare(null); _stopSharePoll(); return null; } return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !d.success) return;
        var votes = d.votes || [];
        var seen = w.seen || 0;
        if (votes.length <= seen) return;
        w.seen = votes.length; _writeShare(w);
        votes.slice(seen).forEach(function (v) { _showVote(v, d.packages || []); });
      })
      .catch(function () {});
  }
  function _pkgTitle(p) {
    return String((p && (p.title || p.name || (p.hotel && p.hotel.name) || (p.summary && p.summary.route))) || '').slice(0, 60);
  }
  function _showVote(v, pubPkgs) {
    var pub = null;
    for (var i = 0; i < pubPkgs.length; i++) { if (pubPkgs[i].index === v.choice) pub = pubPkgs[i]; }
    var title = pub && pub.title ? pub.title : ('option ' + (Number(v.choice) + 1));
    var who = v.name || 'Someone you shared this with';
    addMsg(who + ' likes ' + title + '.' + (v.comment ? ' They said: ' + v.comment : ''), 'bot');
    var local = _lastShown[v.choice];
    if (local && pub && _pkgTitle(local) !== String(pub.title || '').slice(0, 60)) local = null;
    var row = document.createElement('div'); row.className = 'et-quick';
    if (local) {
      var b1 = document.createElement('button'); b1.type = 'button'; b1.innerText = 'Book this one';
      b1.onclick = function () { row.remove(); selectedPkgHold = { package: local, savedAt: Date.now() }; persistState(); showNameFormStandalone(local, null); };
      row.appendChild(b1);
    }
    if (v.comment) {
      var b2 = document.createElement('button'); b2.type = 'button'; b2.innerText = 'Use their note';
      b2.onclick = function () { row.remove(); input.value = v.comment; input.focus(); };
      row.appendChild(b2);
    }
    if (row.childNodes.length) messages.appendChild(row);
    messages.scrollTop = messages.scrollHeight;
  }

  function renderResults(shown, tp, afterEl) {
    if (!shown || !shown.length) return;
    // Trip Remix estimates are shown as text: there is nothing bookable behind them
    shown.filter(function (p) { return p.isEstimate; }).forEach(function (p) {
      var s = p.summary;
      addMsg([s.route, s.currency + ' ' + Number(s.totalPrice).toLocaleString() + ' total', s.priceCaveat].join('\\n'), 'bot');
    });
    shown = shown.filter(function (p) { return !p.isEstimate; });
    if (!shown.length) return;
    _lastShown = shown;
    var base = afterEl && afterEl.dataset && afterEl.dataset.typeMs ? Number(afterEl.dataset.typeMs) : 0;
    var head = _tripHeader(tp, shown); if (head) { head.style.animationDelay = base + "ms"; messages.appendChild(head); }
    var shell = _buildMapShell(shown, tp); if (shell) { shell.style.animationDelay = (base + 80) + "ms"; messages.appendChild(shell); }
    var badges = _badgesFor(shown), cards = [];
    shown.forEach(function (p, i) {
      var card = addPackage(p, i, 0, function(selectedPkg) { selectedPkgHold = { package: selectedPkg, savedAt: Date.now() }; persistState(); showNameFormStandalone(selectedPkg, null); });
      _decorateCard(card, p, i, badges[i]);
      card.style.animationDelay = (base + 160 + i * 90) + "ms";
      messages.appendChild(card); cards.push(card);
    });
    if (shell) _initMap(shell, shown, cards);
    _showQuick();
  }

  // ── lively wording ──
  var _lastWarm = "";
  function _fresh(arr) {
    var s, tries = 0;
    do { s = arr[Math.floor(Math.random() * arr.length)]; tries++; } while (s === _lastWarm && tries < 6);
    _lastWarm = s; return s;
  }
  var FLAT_OPEN = /^\\s*(got it|sure thing|sure|okay|ok|alright|certainly|understood|noted|of course)\\b[\\s.,!:;-]*/i;

  function _warmOpener(tp) {
    var dest = tp && tp.destination ? titleCase(tp.destination) : "";
    var pax  = tp && Number(tp.passengers) ? Number(tp.passengers) : 1;
    var prefs = tp && Array.isArray(tp.preferences) ? tp.preferences.join(" ").toLowerCase() : "";
    var nm = guestName ? guestName + ", " : "";
    if (/honeymoon|romantic|anniversary|babymoon/.test(prefs)) {
      return _fresh([
        "Leave this one with me, " + (guestName || "I've got you") + ". Let's make it unforgettable.",
        "A romantic getaway" + (dest ? " to " + dest : "") + "? Let me take care of you both.",
        "Oh, I love this. Let's find you something truly special."
      ]);
    }
    if (pax >= 3 || /family|kids|child|children/.test(prefs)) {
      return _fresh([
        "Family trip" + (dest ? " to " + dest : "") + "! Let me take care of the details so you can relax.",
        nm + "leave it with me. I'll find something the whole crew will love.",
        "Let's find you something great for everyone."
      ]);
    }
    if (dest) {
      return _fresh([
        "Let me take care of this for you. " + dest + " is a great choice.",
        nm + "leave it with me. Here's what I found for " + dest + ".",
        "Let's find you something good in " + dest + ".",
        dest + ", lovely. I've lined up some options for you."
      ]);
    }
    return _fresh([
      "Let me take care of this for you.",
      nm + "leave it with me. I've found some good ones.",
      "Let's find you something great. Here's what I've got."
    ]);
  }

  function warmen(text, tp, n) {
    var t = String(text || "").trim();
    if (!t) {
      return n > 0 ? _fresh(["Here's what I'd pick for you. The first one is my favourite.", "Found some good ones for you. Start with the first.", "These are the ones I'd look at first."]) : "";
    }
    var m = FLAT_OPEN.exec(t);
    if (!m) return t;
    var rest = t.slice(m[0].length).trim();
    if (rest) rest = rest.charAt(0).toUpperCase() + rest.slice(1);
    if (n === 0) return rest || t;
    var open = _warmOpener(tp);
    return rest ? open + " " + rest : open;
  }

  function _ackLine(txt) {
    var s = String(txt || ""), dest = "", m, k;
    var stop = " the a an my our your me us for in on from with next this to visit visiting go going fly flying see travel travelling book plan find take get want need trip holiday vacation ";
    var res = [/\\bvisit(?:ing)?\\s+([a-z]+)(?:\\s+([a-z]+))?/i, /\\bto\\s+([a-z]+)(?:\\s+([a-z]+))?/i, /\\bin\\s+([a-z]+)(?:\\s+([a-z]+))?/i];
    for (k = 0; k < res.length && !dest; k++) {
      m = res[k].exec(s);
      if (m && stop.indexOf(" " + m[1].toLowerCase() + " ") === -1) {
        dest = m[1];
        if (m[2] && stop.indexOf(" " + m[2].toLowerCase() + " ") === -1 && !/^(day|days|night|nights|week|weeks|adult|adults|people|person|kids|child|children|january|february|march|april|may|june|july|august|september|october|november|december)$/i.test(m[2])) dest += " " + m[2];
        dest = titleCase(dest);
      }
    }
    if (dest) return _fresh(["Leave it with me. Finding you something special in " + dest + "\u2026", "Let's find you something great in " + dest + "\u2026", "On it. Pulling the best of " + dest + " together for you\u2026"]);
    return _fresh(["Let me take care of this for you\u2026", "Let's find you something good\u2026", "Leave it with me, I'm on it\u2026"]);
  }

  function addMsgTyped(text, type) {
    var div = document.createElement("div"); div.className = "msg " + type; messages.appendChild(div);
    var words = String(text).split(" ");
    var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce || words.length > 60) { div.innerText = text; messages.scrollTop = messages.scrollHeight; return div; }
    div.dataset.typeMs = String(Math.min(words.length * 28, 1100));
    var i = 0;
    (function step() { i++; div.innerText = words.slice(0, i).join(" "); messages.scrollTop = messages.scrollHeight; if (i < words.length) setTimeout(step, 28); })();
    return div;
  }

  // Overrides the original showTyping (later function declarations win).
  var TYPING_STAGES = isHotelMode
    ? ["Checking availability\u2026", "Finding the best rooms for you\u2026", "Adding the finishing touches\u2026"]
    : ["Checking flights\u2026", "Finding stays you'll love\u2026", "Lining up transfers\u2026", "Pricing it all up\u2026", "Putting the finishing touches\u2026"];
  function showTyping(promptText) {
    if (_typingInterval) { clearInterval(_typingInterval); _typingInterval = null; }
    var old = document.getElementById("et-typing"); if (old) old.remove();
    var d = document.createElement("div"); d.className = "typing"; d.id = "et-typing";
    var dots = document.createElement("div"); dots.className = "typing-dots"; dots.innerHTML = "<span></span><span></span><span></span>";
    var label = document.createElement("div"); label.className = "typing-label"; label.id = "et-typing-label";
    var stages = promptText ? [_ackLine(promptText)].concat(TYPING_STAGES) : ["One moment\u2026"];
    var idx = 0; label.innerText = stages[0];
    d.appendChild(dots); d.appendChild(label);
    messages.appendChild(d); messages.scrollTop = messages.scrollHeight;
    if (stages.length > 1) {
      _typingInterval = setInterval(function () {
        if (idx >= stages.length - 1) return;
        idx++;
        var lbl = document.getElementById("et-typing-label");
        if (lbl) { lbl.style.opacity = "0"; setTimeout(function () { lbl.innerText = stages[idx]; lbl.style.opacity = "1"; }, 220); }
      }, 2600);
    }
  }
  // ── end BODRLESS VISUAL UPGRADE ──

  sendBtn.onclick = send;
  input.addEventListener('keypress', function(e){ if (e.key === 'Enter') send(); });
  if (embedTarget && !welcomeShown) { welcomeShown = true; _initView(); }
  // ── Shared-trip landing: page opened with ?bdl_trip=TOKEN ──
  try {
    var _bt = new URLSearchParams(window.location.search).get('bdl_trip');
    var _btDone = false; try { _btDone = sessionStorage.getItem('bdl_trip_done') === _bt; } catch (e) {}
    if (_bt && !_btDone && !isHotelMode && /^[A-Za-z0-9_-]{16,64}$/.test(_bt)) {
      fetch(apiBase + '/api/share/' + encodeURIComponent(_bt))
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          if (!d || !d.success) return;
          var t = d.trip || {};
          var bits = [];
          if (t.destination) bits.push('a trip to ' + t.destination);
          if (t.origin) bits.push('from ' + t.origin);
          if (t.nights) bits.push('for ' + t.nights + ' nights');
          var pax = t.passengers || t.adults;
          if (pax) bits.push('for ' + pax + (Number(pax) === 1 ? ' person' : ' people'));
          var when = t.startDate || t.departureDate || t.checkIn;
          if (when) bits.push('starting ' + when);
          if (!t.destination) return;
          try { sessionStorage.setItem('bdl_trip_done', _bt); } catch (e) {}
          setTimeout(function () {
            if (!embedTarget && typeof triggerBtn !== 'undefined' && triggerBtn.style.display !== 'none') triggerBtn.onclick();
            addMsg('A friend shared a trip with you. Let me pull up fresh prices for it.', 'bot');
            input.value = 'Plan ' + bits.join(' ');
            send();
          }, 600);
        })
        .catch(function () {});
    }
  } catch (e) {}
  if (!isHotelMode && _readShare()) _startSharePoll();
  console.log('[BODRLESS] Widget loaded — key:' + agencyKey + ' mode:' + (isHotelMode ? 'hotel_direct' : 'agency'));
}
if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', initWidget); } else { initWidget(); }
})();`;

  res.send(widgetCode);
});

module.exports = router;