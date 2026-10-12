# MeritPath — Merit-Based Scholarship System

A Node.js + Express + MongoDB scholarship portal with a real application →
document upload → two-step admin review → approval workflow, plus email
verification for both students and the admin.

## 1. Prerequisites

- **Node.js** v18+ (`node -v`)
- **MongoDB** — local `mongod` or a MongoDB Atlas cluster
- **MongoDB Compass** (optional, to inspect stored records)
- An email sender: a free SMTP account such as Brevo, or a Gmail account with 2-Step Verification (used to send real emails)

## 2. Setup

```bash
npm install
cp .env.example .env
```

Open `.env` and fill in:

- `MONGO_URI` — local default works if MongoDB is running on `27017`
- `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME` — the first admin account,
  auto-created on first successful DB connection
- `EMAIL_USER` / `EMAIL_APP_PASSWORD` — see below
- `APP_BASE_URL` — leave as `http://localhost:3000` for local use

### Setting up email sending

Pick one option (details are in `.env.example`):

**Option A — Brevo SMTP (no 2-Step Verification needed, free tier):**
1. Create a free account at https://www.brevo.com
2. Menu → *SMTP & API* → *SMTP* → generate an SMTP key.
3. Verify your sender email in *Senders & IP → Senders*.
4. In `.env` set `SMTP_HOST=smtp-relay.brevo.com`, `SMTP_PORT=587`,
   `SMTP_USER` (the SMTP login shown by Brevo), `SMTP_PASS` (the SMTP key)
   and `EMAIL_FROM` (your verified sender). Any other SMTP provider works too.

**Option B — Gmail App Password (needs 2-Step Verification):**
1. Turn on 2-Step Verification: https://myaccount.google.com/security
2. Generate an App Password: https://myaccount.google.com/apppasswords
3. Put your Gmail address in `EMAIL_USER` and the 16-character password in
   `EMAIL_APP_PASSWORD`.

Check it with `npm run test:email`.

**If you skip this step**, the app still works — it just can't send real
emails. In that case the 6-digit verification code is printed to the server
console (`[dev fallback] Email OTP for ...`) so you can still test sign-up
during development.

## 3. Run

```bash
npm start
```

Expected output:
```
MongoDB connected: mongodb://127.0.0.1:27017/meritpath
Admin account created: admin@meritpath.local (unverified - sign in at /admin-login to receive an email OTP)
MeritPath running at http://localhost:3000
```

**The admin account also needs email verification** before it can log in —
the first time you sign in at `/admin-login`, a 6-digit code is emailed to the
admin address; enter it on the same page to finish signing in.

Open **http://localhost:3000**.

## 4. Email OTP verification

- A 6-digit code is generated with `crypto.randomInt`, emailed to the user and
  stored **only as an HMAC hash** (never in plain text).
- Valid for **10 minutes**, **single use**, max **5 wrong attempts** per code,
  and a **30 second** cooldown between resends.
- Endpoints: `POST /api/register`, `POST /api/verify-otp` `{email, otp}`,
  `POST /api/resend-otp` `{email}`. Logging in with an unverified account
  automatically sends a fresh code. Admin accounts use the same endpoints.
- Logic lives in `lib/otp.js` (tested by `tests/otp.test.js`).

## 4b. Run the scholarship logic tests

```bash
npm test
```
16 checks covering all 8 CGPA tiers, all 4 bonus levels, and boundary cases.

## 5. How the workflow works

### Student side
1. **Register** → receives a 6-digit OTP by email → enters it on the site → account active.
2. **Log in** → fills out the **Scholarship Application** (academic details +
   category + education-gap toggle).
3. The **document checklist updates live** based on category/gap — e.g.
   selecting "OBC" adds the Caste Certificate and Non-Creamy Layer
   Certificate as required; toggling "had a gap" adds the Gap Certificate.
