// server.js
require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const mongoose = require('mongoose');
const session = require('express-session');
const { MongoStore } = require('connect-mongo');
const multer = require('multer');

const User = require('./models/User');
const Application = require('./models/Application');
const { calculateScholarship } = require('./lib/scholarship');
const { getDocumentList, getRequiredKeys, DOCUMENT_TYPES } = require('./lib/documentTypes');
const docLabel = (key) => (DOCUMENT_TYPES.find((d) => d.key === key) || {}).label || key;
const docLabelMap = () => Object.fromEntries(DOCUMENT_TYPES.map((d) => [d.key, d.label]));
const { upload, getStudentFolder } = require('./middleware/upload');
const mailer = require('./lib/mailer');
const otp = require('./lib/otp');
const { getShortId, getReceiptNumber, streamReceiptPDF } = require('./lib/receipt');
const { streamSummaryPDF } = require('./lib/applicationSummary');
const { TIERS } = require('./lib/scholarship');
const { notify } = require('./lib/notify');
const Notification = require('./models/Notification');
const Settings = require('./models/Settings');
const { verifyGoogleCredential, isGoogleConfigured } = require('./lib/googleAuth');

const app = express();
const PORT = process.env.PORT || 3000;
const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/meritpath';
const SESSION_SECRET = process.env.SESSION_SECRET || 'meritpath-dev-secret-change-me';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PROFILE_REQUIRED_FIELDS = ['dob', 'gender', 'university', 'branch', 'year', 'degree', 'cgpa', 'income'];

// ---------- Middleware ----------
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.use(
  session({
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    store: MongoStore.create({ mongoUrl: MONGO_URI }),
    cookie: { maxAge: 1000 * 60 * 60 * 4, httpOnly: true }, // 4 hours
  })
);

const asyncRoute = (fn) => (req, res, next) => fn(req, res, next).catch(next);

function requireAdmin(req, res, next) {
  if (req.session && req.session.isAdmin) return next();
  return res.status(401).json({ error: 'Admin authentication required' });
}

function makeToken() {
  return crypto.randomBytes(32).toString('hex');
}

// ---------- Email OTP verification ----------
// Generates a fresh 6-digit code, stores only its hash, and emails the code.
// Callers must have already checked the resend cooldown.
async function issueOtp(user) {
  const code = otp.generateOtp();
  user.emailOtpHash = otp.hashOtp(user.email, code);
  user.emailOtpExpires = new Date(Date.now() + otp.OTP_TTL_MS);
  user.emailOtpAttempts = 0;
  user.emailOtpSentAt = new Date();
  await user.save();
  const result = await mailer.sendOtpEmail(user, code, otp.OTP_TTL_MS / 60000);
  return { emailSent: !!result.sent };
}

function clearOtp(user) {
  user.emailOtpHash = null;
  user.emailOtpExpires = null;
  user.emailOtpAttempts = 0;
  user.emailOtpSentAt = null;
}

// ---------- MongoDB connection ----------
let dbReady = false;
mongoose
  .connect(MONGO_URI)
  .then(async () => {
    dbReady = true;
    console.log(`✅ MongoDB connected: ${MONGO_URI}`);
    await seedAdminAccount();
  })
  .catch((err) => {
    console.error('❌ MongoDB connection failed:', err.message);
    console.error('   Start MongoDB locally or set MONGO_URI in .env (see .env.example).');
  });

mongoose.connection.on('disconnected', () => {
  dbReady = false;
  console.warn('⚠️  MongoDB disconnected');
});

// Creates the first admin account from .env if no admin exists yet, and sends
// it must verify its email with an OTP on first sign-in (mirrors a real
// deployment where the very first admin still has to prove control of their inbox).
async function seedAdminAccount() {
  const existingAdmin = await User.findOne({ isAdmin: true });
  if (existingAdmin) return;

  const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD) {
    console.warn('⚠️  No admin account exists yet. Set ADMIN_EMAIL / ADMIN_PASSWORD in .env and restart.');
    return;
  }
  if (ADMIN_PASSWORD.length < 6) {
    console.warn('⚠️  ADMIN_PASSWORD must be at least 6 characters — admin account not created.');
    return;
  }

  const admin = new User({
    name: ADMIN_NAME || 'Administrator',
    email: ADMIN_EMAIL.toLowerCase().trim(),
    password: ADMIN_PASSWORD,
    isAdmin: true,
  });
  await admin.save();
  // No code is emailed here — it would expire before anyone opens the login page.
  // The first admin sign-in attempt triggers the OTP email instead.
  console.log(`✅ Admin account created: ${admin.email} (unverified — sign in at /admin-login to receive an email OTP)`);
}

// Block API calls with a clear message if the DB isn't up
app.use('/api', (req, res, next) => {
  if (req.path === '/health' || req.path === '/document-types') return next();
  if (!dbReady) {
    return res.status(503).json({ error: 'Database not connected. Please try again shortly.' });
  }
  next();
});

// ---------- Health check ----------
app.get('/api/health', (req, res) => {
  res.json({ ok: true, dbConnected: dbReady });
});

// ================= Auth =================

