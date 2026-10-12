// scripts/test-email.js
// Sends ONE test email so you can confirm your email setup works
// before testing the real registration flow.
//
// Usage:
//   npm run test:email                      -> sends to your own sender address
//   npm run test:email -- friend@gmail.com  -> sends to another address
require('dotenv').config();
const nodemailer = require('nodemailer');
const mailer = require('../lib/mailer');

(async () => {
  console.log('\n--- MeritPath email test ---');
  const smtp = mailer.usingSmtp();
  console.log(`Mode:      ${smtp ? 'SMTP (' + process.env.SMTP_HOST.trim() + ')' : 'Gmail App Password'}`);

  if (!mailer.isEmailConfigured()) {
    console.error('❌ Email settings are missing or still contain the example values.');
    console.error('   Is your file named exactly ".env" (not ".env.txt") and in the project folder?');
    console.error(smtp
      ? '   Fill in SMTP_USER, SMTP_PASS and EMAIL_FROM.'
      : '   Fill in EMAIL_USER and EMAIL_APP_PASSWORD (or use SMTP_* — see .env.example).');
    process.exit(1);
  }

  const from = mailer.getFromAddress();
  const to = process.argv[2] || from;
  console.log(`Sender:    ${from}`);
  console.log(`Sending to: ${to}\n`);

  const transporter = nodemailer.createTransport(mailer.getTransportConfig());

  try {
    await transporter.verify();
    console.log('✅ Logged in to the mail server successfully.');
  } catch (err) {
    if (err.code === 'EAUTH') {
      console.error('❌ Login rejected (' + err.message + ')');
      console.error(smtp
        ? '   -> Check SMTP_USER and SMTP_PASS (use the SMTP key, not your account password).'
        : '   -> Use an App Password, NOT your normal Gmail password (2-Step Verification must be ON).');
    } else {
      console.error('❌ Could not connect: ' + err.message);
      console.error('   -> Check your internet connection / firewall / VPN and the host/port.');
    }
    process.exit(1);
  }

  try {
    const info = await transporter.sendMail({
      from: `"MeritPath" <${from}>`,
      to,
      subject: 'MeritPath email test',
      html: '<div style="font-family:Arial,sans-serif"><h2 style="color:#7c3aed">MeritPath</h2><p>If you can read this, your email setup works. 🎉</p><p style="text-align:center"><span style="display:inline-block;background:#7c3aed;color:#fff;font-size:28px;font-weight:700;letter-spacing:6px;padding:12px 28px;border-radius:10px">123456</span></p></div>',
    });
    console.log(`✅ Email accepted by the server (id: ${info.messageId})`);
    console.log(`\nNow check the inbox of ${to} — and the SPAM folder, since a brand-new sender often lands there first.\n`);
  } catch (err) {
    console.error('❌ Sending failed: ' + err.message);
    if (smtp) console.error('   -> Is EMAIL_FROM a sender address you have verified with your provider?');
    process.exit(1);
  }
})();
