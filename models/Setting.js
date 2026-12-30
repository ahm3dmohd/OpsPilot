const mongoose = require('mongoose');

// Small key/value store for app settings (e.g. the automation rules).
const settingSchema = new mongoose.Schema({
  _id: { type: String },
  value: { type: mongoose.Schema.Types.Mixed, default: {} },
});

module.exports = mongoose.model('Setting', settingSchema);
