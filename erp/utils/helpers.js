const { v4: uuidv4 } = require('uuid');

function safeResolveDb(passedDb) {
  if (passedDb) return passedDb;
  try {
    const { getDb } = require('../config/database');
    return getDb();
  } catch (e) {
    return null;
  }
}

/**
 * Generate a permanent, sequential, collision-safe Student ID
 * Format: AROX-STU-000001
 */
function generateStudentId(passedDb = null) {
  const db = safeResolveDb(passedDb);
  if (db) {
    try {
      const rows = db.prepare("SELECT student_id FROM students WHERE student_id LIKE 'AROX-STU-%'").all();
      let maxSeq = 0;
      for (const r of rows) {
        const m = String(r.student_id || '').match(/^AROX-STU-(\d{6,})$/i);
        if (m) {
          const val = parseInt(m[1], 10);
          if (val > maxSeq) maxSeq = val;
        }
      }
      let nextSeq = maxSeq + 1;
      for (let attempts = 0; attempts < 500; attempts++) {
        const candidate = `AROX-STU-${String(nextSeq).padStart(6, '0')}`;
        const exists = db.prepare('SELECT id FROM students WHERE student_id = ?').get(candidate);
        if (!exists) return candidate;
        nextSeq++;
      }
    } catch (e) {}
  }
  const num = Math.floor(100000 + Math.random() * 900000);
  return `AROX-STU-${num}`;
}

/**
 * Generate a unique registration / enrollment ID
 * Format: AROX-REG-XXXXXX
 */
function generateRegistrationId(passedDb = null) {
  const db = safeResolveDb(passedDb);
  for (let attempts = 0; attempts < 100; attempts++) {
    const num = Math.floor(100000 + Math.random() * 900000);
    const candidate = `AROX-REG-${num}`;
    if (!db) return candidate;
    try {
      const exists = db.prepare('SELECT id FROM registrations WHERE registration_id = ?').get(candidate);
      if (!exists) return candidate;
    } catch (e) {
      return candidate;
    }
  }
  return `AROX-REG-${Date.now().toString().slice(-6)}`;
}

/**
 * Generate a unique payment ID
 * Format: AROX-PAY-XXXXXX
 */
function generatePaymentId() {
  const num = Math.floor(100000 + Math.random() * 900000);
  return `AROX-PAY-${num}`;
}

/**
 * Generate a unique certificate number
 * Format: AROX-CERT-YYYY-XXXXXX
 */
function generateCertificateId(passedDb = null) {
  const db = safeResolveDb(passedDb);
  const year = new Date().getFullYear();
  for (let attempts = 0; attempts < 100; attempts++) {
    const num = Math.floor(100000 + Math.random() * 900000);
    const candidate = `AROX-CERT-${year}-${num}`;
    if (!db) return candidate;
    try {
      const exists = db.prepare('SELECT id FROM certificates WHERE certificate_id = ?').get(candidate);
      if (!exists) return candidate;
    } catch (e) {
      return candidate;
    }
  }
  return `AROX-CERT-${year}-${Date.now().toString().slice(-6)}`;
}

/**
 * Generate a unique invoice number
 * Format: INV-YYYYMM-XXXX
 */
