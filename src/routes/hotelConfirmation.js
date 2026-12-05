/**
 * HOTEL CONFIRMATION — Bodrless-branded booking confirmation
 * Generated from a real hotel_reservations row.
 *
 * Usage in routes/hotelAdmin.js:
 *
 *   const { renderConfirmationRoute } = require('./hotelConfirmation');
 *   router.get('/reservations/:ref/confirmation', requireHotelAuth, renderConfirmationRoute(supabase));
 *
 * Add ?demo=1 to the URL to stamp a "DEMO BOOKING" ribbon.
 * "Print / Save as PDF" button uses the browser's print dialog (no extra deps).
 */

// Taxes charged ON TOP of the room rate, as on Sarova's own confirmations
// (VAT 16%, Service Charge 10%, City Tax 2%). Applied to the room total only.
// Set to [] if a hotel's rates are tax-inclusive.
// NOTE: this changes what the voucher shows. The amount stored in gross_amount is not changed here,
// so the booking engine must add the same taxes before the guest is asked to pay.
const TAX_LINES = [
  { label: 'VAT', rate: 0.16 },
  { label: 'Service Charge', rate: 0.10 },
  { label: 'City Tax', rate: 0.02 },
];

const MEAL_LABELS = {
  room_only: 'Room Only',
  bed_and_breakfast: 'Bed & Breakfast',
  half_board: 'Half Board',
  full_board: 'Full Board',
  all_inclusive: 'All Inclusive',
};

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function money(cur, n) {
  return `${esc(cur)} ${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDate(d) {
  if (!d) return '—';
  return new Date(d + 'T00:00:00').toLocaleDateString('en-GB', {
    weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
  });
}

function policyText(policy, ratePlan) {
  if (policy) {
    const parts = [];
    if (policy.free_cancellation_days > 0) {
      parts.push(`Free cancellation up to ${policy.free_cancellation_days} day(s) before check-in.`);
      if (policy.penalty_percentage > 0)
        parts.push(`After that, ${policy.penalty_percentage}% of the stay is charged.`);
    } else if (policy.penalty_percentage === 100) {
      parts.push('Non-refundable.');
    } else if (policy.penalty_percentage > 0) {
      parts.push(`Cancellation fee: ${policy.penalty_percentage}% of the stay.`);
    }
    if (policy.penalty_fixed > 0)
      parts.push(`Fixed cancellation fee: ${policy.penalty_currency || ''} ${Number(policy.penalty_fixed).toLocaleString()}.`);
    if (policy.notes) parts.push(policy.notes);
    if (parts.length) return parts.join(' ');
    if (policy.policy_name) return policy.policy_name;
  }
  if (ratePlan?.is_refundable === false) return 'Non-refundable.';
  if (ratePlan?.is_refundable === true) return 'Refundable — conditions apply.';
  return 'Cancellation terms as confirmed at booking.';
}

function amendmentText(policy) {
  if (!policy) return 'Subject to hotel availability.';
  if (policy.modification_allowed === false) return policy.modification_notes || 'Non amendable.';
  const days = policy.modification_free_days || 0;
  return days > 0
    ? `Date changes free up to ${days} day(s) before check-in, subject to availability.`
    : 'Date changes subject to availability.';
}

function paymentText(r) {
  if (r.payment_status === 'paid')
    return `Paid${r.payment_method ? ' via ' + r.payment_method : ''}${r.payment_reference ? ' (ref ' + r.payment_reference + ')' : ''}.`;
  if (r.payment_status === 'waived') return 'Payment waived.';
  return 'Payment pending — to be settled as per the hotel’s payment instructions.';
}

function buildConfirmationHtml(r, policy, { demo = false } = {}) {
  const prop = r.hotel_properties || {};
  const room = r.room_types || {};
  const plan = r.rate_plans || {};
  const group = r.hotel_groups || {};
  const cur = r.currency || 'KES';
  const meal = MEAL_LABELS[r.meal_plan || plan.meal_plan] || r.meal_plan || 'Room Only';
  const perNight = r.nights ? Number(r.room_total) / r.nights : Number(r.room_total);

  const ancillaries = Array.isArray(r.ancillary_services) ? r.ancillary_services : [];
  const ancRows = ancillaries.map(a =>
    `<tr><td>${esc(a.name)}</td><td class="r">${money(cur, a.price)}</td></tr>`).join('');

  const roomTotal = Number(r.room_total || 0);
  const taxAmounts = TAX_LINES.map(t => ({ ...t, amount: Math.round(roomTotal * t.rate * 100) / 100 }));
  const taxTotal = taxAmounts.reduce((a, t) => a + t.amount, 0);
  const ancTotal = ancillaries.reduce((a, x) => a + Number(x.price || 0), 0);
  const grossShown = roomTotal + ancTotal + taxTotal;
  const taxRows = taxAmounts.length
    ? `<tr><td colspan="2" style="padding-top:12px"><strong>Exclusive taxes:</strong></td></tr>` +
      taxAmounts.map(t => `<tr class="sub"><td>${esc(t.label)} ${(t.rate * 100).toFixed(0)} %</td><td class="r">${money(cur, t.amount)}</td></tr>`).join('')
    : '';

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Booking Confirmation ${esc(r.reservation_ref)}</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:Inter,Arial,sans-serif;color:#0F1117;background:#F7F5F0;padding:24px}
  .sheet{max-width:780px;margin:0 auto;background:#fff;padding:40px 48px;border:1px solid #E8E4DC;position:relative}
  .head{display:flex;justify-content:space-between;align-items:center;border-bottom:3px solid #C9A84C;padding-bottom:16px;margin-bottom:24px}
  .logo{display:flex;align-items:center;gap:10px}
  .mark{width:40px;height:40px;background:#161B2E;color:#C9A84C;border-radius:8px;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:20px}
  .brand{font-size:18px;font-weight:700}
  .brand small{display:block;font-size:11px;font-weight:400;color:#9099B2}
  .ref{text-align:right;font-size:12px;color:#555}
  .ref strong{display:block;font-size:18px;color:#0F1117}
  h2{font-size:15px;font-weight:700;text-transform:uppercase;color:#0F1117;margin:28px 0 10px;padding-bottom:0}
  .grid{display:grid;grid-template-columns:170px 1fr;row-gap:7px;font-size:13px}
  .grid .k{font-weight:600}
  table{width:100%;border-collapse:collapse;font-size:13px}
  td{padding:7px 0;border-bottom:1px dashed #E8E4DC}
  td.r{text-align:right}
  tr.sub td{color:#777;font-size:12px}
  tr.total td{font-weight:700;font-size:15px;border-top:2px solid #161B2E;border-bottom:none;padding-top:10px}
  .badge{display:inline-block;padding:3px 10px;border-radius:20px;font-size:11px;font-weight:700;background:#DCFCE7;color:#16A34A}
  .badge.amber{background:#FEF3C7;color:#D97706}
  .badge.red{background:#FEE2E2;color:#DC2626}
  .policy p{font-size:13px;line-height:1.6;margin-bottom:8px}
  .policy strong{display:inline-block;min-width:150px;vertical-align:top}
  .foot{margin-top:28px;font-size:11px;color:#9099B2;text-align:center}
  .demo{position:absolute;top:18px;right:-34px;transform:rotate(35deg);background:#EF4444;color:#fff;font-size:11px;font-weight:700;padding:4px 44px;letter-spacing:1px}
  .actions{max-width:780px;margin:0 auto 12px;text-align:right}
  .actions button{padding:8px 16px;border:0;border-radius:8px;background:#161B2E;color:#fff;font-weight:600;cursor:pointer}
  @media print{body{background:#fff;padding:0}.sheet{border:0}.actions{display:none}}
</style></head><body>
<div class="actions"><button onclick="window.print()">Print / Save as PDF</button></div>
<div class="sheet">
  ${demo ? '<div class="demo">DEMO BOOKING</div>' : ''}
  <div class="head">
    <div class="logo"><div class="mark">B</div>
      <div class="brand">${esc(group.name || 'Bodrless')}<small>Booking confirmation · powered by Bodrless</small></div>
    </div>
    <div class="ref">Reservation number<strong>${esc(r.reservation_ref)}</strong></div>
  </div>

  <h2>Hotel information</h2>
  <div class="grid">
    <div class="k">Name</div><div>${esc(prop.name)}</div>
    <div class="k">Address</div><div>${esc(prop.address || '—')}</div>
  </div>

  <h2>Booker details</h2>
  <div class="grid">
    <div class="k">Booker name</div><div>${esc(r.guest_name)}</div>
    <div class="k">Booker email</div><div>${esc(r.guest_email || '—')}</div>
    <div class="k">Booker phone</div><div>${esc(r.guest_phone || '—')}</div>
  </div>

  <h2>Reservation details</h2>
  <div class="grid">
    <div class="k">Check-in</div><div>${fmtDate(r.check_in)} (from ${esc(prop.check_in_time || '14:00')})</div>
    <div class="k">Check-out</div><div>${fmtDate(r.check_out)} (by ${esc(prop.check_out_time || '11:00')})</div>
    <div class="k">Status</div><div><span class="badge ${r.status === 'cancelled' ? 'red' : r.status === 'confirmed' ? '' : 'amber'}">${esc(r.status)}</span></div>
    ${r.special_requests ? `<div class="k">Special requests</div><div>${esc(r.special_requests)}</div>` : ''}
  </div>

  <h2>Rates and fees</h2>
  <p style="font-size:14px;margin-bottom:4px"><strong style="text-decoration:underline">${esc(plan.name || meal)} — ${esc(room.name)}</strong>
    &nbsp;(Adult ${esc(r.adults)}, Child ${esc(r.children || 0)})</p>
  <p style="font-size:13px;margin-bottom:2px"><strong>Reservation number:</strong> ${esc(r.reservation_ref)}</p>
  <p style="font-size:13px;margin-bottom:2px"><strong>Guest details:</strong> ${esc(r.guest_name)}</p>
  <p style="font-size:12px;color:#555;margin-bottom:10px">${esc(meal)}${room.bed_type ? ' · ' + esc(room.bed_type) + ' bed' : ''}${room.view ? ' · ' + esc(room.view) : ''}</p>
  <table>
    <tr><td>${esc(r.nights)} night(s) × ${money(cur, perNight)}</td><td class="r">${money(cur, r.room_total)}</td></tr>
    ${ancRows}
    ${taxRows}
    <tr class="total"><td>Gross total</td><td class="r">${money(cur, grossShown)}</td></tr>
  </table>

  <h2>Policies</h2>
  <div class="policy">
    <p><strong>Payment:</strong> ${esc(paymentText(r))}</p>
    <p><strong>Amendment:</strong> ${esc(amendmentText(policy))}</p>
    <p><strong>Cancellation:</strong> ${esc(policyText(policy, plan))}</p>
  </div>

  <div class="foot">
    Booked via ${esc(r.channel || 'direct')} on ${new Date(r.created_at).toLocaleDateString('en-GB')} · Issued by Bodrless
    ${demo ? '<br>This is a demonstration booking and is not a valid hotel voucher.' : ''}
  </div>
</div></body></html>`;
}

function renderConfirmationRoute(supabase) {
  return async (req, res) => {
    const { data: r } = await supabase
      .from('hotel_reservations')
      .select('*, hotel_groups(name), hotel_properties(name, address, check_in_time, check_out_time), room_types(name, bed_type, view), rate_plans(name, meal_plan, is_refundable)')
      .eq('reservation_ref', req.params.ref)
      .eq('group_id', req.hotelGroup.id) // tenant scoping
      .maybeSingle();

    if (!r) return res.redirect('/hotel-admin/reservations');

    const { data: policy } = await supabase
      .from('cancellation_policies').select('*')
      .eq('rate_plan_id', r.rate_plan_id).maybeSingle();

    res.send(buildConfirmationHtml(r, policy, { demo: req.query.demo === '1' }));
  };
}

module.exports = { buildConfirmationHtml, renderConfirmationRoute };