// ---------- Register ----------
app.post(
  '/api/register',
  asyncRoute(async (req, res) => {
    const { email, password, name } = req.body || {};

    if (!name || !email || !password) {
      return res.status(400).json({ error: 'All fields required' });
    }
    if (!EMAIL_RE.test(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address' });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const existing = await User.findOne({ email: email.toLowerCase().trim() });
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }

    const user = new User({
      name: name.trim(),
      email: email.toLowerCase().trim(),
      password,
    });
    await user.save();
    const { emailSent } = await issueOtp(user);

    res.json({
      success: true,
      message: emailSent
        ? 'Registered! We emailed you a 6-digit code — enter it to verify your account.'
        : 'Account created, but we could not send the verification email. Use "Resend code" to retry.',
      email: user.email,
      emailSent,
      resendIn: Math.ceil(otp.OTP_RESEND_COOLDOWN_MS / 1000),
    });
  })
);

// ---------- Verify email (6-digit OTP) ----------
app.post(
  '/api/verify-otp',
  asyncRoute(async (req, res) => {
    const email = String((req.body && req.body.email) || '').toLowerCase().trim();
    const code = String((req.body && req.body.otp) || '').trim();
    if (!email || !code) {
      return res.status(400).json({ error: 'Email and verification code are required' });
    }
    if (!otp.OTP_RE.test(code)) {
      return res.status(400).json({ error: `Enter the ${otp.OTP_LENGTH}-digit code from your email.` });
    }

    const user = await User.findOne({ email });
    if (!user || user.emailVerified || !user.emailOtpHash) {
      return res.status(400).json({ error: 'No pending verification for this account. Request a new code.', expired: true });
    }
    if (!user.emailOtpExpires || user.emailOtpExpires < new Date()) {
      return res.status(400).json({ error: 'That code has expired. Request a new one.', expired: true });
    }
    if (user.emailOtpAttempts >= otp.OTP_MAX_ATTEMPTS) {
      return res.status(429).json({ error: 'Too many incorrect attempts. Request a new code.', expired: true });
    }

    if (!otp.otpMatches(user.email, code, user.emailOtpHash)) {
      user.emailOtpAttempts += 1;
      await user.save();
      const attemptsLeft = otp.OTP_MAX_ATTEMPTS - user.emailOtpAttempts;
      return res.status(400).json({
        error: attemptsLeft > 0
          ? `Incorrect code. ${attemptsLeft} attempt${attemptsLeft === 1 ? '' : 's'} left.`
          : 'Too many incorrect attempts. Request a new code.',
        expired: attemptsLeft <= 0,
      });
    }

    user.emailVerified = true;
    clearOtp(user); // single-use: the code can never be replayed
    await user.save();

    res.json({ success: true, message: 'Email verified!', name: user.name, email: user.email, hasProfile: !!user.profile });
  })
);

// ---------- Resend OTP ----------
app.post(
  '/api/resend-otp',
  asyncRoute(async (req, res) => {
    const email = String((req.body && req.body.email) || '').toLowerCase().trim();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const generic = { success: true, emailSent: true, resendIn: Math.ceil(otp.OTP_RESEND_COOLDOWN_MS / 1000), email };
    const user = await User.findOne({ email });
    // Don't reveal whether the account exists / is already verified.
    if (!user || user.emailVerified) {
      return res.json({ ...generic, message: 'If that account exists and is unverified, a new code has been sent.' });
    }

    const wait = otp.resendWaitSeconds(user.emailOtpSentAt);
    if (wait > 0) {
      // A code was emailed moments ago — keep it valid, just tell the client to wait.
      return res.json({ success: true, emailSent: false, throttled: true, resendIn: wait, email: user.email,
        message: `A code was sent a moment ago. You can request another in ${wait}s.` });
    }

    const { emailSent } = await issueOtp(user);
    res.json({
      success: true,
      emailSent,
      resendIn: Math.ceil(otp.OTP_RESEND_COOLDOWN_MS / 1000),
      email: user.email,
      message: emailSent ? 'A new code has been sent to your email.' : 'We could not send the email right now. Please try again shortly.',
    });
  })
);

// ---------- Login ----------
app.post(
  '/api/login',
  asyncRoute(async (req, res) => {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const user = await User.findOne({ email: String(email).toLowerCase().trim() });
    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const match = await user.comparePassword(password);
    if (!match) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    if (!user.emailVerified) {
      return res.status(403).json({ error: 'Please verify your email before signing in.', needsVerification: true });
    }

    res.json({
      success: true,
      name: user.name,
      email: user.email,
      hasProfile: !!user.profile,
    });
  })
);

// ---------- Sign in with Google ----------
// Public, non-secret values the login page needs (the Google Client ID is
// designed to be visible in the browser).
app.get('/api/config', (req, res) => {
  res.json({ googleClientId: isGoogleConfigured() ? process.env.GOOGLE_CLIENT_ID.trim() : null });
});

app.post(
  '/api/auth/google',
  asyncRoute(async (req, res) => {
    const credential = req.body && req.body.credential;
    if (!credential) return res.status(400).json({ error: 'Missing Google credential' });

    let identity;
    try {
      identity = await verifyGoogleCredential(credential);
    } catch (e) {
      console.error('Google sign-in rejected:', e.message);
      return res.status(401).json({ error: 'Google sign-in failed. Please try again.' });
    }

    let user = await User.findOne({ email: identity.email });

    if (user && user.isAdmin) {
      return res.status(403).json({ error: 'Admin accounts must sign in from the admin login page.' });
    }

    if (!user) {
      // First time: create the account. A random password is stored because the
      // schema requires one — this person signs in with Google, not a password.
      user = new User({
        name: identity.name,
        email: identity.email,
        password: crypto.randomBytes(24).toString('hex'),
        emailVerified: true,
      });
      await user.save();
    } else if (!user.emailVerified) {
      // Someone may have registered this address earlier with a password they
      // chose, without ever proving they own the inbox. Google just proved the
      // real owner does — so verify the account AND replace that password, so
      // whoever set it can no longer get in.
      user.emailVerified = true;
      clearOtp(user);
      user.password = crypto.randomBytes(24).toString('hex');
      await user.save();
    }

    res.json({ success: true, name: user.name, email: user.email, hasProfile: !!user.profile });
  })
);

// ---------- Forgot / reset password ----------
const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000; // 30 minutes

app.post(
  '/api/forgot-password',
  asyncRoute(async (req, res) => {
    const email = String((req.body && req.body.email) || '').toLowerCase().trim();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const user = await User.findOne({ email });
    // Don't reveal whether the account exists — same response either way.
    if (user) {
      const token = makeToken();
      user.passwordResetToken = token;
      user.passwordResetExpires = new Date(Date.now() + PASSWORD_RESET_TTL_MS);
      await user.save();
      await mailer.sendPasswordResetEmail(user, token);
    }
    res.json({ success: true, message: 'If that email is registered, a reset link has been sent.' });
  })
);

app.post(
  '/api/reset-password',
  asyncRoute(async (req, res) => {
    const { token, password } = req.body || {};
    if (!token || !password) return res.status(400).json({ error: 'Token and new password are required' });
    if (String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });

    const user = await User.findOne({ passwordResetToken: token });
    if (!user || !user.passwordResetExpires || user.passwordResetExpires < new Date()) {
      return res.status(400).json({ error: 'This reset link is invalid or has expired. Request a new one.' });
    }

    user.password = password; // pre-save hook re-hashes since the field changed
    user.passwordResetToken = null;
    user.passwordResetExpires = null;
    await user.save();

    res.json({ success: true, message: 'Password updated. You can now sign in.' });
  })
);

