// lib/notify.js
// Thin helper so routes don't repeat Notification.create(...) boilerplate.
// Deliberately best-effort: a notification failing to write should never
// break the request that triggered it (e.g. an admin approving an application).
const Notification = require('../models/Notification');

async function notify(userId, { title, message = '', type = 'system', link = null }) {
  try {
    await Notification.create({ user: userId, title, message, type, link });
  } catch (e) {
    console.error('Failed to create notification:', e.message);
  }
}

module.exports = { notify };