4. Uploads each required document (PDF/JPG/PNG, max 5MB each) and clicks
   **Submit Application**.
5. **Dashboard** shows a status timeline: Submitted -> Documents Verified ->
   Approved, or a rejection with the admin's reason and a button to edit and
   resubmit.
6. Receives an email at each stage: submission confirmation, documents
   verified/rejected, and the final approved/rejected decision (with the
   scholarship tier/amount if approved).

### Admin side
1. Go to `/admin-login`, sign in.
2. Dashboard shows stats (total applications, how many are at each stage,
   total amount disbursed) and a filterable table.
3. Click **Review** on an application to open `/admin-review.html`:
   - See the full academic profile.
   - **View/download every uploaded document** individually.
   - **Step 1 — Verify Documents**: mark documents Verified (moves to
     "awaiting decision") or Rejected (with a required remark — sends the
     student an email explaining what's wrong).
   - **Step 2 — Final Decision** (only available after documents are
     verified): Approve (computes the scholarship tier/%/amount and emails
     the student) or Reject (with a remark).
   - Full **history log** of every status change, who made it, and when.
   - **Delete** the student's account/application/documents entirely, if needed.

## 6. Required documents (checklist logic)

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

## 7. Demo flow for your professor

1. Register a test student → show the OTP email arriving (or the
   console code) → enter the code → log in.
2. Fill the application, changing Category to "OBC" and toggling the gap
   switch live, to show the document list changing in real time.
3. Upload the required files and submit → show the confirmation email.
4. Log in as admin → show the new application in the "Submitted" tab and the
   stats updating.
5. Open **Review** → show each uploaded document opening in a new tab →
   click **Verify Documents** → show the "documents verified" email.
6. Refresh → the application is now in "Documents Verified" → click
   **Approve Scholarship** → show the approval email with tier/amount.
7. Go back to the student's dashboard → refresh → show the approved result
   with the timeline, tier, percentage, and annual amount.
8. To show the rejection path too: submit a second test application and
   reject it at either step with a remark → show the student's dashboard
   displaying the reason and an "Edit & Resubmit" button.
9. Show MongoDB Compass: `meritpath` database → `applications` collection —
   point out the `documents`, `history`, `documentReview`, and `decision`
   sub-objects as your live audit trail.

## 8. Project structure

```
meritpath/
├── server.js                # Express app + all routes
├── models/
│   ├── User.js               # Auth, email OTP fields, admin flag
│   └── Application.js        # Scholarship application + workflow state
├── lib/
│   ├── scholarship.js        # CGPA tier / bonus calculation (single source of truth)
│   ├── documentTypes.js      # Which documents are required, conditionally
│   └── mailer.js             # All outgoing email templates (Gmail via nodemailer)
├── middleware/upload.js       # Multer config (per-student folder, type/size limits)
├── tests/scholarship.test.js
├── public/
│   ├── index.html             # Landing page
│   ├── auth.html               # Login / Register (+ email OTP screen)
│   ├── profile.html            # Scholarship application form + document upload
│   ├── dashboard.html          # Student status timeline / result
│   ├── admin-login.html
│   ├── admin-dashboard.html    # Stats + filterable application table
│   └── admin-review.html       # Document viewer + two-step approval actions
├── uploads/                    # Uploaded documents (gitignored, created at runtime)
├── .env.example
└── package.json
```

## 9. Notes on scope / security (for a mini-project, not production)

- Student "login" is identified by email in requests, not a signed session —
  fine for a local demo, but a production version should add a JWT or
  session for students too (the admin side already uses one).
- Resubmission after rejection re-uploads **all** required documents (older
  files are deleted from disk automatically) rather than allowing partial
  updates — simpler to reason about and demo.
- One application per student is kept as the current record; every status
  change is still logged in that application's `history` array.

## 10. Still open (optional, if time permits)

- PDF/report generation of an approved award letter
- SMS notifications alongside email
- Deployment