// ================= Profile (draft, pre-submission) =================

app.post(
  '/api/profile',
  asyncRoute(async (req, res) => {
    const { email, profile } = req.body || {};
    if (!email || !profile) {
      return res.status(400).json({ error: 'Email and profile data are required' });
    }

    const missing = PROFILE_REQUIRED_FIELDS.filter((f) => !profile[f] && profile[f] !== 0);
    if (missing.length) {
      return res.status(400).json({ error: `Missing required fields: ${missing.join(', ')}` });
    }

    const cgpa = parseFloat(profile.cgpa);
    if (!Number.isFinite(cgpa) || cgpa < 0 || cgpa > 10) {
      return res.status(400).json({ error: 'CGPA must be a number between 0 and 10' });
    }

    const user = await User.findOne({ email: String(email).toLowerCase().trim() });
    if (!user) return res.status(404).json({ error: 'User not found' });

    user.profile = { ...user.profile, ...profile, cgpa };
    await user.save();

    res.json({ success: true, message: 'Profile saved' });
  })
);

app.get(
  '/api/profile/:email',
  asyncRoute(async (req, res) => {
    const user = await User.findOne({ email: String(req.params.email).toLowerCase().trim() });
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ profile: user.profile, name: user.name });
  })
);

// ---------- Document requirements (dynamic, based on category / gap) ----------
app.get('/api/document-types', (req, res) => {
  const ctx = {
    category: req.query.category || 'General',
    hasEducationGap: req.query.gap === 'true',
    extracurricular: req.query.extracurricular || 'none',
  };
  res.json({ documents: getDocumentList(ctx) });
});

// ================= Application submission (student) =================

const uploadFields = upload.fields(DOCUMENT_TYPES.map((d) => ({ name: d.key, maxCount: 1 })));

