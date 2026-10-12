// middleware/upload.js
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const UPLOAD_ROOT = path.join(__dirname, '..', 'uploads');
if (!fs.existsSync(UPLOAD_ROOT)) fs.mkdirSync(UPLOAD_ROOT, { recursive: true });

const ALLOWED_MIME = ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png'];
const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB per file

function sanitizeEmailFolder(email) {
  return (email || 'unknown').toString().toLowerCase().replace(/[^a-z0-9@._-]/g, '_');
}

function getStudentFolder(email) {
  return path.join(UPLOAD_ROOT, sanitizeEmailFolder(email));
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    // req.body isn't reliably populated yet at this point for later-ordered fields,
    // so the client always puts email in the query string too.
    const email = req.query.email || (req.body && req.body.email);
    const dir = getStudentFolder(email);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const safeField = file.fieldname.replace(/[^a-zA-Z0-9_-]/g, '');
    cb(null, `${safeField}-${Date.now()}${ext}`);
  },
});

function fileFilter(req, file, cb) {
  if (!ALLOWED_MIME.includes(file.mimetype)) {
    return cb(new Error('Only PDF, JPG, and PNG files are allowed'));
  }
  cb(null, true);
}

const upload = multer({ storage, fileFilter, limits: { fileSize: MAX_FILE_SIZE } });

module.exports = { upload, UPLOAD_ROOT, getStudentFolder, sanitizeEmailFolder };
