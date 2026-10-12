// lib/otp.js
// Pure helpers for email OTP verification (no DB / network access here, so
// they are easy to unit-test). The OTP itself is never stored — only an
// HMAC of it — so a leaked database does not reveal live codes.
const crypto = require('crypto');

const OTP_LENGTH = 6;
const OTP_TTL_MS = 10 * 60 * 1000;     // a code is valid for 10 minutes
const OTP_MAX_ATTEMPTS = 5;            // wrong guesses allowed per code
const OTP_RESEND_COOLDOWN_MS = 30 * 1000; // minimum gap between emails

const OTP_RE = new RegExp(`^\\d{${OTP_LENGTH}}$`);

// Cryptographically secure, uniformly distributed, zero-padded ("004217").
function generateOtp() {
  return String(crypto.randomInt(0, 10 ** OTP_LENGTH)).padStart(OTP_LENGTH, '0');
}

function secret() {
  return process.env.SESSION_SECRET || 'meritpath-dev-secret-change-me';
}

// Bound to the email so a hash can't be replayed against another account.
function hashOtp(email, otp) {
  return crypto
    .createHmac('sha256', secret())
    .update(`${String(email).toLowerCase().trim()}:${String(otp)}`)
    .digest('hex');
}

// Constant-time comparison of a submitted code against the stored hash.
function otpMatches(email, submitted, storedHash) {
  if (!storedHash || !OTP_RE.test(String(submitted))) return false;
  const a = Buffer.from(hashOtp(email, submitted), 'hex');
  const b = Buffer.from(String(storedHash), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Seconds the caller must still wait before another OTP may be emailed (0 = go ahead).
function resendWaitSeconds(sentAt, now = Date.now()) {
  if (!sentAt) return 0;
  const remaining = OTP_RESEND_COOLDOWN_MS - (now - new Date(sentAt).getTime());
  return remaining > 0 ? Math.ceil(remaining / 1000) : 0;
}

module.exports = {
  OTP_LENGTH,
  OTP_TTL_MS,
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_MS,
  OTP_RE,
  generateOtp,
  hashOtp,
  otpMatches,
  resendWaitSeconds,
};
