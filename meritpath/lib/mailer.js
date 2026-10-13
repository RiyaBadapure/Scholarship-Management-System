// lib/mailer.js
const nodemailer = require('nodemailer');

const APP_NAME = 'MeritPath';
const BASE_URL = process.env.APP_BASE_URL || `http://localhost:${process.env.PORT || 3000}`;

// User-supplied text (names, remark messages) must be escaped before going
// into an HTML email — otherwise a message containing e.g. "<img onerror=...>"
// would be interpreted as markup by the recipient's email client.
function escHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Values copied straight from .env.example mean "not set up yet".
const PLACEHOLDER_VALUES = [
  'your-gmail-address@gmail.com', 'your16characterapppassword',
  'your-brevo-smtp-login', 'your-brevo-smtp-key', 'your-verified-sender@example.com',
  'your-brevo-api-key',
];
const isPlaceholder = (v) => !v || PLACEHOLDER_VALUES.includes(String(v).trim());

// Three ways to send, picked by .env, checked in this order:
//   BREVO_API_KEY set -> Brevo's HTTPS API (recommended — works even when a host
//                         blocks outbound SMTP ports, since it's plain HTTPS)
//   SMTP_HOST set      -> any SMTP provider (Brevo, Mailjet, Resend, ...) via raw SMTP
//   otherwise           -> Gmail with an App Password (needs 2-Step Verification)
function usingBrevoApi() {
  return !isPlaceholder(process.env.BREVO_API_KEY);
}
function usingSmtp() {
  return !!(process.env.SMTP_HOST || '').trim();
}

// The address shown in the "From" line of every email.
function getFromAddress() {
  if (usingBrevoApi()) return (process.env.EMAIL_FROM || '').trim();
  const v = usingSmtp()
    ? process.env.EMAIL_FROM || process.env.EMAIL_USER
    : process.env.EMAIL_USER;
  return (v || '').trim();
}

function getTransportConfig() {
  if (usingSmtp()) {
    const port = Number(process.env.SMTP_PORT) || 587;
    return {
      host: process.env.SMTP_HOST.trim(),
      port,
      secure: port === 465, // 465 = implicit TLS; 587 upgrades with STARTTLS
      auth: { user: (process.env.SMTP_USER || '').trim(), pass: (process.env.SMTP_PASS || '').trim() },
    };
  }
  return {
    service: 'gmail',
    auth: {
      user: (process.env.EMAIL_USER || '').trim(),
      // Google shows app passwords as "abcd efgh ijkl mnop" — strip the spaces
      // so pasting it exactly as displayed still works.
      pass: (process.env.EMAIL_APP_PASSWORD || '').replace(/\s+/g, ''),
    },
  };
}

function isEmailConfigured() {
  if (usingBrevoApi()) {
    return !isPlaceholder(process.env.BREVO_API_KEY) && !isPlaceholder(getFromAddress());
  }
  if (usingSmtp()) {
    return !isPlaceholder(process.env.SMTP_USER) && !isPlaceholder(process.env.SMTP_PASS) && !isPlaceholder(getFromAddress());
  }
  return !isPlaceholder(process.env.EMAIL_USER) && !isPlaceholder(process.env.EMAIL_APP_PASSWORD);
}

let transporter = null;
function getTransporter() {
  if (transporter) return transporter;
  if (!isEmailConfigured() || usingBrevoApi()) return null; // Brevo API path doesn't use nodemailer
  transporter = nodemailer.createTransport(getTransportConfig());
  return transporter;
}

