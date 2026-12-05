const { Resend } = require('resend');
let nodemailer = null;
try { nodemailer = require('nodemailer'); } catch (_) {}

async function sendEmail(opts = {}) {
  let to = opts.to || opts.email || opts.toEmail;
  let subject = opts.subject || 'Bodrless notification';
  if (process.env.ALERT_SUBJECT_PREFIX) subject = process.env.ALERT_SUBJECT_PREFIX + ' ' + subject;
  if (process.env.DEMO_HOTEL_EMAIL) {
    subject = '[for ' + (Array.isArray(to) ? to.join(', ') : to) + '] ' + subject;
    to = process.env.DEMO_HOTEL_EMAIL;
  }
  if (!to) { console.warn('plainEmail: skipped, no recipient'); return { ok: false }; }
  const list = Array.isArray(to) ? to : [to];
  const html = opts.html || opts.body || undefined;
  const text = opts.text || (html ? undefined : subject);

  if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD && nodemailer) {
    try {
      const t = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true,
        auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD } });
      const info = await t.sendMail({
        from: '"' + (process.env.GMAIL_FROM_NAME || 'Bodrless') + '" <' + process.env.GMAIL_USER + '>',
        to: list.join(','), subject, html, text, replyTo: opts.replyTo || undefined });
      console.log('plainEmail: sent via Gmail', info.messageId, '->', list.join(','));
      return { ok: true, id: info.messageId };
    } catch (e) { console.error('plainEmail: Gmail failed', e.message); return { ok: false, error: e.message }; }
  }

  if (!process.env.RESEND_API_KEY) { console.warn('plainEmail: skipped, no mail settings'); return { ok: false }; }
  const resend = new Resend(process.env.RESEND_API_KEY);
  const { data, error } = await resend.emails.send({
    from: process.env.EMAIL_FROM || 'Bodrless <onboarding@resend.dev>',
    to: list, subject, html, text, reply_to: opts.replyTo || undefined });
  if (error) { console.error('plainEmail: failed', error); return { ok: false, error }; }
  console.log('plainEmail: sent via Resend', data && data.id, '->', list.join(','));
  return { ok: true, id: data && data.id };
}
module.exports = { sendEmail };
