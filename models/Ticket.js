const mongoose = require('mongoose');
const { STATUSES, PRIORITIES } = require('../lib/constants');

const commentSchema = new mongoose.Schema(
  {
    authorEmail: { type: String, required: true },
    authorName: { type: String, required: true },
    authorRole: { type: String },
    body: { type: String, required: true },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const statusHistorySchema = new mongoose.Schema(
  {
    status: { type: String, enum: STATUSES, required: true },
    at: { type: Date, default: Date.now },
    byEmail: { type: String },
  },
  { _id: false }
);

const attachmentSchema = new mongoose.Schema(
  {
    id: { type: String, required: true }, // random, used in the download URL
    name: { type: String, required: true }, // original name, sanitised
    mime: { type: String, required: true }, // sniffed from the file, not trusted from the browser
    size: { type: Number, required: true },
    uploadedByEmail: { type: String },
    uploadedByName: { type: String },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const ticketSchema = new mongoose.Schema({
  ticketId: { type: String, required: true, unique: true },
  title: { type: String, required: true },
  description: { type: String, required: true },
  category: { type: String, default: 'General' },
  priority: { type: String, enum: PRIORITIES, default: 'Medium' },
  status: { type: String, enum: STATUSES, default: 'Open' },
  requesterEmail: { type: String, required: true },
  requesterName: { type: String, required: true },
  assigneeEmail: { type: String, default: null },
  assigneeName: { type: String, default: null },
  comments: { type: [commentSchema], default: [] },
  attachments: { type: [attachmentSchema], default: [] },
  // Automation: set when the rule engine assigned or escalated the ticket.
  autoAssigned: { type: Boolean, default: false },
  escalatedAt: { type: Date, default: null },
  // Every status change with its timestamp - drives time-in-status and SLA.
  statusHistory: { type: [statusHistorySchema], default: [] },
  firstResponseAt: { type: Date, default: null }, // first claim/comment/status change by staff
  resolvedAt: { type: Date, default: null },
  // AI duplicate detection: the ticket's own embedding (and which model
  // produced it, so vectors from different models are never compared)...
  embedding: { type: [Number], default: [] },
  embeddingModel: { type: String, default: null },
  // ...and the stored results of BOTH methods, kept side by side:
  // { ai: {...}, baseline: {...} } - see lib/duplicates.js for the shape.
  duplicates: { type: mongoose.Schema.Types.Mixed, default: null },
  // What auto-categorization suggested at creation, kept so the report can
  // measure how often users accepted it.
  categorySuggestion: { type: mongoose.Schema.Types.Mixed, default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

module.exports = mongoose.model('Ticket', ticketSchema);