app.post(
  '/api/application/submit',
  uploadFields,
  asyncRoute(async (req, res) => {
    const email = (req.query.email || req.body.email || '').toLowerCase().trim();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const settings = await Settings.getSingleton();
    if (settings.applicationDeadline && settings.applicationDeadline < new Date()) {
      return res.status(403).json({
        error: `Applications closed on ${settings.applicationDeadline.toLocaleDateString('en-IN')}. New submissions and resubmissions are no longer accepted.`,
        deadlinePassed: true,
      });
    }

    // Block resubmission while an application is already pending or approved
    const existing = await Application.findOne({ student: user._id });
    if (existing && ['submitted', 'documents_verified', 'approved'].includes(existing.status)) {
      return res.status(409).json({
        error: `You already have an application with status "${existing.status}". It cannot be resubmitted right now.`,
      });
    }

    const body = req.body;
    const missing = PROFILE_REQUIRED_FIELDS.filter((f) => !body[f] && body[f] !== '0');
    if (missing.length) {
      return res.status(400).json({ error: `Missing required fields: ${missing.join(', ')}` });
    }
    const cgpa = parseFloat(body.cgpa);
    if (!Number.isFinite(cgpa) || cgpa < 0 || cgpa > 10) {
      return res.status(400).json({ error: 'CGPA must be a number between 0 and 10' });
    }

    const category = body.category || 'General';
    const hasEducationGap = body.hasEducationGap === 'true' || body.hasEducationGap === true;
    const extracurricular = body.extracurricular || 'none';
    const ctx = { category, hasEducationGap, extracurricular };
    const requiredKeys = getRequiredKeys(ctx);
    const files = req.files || {};

    // On a resubmission the student's earlier uploads are still on file, so
    // they only need to upload what actually changed.
    const keptByType = {};
    if (existing && existing.documents) existing.documents.forEach((d) => { keptByType[d.docType] = d; });
    const hasNewFile = (k) => !!(files[k] && files[k][0]);

    const missingDocs = requiredKeys.filter((k) => !hasNewFile(k) && !keptByType[k]);
    if (missingDocs.length) {
      return res.status(400).json({ error: `Missing required documents: ${missingDocs.map(docLabel).join(', ')}` });
    }

    // Documents the admin specifically flagged must be replaced with a new file.
    const flagged = (existing && existing.documentReview && existing.documentReview.flaggedDocs) || [];
    const notReplaced = flagged.filter((k) => !hasNewFile(k));
    if (notReplaced.length) {
      return res.status(400).json({ error: `The admin asked you to re-upload: ${notReplaced.map(docLabel).join(', ')}` });
    }

    const newDocs = Object.keys(files).map((key) => {
      const f = files[key][0];
      return { docType: key, originalName: f.originalname, storedName: f.filename, mimeType: f.mimetype, size: f.size };
    });
    const newByType = Object.fromEntries(newDocs.map((d) => [d.docType, d]));

    // Document Version History: archive ONLY the files that are being replaced
    // (old files stay on disk), instead of the whole set.
    const replacedOld = newDocs.filter((n) => keptByType[n.docType]).map((n) => keptByType[n.docType].toObject());
    if (existing && replacedOld.length) {
      existing.documentVersions = existing.documentVersions || [];
      existing.documentVersions.push({ submittedAt: existing.submittedAt || new Date(), replacedAt: new Date(), documents: replacedOld });
    }

    // Final set = everything already on file (swapped for the new file where one
    // was uploaded) + any brand-new document types.
    const documents = existing && existing.documents && existing.documents.length
      ? [
          ...existing.documents.map((d) => newByType[d.docType] || d.toObject()),
          ...newDocs.filter((n) => !keptByType[n.docType]),
        ]
      : newDocs;

    const profileSnapshot = {
      dob: body.dob,
      gender: body.gender,
      phone: body.phone,
      university: body.university,
      branch: body.branch,
      year: body.year,
      degree: body.degree,
      cgpa,
      income: body.income,
      extracurricular,
      extraField: body.extraField,
      extraDesc: body.extraDesc,
      state: body.state,
      category,
      hasEducationGap,
    };

    // Keep the User's own profile in sync too (used by the profile edit form)
    user.profile = { ...user.profile, ...profileSnapshot };
    await user.save();

    const historyEntry = { status: 'submitted', at: new Date(), by: email, remarks: existing ? 'Resubmitted' : 'Initial submission' };

    let application;
    if (existing) {
      existing.profileSnapshot = profileSnapshot;
      existing.documents = documents;
      existing.status = 'submitted';
      existing.documentReview = undefined;
      existing.decision = undefined;
      existing.submittedAt = new Date();
      existing.history.push(historyEntry);
      application = await existing.save();
    } else {
      application = await Application.create({
        student: user._id,
        studentEmail: user.email,
        studentName: user.name,
        profileSnapshot,
        documents,
        status: 'submitted',
        submittedAt: new Date(),
        history: [historyEntry],
      });
    }

    await mailer.sendApplicationSubmittedEmail(user);
    const admin = await User.findOne({ isAdmin: true });
    if (admin) await mailer.sendAdminNewApplicationEmail(admin.email, user);

    res.json({ success: true, message: 'Application submitted successfully', applicationId: application._id });
  })
);

function deleteApplicationFiles(application) {
  const folder = getStudentFolder(application.studentEmail);
  (application.documents || []).forEach((doc) => {
    const filePath = path.join(folder, doc.storedName);
    fs.unlink(filePath, () => {}); // best-effort, ignore errors
  });
}

// ---------- Student: get my application status ----------
app.get(
  '/api/application/me',
  asyncRoute(async (req, res) => {
    const email = String(req.query.email || '').toLowerCase().trim();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const application = await Application.findOne({ student: user._id });
    if (!application) return res.json({ application: null });

    // Live eligibility preview — lets the student see roughly where they
    // stand before the admin has made a final decision. Best-effort: if the
    // profile snapshot is incomplete/invalid, just omit the preview rather
    // than fail the whole request.
    let preview = null;
    if (application.status !== 'approved') {
      try {
        const p = application.profileSnapshot || {};
        preview = calculateScholarship(p.cgpa, p.extracurricular, p.category, p.income);
      } catch (e) {
        preview = null;
      }
    }

    res.json({ application, shortId: getShortId(application), preview, docLabels: docLabelMap() });
  })
);

// ---------- Student: post a remark to the admin ----------
app.post(
  '/api/application/me/remarks',
  asyncRoute(async (req, res) => {
    const email = String((req.body && req.body.email) || '').toLowerCase().trim();
    const text = String((req.body && req.body.text) || '').trim();
    if (!email || !text) return res.status(400).json({ error: 'Email and message text are required' });
    if (text.length > 1000) return res.status(400).json({ error: 'Message is too long (max 1000 characters)' });

    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ error: 'User not found' });
    const application = await Application.findOne({ student: user._id });
    if (!application) return res.status(404).json({ error: 'No application found' });

    application.remarks.push({ from: 'student', text, at: new Date() });
    await application.save();

    const admin = await User.findOne({ isAdmin: true });
    if (admin) await mailer.sendRemarkNotificationEmail(admin.email, `${user.name} (${user.email})`, text);

    res.json({ success: true, remarks: application.remarks });
  })
);

// ---------- Student: download/view one of their own uploaded documents ----------
app.get(
  '/api/application/me/documents/:docType',
  asyncRoute(async (req, res) => {
    const email = String(req.query.email || '').toLowerCase().trim();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const application = await Application.findOne({ student: user._id });
    if (!application) return res.status(404).json({ error: 'No application found' });

    const doc = application.documents.find((d) => d.docType === req.params.docType);
    if (!doc) return res.status(404).json({ error: 'Document not found' });

    const filePath = path.join(getStudentFolder(email), doc.storedName);
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File missing on server' });
    res.sendFile(filePath);
  })
);

