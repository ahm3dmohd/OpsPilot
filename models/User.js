const mongoose = require('mongoose');
const { ROLES } = require('../lib/constants');

const userSchema = new mongoose.Schema({
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ROLES, required: true, default: 'end_user' },
  active: { type: Boolean, default: true },
  emailNotifications: { type: Boolean, default: true },
  resetTokenHash: { type: String, default: null },
  resetExpires: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
});

module.exports = mongoose.model('User', userSchema);
