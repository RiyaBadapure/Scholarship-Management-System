// models/Settings.js
// A single-document settings store (no auth config here, just site-wide
// knobs an admin can change without touching .env or redeploying).
const mongoose = require('mongoose');

const settingsSchema = new mongoose.Schema(
  {
    singleton: { type: String, default: 'main', unique: true },
    applicationDeadline: { type: Date, default: null }, // null = no deadline (always open)
  },
  { timestamps: true }
);

settingsSchema.statics.getSingleton = async function () {
  let doc = await this.findOne({ singleton: 'main' });
  if (!doc) doc = await this.create({ singleton: 'main' });
  return doc;
};

module.exports = mongoose.model('Settings', settingsSchema);