// ---------- Student: download a full application summary PDF (any stage) ----------
app.get(
  '/api/application/me/summary-pdf',
  asyncRoute(async (req, res) => {
    const email = String(req.query.email || '').toLowerCase().trim();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const application = await Application.findOne({ student: user._id });
    if (!application) return res.status(404).json({ error: 'No application found' });

    streamSummaryPDF(res, application);
  })
);

// ================= Award letter / receipt (student side) =================

// ---------- Student: request the receipt for an approved application ----------
app.post(
  '/api/application/me/request-receipt',
  asyncRoute(async (req, res) => {
    const email = String((req.body && req.body.email) || '').toLowerCase().trim();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const application = await Application.findOne({ student: user._id });
    if (!application) return res.status(404).json({ error: 'No application found' });
    if (application.status !== 'approved') {
      return res.status(409).json({ error: 'A receipt can only be requested once your application is approved.' });
    }
    if (application.receipt && application.receipt.issued) {
      return res.json({ success: true, message: 'Your receipt was already issued — you can download it below.', alreadyIssued: true });
    }

    application.receipt = application.receipt || {};
    application.receipt.requested = true;
    application.receipt.requestedAt = new Date();
    application.history.push({ status: 'receipt_requested', at: new Date(), by: email, remarks: '' });
    await application.save();

    const shortId = getShortId(application);
    const admin = await User.findOne({ isAdmin: true });
    if (admin) await mailer.sendReceiptRequestedEmail(admin.email, user, shortId);

    res.json({ success: true, message: 'Receipt requested. An admin will verify and issue it shortly.' });
  })
);

// ---------- Student: download the issued receipt PDF ----------
app.get(
  '/api/application/me/receipt',
  asyncRoute(async (req, res) => {
    const email = String(req.query.email || '').toLowerCase().trim();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const application = await Application.findOne({ student: user._id });
    if (!application) return res.status(404).json({ error: 'No application found' });
    if (!application.receipt || !application.receipt.issued) {
      return res.status(409).json({ error: 'Your receipt has not been issued yet.' });
    }

    streamReceiptPDF(res, application);
  })
);

// ================= Site Settings (Application Deadline) =================

app.get(
  '/api/settings',
  asyncRoute(async (req, res) => {
    const settings = await Settings.getSingleton();
    res.json({ applicationDeadline: settings.applicationDeadline });
  })
);

app.post(
  '/api/admin/settings',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const { applicationDeadline } = req.body || {};
    const settings = await Settings.getSingleton();
    if (applicationDeadline === null || applicationDeadline === '') {
      settings.applicationDeadline = null;
    } else {
      const d = new Date(applicationDeadline);
      if (isNaN(d.getTime())) return res.status(400).json({ error: 'Invalid date' });
      settings.applicationDeadline = d;
    }
    await settings.save();
    res.json({ success: true, applicationDeadline: settings.applicationDeadline });
  })
);

// ================= Notification Center =================

app.get(
  '/api/notifications',
  asyncRoute(async (req, res) => {
    const email = String(req.query.email || '').toLowerCase().trim();
    if (!email) return res.status(400).json({ error: 'Email is required' });
    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const notifications = await Notification.find({ user: user._id }).sort({ createdAt: -1 }).limit(30);
    const unreadCount = await Notification.countDocuments({ user: user._id, read: false });
    res.json({ notifications, unreadCount });
  })
);

app.post(
  '/api/notifications/:id/read',
  asyncRoute(async (req, res) => {
    const email = String((req.body && req.body.email) || '').toLowerCase().trim();
    if (!email) return res.status(400).json({ error: 'Email is required' });
    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ error: 'User not found' });

    // Scope the update to this user's own notification — a student must
    // never be able to mark (or probe for) another student's notification.
    await Notification.updateOne({ _id: req.params.id, user: user._id }, { $set: { read: true } });
    res.json({ success: true });
  })
);

app.post(
  '/api/notifications/mark-all-read',
  asyncRoute(async (req, res) => {
    const email = String((req.body && req.body.email) || '').toLowerCase().trim();
    if (!email) return res.status(400).json({ error: 'Email is required' });
    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ error: 'User not found' });

    await Notification.updateMany({ user: user._id, read: false }, { $set: { read: true } });
    res.json({ success: true });
  })
);

// ================= Admin: applications =================

app.get(
  '/api/admin/applications',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const { status } = req.query;
    const query = status && status !== 'all' ? { status } : {};
    const applications = await Application.find(query).sort({ submittedAt: -1 });

    const rows = applications.map((a) => ({
      id: a._id,
      shortId: getShortId(a),
      studentName: a.studentName,
      studentEmail: a.studentEmail,
      status: a.status,
      category: a.profileSnapshot ? a.profileSnapshot.category : null,
      cgpa: a.profileSnapshot ? a.profileSnapshot.cgpa : null,
      university: a.profileSnapshot ? a.profileSnapshot.university : null,
      submittedAt: a.submittedAt,
      scholarship: a.decision ? a.decision.scholarship : null,
      receipt: a.receipt || null,
    }));

    res.json({ applications: rows });
  })
);

