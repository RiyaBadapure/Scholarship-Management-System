// lib/googleAuth.js
// Verifies a "Sign in with Google" ID token. Google signs the token, so a
// valid one proves the person controls that Google account's email — no
// verification email or password needed.
const { OAuth2Client } = require('google-auth-library');

let client = null;
function getClient() {
  if (!client) client = new OAuth2Client();
  return client;
}

function isGoogleConfigured() {
  const id = (process.env.GOOGLE_CLIENT_ID || '').trim();
  return !!id && !id.startsWith('your-');
}

/**
 * Returns { email, name } for a valid token, or throws.
 * verifyIdToken checks the signature, expiry, issuer, and that the token was
 * issued for OUR client id (so a token minted for some other app is rejected).
 */
async function verifyGoogleCredential(credential, verifier = getClient()) {
  if (!isGoogleConfigured()) throw new Error('Google sign-in is not configured on the server');
  const ticket = await verifier.verifyIdToken({
    idToken: credential,
    audience: process.env.GOOGLE_CLIENT_ID.trim(),
  });
  const p = ticket.getPayload();
  if (!p || !p.email) throw new Error('Google did not return an email address');
  if (p.email_verified !== true) throw new Error('Your Google email address is not verified');
  const email = String(p.email).toLowerCase().trim();
  return { email, name: (p.name || '').trim() || email.split('@')[0] };
}

module.exports = { verifyGoogleCredential, isGoogleConfigured };
