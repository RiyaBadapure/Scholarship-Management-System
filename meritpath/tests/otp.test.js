// tests/otp.test.js — run with: node tests/otp.test.js
const assert = require('assert');
const otp = require('../lib/otp');

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('  ✓ ' + name); };

t('generates 6-digit numeric codes (incl. leading zeros)', () => {
  for (let i = 0; i < 2000; i++) assert.ok(otp.OTP_RE.test(otp.generateOtp()));
});
t('codes are not constant', () => {
  assert.ok(new Set(Array.from({ length: 50 }, otp.generateOtp)).size > 10);
});
t('correct code matches its hash', () => {
  const h = otp.hashOtp('a@b.com', '123456');
  assert.ok(otp.otpMatches('a@b.com', '123456', h));
});
t('wrong code is rejected', () => {
  assert.ok(!otp.otpMatches('a@b.com', '654321', otp.hashOtp('a@b.com', '123456')));
});
t('hash is bound to the email (no cross-account replay)', () => {
  assert.ok(!otp.otpMatches('evil@b.com', '123456', otp.hashOtp('a@b.com', '123456')));
});
t('email is case/whitespace-insensitive', () => {
  assert.ok(otp.otpMatches(' A@B.com ', '123456', otp.hashOtp('a@b.com', '123456')));
});
t('malformed input never matches', () => {
  const h = otp.hashOtp('a@b.com', '123456');
  ['', '12345', '1234567', 'abcdef', '12 456', null, undefined].forEach(v => assert.ok(!otp.otpMatches('a@b.com', v, h)));
  assert.ok(!otp.otpMatches('a@b.com', '123456', null));
});
t('resend cooldown', () => {
  const now = Date.now();
  assert.strictEqual(otp.resendWaitSeconds(null, now), 0);
  assert.strictEqual(otp.resendWaitSeconds(new Date(now - 5000), now), 25);
  assert.strictEqual(otp.resendWaitSeconds(new Date(now - 31000), now), 0);
});

console.log(`\n${passed} OTP checks passed`);