// NOTE: must be registered before '/api/admin/applications/:id' below, or
// Express would match "export.csv" as the :id param instead.
app.get(
  '/api/admin/applications/export.csv',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const { status, tier } = req.query;
    const query = {};
    if (status && status !== 'all') query.status = status;
    if (tier && tier !== 'all') query['decision.scholarship.tier'] = tier;

    const applications = await Application.find(query).sort({ submittedAt: -1 });

    const headers = [
      'Application ID', 'Student Name', 'Email', 'University', 'Branch', 'Category', 'CGPA',
      'Status', 'Scholarship Tier', 'Scholarship %', 'Annual Amount (INR)',
      'Submitted At', 'Decided At', 'Receipt Requested', 'Receipt Issued', 'Receipt Number',
    ];

    const csvEscape = (val) => {
      const s = val === undefined || val === null ? '' : String(val);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };

    const lines = [headers.map(csvEscape).join(',')];
    applications.forEach((a) => {
      const p = a.profileSnapshot || {};
      const s = (a.decision && a.decision.scholarship) || {};
      const r = a.receipt || {};
      lines.push(
        [
          getShortId(a),
          a.studentName,
          a.studentEmail,
          p.university,
          p.branch,
          p.category,
          p.cgpa,
          a.status,
          s.tier || '',
          s.percent != null ? s.percent : '',
          s.annualAmount != null ? s.annualAmount : '',
          a.submittedAt ? new Date(a.submittedAt).toISOString() : '',
          a.decision && a.decision.decidedAt ? new Date(a.decision.decidedAt).toISOString() : '',
          r.requested ? 'Yes' : 'No',
          r.issued ? 'Yes' : 'No',
          r.receiptNumber || '',
        ]
          .map(csvEscape)
          .join(',')
      );
    });

    const csv = lines.join('\r\n');
    const filename = `meritpath-applications-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  })
);

app.get(
  '/api/admin/applications/:id',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const application = await Application.findById(req.params.id);
    if (!application) return res.status(404).json({ error: 'Application not found' });

    const ctx = {
      category: application.profileSnapshot.category,
      hasEducationGap: application.profileSnapshot.hasEducationGap,
      extracurricular: application.profileSnapshot.extracurricular,
    };
    const docList = getDocumentList(ctx).map((d) => {
      const uploaded = application.documents.find((doc) => doc.docType === d.key);
      return { ...d, uploaded: !!uploaded, originalName: uploaded ? uploaded.originalName : null };
    });

    res.json({ application, documentChecklist: docList, shortId: getShortId(application) });
  })
);

app.get(
  '/api/admin/applications/:id/documents/:docType',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const application = await Application.findById(req.params.id);
    if (!application) return res.status(404).json({ error: 'Application not found' });

    const doc = application.documents.find((d) => d.docType === req.params.docType);
    if (!doc) return res.status(404).json({ error: 'Document not found' });

    const filePath = path.join(getStudentFolder(application.studentEmail), doc.storedName);
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File missing on server' });
    res.sendFile(filePath);
  })
);

// ---------- Admin: download a document from a previous (pre-resubmission) version ----------
app.get(
  '/api/admin/applications/:id/document-versions/:versionIndex/:docType',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const application = await Application.findById(req.params.id);
    if (!application) return res.status(404).json({ error: 'Application not found' });

    const version = (application.documentVersions || [])[Number(req.params.versionIndex)];
    if (!version) return res.status(404).json({ error: 'Version not found' });
    const doc = version.documents.find((d) => d.docType === req.params.docType);
    if (!doc) return res.status(404).json({ error: 'Document not found in that version' });

    const filePath = path.join(getStudentFolder(application.studentEmail), doc.storedName);
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File missing on server' });
    res.sendFile(filePath);
  })
);

// ---------- Admin: post a remark to the student ----------
app.post(
  '/api/admin/applications/:id/remarks',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const text = String((req.body && req.body.text) || '').trim();
    if (!text) return res.status(400).json({ error: 'Message text is required' });
    if (text.length > 1000) return res.status(400).json({ error: 'Message is too long (max 1000 characters)' });

    const application = await Application.findById(req.params.id);
    if (!application) return res.status(404).json({ error: 'Application not found' });

    application.remarks.push({ from: 'admin', text, at: new Date() });
    await application.save();

    const user = await User.findById(application.student);
    if (user) {
      await notify(user._id, { title: 'New message from admin', message: text, type: 'remark', link: 'dashboard.html' });
      await mailer.sendRemarkNotificationEmail(user.email, 'MeritPath Admin', text);
    }

    res.json({ success: true, application });
  })
);

// ---------- Step 1: verify (or reject) documents ----------
app.post(
  '/api/admin/applications/:id/verify-documents',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const { result, remarks } = req.body || {};
    if (!['verified', 'rejected'].includes(result)) {
      return res.status(400).json({ error: "result must be 'verified' or 'rejected'" });
    }

    const application = await Application.findById(req.params.id);
    if (!application) return res.status(404).json({ error: 'Application not found' });
    if (application.status !== 'submitted') {
      return res.status(409).json({ error: `Cannot review documents — application status is "${application.status}"` });
    }

    // Per-document flags: only documents this application really has can be flagged.
    const uploadedTypes = (application.documents || []).map((d) => d.docType);
    const flaggedDocs = result === 'rejected' && Array.isArray(req.body.flaggedDocs)
      ? [...new Set(req.body.flaggedDocs.filter((k) => uploadedTypes.includes(k)))]
      : [];

    application.documentReview = {
      reviewedBy: req.session.adminEmail,
      reviewedAt: new Date(),
      remarks: remarks || '',
      result,
      flaggedDocs,
    };
    application.status = result === 'verified' ? 'documents_verified' : 'rejected';
    application.history.push({ status: application.status, at: new Date(), by: req.session.adminEmail, remarks });
    await application.save();

    const user = await User.findById(application.student);
    if (user) {
      if (result === 'verified') {
        await mailer.sendDocumentsVerifiedEmail(user, remarks);
        await notify(user._id, { title: 'Documents verified', message: 'Your documents have been verified. Your application now awaits final review.', type: 'status', link: 'dashboard.html' });
      } else {
        const flaggedLabels = flaggedDocs.map(docLabel);
        await mailer.sendDocumentsRejectedEmail(user, remarks, flaggedLabels);
        const baseMsg = remarks || 'Some documents need correction — please review and resubmit.';
        await notify(user._id, {
          title: 'Documents need attention',
          message: flaggedLabels.length ? `${baseMsg} Re-upload: ${flaggedLabels.join(', ')}. Your other documents are kept.` : baseMsg,
          type: 'document', link: 'dashboard.html',
        });
      }
    }

    res.json({ success: true, application });
  })
);

// ---------- Step 2: final decision ----------
app.post(
  '/api/admin/applications/:id/decision',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const { result, remarks } = req.body || {};
    if (!['approved', 'rejected'].includes(result)) {
      return res.status(400).json({ error: "result must be 'approved' or 'rejected'" });
    }

    const application = await Application.findById(req.params.id);
    if (!application) return res.status(404).json({ error: 'Application not found' });
    if (application.status !== 'documents_verified') {
      return res.status(409).json({ error: `Cannot decide — documents must be verified first (current status: "${application.status}")` });
    }

    let scholarship = null;
    if (result === 'approved') {
      try {
        const calc = calculateScholarship(
          application.profileSnapshot.cgpa,
          application.profileSnapshot.extracurricular,
          application.profileSnapshot.category,
          application.profileSnapshot.income
        );
        scholarship = { tier: calc.tier, percent: calc.percent, bonus: calc.bonus, annualAmount: calc.annualAmount, breakdown: calc.breakdown };
      } catch (err) {
        return res.status(422).json({ error: err.message });
      }
    }

    application.decision = {
      decidedBy: req.session.adminEmail,
      decidedAt: new Date(),
      remarks: remarks || '',
      result,
      scholarship,
    };
    application.status = result;
    application.history.push({ status: result, at: new Date(), by: req.session.adminEmail, remarks });
    await application.save();

    const user = await User.findById(application.student);
    if (user) {
      await mailer.sendDecisionEmail(user, result, remarks, scholarship);
      if (result === 'approved') {
        await notify(user._id, {
          title: 'Scholarship approved! \ud83c\udf89',
          message: scholarship ? `You've been awarded ${scholarship.tier} (${scholarship.percent}%).` : 'Your scholarship has been approved.',
          type: 'status', link: 'dashboard.html',
        });
      } else {
        await notify(user._id, { title: 'Application not approved', message: remarks || 'Your application was not approved at final review.', type: 'status', link: 'dashboard.html' });
      }
    }

    res.json({ success: true, application });
  })
);