// Called once at startup so a bad email setup is obvious immediately,
// instead of only showing up when a student never receives their email.
async function verifyMailer() {
  if (!isEmailConfigured()) {
    console.warn(
      '\n⚠️  Email is NOT configured — no real emails will be sent.\n' +
        '   Set the email values in your .env file (see .env.example), then restart.\n' +
        '   Until then, verification codes are printed in this terminal for testing only.\n'
    );
    return { ok: false, reason: 'not-configured' };
  }
  if (usingBrevoApi()) {
    // The Brevo HTTPS API has no cheap "verify" call, so we just confirm the
    // key/sender look present. A bad key will surface on the first real send.
    console.log(`✅ Email ready — messages will be sent from ${getFromAddress()} via Brevo API`);
    return { ok: true };
  }
  try {
    await getTransporter().verify();
    console.log(`✅ Email ready — messages will be sent from ${getFromAddress()}${usingSmtp() ? ` via ${process.env.SMTP_HOST.trim()}` : ''}`);
    return { ok: true };
  } catch (err) {
    let hint = err.message;
    if (err.code === 'EAUTH') {
      hint = usingSmtp()
        ? 'The SMTP server rejected the login. Re-check SMTP_USER and SMTP_PASS in .env (use the SMTP key, not your account password).'
        : 'Gmail rejected the login. Use a 16-character App Password (not your normal Gmail password). ' +
          'It requires 2-Step Verification: https://myaccount.google.com/apppasswords';
    } else if (['ENOTFOUND','EDNS','ETIMEDOUT','ECONNECTION','ESOCKET'].includes(err.code)) {
      hint = 'Could not reach the mail server. Check your internet connection / firewall and SMTP_HOST / SMTP_PORT. ' +
        'If this keeps happening on a cloud host, consider switching to BREVO_API_KEY (HTTPS-based) instead of SMTP_HOST.';
    }
    console.error(`\n❌ Email setup problem: ${hint}\n`);
    transporter = null; // allow a retry after the .env is fixed and the server restarted
    return { ok: false, reason: hint };
  }
}

async function sendViaBrevoApi({ to, subject, html }) {
  let res;
  try {
    res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': process.env.BREVO_API_KEY.trim(),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender: { name: APP_NAME, email: getFromAddress() },
        to: [{ email: to }],
        subject,
        htmlContent: html,
      }),
    });
  } catch (err) {
    // Network-level failure (DNS, no connectivity, etc.) rather than an HTTP error response.
    return { sent: false, error: `Could not reach Brevo's API: ${err.message}` };
  }
  if (res.ok) return { sent: true };
  let message = `Brevo API responded ${res.status}`;
  try {
    const body = await res.json();
    if (body && body.message) message = body.message;
  } catch (_) { /* ignore unparsable body */ }
  return { sent: false, error: message };
}

async function sendMail({ to, subject, html, logLabel }) {
  if (!isEmailConfigured()) {
    if (logLabel) console.warn(`📭 ${logLabel} → ${to} NOT sent (email not configured)`);
    return { sent: false, error: 'Email is not configured on the server' };
  }

  if (usingBrevoApi()) {
    const result = await sendViaBrevoApi({ to, subject, html });
    if (result.sent) {
      if (logLabel) console.log(`📧 ${logLabel} sent → ${to}`);
    } else {
      console.error(`❌ ${logLabel || 'Email'} failed to send to ${to}: ${result.error}`);
    }
    return result;
  }

  const t = getTransporter();
  try {
    await t.sendMail({
      from: `"${APP_NAME}" <${getFromAddress()}>`,
      to,
      subject,
      html,
    });
    if (logLabel) console.log(`📧 ${logLabel} sent → ${to}`);
    return { sent: true };
  } catch (err) {
    console.error(`❌ ${logLabel || 'Email'} failed to send to ${to}: ${err.message}`);
    return { sent: false, error: err.message };
  }
}

function wrapTemplate(title, bodyHtml) {
  return `
  <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#1e1e2e;">
    <h2 style="color:#7c3aed;margin-bottom:4px;">${APP_NAME}</h2>
    <h3 style="margin-top:0;">${title}</h3>
    ${bodyHtml}
    <p style="color:#94a3b8;font-size:12px;margin-top:32px;">This is an automated message from ${APP_NAME}.</p>
  </div>`;
}

