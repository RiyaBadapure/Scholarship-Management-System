// models/Application.js
const mongoose = require('mongoose');

const documentSchema = new mongoose.Schema(
  {
    docType: { type: String, required: true },
    originalName: String,
    storedName: String, // filename on disk, inside uploads/<studentId>/
    mimeType: String,
    size: Number,
    uploadedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const historyEntrySchema = new mongoose.Schema(
  {
    status: String,
    at: { type: Date, default: Date.now },
    by: String, // email of the actor (student or admin)
    remarks: String,
  },
  { _id: false }
);

const scholarshipBreakdownItemSchema = new mongoose.Schema(
  { label: String, detail: String, percent: Number },
  { _id: false }
);

const scholarshipResultSchema = new mongoose.Schema(
  {
    tier: String, percent: Number, bonus: Number, annualAmount: Number,
    // Named-program breakdown (Merit / Sports Excellence / Government Scheme)
    // so the award is explainable, not one opaque number.
    breakdown: { type: [scholarshipBreakdownItemSchema], default: [] },
  },
  { _id: false }
);

// Award-letter / receipt workflow: the student requests it once approved,
// an admin confirms the application's short ID before issuing it (a manual
// check against mix-ups), and only then can the PDF be downloaded.
const receiptSchema = new mongoose.Schema(
  {
    requested: { type: Boolean, default: false },
    requestedAt: { type: Date, default: null },
    issued: { type: Boolean, default: false },
    issuedAt: { type: Date, default: null },
    issuedBy: { type: String, default: null }, // admin email
    receiptNumber: { type: String, default: null },
  },
  { _id: false }
);

const applicationSchema = new mongoose.Schema(
  {
    student: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    studentEmail: { type: String, required: true },
    studentName: String,

    // Snapshot of profile fields at time of submission (kept separate from
    // the live User.profile so an application record stays a stable audit trail)
    profileSnapshot: { type: mongoose.Schema.Types.Mixed, required: true },

    documents: [documentSchema],

    // Document Version History: every time a student resubmits (after a
    // rejection), the previous document set is archived here rather than
    // deleted from disk, so an admin can still see what was uploaded before.
    documentVersions: {
      type: [{ submittedAt: Date, replacedAt: Date, documents: [documentSchema] }],
      default: [],
    },

    status: {
      type: String,
      enum: ['submitted', 'documents_verified', 'approved', 'rejected'],
      default: 'submitted',
    },

    documentReview: {
      reviewedBy: String,
      reviewedAt: Date,
      remarks: String,
      result: { type: String, enum: ['verified', 'rejected'] },
      // Document types the admin marked "needs re-upload". Everything else the
      // student uploaded stays on file when they resubmit.
      flaggedDocs: { type: [String], default: [] },
    },

    decision: {
      decidedBy: String,
      decidedAt: Date,
      remarks: String,
      result: { type: String, enum: ['approved', 'rejected'] },
      scholarship: scholarshipResultSchema,
    },

    history: [historyEntrySchema],

    receipt: { type: receiptSchema, default: () => ({}) },

    // Two-way thread for things that don't fit the formal decision/remarks
    // fields — e.g. an admin asking for a clearer scan, or a student asking
    // about a delay.
    remarks: {
      type: [{ from: { type: String, enum: ['admin', 'student'] }, text: String, at: { type: Date, default: Date.now } }],
      default: [],
    },

    submittedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Application', applicationSchema);