// ---------- Admin: issue the receipt, after confirming the application's short ID ----------
app.post(
  '/api/admin/applications/:id/issue-receipt',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const { confirmId } = req.body || {};
    const application = await Application.findById(req.params.id);
    if (!application) return res.status(404).json({ error: 'Application not found' });
    if (application.status !== 'approved') {
      return res.status(409).json({ error: 'Only approved applications can have a receipt issued.' });
    }
    if (application.receipt && application.receipt.issued) {
      return res.status(409).json({ error: 'A receipt has already been issued for this application.' });
    }

    const shortId = getShortId(application);
    if (!confirmId || String(confirmId).trim().toUpperCase() !== shortId) {
      return res.status(400).json({ error: `ID does not match. Confirm the application ID (${shortId}) with the student before issuing.` });
    }

    const receiptNumber = getReceiptNumber(application);
    application.receipt = {
      requested: true,
      requestedAt: (application.receipt && application.receipt.requestedAt) || new Date(),
      issued: true,
      issuedAt: new Date(),
      issuedBy: req.session.adminEmail,
      receiptNumber,
    };
    application.history.push({ status: 'receipt_issued', at: new Date(), by: req.session.adminEmail, remarks: receiptNumber });
    await application.save();

    const user = await User.findById(application.student);
    if (user) {
      await mailer.sendReceiptIssuedEmail(user, receiptNumber);
      await notify(user._id, { title: 'Receipt ready', message: `Receipt ${receiptNumber} has been issued. You can download it now.`, type: 'receipt', link: 'dashboard.html' });
    }

    res.json({ success: true, application });
  })
);

// ---------- Admin: download/preview the issued receipt PDF ----------
app.get(
  '/api/admin/applications/:id/receipt',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const application = await Application.findById(req.params.id);
    if (!application) return res.status(404).json({ error: 'Application not found' });
    if (!application.receipt || !application.receipt.issued) {
      return res.status(409).json({ error: 'Receipt has not been issued yet.' });
    }
    streamReceiptPDF(res, application);
  })
);

