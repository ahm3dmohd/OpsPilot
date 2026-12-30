const mongoose = require('mongoose');

// Saved reply text that agents can drop into a comment with one click.
const cannedReplySchema = new mongoose.Schema({
  replyId: { type: String, required: true, unique: true },
  title: { type: String, required: true },
  body: { type: String, required: true },
  createdByEmail: { type: String },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

module.exports = mongoose.model('CannedReply', cannedReplySchema);
