const { Resend } = require('resend');
const { logger } = require('../utils/logger');

const client = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
const FROM   = process.env.EMAIL_FROM || 'Bodrless <onboarding@resend.dev>';

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

async function sendVoucherEmail({ to, subject, text, link }) {
  if (!client) throw new Error('RESEND_API_KEY is not set');
  const html =
    '<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#0F1117">' +
    '<h2 style="color:#161B2E">Booking confirmed</h2>' +
    (link ? '<p><a href="' + esc(link) + '" style="display:inline-block;background:#161B2E;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600">View your voucher</a></p>' : '') +
    '<pre style="font-family:inherit;white-space:pre-wrap;font-size:13px;line-height:1.6;background:#F7F5F0;padding:16px;border-radius:8px">' + esc(text) + '</pre>' +
    '<p style="font-size:11px;color:#9099B2">Issued by Bodrless</p></div>';
  const { data, error } = await client.emails.send({
    from: FROM, to: [to], subject,
    text: text + (link ? '\n\nView your voucher: ' + link : ''),
    html,
  });
  if (error) {
    logger.error('VoucherEmail: send failed', { error: error.message || String(error), from: FROM });
    throw new Error(error.message || 'Resend rejected the email');
  }
  logger.info('VoucherEmail: sent', { id: data && data.id, to });
  return { sent: true, id: data && data.id };
}

module.exports = { sendVoucherEmail };