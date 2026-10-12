// models/User.js
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const profileSchema = new mongoose.Schema(
  {
    dob: String,
    gender: String,
    phone: String,
    university: String,
    branch: String,
    year: String,
    degree: String,
    cgpa: { type: Number, min: 0, max: 10, required: true },
    income: String,
    extracurricular: { type: String, enum: ['none', 'district', 'state', 'national'], default: 'none' },
    extraField: String,
    extraDesc: String,
    state: String,
    prev: String,
    category: { type: String, enum: ['General', 'SC', 'ST', 'OBC'], default: 'General' },
    hasEducationGap: { type: Boolean, default: false },
  },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Invalid email address'],
    },
    password: { type: String, required: true, minlength: 6 },
    isAdmin: { type: Boolean, default: false },
    emailVerified: { type: Boolean, default: false },
    // Email OTP verification: we email a 6-digit code and store only its
    // HMAC hash (see lib/otp.js), plus expiry / attempt / resend bookkeeping.
    emailOtpHash: { type: String, default: null },
    emailOtpExpires: { type: Date, default: null },
    emailOtpAttempts: { type: Number, default: 0 },
    emailOtpSentAt: { type: Date, default: null },

    passwordResetToken: { type: String, default: null },
    passwordResetExpires: { type: Date, default: null },
    profile: { type: profileSchema, default: null },
  },
  { timestamps: true }
);

// Hash password before saving, but only if it changed
userSchema.pre('save', async function hashPassword(next) {
  if (!this.isModified('password')) return next();
  try {
    const salt = await bcrypt.genSalt(10);
    this.password = await bcrypt.hash(this.password, salt);
    next();
  } catch (err) {
    next(err);
  }
});

userSchema.methods.comparePassword = function comparePassword(candidate) {
  return bcrypt.compare(candidate, this.password);
};

// Never leak password hashes in JSON responses
userSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.password;
    delete ret.emailOtpHash;
    delete ret.emailOtpExpires;
    delete ret.emailOtpAttempts;
    delete ret.emailOtpSentAt;
    delete ret.passwordResetToken;
    delete ret.passwordResetExpires;
    return ret;
  },
});

module.exports = mongoose.model('User', userSchema);