// Email OTP: the email carries a 6-digit code which the person types into the
// verification screen on the site.
async function sendOtpEmail(user, otp, ttlMinutes = 10) {
  // Dev-only fallback: print the code ONLY when email isn't configured at all,
  // so local testing still works. Once real email is set up, it never hits the terminal.
  if (!isEmailConfigured()) console.log(`🔢 [dev fallback] Email OTP for ${user.email}: ${otp}`);
  return sendMail({
    to: user.email,
    subject: `${otp} is your ${APP_NAME} verification code`,
    logLabel: 'OTP email',
    html: wrapTemplate(
      'Verify your email address',
      `<p>Hi ${escHtml(user.name)},</p>
       <p>Use the code below to verify your email and activate your ${APP_NAME} account.</p>
       <p style="text-align:center;margin:28px 0;">
         <span style="display:inline-block;background:#7c3aed;color:#fff;font-size:34px;font-weight:700;letter-spacing:10px;padding:14px 22px 14px 32px;border-radius:12px;font-family:'Courier New',monospace;">${otp}</span>
       </p>
       <p style="font-size:13px;color:#666;">This code expires in ${ttlMinutes} minutes. Never share it with anyone — ${APP_NAME} staff will never ask for it.</p>
       <p style="font-size:13px;color:#666;">Didn't try to sign up? You can safely ignore this email — no account will be activated without this code.</p>`
    ),
  });
}

async function sendApplicationSubmittedEmail(user) {
  return sendMail({
    to: user.email,
    subject: `Application received — ${APP_NAME}`,
    logLabel: 'Application-submitted email',
    html: wrapTemplate(
      'Application received',
      `<p>Hi ${user.name},</p>
       <p>We've received your scholarship application and documents. It's now pending document verification.</p>
       <p>You can track its status any time on your dashboard.</p>`
    ),
  });
}

async function sendAdminNewApplicationEmail(adminEmail, student) {
  const link = `${BASE_URL}/admin-dashboard`;
  return sendMail({
    to: adminEmail,
    subject: `New scholarship application — ${student.name}`,
    logLabel: 'Admin new-application notice',
    html: wrapTemplate(
      'New application submitted',
      `<p>${student.name} (${student.email}) just submitted a scholarship application.</p>
       <p><a href="${link}" style="background:#7c3aed;color:#fff;padding:12px 22px;border-radius:8px;text-decoration:none;display:inline-block;">Review in Admin Dashboard</a></p>`
    ),
  });
}

async function sendDocumentsVerifiedEmail(user, remarks) {
  return sendMail({
    to: user.email,
    subject: `Your documents have been verified — ${APP_NAME}`,
    logLabel: 'Documents-verified email',
    html: wrapTemplate(
      'Documents verified',
      `<p>Hi ${user.name},</p>
       <p>Your submitted documents have been reviewed and verified. Your application is now awaiting a final scholarship decision.</p>
       ${remarks ? `<p><em>Reviewer note: ${remarks}</em></p>` : ''}`
    ),
  });
}

async function sendDecisionEmail(user, decision, remarks, scholarship) {
  const approved = decision === 'approved';
  return sendMail({
    to: user.email,
    subject: approved ? `🎉 Scholarship Approved — ${APP_NAME}` : `Scholarship application update — ${APP_NAME}`,
    logLabel: 'Decision email',
    html: wrapTemplate(
      approved ? 'Your scholarship has been approved!' : 'Application decision',
      approved
        ? `<p>Hi ${user.name},</p>
           <p>Congratulations! Your scholarship application has been <strong>approved</strong>.</p>
           <p><strong>Tier:</strong> ${scholarship.tier}<br>
              <strong>Scholarship:</strong> ${scholarship.percent}%<br>
              <strong>Estimated annual amount:</strong> ₹${scholarship.annualAmount.toLocaleString('en-IN')}</p>
           ${remarks ? `<p><em>Note: ${remarks}</em></p>` : ''}
           <p>Log in to your dashboard for the full breakdown.</p>`
        : `<p>Hi ${user.name},</p>
           <p>After review, your scholarship application was <strong>not approved</strong> at this time.</p>
           ${remarks ? `<p><strong>Reason:</strong> ${remarks}</p>` : ''}
           <p>You can update your profile/documents and resubmit from your dashboard.</p>`
    ),
  });
}