// ---------- Aggregate statistics (application-based) ----------
app.get(
  '/api/admin/stats',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const applications = await Application.find({});
    const totalStudents = await User.countDocuments({ isAdmin: { $ne: true } });

    const byStatus = { submitted: 0, documents_verified: 0, approved: 0, rejected: 0 };
    const tierCounts = {};
    const categoryCounts = {};
    const bonusTotals = { sports: 0, govt: 0 };
    let totalDisbursed = 0;
    let cgpaSum = 0;
    let cgpaCount = 0;
    let rejectedAtDocs = 0;
    let rejectedAtDecision = 0;

    applications.forEach((a) => {
      byStatus[a.status] = (byStatus[a.status] || 0) + 1;
      if (a.profileSnapshot && Number.isFinite(a.profileSnapshot.cgpa)) {
        cgpaSum += a.profileSnapshot.cgpa;
        cgpaCount++;
      }
      if (a.profileSnapshot && a.profileSnapshot.category) {
        const cat = a.profileSnapshot.category;
        categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
      }
      if (a.status === 'approved' && a.decision && a.decision.scholarship) {
        tierCounts[a.decision.scholarship.tier] = (tierCounts[a.decision.scholarship.tier] || 0) + 1;
        totalDisbursed += a.decision.scholarship.annualAmount;
        (a.decision.scholarship.breakdown || []).forEach((b) => {
          if (b.label.indexOf('Sports') === 0) bonusTotals.sports += 1;
          if (b.label.indexOf('Government') === 0) bonusTotals.govt += 1;
        });
      }
      if (a.status === 'rejected') {
        // Distinguish where in the pipeline the rejection happened: at
        // document review (never reached decidedAt) vs. at final decision.
        if (a.decision && a.decision.result === 'rejected') rejectedAtDecision += 1;
        else rejectedAtDocs += 1;
      }
    });

    const decidedCount = byStatus.approved + byStatus.rejected;
    const approvalRate = decidedCount ? +((byStatus.approved / decidedCount) * 100).toFixed(1) : null;

    // Applications submitted per month, for the last 6 months (oldest first)
    // so the admin dashboard can chart volume over time.
    const monthLabels = [];
    const monthCounts = {};
    const now = new Date();
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${d.getMonth()}`;
      monthLabels.push({ key, label: d.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }) });
      monthCounts[key] = 0;
    }
    applications.forEach((a) => {
      if (!a.submittedAt) return;
      const d = new Date(a.submittedAt);
      const key = `${d.getFullYear()}-${d.getMonth()}`;
      if (key in monthCounts) monthCounts[key] += 1;
    });
    const monthlyApplications = monthLabels.map((m) => ({ label: m.label, count: monthCounts[m.key] }));

    res.json({
      totalStudents,
      totalApplications: applications.length,
      byStatus,
      averageCgpa: cgpaCount ? +(cgpaSum / cgpaCount).toFixed(2) : 0,
      totalAnnualDisbursed: totalDisbursed,
      tierCounts,
      monthlyApplications,
      categoryCounts,
      bonusTotals,
      approvalRate,
      rejectedAtDocs,
      rejectedAtDecision,
    });
  })
);

// ---------- Admin login / logout / me ----------
app.post(
  '/api/admin/login',
  asyncRoute(async (req, res) => {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const admin = await User.findOne({ email: String(email).toLowerCase().trim(), isAdmin: true });
    if (!admin) {
      return res.status(401).json({ error: 'Invalid admin credentials' });
    }
    const match = await admin.comparePassword(password);
    if (!match) {
      return res.status(401).json({ error: 'Invalid admin credentials' });
    }
    if (!admin.emailVerified) {
      return res.status(403).json({ error: 'Please verify the admin email before signing in.', needsVerification: true });
    }

    req.session.isAdmin = true;
    req.session.adminEmail = admin.email;
    res.json({ success: true, name: admin.name, email: admin.email });
  })
);

app.post('/api/admin/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    res.json({ success: true });
  });
});

app.get('/api/admin/me', (req, res) => {
  if (req.session && req.session.isAdmin) {
    return res.json({ isAdmin: true, email: req.session.adminEmail });
  }
  res.status(401).json({ isAdmin: false });
});

// ---------- Delete a student record entirely (account + application + files) ----------
app.delete(
  '/api/admin/students/:id',
  requireAdmin,
  asyncRoute(async (req, res) => {
    const target = await User.findById(req.params.id);
    if (!target) return res.status(404).json({ error: 'Student not found' });
    if (target.isAdmin) return res.status(403).json({ error: 'Cannot delete an admin account' });

    const application = await Application.findOne({ student: target._id });
    if (application) {
      deleteApplicationFiles(application);
      await Application.deleteOne({ _id: application._id });
    }
    await User.deleteOne({ _id: req.params.id });
    res.json({ success: true, message: 'Student record deleted' });
  })
);

// ---------- Page routes (so refresh/direct-links never 404) ----------
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
['auth', 'profile', 'dashboard', 'admin-login', 'admin-dashboard', 'admin-review', 'govt-schemes', 'reset-password'].forEach((page) => {
  app.get(`/${page}`, (req, res) => res.sendFile(path.join(__dirname, 'public', `${page}.html`)));
});

// ---------- 404 handler ----------
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'API route not found' });
  }
  res.status(404).sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ---------- Central error handler ----------
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: `Upload error: ${err.message}` });
  }
  if (err.message && err.message.includes('Only PDF, JPG')) {
    return res.status(400).json({ error: err.message });
  }
  if (err.name === 'ValidationError') {
    return res.status(400).json({ error: err.message });
  }
  if (err.code === 11000) {
    return res.status(409).json({ error: 'An account with this email already exists' });
  }
  res.status(500).json({ error: 'Something went wrong on the server. Please try again.' });
});

app.listen(PORT, () => {
  console.log(`\n🎓 MeritPath running at http://localhost:${PORT}\n`);
  mailer.verifyMailer(); // prints ✅ or a clear fix-it message about the Gmail setup
});
