const supabase = require('../utils/supabase');
const { sendEmail } = require('./plainEmail');

const split = v => String(v || '').split(/[,;\s]+/).filter(x => x.includes('@')).map(x => x.toLowerCase());

async function recipientsFor({ groupId, propertyId, propertyIds }) {
  const set = new Set();
  const { data: g } = await supabase.from('hotel_groups').select('*').eq('id', groupId).maybeSingle();
  if (g) { split(g.notification_email).forEach(e => set.add(e)); split(g.revenue_manager_email).forEach(e => set.add(e)); }
  for (const pid of [propertyId, ...(propertyIds || [])].filter(Boolean)) {
    const { data: p } = await supabase.from('hotel_properties').select('*').eq('id', pid).maybeSingle();
    if (p) { split(p.reservations_email).forEach(e => set.add(e)); split(p.reservations_cc).forEach(e => set.add(e)); }
  }
  return [...set];
}

// Never throws: a failed alert must not break a booking.
async function alertHotel({ groupId, propertyId, propertyIds, subject, html, text }) {
  try {
    const to = await recipientsFor({ groupId, propertyId, propertyIds });
    if (!to.length) { console.warn('hotelAlerts: no recipients set for group', groupId); return { ok: false }; }
    return await sendEmail({ to, subject, html, text });
  } catch (e) { console.error('hotelAlerts failed', e.message); return { ok: false }; }
}
module.exports = { alertHotel, recipientsFor };

// agent-route-v1-alerts