function generateInvoiceNumber() {
  const date = new Date();
  const ym = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}`;
  const num = Math.floor(1000 + Math.random() * 9000);
  return `INV-${ym}-${num}`;
}

/**
 * Generate a random password
 */
function generatePassword(length = 10) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$';
  let password = '';
  for (let i = 0; i < length; i++) {
    password += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return password;
}

/**
 * Calculate GST (18%)
 */
function calculateGST(amount) {
  const gstRate = 0.18;
  const baseAmount = amount / (1 + gstRate);
  const gstAmount = amount - baseAmount;
  return {
    baseAmount: Math.round(baseAmount * 100) / 100,
    gstAmount: Math.round(gstAmount * 100) / 100,
    totalAmount: amount,
    gstRate: gstRate * 100
  };
}

/**
 * Format currency (INR)
 */
function formatCurrency(amount) {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0
  }).format(amount);
}

/**
 * Format date
 */
function formatDate(date, format = 'short') {
  const d = new Date(date);
  if (format === 'short') {
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  if (format === 'long') {
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric' });
  }
  return d.toISOString().split('T')[0];
}

/**
 * Slugify a string
 */
function slugify(str) {
  return str
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .trim();
}

/**
 * Generate UUID
 */
function generateUUID() {
  return uuidv4();
}

/**
 * Sanitize filename
 */
function sanitizeFilename(filename) {
  return filename.replace(/[^a-zA-Z0-9.-]/g, '_');
}

/**
 * Split a full name into first_name and last_name without ever duplicating a single-word name.
 */
function splitFullName(rawName, fallbackFirst = '', fallbackLast = '') {
  const cleaned = String(rawName || '').trim().replace(/\s+/g, ' ');
  if (!cleaned) {
    const f = String(fallbackFirst || '').trim();
    const l = String(fallbackLast || '').trim();
    if (f && l && f.toLowerCase() === l.toLowerCase() && !f.includes(' ')) {
      return { first_name: f, last_name: '' };
    }
    return { first_name: f, last_name: l };
  }
  const parts = cleaned.split(' ');
  const first_name = parts[0] || '';
  const last_name = parts.slice(1).join(' ').trim();
  if (first_name && last_name && first_name.toLowerCase() === last_name.toLowerCase() && !last_name.includes(' ')) {
    return { first_name, last_name: '' };
  }
  return { first_name, last_name };
}

/**
 * Normalize explicit first_name & last_name fields (last_name is optional; single-word duplicate cleared).
 */
function normalizeNamePair(firstName, lastName) {
  const f = String(firstName || '').trim().replace(/\s+/g, ' ');
  let l = String(lastName || '').trim().replace(/\s+/g, ' ');
  if (f && !l && f.includes(' ')) {
    return splitFullName(f);
  }
  if (f && l && !f.includes(' ') && f.toLowerCase() === l.toLowerCase()) {
    l = '';
  }
  return { first_name: f, last_name: l };
}

/**
 * Format first + last name consistently without "Ravi Ravi" duplication for single-word names.
 */
function formatDisplayName(firstName, lastName, fallback = '') {
  const f = String(firstName || '').trim();
  const l = String(lastName || '').trim();
  if (!f && !l) return String(fallback || '').trim();
  if (f && (!l || (f.toLowerCase() === l.toLowerCase() && !f.includes(' ')))) {
    return f;
  }
  if (!f) return l;
  return `${f} ${l}`.trim();
}

/**
 * Determine standard program duration (in years) from degree / course name.
 * Returns 0 if no degree/course is provided or unrecognized.
 */
function getCourseDurationYears(degree) {
  const raw = String(degree || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9+/\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return 0;

  if (/(integrated|dual|\bb\s*arch\b|\bbarch\b|\bmbbs\b|\bbds\b|\bpharm\s*d\b|\bba\s*llb\b|\bbba\s*llb\b|\bbcom\s*llb\b)/.test(raw)) {
    return 5;
  }
  if (/(\bb\s*e\b|\bbe\b|\bb\s*tech\b|\bbtech\b|bachelor of (engineering|technology|pharmacy|design|architecture)|\bb\s*pharm\b|\bbpharm\b|\bb\s*des\b|\bb\s*v\s*sc\b|\bb\s*f\s*sc\b|engineering)/.test(raw)) {
    return 4;
  }
  if (/(\bm\s*e\b|\bme\b|\bm\s*tech\b|\bmtech\b|\bm\s*sc\b|\bmsc\b|\bmca\b|\bmba\b|\bm\s*com\b|\bmcom\b|\bm\s*a\b|\bma\b|\bm\s*pharm\b|\bpgdm\b|\bm\s*des\b|master of|post\s*graduate)/.test(raw)) {
    return 2;
  }
  if (/(\bb\s*sc\b|\bbsc\b|\bbca\b|\bb\s*com\b|\bbcom\b|\bbba\b|\bbbm\b|\bbms\b|\bb\s*a\b|\bba\b|\bdiploma\b|\bpolytechnic\b|\bllb\b|bachelor)/.test(raw)) {
    return 3;
  }
  return 0;
}

/**
 * Compute current Year of Study ('1'..'5' or 'Graduate / Passout') from course/degree and graduation year.
 * Returns '' when either input is missing or invalid so details are never guessed before provided.
 */
function computeYearOfStudy(degree, graduationYear, referenceDate = new Date()) {
  const gradYear = parseInt(String(graduationYear || '').trim(), 10);
  if (!Number.isFinite(gradYear) || gradYear < 1990 || gradYear > 2100) return '';

  const duration = getCourseDurationYears(degree);
  if (!duration) return '';

  const istDate = new Date(referenceDate.getTime() + 330 * 60000);
  const curYear = istDate.getUTCFullYear();
  const curMonth = istDate.getUTCMonth() + 1;
  const activeFinalGradYear = curMonth >= 6 ? curYear + 1 : curYear;

  if (gradYear < activeFinalGradYear) {
    return 'Graduate / Passout';
  }
  const yearsRemaining = gradYear - activeFinalGradYear;
  const computedYear = duration - yearsRemaining;
  if (computedYear < 1) return '1';
  if (computedYear > duration) return 'Graduate / Passout';
  return String(computedYear);
}

module.exports = {
  generateStudentId,
  generateRegistrationId,
  generatePaymentId,
  generateCertificateId,
  generateInvoiceNumber,
  generatePassword,
  calculateGST,
  formatCurrency,
  formatDate,
  slugify,
  generateUUID,
  sanitizeFilename,
  splitFullName,
  normalizeNamePair,
  formatDisplayName,
  getCourseDurationYears,
  computeYearOfStudy
};
