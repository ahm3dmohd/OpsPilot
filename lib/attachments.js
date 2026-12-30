// File attachments on tickets (screenshots, logs, PDFs).
//
// The browser's claims about a file are never trusted: the type is decided
// from the file's own first bytes, and the extension has to agree with it.
// Files are stored under random names outside /public, so the only way to
// get one back is the download route, which checks the viewer may see the
// ticket. Metadata lives on the ticket (see models/Ticket.js).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_FILES_PER_UPLOAD = 3;
const MAX_FILES_PER_TICKET = 10;
const UPLOAD_DIR = () => process.env.UPLOAD_DIR || path.join(__dirname, '../uploads');

// type -> allowed extensions. Only images render inline.
const TYPES = {
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/gif': ['.gif'],
  'image/webp': ['.webp'],
  'application/pdf': ['.pdf'],
  'text/plain': ['.txt', '.log'],
};
const INLINE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const ACCEPT = Object.values(TYPES).flat().join(',');

function sniff(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  // Plain text: no NUL bytes (binary files have them) in the first 8 KB.
  if (buf.length > 0 && !buf.subarray(0, 8192).includes(0)) return 'text/plain';
  return null;
}

// Strips any path, control characters and odd symbols from the name the
// browser sent, keeping it readable.
function cleanName(name) {
  const base = path.basename(String(name || '').replace(/\\/g, '/'));
  const cleaned = base.replace(/[^\w.\- ()]+/g, '_').replace(/^\.+/, '').slice(0, 100).trim();
  return cleaned || 'file';
}

// Returns a list of problems; empty means every file is acceptable.
function validate(files, alreadyOnTicket = 0) {
  const errors = [];
  if (alreadyOnTicket + files.length > MAX_FILES_PER_TICKET) {
    errors.push(`A ticket can hold ${MAX_FILES_PER_TICKET} files in total. This one already has ${alreadyOnTicket}.`);
    return errors;
  }
  files.forEach((f) => {
    const name = cleanName(f.originalname);
    const mime = sniff(f.buffer);
    const ext = path.extname(name).toLowerCase();
    if (f.size === 0) errors.push(`${name} is empty.`);
    else if (!mime || !TYPES[mime].includes(ext)) errors.push(`${name} is not an allowed file. Use PNG, JPG, GIF, WebP, PDF or TXT.`);
  });
  return errors;
}

// Writes validated files to disk. Returns the metadata to store on the ticket.
async function save(files, user) {
  const dir = UPLOAD_DIR();
  await fs.promises.mkdir(dir, { recursive: true });
  const saved = [];
  for (const f of files) {
    const id = crypto.randomBytes(16).toString('hex');
    await fs.promises.writeFile(path.join(dir, id), f.buffer, { flag: 'wx' });
    saved.push({
      id,
      name: cleanName(f.originalname),
      mime: sniff(f.buffer),
      size: f.size,
      uploadedByEmail: user.email,
      uploadedByName: user.name,
      createdAt: new Date(),
    });
  }
  return saved;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES_PER_UPLOAD, fields: 20, fieldSize: 20000, parts: 40 },
}).array('files', MAX_FILES_PER_UPLOAD);

// Express middleware: parses the multipart form. Problems (too big, too
// many files) become req.uploadError instead of a crash, and the route
// decides how to show them.
function parse(req, res, next) {
  upload(req, res, (err) => {
    req.files = req.files || [];
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') req.uploadError = `A file is over ${MAX_FILE_BYTES / 1024 / 1024} MB. Pick a smaller one.`;
      else if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') req.uploadError = `Attach at most ${MAX_FILES_PER_UPLOAD} files at a time.`;
      else if (err.name === 'MulterError') req.uploadError = 'The upload could not be read. Try again with fewer or smaller files.';
      else return next(err);
    }
    next();
  });
}

// Streams a stored file back, only if `meta` says it exists.
function send(res, meta) {
  const file = path.join(UPLOAD_DIR(), meta.id);
  if (!/^[a-f0-9]{32}$/.test(meta.id) || !fs.existsSync(file)) return false;
  const inline = INLINE.has(meta.mime);
  res.set({
    'Content-Type': meta.mime,
    'Content-Length': String(meta.size),
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${meta.name.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(meta.name)}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, max-age=0, must-revalidate',
  });
  fs.createReadStream(file).pipe(res);
  return true;
}

module.exports = { parse, validate, save, send, ACCEPT, MAX_FILE_BYTES, MAX_FILES_PER_UPLOAD, MAX_FILES_PER_TICKET, INLINE };
