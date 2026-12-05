const crypto = require('crypto');
const { buildConfirmationHtml } = require('./hotelConfirmation');

function secret() {
  if (!process.env.VOUCHER_SECRET) throw new Error('VOUCHER_SECRET is not set');
  return process.env.VOUCHER_SECRET;
}

function sign(ref) {
  return crypto.createHmac('sha256', secret()).update(String(ref)).digest('hex').slice(0, 32);
}

function voucherUrl(ref) {
  const base = (process.env.PUBLIC_BASE_URL || 'https://hotels.bodrless.com').replace(/\/$/, '');
  return `${base}/voucher/${encodeURIComponent(ref)}?t=${sign(ref)}`;
}

function validSignature(ref, t) {
  if (!t) return false;
  const a = Buffer.from(sign(ref));
  const b = Buffer.from(String(t));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function voucherRoute(supabase) {
  return async (req, res) => {
    const ref = req.params.ref;
    if (!validSignature(ref, req.query.t)) return res.status(404).send('Not found');

    const { data: r } = await supabase
      .from('hotel_reservations')
      .select('*, hotel_groups(name), hotel_properties(name, address, check_in_time, check_out_time), room_types(name, bed_type, view), rate_plans(name, meal_plan, is_refundable)')
      .eq('reservation_ref', ref)
      .maybeSingle();

    if (!r) return res.status(404).send('Not found');

    const { data: policy } = await supabase
      .from('cancellation_policies').select('*')
      .eq('rate_plan_id', r.rate_plan_id).maybeSingle();

    res.set('Cache-Control', 'private, no-store');
    res.send(buildConfirmationHtml(r, policy, { demo: process.env.DEMO_VOUCHERS === '1' }));
  };
}

module.exports = { voucherUrl, voucherRoute, sign };