async function sendDocumentsRejectedEmail(user, remarks, flaggedLabels = []) {
  const flaggedHtml = flaggedLabels.length
    ? `<p><strong>Please re-upload:</strong></p><ul>${flaggedLabels.map((l) => `<li>${escHtml(l)}</li>`).join('')}</ul>
       <p>Your other documents are saved — you only need to replace the ones listed above.</p>`
    : '<p>Please re-upload the correct documents and resubmit your application from your dashboard.</p>';
  return sendMail({
    to: user.email,
    subject: `Action needed on your documents — ${APP_NAME}`,
    logLabel: 'Documents-rejected email',
    html: wrapTemplate(
      'Documents need attention',
      `<p>Hi ${escHtml(user.name)},</p>
       <p>Some of your submitted documents could not be verified.</p>
       ${remarks ? `<p><strong>Reason:</strong> ${escHtml(remarks)}</p>` : ''}
       ${flaggedHtml}`
    ),
  });
}

async function sendReceiptRequestedEmail(adminEmail, student, shortId) {
  const link = `${BASE_URL}/admin-dashboard`;
  return sendMail({
    to: adminEmail,
    subject: `Receipt requested — ${student.name} (${shortId})`,
    logLabel: 'Receipt-requested admin notice',
    html: wrapTemplate(
      'Award letter requested',
      `<p>${student.name} (${student.email}) has requested their award letter / receipt.</p>
       <p><strong>Application ID to verify:</strong> ${shortId}</p>
       <p>Open their application, confirm the ID matches, then issue the receipt.</p>
       <p><a href="${link}" style="background:#7c3aed;color:#fff;padding:12px 22px;border-radius:8px;text-decoration:none;display:inline-block;">Open Admin Dashboard</a></p>`
    ),
  });
}

async function sendReceiptIssuedEmail(user, receiptNumber) {
  return sendMail({
    to: user.email,
    subject: `Your award letter is ready — ${APP_NAME}`,
    logLabel: 'Receipt-issued email',
    html: wrapTemplate(
      'Your award letter is ready',
      `<p>Hi ${user.name},</p>
       <p>Your award letter / receipt (<strong>${receiptNumber}</strong>) has been verified and issued.</p>
       <p>Log in to your dashboard to download it.</p>`
    ),
  });
}

async function sendPasswordResetEmail(user, token) {
  const link = `${BASE_URL}/reset-password?token=${token}`;
  return sendMail({
    to: user.email,
    subject: `Reset your ${APP_NAME} password`,
    logLabel: 'Password-reset email',
    html: wrapTemplate(
      'Reset your password',
      `<p>Hi ${user.name},</p>
       <p>We got a request to reset your ${APP_NAME} password. This link is valid for 30 minutes.</p>
       <p><a href="${link}" style="background:#7c3aed;color:#fff;padding:12px 22px;border-radius:8px;text-decoration:none;display:inline-block;">Reset Password</a></p>
       <p style="font-size:13px;color:#666;">Didn't request this? You can safely ignore this email — your password won't change.</p>`
    ),
  });
}

async function sendRemarkNotificationEmail(toEmail, fromLabel, text) {
  return sendMail({
    to: toEmail,
    subject: `New message on ${APP_NAME}`,
    logLabel: 'Remark notification email',
    html: wrapTemplate(
      'New message',
      `<p><strong>${escHtml(fromLabel)}</strong> sent a message regarding a scholarship application:</p>
       <p style="background:#f4f4f7;padding:12px 16px;border-radius:8px;">${escHtml(text)}</p>
       <p>Log in to ${APP_NAME} to reply.</p>`
    ),
  });
}

module.exports = {
  isEmailConfigured,
  usingSmtp,
  getTransportConfig,
  getFromAddress,
  verifyMailer,
  sendOtpEmail,
  sendApplicationSubmittedEmail,
  sendAdminNewApplicationEmail,
  sendDocumentsVerifiedEmail,
  sendDocumentsRejectedEmail,
  sendDecisionEmail,
  sendReceiptRequestedEmail,
  sendReceiptIssuedEmail,
  sendPasswordResetEmail,
  sendRemarkNotificationEmail,
};
