# MeritPath — Merit-Based Scholarship System

A Node.js + Express + MongoDB scholarship portal: students register, verify
their email, submit an application with the right documents for their
category, and track it through a two-step admin review (document
verification, then a final approval/rejection) — with an email at every
stage and a printable award-letter/receipt once approved.

**Live demo:** https://scholarship-management-system-rm3k.onrender.com
*(hosted on Render's free tier + a MongoDB Atlas free cluster — see
[Deployment](#9-deployment) for the one thing to know about that.)*

## 1. Prerequisites

- **Node.js** v18+ (`node -v`)
- **MongoDB** — local `mongod`, or a free MongoDB Atlas cluster
- **MongoDB Compass** (optional, to inspect stored records)
- An email sender — Brevo's free tier is what this project actually uses
  (see [Email setup](#email-setup) below)

## 2. Setup

```bash
npm install
cp .env.example .env
```

Open `.env` and fill in:

- `MONGO_URI` — local default works if MongoDB is running on `27017`, or
  paste in your Atlas connection string (add `/meritpath` as the database
  name before the `?`)
- `SESSION_SECRET` — any random string (signs session cookies, also used to
  hash OTP codes before they're stored)
- `ADMIN_NAME` / `ADMIN_EMAIL` / `ADMIN_PASSWORD` — the first admin account,
  auto-created the first time the server connects to an empty database
- Email settings — see below
- `APP_BASE_URL` — leave as `http://localhost:3000` for local use; set this
  to your deployed URL in production so links inside emails point to the
  right place

### Email setup

The app sends real email via **Brevo**, over its HTTPS API (not raw SMTP) —
this matters because many free hosts (Render included) block outbound SMTP
ports, so the SMTP route works locally but times out once deployed. Using
Brevo's API avoids that entirely.

1. Create a free account at https://www.brevo.com
2. Top-right menu → **SMTP & API** → **API Keys** tab (not the SMTP tab —
   that's a different key and won't work here) → **Generate a new API key**
3. Verify a sender address: **Senders & IP → Senders** → add your email and
   click the confirmation link Brevo sends you
4. If your account has it on, turn off IP restriction at
   https://app.brevo.com/security/authorised_ips (or add your server's IP)
   — otherwise Brevo will reject sends from an unrecognized IP
5. In `.env`, set:
   ```
   BREVO_API_KEY=your-api-key-here
   EMAIL_FROM=your-verified-sender@example.com
   ```

Check it with `npm run test:email`.

**If you skip this step**, the app still works — it just can't send real
emails. The verification code is then returned straight to the sign-up page
instead (a purple "demo mode" box shows the number on screen), so you can
still register and test without any email provider configured.

> `lib/mailer.js` also supports plain SMTP (any provider, or Gmail with an
> App Password) as a fallback — see the comments in `.env.example` — but use
> that only for local development; it tends to fail once deployed.

## 3. Run

```bash
npm start
```

Expected output:
```
✅ Email ready — messages will be sent from you@example.com via Brevo API
✅ MongoDB connected: mongodb://127.0.0.1:27017/meritpath
✅ Admin account created: admin@meritpath.local (unverified — sign in at /admin-login to receive an email OTP)
🎓 MeritPath running at http://localhost:3000
```

**The admin account also needs email verification** before it can log in —
the first sign-in at `/admin-login` emails a 6-digit code; enter it on the
same page to finish.

Open **http://localhost:3000**.

## 4. Email OTP verification

- A 6-digit code is generated with `crypto.randomInt`, emailed to the user,
  and stored **only as an HMAC hash** (never in plain text).
- Valid for **10 minutes**, **single use**, max **5 wrong attempts** per
  code, **30 second** cooldown between resends.
- Endpoints: `POST /api/register`, `POST /api/verify-otp` `{email, otp}`,
  `POST /api/resend-otp` `{email}`. Logging in with an unverified account
  automatically sends a fresh code. Admin accounts use the same endpoints.
- Logic lives in `lib/otp.js` (tested by `tests/otp.test.js`).
- Optional: **Sign in with Google** (`lib/googleAuth.js`) skips the OTP step
  entirely for students, since Google has already verified the email —
  enable it by setting `GOOGLE_CLIENT_ID` in `.env`.

## 5. Run the tests

```bash
npm test
```
Runs `tests/scholarship.test.js` (16 checks: all 8 CGPA tiers, all 4 bonus
levels, boundary cases) and `tests/otp.test.js` (8 checks on OTP generation,
hashing, and the resend cooldown).

## 6. How the workflow works

### Student side
1. **Register** (email/password or "Sign in with Google") → verify via OTP
   if applicable → account active.
2. **Log in** → fills out the **Scholarship Application** (academic
   details, category, education-gap toggle).
3. The **document checklist updates live** based on category/gap — e.g.
   selecting "OBC" adds the Caste Certificate and Non-Creamy Layer
   Certificate; toggling "had a gap" adds the Gap Certificate.
4. Uploads each required document (PDF/JPG/PNG, max 5MB each) and submits.
5. **Dashboard** shows a status timeline (Submitted → Documents Verified →
   Approved, or a rejection with the admin's reason and an Edit & Resubmit
   button) plus an **eligibility/scholarship breakdown chart** showing how
   CGPA and bonuses add up to the final percentage.
6. Gets an email at each stage, an in-app **notification**, and — once
   approved — can request and download a **PDF award letter/receipt** with
   the institute's letterhead.
7. Can also browse **government scholarship schemes** (`/govt-schemes`) as
   a reference page alongside the institute's own scheme.

### Admin side
1. Sign in at `/admin-login` (with OTP, same as students).
2. Dashboard shows stats (totals per stage, total amount disbursed) and a
   filterable, searchable application table with a tier-distribution chart.
3. **Review** an application (`/admin-review.html`):
   - See the full academic profile and **view/download every uploaded
     document** individually.
   - **Step 1 — Verify Documents**: mark Verified (moves to "awaiting
     decision") or Rejected with a required remark (emails the student).
   - **Step 2 — Final Decision** (only after documents are verified):
     Approve (computes tier/%/amount, emails the student) or Reject (with a
     remark).
   - Full **history log** of every status change, who made it, and when.
   - Issue the **receipt/award letter** once approved, and respond to
     students' remarks/messages.
   - Delete a student's account/application/documents entirely, if needed.

## 7. Required documents (checklist logic)

Always required: Aadhaar Card, Marksheet/Passing Certificate, Enrollment
Proof, Income Certificate/Form 16, Bank Passbook/Statement.

Conditionally required:
- **Caste Certificate** — if category is SC, ST, or OBC
- **Non-Creamy Layer Certificate** — if category is OBC
- **Gap Certificate** — if the student marked an education gap

Always optional: **Domicile/Residence Certificate**.

This logic lives in one place — `lib/documentTypes.js` — used identically by
the application form (to render the checklist) and the server (to validate
submissions), so they can never disagree.

## 8. Project structure

```
meritpath/
├── server.js                 # Express app + all routes
├── models/
│   ├── User.js                # Auth, email OTP fields, admin flag
│   ├── Application.js         # Scholarship application + workflow state
│   ├── Notification.js        # In-app notifications
│   └── Settings.js            # App-wide settings
├── lib/
│   ├── scholarship.js         # CGPA tier / bonus calculation (single source of truth)
│   ├── documentTypes.js        # Which documents are required, conditionally
│   ├── mailer.js               # All outgoing email templates + sending (Brevo API, SMTP, or Gmail)
│   ├── otp.js                   # OTP generation/hashing/verification
│   ├── googleAuth.js            # "Sign in with Google" token verification
│   ├── receipt.js               # PDF award-letter / receipt generation
│   ├── notify.js                # In-app notification helper
│   └── applicationSummary.js    # Shared view-model for an application
├── middleware/upload.js        # Multer config (per-student folder, type/size limits)
├── tests/
│   ├── scholarship.test.js
│   └── otp.test.js
├── scripts/test-email.js       # Standalone check that email sending works
├── public/
│   ├── index.html               # Landing page
│   ├── auth.html                 # Login / Register (+ email OTP screen)
│   ├── profile.html              # Scholarship application form + document upload
│   ├── dashboard.html            # Student status timeline, eligibility chart, receipt
│   ├── reset-password.html
│   ├── govt-schemes.html         # Reference list of government scholarship schemes
│   ├── admin-login.html
│   ├── admin-dashboard.html      # Stats + filterable application table
│   └── admin-review.html         # Document viewer + two-step approval actions
├── uploads/                      # Uploaded documents (gitignored, created at runtime)
├── .env.example
└── package.json
```

## 9. Deployment

This project is deployed on **Render** (free web service) with a
**MongoDB Atlas** free (M0) cluster, connected to the GitHub repo.

A few things specific to this setup that are worth knowing:

- **Root Directory**: the repo has everything nested under a `meritpath/`
  folder, so Render's "Root Directory" setting must point there (otherwise
  the build fails looking for `package.json` at the repo root).
- **Environment variables** are set directly on Render's *Environment* tab,
  completely separate from any local `.env` file (which is never pushed to
  GitHub). At minimum: `MONGO_URI`, `SESSION_SECRET`, `ADMIN_EMAIL`,
  `ADMIN_PASSWORD`, `ADMIN_NAME`, `BREVO_API_KEY`, `EMAIL_FROM`,
  `APP_BASE_URL` (set to the live Render URL).
- **MongoDB Atlas free clusters auto-pause** after a long stretch with no
  traffic. If the live site starts throwing a Mongo connection error after
  it's been idle a while, go to Atlas → Clusters → **Resume**, then
  redeploy on Render (or just wait for it to reconnect on its own).
- **Outbound SMTP is unreliable on Render's free tier** — this is exactly
  why email sending goes through Brevo's HTTPS API instead of raw SMTP (see
  [Email setup](#email-setup) above).

## 10. Notes on scope / security (for a mini-project, not production)

- Student "login" is identified by email in requests rather than a fully
  separate session scheme — fine for a demo; the admin side uses a signed
  session.
- Resubmission after rejection re-uploads **all** required documents (older
  files are deleted from disk automatically) rather than allowing partial
  updates — simpler to reason about and demo.
- One application per student is kept as the current record; every status
  change is still logged in that application's `history` array.
- Secrets (DB password, session secret, email API key) should be rotated if
  ever shared/pasted anywhere outside your own `.env`/Render dashboard.

## 11. Still open (optional, if time permits)

- SMS notifications alongside email
- Partial document resubmission instead of re-uploading everything
- Role-based access for more than one admin
