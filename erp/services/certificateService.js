const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const { getDb } = require('../config/database');
const Certificate = require('../models/Certificate');
const Notification = require('../models/Notification');
const syncService = require('./syncService');
const { logAudit } = require('./auditService');
const { generateCertificateId } = require('../utils/helpers');
const { getUploadBaseDir, resolveUploadedFilePath } = require('./storageService');
const logger = require('../utils/logger');

// Minimal crisp 5x7 uppercase/ASCII pixel font for pure-Node PNG certificate rendering
const FONT_5X7 = {
  'A': ['01110','10001','10001','11111','10001','10001','10001'],
  'B': ['11110','10001','10001','11110','10001','10001','11110'],
  'C': ['01111','10000','10000','10000','10000','10000','01111'],
  'D': ['11110','10001','10001','10001','10001','10001','11110'],
  'E': ['11111','10000','10000','11110','10000','10000','11111'],
  'F': ['11111','10000','10000','11110','10000','10000','10000'],
  'G': ['01111','10000','10000','10111','10001','10001','01111'],
  'H': ['10001','10001','10001','11111','10001','10001','10001'],
  'I': ['11111','00100','00100','00100','00100','00100','11111'],
  'J': ['00111','00010','00010','00010','10010','10010','01100'],
  'K': ['10001','10010','10100','11000','10100','10010','10001'],
  'L': ['10000','10000','10000','10000','10000','10000','11111'],
  'M': ['10001','11011','10101','10101','10001','10001','10001'],
  'N': ['10001','11001','10101','10011','10001','10001','10001'],
  'O': ['01110','10001','10001','10001','10001','10001','01110'],
  'P': ['11110','10001','10001','11110','10000','10000','10000'],
  'Q': ['01110','10001','10001','10001','10101','10010','01101'],
  'R': ['11110','10001','10001','11110','10100','10010','10001'],
  'S': ['01111','10000','10000','01110','00001','00001','11110'],
  'T': ['11111','00100','00100','00100','00100','00100','00100'],
  'U': ['10001','10001','10001','10001','10001','10001','01110'],
  'V': ['10001','10001','10001','10001','10001','01010','00100'],
  'W': ['10001','10001','10001','10101','10101','11011','10001'],
  'X': ['10001','10001','01010','00100','01010','10001','10001'],
  'Y': ['10001','10001','01010','00100','00100','00100','00100'],
  'Z': ['11111','00001','00010','00100','01000','10000','11111'],
  '0': ['01110','10011','10101','10101','11001','10001','01110'],
  '1': ['00100','01100','00100','00100','00100','00100','01110'],
  '2': ['01110','10001','00001','00110','01000','10000','11111'],
  '3': ['11110','00001','00001','01110','00001','00001','11110'],
  '4': ['00010','00110','01010','10010','11111','00010','00010'],
  '5': ['11111','10000','11110','00001','00001','10001','01110'],
  '6': ['01110','10000','11110','10001','10001','10001','01110'],
  '7': ['11111','00001','00010','00100','01000','01000','01000'],
  '8': ['01110','10001','10001','01110','10001','10001','01110'],
  '9': ['01110','10001','10001','01111','00001','00001','01110'],
  '-': ['00000','00000','00000','11111','00000','00000','00000'],
  '/': ['00001','00010','00010','00100','01000','01000','10000'],
  ':': ['00000','00100','00100','00000','00100','00100','00000'],
  '.': ['00000','00000','00000','00000','00000','01100','01100'],
  ',': ['00000','00000','00000','00000','00100','00100','01000'],
  '&': ['01100','10010','10100','01000','10101','10010','01101'],
  ' ': ['00000','00000','00000','00000','00000','00000','00000']
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRgbaToPng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // None filter
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0))
  ]);
}

function getTodayIST() {
  return new Date(Date.now() + 330 * 60000).toISOString().split('T')[0];
}

function getCertificateDir() {
  const dir = path.join(getUploadBaseDir(), 'certificates');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function buildVerifyUrl(certId, baseUrl) {
  const cleanOrigin = (baseUrl || process.env.PUBLIC_URL || 'https://aroxtech.in').replace(/\/+$/, '');
  return `${cleanOrigin}/verify-certificate?id=${encodeURIComponent(certId)}`;
}

/**
 * Evaluate eligibility for a registration without mutating or auto-issuing any certificate.
 */
function evaluateRegistrationEligibility(registrationId) {
  const db = getDb();
  const registration = db.prepare(`
    SELECT r.*,
           TRIM(s.first_name || ' ' || COALESCE(s.last_name, '')) AS student_name,
           s.student_id AS student_code,
           s.email AS student_email,
           s.deleted_at AS student_deleted_at,
           c.title AS course_title,
           c.category AS course_category,
           COALESCE(NULLIF(LOWER(TRIM(r.program_type)), ''), c.category, 'training') AS program_type,
           c.duration AS course_duration,
           COALESCE(r.batch_name, b.name, c.batch_name) AS batch_name,
           COALESCE(r.start_date, b.start_date, c.start_date) AS start_date,
           COALESCE(
             r.end_date,
             b.end_date,
             CASE WHEN COALESCE(r.start_date, b.start_date, c.start_date) IS NOT NULL AND c.end_date IS NOT NULL AND DATE(c.end_date) >= DATE(COALESCE(r.start_date, b.start_date, c.start_date)) THEN c.end_date ELSE NULL END
           ) AS end_date
    FROM registrations r
    JOIN students s ON r.student_id = s.id
    JOIN courses c ON r.course_id = c.id
    LEFT JOIN batches b ON r.batch_id = b.id
    WHERE r.id = ? AND r.deleted_at IS NULL AND s.deleted_at IS NULL
  `).get(registrationId);

  if (!registration) {
    return { eligible: false, reasons: ['Registration record not found'], metrics: {}, registration: null };
  }

  const reasons = [];
  const todayStr = getTodayIST();
  const regStatus = String(registration.status || '').toLowerCase();

  // 1. Course / Internship completion check (using individual enrollment end date)
  const endDateStr = registration.end_date ? String(registration.end_date).slice(0, 10) : null;
  const programCompleted = regStatus === 'completed' || (!!endDateStr && endDateStr <= todayStr && ['confirmed', 'active'].includes(regStatus));
  if (!programCompleted) {
    reasons.push('Course status must be marked Completed (or past individual end date)');
  }

  // 2. Attendance >= 75% (strict 3-status model: present vs absent; holidays excluded from denominator; bounded to individual start/end dates when set)
  const attStartBound = registration.start_date ? String(registration.start_date).slice(0, 10) : null;
  const attEndBound = (endDateStr && (!attStartBound || endDateStr >= attStartBound)) ? endDateStr : null;
  const attSummary = db.prepare(`
    SELECT COUNT(*) as total,
           SUM(CASE WHEN LOWER(COALESCE(status, '')) = 'present' THEN 1 ELSE 0 END) as present
    FROM attendance
    WHERE student_id = ? AND course_id = ?
      AND LOWER(COALESCE(status, '')) != 'holiday'
      ${attStartBound ? 'AND DATE(date) >= DATE(?)' : ''}
      ${attEndBound ? 'AND DATE(date) <= DATE(?)' : ''}
  `).get(
    registration.student_id,
    registration.course_id,
    ...(attStartBound ? [attStartBound] : []),
    ...(attEndBound ? [attEndBound] : [])
  );
  const totalAttendance = attSummary ? parseInt(attSummary.total, 10) || 0 : 0;
  const presentAttendance = attSummary ? parseInt(attSummary.present, 10) || 0 : 0;
  const attendancePercent = totalAttendance > 0 ? Math.round((presentAttendance / totalAttendance) * 100) : 0;
  const attendanceMet = totalAttendance > 0 && attendancePercent >= 75;
  if (!attendanceMet) {
    reasons.push(totalAttendance === 0 ? 'Attendance records missing (0% recorded)' : `Attendance is ${attendancePercent}% (minimum 75% required)`);
  }

  // 3. Verified Fee Clearance (total_amount > 0 and balance_amount <= 0)
  const totalAmount = Number(registration.total_amount || 0);
  const paidAmount = Number(registration.paid_amount || 0);
  const balanceAmount = Number(registration.balance_amount || 0);
  const verifiedPayRow = db.prepare(`
    SELECT COALESCE(SUM(total_amount), 0) AS verified_paid
    FROM payments
    WHERE registration_id = ? AND status IN ('completed', 'verified') AND deleted_at IS NULL
  `).get(registration.id);
  const verifiedPaid = verifiedPayRow ? Number(verifiedPayRow.verified_paid || 0) : 0;
  const feesCleared = totalAmount > 0 && balanceAmount <= 0 && (paidAmount >= totalAmount || verifiedPaid >= totalAmount);
  if (!feesCleared) {
    reasons.push(totalAmount <= 0 ? 'Fee structure pending Admin setup' : `Outstanding verified fee balance (₹${balanceAmount.toLocaleString('en-IN')} due)`);
  }

  // 4. Capstone Project Check (if course has active project deliverables)
  const activeProjCountRow = db.prepare(`
    SELECT COUNT(*) AS cnt FROM projects WHERE course_id = ? AND is_active = 1
  `).get(registration.course_id);
  const hasProjects = activeProjCountRow && parseInt(activeProjCountRow.cnt, 10) > 0;
  let projectsCleared = true;
  let projectStatus = hasProjects ? 'pending' : 'not_required';
  if (hasProjects) {
    const approvedProj = db.prepare(`
      SELECT ps.id, ps.status
      FROM project_submissions ps
      JOIN projects p ON ps.project_id = p.id
      WHERE ps.student_id = ? AND p.course_id = ? AND p.is_active = 1
      ORDER BY ps.id DESC LIMIT 1
    `).get(registration.student_id, registration.course_id);
    if (approvedProj && ['approved', 'graded', 'completed'].includes(String(approvedProj.status || '').toLowerCase())) {
      projectsCleared = true;
      projectStatus = approvedProj.status;
    } else {
      projectsCleared = false;
      projectStatus = approvedProj ? approvedProj.status : 'missing';
      reasons.push('Course capstone project submission must be approved');
    }
  }

  const eligible = programCompleted && attendanceMet && feesCleared && projectsCleared;
  const progressPercent = regStatus === 'completed' ? 100 : (totalAttendance > 0 ? attendancePercent : 0);

  return {
    eligible,
    reasons,
    metrics: {
      programCompleted,
      attendanceMet,
      attendancePercent,
      totalAttendance,
      presentAttendance,
      feesCleared,
      totalAmount,
      paidAmount,
      balanceAmount,
      projectsCleared,
      projectStatus,
      progressPercent
    },
    registration
  };
}

/**
 * Evaluate eligibility and queue pending_approval certificate + notify Admins once.
 * NEVER auto-issues a certificate!
 */
function evaluateAndRequestApproval(registrationId, actorUserId = null) {
  try {
    const evaluation = evaluateRegistrationEligibility(registrationId);
    if (!evaluation.eligible || !evaluation.registration) {
      return { queued: false, evaluation, certificate: Certificate.findByRegistrationAndType(registrationId, 'completion') };
    }

    const reg = evaluation.registration;
    const existing = Certificate.findByRegistrationAndType(reg.id, 'completion');
    if (existing) {
      return { queued: false, evaluation, certificate: existing };
    }

    const db = getDb();
    const certCode = generateCertificateId(db);
    const { certificate, newlyQueued } = Certificate.upsertPending({
      certificateId: certCode,
      studentId: reg.student_id,
      courseId: reg.course_id,
      registrationId: reg.id,
      type: 'completion',
      title: `${reg.course_title} Completion Certificate`,
      metadata: { metrics: evaluation.metrics, evaluatedAt: new Date().toISOString() }
    });

    if (newlyQueued && certificate) {
      Notification.notifyAdmins({
        actorUserId: actorUserId || null,
        actorName: reg.student_name || 'System',
        eventType: 'certificate:ready',
        title: 'Ready for Certificate Approval',
        message: `${reg.student_name} (${reg.student_code}) completed all requirements for "${reg.course_title}" and is Ready for Certificate Approval.`,
        targetUrl: '/admin/generators/certificate'
      });
      syncService.broadcast('certificate:ready', {
        certificateId: certificate.id,
        certificateCode: certificate.certificate_id,
        registrationId: reg.id,
        studentId: reg.student_id,
        studentName: reg.student_name,
        courseTitle: reg.course_title,
        message: `${reg.student_name} is Ready for Certificate Approval (${reg.course_title}).`
      });
    }

    return { queued: newlyQueued, evaluation, certificate };
  } catch (err) {
    logger.warn('evaluateAndRequestApproval error:', err.message);
    return { queued: false, evaluation: { eligible: false, reasons: [err.message], metrics: {} }, certificate: null };
  }
}

function resolveCertificateCopy(certRow, docType) {
  const kind = String(docType || (certRow && certRow.type) || '').trim().toLowerCase();
  const effectiveProgType = String(certRow.program_type || certRow.course_category || 'training').trim().toLowerCase();
  const isInternCat = effectiveProgType === 'internship';
  if (kind === 'offer_letter' || kind === 'offerletter') {
    return {
      heading: 'INTERNSHIP OFFER LETTER',
      subtitle: 'OFFICIAL ONBOARDING & ENROLLMENT OFFER',
      actionLine: 'Is pleased to confirm official onboarding and role offer for the program in',
      pngActionLine: 'OFFICIAL INTERNSHIP OFFER FOR'
    };
  }
  if (kind === 'attendance') {
    return {
      heading: 'ATTENDANCE CERTIFICATE',
      subtitle: 'OFFICIAL PROGRAM ATTENDANCE RECORD',
      actionLine: 'For demonstrating exemplary attendance and active session participation in',
      pngActionLine: 'FOR EXEMPLARY ATTENDANCE PARTICIPATION IN'
    };
  }
  if (kind === 'project') {
    return {
      heading: 'PROJECT CERTIFICATE',
      subtitle: 'OFFICIAL APPLIED CAPSTONE CERTIFICATION',
      actionLine: 'For successfully designing, implementing, and presenting the project work in',
      pngActionLine: 'FOR SUCCESSFUL CAPSTONE PROJECT WORK IN'
    };
  }
  if (kind === 'internship' || (isInternCat && (!kind || kind === 'completion'))) {
    return {
      heading: 'INTERNSHIP CERTIFICATE',
      subtitle: 'OFFICIAL INTERNSHIP CERTIFICATION',
      actionLine: 'For successfully completing the internship program in',
      pngActionLine: 'FOR COMPLETING THE INTERNSHIP PROGRAM IN'
    };
  }
  if (kind === 'training' || !isInternCat) {
    return {
      heading: 'TRAINING COMPLETION CERTIFICATE',
      subtitle: 'OFFICIAL PROFESSIONAL TRAINING CERTIFICATION',
      actionLine: 'For successfully completing the professional training program in',
      pngActionLine: 'FOR COMPLETING THE TRAINING PROGRAM IN'
    };
  }
  return {
    heading: 'CERTIFICATE OF COMPLETION',
    subtitle: 'OFFICIAL PROGRAM CERTIFICATION',
    actionLine: `For successfully completing the ${isInternCat ? 'internship program in' : 'professional training program in'}`,
    pngActionLine: 'FOR SUCCESSFULLY COMPLETING'
  };
}

/**
 * Generate real official PDF certificate Buffer using PDFKit + live QR Code
 */
async function generateCertificatePdfBuffer(certRow, docType = null) {
  const verifyUrl = certRow.verification_url || buildVerifyUrl(certRow.certificate_id);
  const copy = resolveCertificateCopy(certRow, docType);
  let qrPng = null;
  try {
    qrPng = await QRCode.toBuffer(verifyUrl, { width: 120, margin: 1 });
  } catch (_) {}

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36 });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const w = doc.page.width;
    const h = doc.page.height;

    // White background + Outer & Inner Official Frames
    doc.rect(0, 0, w, h).fill('#FFFFFF');
    doc.lineWidth(3).strokeColor('#000000').rect(22, 22, w - 44, h - 44).stroke();
    doc.lineWidth(1).strokeColor('#64748B').rect(30, 30, w - 60, h - 60).stroke();

    // Header
    doc.fillColor('#000000').font('Helvetica-Bold').fontSize(20).text('AROX TECH', 0, 56, { align: 'center' });
    doc.fillColor('#475569').font('Helvetica').fontSize(10).text(copy.subtitle, 0, 82, { align: 'center', characterSpacing: 2 });

    // Main Certificate Heading
    doc.fillColor('#000000').font('Helvetica-Bold').fontSize(28).text(copy.heading, 0, 122, { align: 'center' });
    doc.moveTo(w / 2 - 140, 162).lineTo(w / 2 + 140, 162).lineWidth(1.5).strokeColor('#000000').stroke();

    doc.fillColor('#475569').font('Helvetica').fontSize(13).text('THIS IS PROUDLY PRESENTED TO', 0, 186, { align: 'center' });
    doc.fillColor('#000000').font('Helvetica-Bold').fontSize(28).text(certRow.student_name || 'Student Name', 0, 214, { align: 'center' });
    if (certRow.student_code) {
      doc.fillColor('#475569').font('Helvetica').fontSize(11).text(`Student ID: ${certRow.student_code}`, 0, 250, { align: 'center' });
    }

    doc.fillColor('#334155').font('Helvetica').fontSize(13).text(
      copy.actionLine,
      80, 282, { width: w - 160, align: 'center' }
    );
    doc.fillColor('#000000').font('Helvetica-Bold').fontSize(20).text(
      certRow.course_title || 'Program Track',
      80, 308, { width: w - 160, align: 'center' }
    );

    const metaParts = [];
    if (certRow.batch_name) metaParts.push(`Batch: ${certRow.batch_name}`);
    if (certRow.course_duration) metaParts.push(`Duration: ${certRow.course_duration}`);
    if (certRow.issue_date) metaParts.push(`Issued: ${String(certRow.issue_date).slice(0, 10)}`);
    if (metaParts.length > 0) {
      doc.fillColor('#475569').font('Helvetica').fontSize(11).text(metaParts.join('   |   '), 80, 344, { width: w - 160, align: 'center' });
    }

    // Bottom signatures & QR code
    const footY = h - 135;
    doc.moveTo(75, footY + 38).lineTo(245, footY + 38).lineWidth(1).strokeColor('#0F172A').stroke();
    doc.fillColor('#000000').font('Helvetica-Bold').fontSize(11).text('Director, AROX Tech', 75, footY + 46, { width: 170, align: 'center' });

    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(11).text(`Certificate ID: ${certRow.certificate_id}`, 0, footY + 18, { align: 'center' });
    doc.fillColor('#475569').font('Helvetica').fontSize(9).text(`Verify at: ${verifyUrl}`, 260, footY + 38, { width: w - 520, align: 'center' });

    if (qrPng) {
      doc.image(qrPng, w - 168, footY - 12, { width: 88, height: 88 });
    }

    doc.end();
  });
}

/**
 * Generate pure-Node crisp landscape RGBA PNG Buffer with border, typography & scannable QR matrix
 */
function generateCertificatePngBuffer(certRow, docType = null) {
  const copy = resolveCertificateCopy(certRow, docType);
  const W = 1200;
  const H = 850;
  const rgba = Buffer.alloc(W * H * 4);

  // Fill white background
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 255;
    rgba[i + 1] = 255;
    rgba[i + 2] = 255;
    rgba[i + 3] = 255;
  }

  function fillRect(x, y, rw, rh, r, g, b) {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(W, Math.floor(x + rw));
    const y1 = Math.min(H, Math.floor(y + rh));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const idx = (py * W + px) * 4;
        rgba[idx] = r;
        rgba[idx + 1] = g;
        rgba[idx + 2] = b;
        rgba[idx + 3] = 255;
      }
    }
  }

  function drawStrokeRect(x, y, rw, rh, thick, r, g, b) {
    fillRect(x, y, rw, thick, r, g, b);
    fillRect(x, y + rh - thick, rw, thick, r, g, b);
    fillRect(x, y, thick, rh, r, g, b);
    fillRect(x + rw - thick, y, thick, rh, r, g, b);
  }

  function drawCenteredText(str, centerY, scale, r, g, b) {
    const upper = String(str || '').toUpperCase();
    const charW = 5 * scale;
    const gap = scale;
    const totalW = upper.length * (charW + gap) - gap;
    let curX = Math.round((W - totalW) / 2);
    for (const ch of upper) {
      const glyph = FONT_5X7[ch] || FONT_5X7[' '];
      for (let row = 0; row < 7; row++) {
        for (let col = 0; col < 5; col++) {
          if (glyph[row][col] === '1') {
            fillRect(curX + col * scale, centerY + row * scale, scale, scale, r, g, b);
          }
        }
      }
      curX += charW + gap;
    }
  }

  // Frames + header accent bar
  drawStrokeRect(28, 28, W - 56, H - 56, 5, 15, 23, 42);
  drawStrokeRect(44, 44, W - 88, H - 88, 2, 100, 116, 139);
  fillRect(90, 96, W - 180, 62, 0, 0, 0);
  drawCenteredText('AROX TECH - OFFICIAL CERTIFICATE', 114, 4, 255, 255, 255);

  drawCenteredText(copy.heading, 210, 5, 0, 0, 0);
  fillRect(360, 270, W - 720, 3, 15, 23, 42);

  drawCenteredText('PRESENTED TO', 306, 3, 71, 85, 105);
  drawCenteredText(certRow.student_name || 'STUDENT', 356, 6, 0, 0, 0);
  if (certRow.student_code) {
    drawCenteredText(`ID: ${certRow.student_code}`, 418, 3, 71, 85, 105);
  }

  drawCenteredText(copy.pngActionLine || 'FOR SUCCESSFULLY COMPLETING', 474, 3, 71, 85, 105);
  drawCenteredText(certRow.course_title || 'PROGRAM TRACK', 520, 4, 15, 23, 42);

  const issueDt = String(certRow.issue_date || getTodayIST()).slice(0, 10);
  drawCenteredText(`CERT ID: ${certRow.certificate_id}  |  ISSUED: ${issueDt}`, 610, 3, 51, 65, 85);

  // Scannable QR Matrix bottom-right
  const verifyUrl = certRow.verification_url || buildVerifyUrl(certRow.certificate_id);
  try {
    const qrObj = QRCode.create(verifyUrl, { errorCorrectionLevel: 'M' });
    const count = qrObj.modules.size;
    const modSize = Math.max(3, Math.floor(132 / count));
    const startX = W - 100 - count * modSize;
    const startY = H - 100 - count * modSize;
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qrObj.modules.get(r, c)) {
          fillRect(startX + c * modSize, startY + r * modSize, modSize, modSize, 0, 0, 0);
        }
      }
    }
  } catch (_) {}

  // Left signature line
  fillRect(110, H - 132, 260, 2, 15, 23, 42);
  const sigText = 'DIRECTOR AROX TECH';
  const charW = 5 * 2 + 2;
  let sx = 140;
  for (const ch of sigText) {
    const glyph = FONT_5X7[ch] || FONT_5X7[' '];
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 5; col++) {
        if (glyph[row][col] === '1') fillRect(sx + col * 2, H - 118 + row * 2, 2, 2, 15, 23, 42);
      }
    }
    sx += charW;
  }

  return encodeRgbaToPng(W, H, rgba);
}

/**
 * Generate and store persistent PDF + PNG artifact files for an issued certificate.
 */
async function ensureCertificateArtifacts(certRow, { forceRegenerate = false, docType = null } = {}) {
  const effectiveDocType = docType || (certRow && certRow.type && certRow.type !== 'completion' ? certRow.type : null);
  const safeBase = String(certRow.certificate_id || `cert_${certRow.id}`).replace(/[^a-zA-Z0-9_-]+/g, '_');
  const pdfFileName = `${safeBase}.pdf`;
  const pngFileName = `${safeBase}.png`;
  const dir = getCertificateDir();

  const pdfDiskPath = path.join(dir, pdfFileName);
  const pngDiskPath = path.join(dir, pngFileName);

  const resolvedPdfExisting = resolveUploadedFilePath('certificates', pdfFileName);
  if (forceRegenerate || !fs.existsSync(resolvedPdfExisting)) {
    const pdfBuf = await generateCertificatePdfBuffer(certRow, effectiveDocType);
    fs.writeFileSync(pdfDiskPath, pdfBuf);
  }

  const resolvedPngExisting = resolveUploadedFilePath('certificates', pngFileName);
  if (forceRegenerate || !fs.existsSync(resolvedPngExisting)) {
    const pngBuf = generateCertificatePngBuffer(certRow, effectiveDocType);
    fs.writeFileSync(pngDiskPath, pngBuf);
  }

  return {
    pdfUrl: `/uploads/certificates/${pdfFileName}`,
    pngUrl: `/uploads/certificates/${pngFileName}`,
    pdfDiskPath: (!forceRegenerate && fs.existsSync(resolvedPdfExisting)) ? resolvedPdfExisting : pdfDiskPath,
    pngDiskPath: (!forceRegenerate && fs.existsSync(resolvedPngExisting)) ? resolvedPngExisting : pngDiskPath
  };
}

async function approveCertificate(certId, adminUser, req, { allowOverride = false, reissue = false, issueDate = null, customCertCode = null, metadata = null, originUrl = null } = {}) {
  const existing = Certificate.findById(certId);
  if (!existing) {
    return { ok: false, status: 404, message: 'Certificate record not found.' };
  }

  if (existing.approval_status === 'approved' && existing.status === 'issued' && !reissue && !allowOverride) {
    return {
      ok: false,
      status: 409,
      code: 'DUPLICATE_CERTIFICATE',
      message: `Certificate ${existing.certificate_id} is already approved and issued for this enrollment.`,
      certificate: existing
    };
  }

  if (existing.registration_id && !allowOverride) {
    const ev = evaluateRegistrationEligibility(existing.registration_id);
    if (!ev.eligible) {
      return {
        ok: false,
        status: 400,
        message: 'Student is not eligible yet: ' + ev.reasons.join('; '),
        evaluation: ev
      };
    }
  }

  const db = getDb();
  const certCode = customCertCode || existing.certificate_id || generateCertificateId(db);
  const verifyUrl = buildVerifyUrl(certCode, originUrl);
  const qrDataUrl = await QRCode.toDataURL(verifyUrl).catch(() => verifyUrl);
  const resolvedIssueDate = issueDate || existing.issue_date || getTodayIST();

  const draftForRender = {
    ...existing,
    certificate_id: certCode,
    verification_url: verifyUrl,
    issue_date: resolvedIssueDate
  };
  const artifacts = await ensureCertificateArtifacts(draftForRender, { forceRegenerate: true });

  const updated = Certificate.approveAndIssue(existing.id, {
    certificateId: certCode,
    approvedBy: adminUser ? adminUser.id : null,
    pdfPath: artifacts.pdfUrl,
    pngPath: artifacts.pngUrl,
    verificationUrl: verifyUrl,
    qrCode: qrDataUrl,
    issueDate: resolvedIssueDate,
    metadata: {
      ...(existing && existing.metadata ? (() => { try { return JSON.parse(existing.metadata); } catch (_) { return {}; } })() : {}),
      ...(metadata && typeof metadata === 'object' ? metadata : {}),
      approvedByName: adminUser ? `${adminUser.first_name || ''} ${adminUser.last_name || ''}`.trim() : 'Admin',
      approvedAt: new Date().toISOString()
    }
  });

  if (req) {
    logAudit(req, {
      action: 'APPROVE_AND_ISSUE_CERTIFICATE',
      module: 'certificates',
      entityType: 'certificate',
      entityId: updated.id,
      newValues: { certificate_id: updated.certificate_id, student_id: updated.student_id, registration_id: updated.registration_id, pdfPath: artifacts.pdfUrl, pngPath: artifacts.pngUrl }
    });
  }

  Notification.notifyStudentByDbId(updated.student_id, {
    actorUserId: adminUser ? adminUser.id : null,
    actorName: 'Admin',
    eventType: 'certificate:issued',
    title: 'Certificate Approved & Issued',
    message: `Your certificate (${updated.certificate_id}) for "${updated.course_title}" has been approved and is ready to download (PDF & PNG).`,
    targetUrl: `/student/courses/${updated.registration_id || ''}`
  });

  syncService.broadcast('certificate:issued', {
    id: updated.id,
    certificateId: updated.certificate_id,
    studentId: updated.student_id,
    registrationId: updated.registration_id,
    courseId: updated.course_id,
    pdfPath: artifacts.pdfUrl,
    pngPath: artifacts.pngUrl,
    message: `Certificate ${updated.certificate_id} approved & issued for ${updated.student_name}.`
  });

  return { ok: true, certificate: updated, artifacts };
}

async function approveRegistrationDirect(registrationId, adminUser, req, opts = {}) {
  const ev = evaluateRegistrationEligibility(registrationId);
  if (!ev.registration) {
    return { ok: false, status: 404, message: 'Registration not found.' };
  }
  if (!ev.eligible && !opts.allowOverride) {
    return { ok: false, status: 400, message: 'Student does not meet eligibility criteria: ' + ev.reasons.join('; '), evaluation: ev };
  }

  const db = getDb();
  let cert = Certificate.findByRegistrationAndType(ev.registration.id, 'completion');
  if (!cert) {
    const code = opts.customCertCode || generateCertificateId(db);
    const queued = Certificate.upsertPending({
      certificateId: code,
      studentId: ev.registration.student_id,
      courseId: ev.registration.course_id,
      registrationId: ev.registration.id,
      type: 'completion',
      title: `${ev.registration.course_title} Completion Certificate`,
      metadata: { metrics: ev.metrics }
    });
    cert = queued.certificate;
  }

  return approveCertificate(cert.id, adminUser, req, opts);
}

/**
 * Validate whether an enrollment has the requested credential listed under its
 * database Requirements Needed AND has completed full course fee payment.
 */
function parseNormalizedRequirements(rawReqs) {
  if (!rawReqs) return [];
  let items = [];
  if (Array.isArray(rawReqs)) {
    items = rawReqs;
  } else {
    const str = String(rawReqs).trim();
    if (!str) return [];
    if (str.startsWith('[')) {
      try {
        const parsed = JSON.parse(str);
        if (Array.isArray(parsed)) items = parsed;
      } catch (_) {}
    }
    if (!items.length) items = str.split(/[\n,;]+/);
  }
  return items.map(x => String(x || '').trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean);
}

function validateCredentialIssuanceEligibility(registrationId, certType = 'completion') {
  const db = getDb();
  const regId = parseInt(registrationId, 10);
  if (!regId) {
    return { ok: false, status: 400, code: 'REGISTRATION_REQUIRED', message: 'Active course enrollment is required before issuing a credential.' };
  }

  const reg = db.prepare(`
    SELECT r.*,
           TRIM(s.first_name || ' ' || COALESCE(s.last_name, '')) AS student_name,
           s.student_id AS student_code,
           c.title AS course_title,
           COALESCE(NULLIF(LOWER(TRIM(r.program_type)), ''), c.category, 'training') AS program_type
    FROM registrations r
    JOIN students s ON r.student_id = s.id
    JOIN courses c ON r.course_id = c.id
    WHERE r.id = ? AND r.deleted_at IS NULL AND s.deleted_at IS NULL
  `).get(regId);

  if (!reg) {
    return { ok: false, status: 404, code: 'REGISTRATION_NOT_FOUND', message: 'Enrollment record not found.' };
  }

  const rawType = String(certType || 'completion').trim().toLowerCase();
  const normalizedType = ['project', 'attendance'].includes(rawType)
    ? rawType
    : (['offer_letter', 'offerletter', 'offer'].includes(rawType) ? 'offer_letter' : 'completion');

  if (normalizedType === 'offer_letter') {
    return {
      ok: true,
      unrestricted: true,
      requirementIncluded: true,
      paymentCleared: true,
      registration: reg,
      normalizedType,
      docLabel: 'Offer Letter'
    };
  }

  const stuName = reg.student_name || 'this student';
  const courseTitle = reg.course_title || 'selected course';
  const isInternProg = String(reg.program_type || '').toLowerCase() === 'internship';
  const docLabelMap = {
    completion: isInternProg ? 'Certificate of Internship' : 'Course Completion Certificate',
    project: 'Project Completion Certificate',
    offer_letter: 'Offer Letter',
    attendance: 'Attendance Certificate'
  };
  const docLabel = docLabelMap[normalizedType] || 'Certificate';

  const reqTokens = parseNormalizedRequirements(reg.requirements);
  const matchRules = {
    completion: ['course certificate', 'completion', 'completion certificate', 'internship certificate', 'internship report', 'internship_report', 'training certificate', 'internship', 'training'],
    project: ['project certificate', 'project', 'project completion certificate'],
    offer_letter: ['offer letter', 'offer_letter', 'offerletter', 'offer'],
    attendance: ['attendance', 'attendance certificate', 'attendance sheet']
  };
  const accepted = matchRules[normalizedType] || matchRules.completion;
  const requirementIncluded = reqTokens.some(tok => accepted.includes(tok));

  const totalAmount = Number(reg.total_amount || 0);
  const rawPaid = Number(reg.paid_amount || 0);
  const verifiedPayRow = db.prepare(`
    SELECT COALESCE(SUM(total_amount), 0) AS verified_paid
    FROM payments
    WHERE registration_id = ? AND status IN ('completed', 'verified') AND deleted_at IS NULL
  `).get(reg.id);
  const verifiedPaid = verifiedPayRow ? Number(verifiedPayRow.verified_paid || 0) : 0;
  const effectivePaid = Math.max(rawPaid, verifiedPaid);
  const balanceAmount = Math.max(0, Number(reg.balance_amount !== undefined && reg.balance_amount !== null ? reg.balance_amount : (totalAmount - effectivePaid)));
  const paymentCleared = totalAmount > 0 && balanceAmount <= 0 && effectivePaid >= totalAmount;

  if (!requirementIncluded) {
    const missingPayMsg = totalAmount <= 0
      ? `Pending payment & not in required certificates: "${docLabel}" is not listed in requirements and course fee is pending.`
      : `Pending payment & not in required certificates: "${docLabel}" is not listed in requirements and ₹${balanceAmount.toLocaleString('en-IN')} fee is still due.`;
    return {
      ok: false,
      status: 400,
      code: 'REQUIREMENT_NOT_MENTIONED',
      requirementIncluded: false,
      paymentCleared,
      totalAmount,
      paidAmount: effectivePaid,
      balanceAmount,
      message: paymentCleared
        ? `Document not mentioned in student requirements: "${docLabel}" is not listed for "${courseTitle}". Add it to course requirements before issuing.`
        : missingPayMsg
    };
  }

  if (totalAmount <= 0) {
    return {
      ok: false,
      status: 400,
      code: 'PAYMENT_NOT_SET',
      requirementIncluded: true,
      paymentCleared: false,
      totalAmount: 0,
      paidAmount: effectivePaid,
      balanceAmount: 0,
      message: `Pending course fee: Fee for "${courseTitle}" is not configured or paid yet.`
    };
  }

  if (!paymentCleared) {
    return {
      ok: false,
      status: 400,
      code: 'PAYMENT_NOT_FULLY_PAID',
      requirementIncluded: true,
      paymentCleared: false,
      totalAmount,
      paidAmount: effectivePaid,
      balanceAmount,
      message: `Course fee not fully paid: ${stuName} has ₹${balanceAmount.toLocaleString('en-IN')} due for "${courseTitle}" (Paid ₹${effectivePaid.toLocaleString('en-IN')} / ₹${totalAmount.toLocaleString('en-IN')}).`
    };
  }

  return {
    ok: true,
    requirementIncluded: true,
    paymentCleared: true,
    totalAmount,
    paidAmount: effectivePaid,
    balanceAmount: 0,
    registration: reg,
    normalizedType,
    docLabel
  };
}

/**
 * Issue and send any credential type (completion, project, offer_letter, attendance)
 * directly from Admin Credentials pages to the Student Portal Course Details page.
 */
async function issueCredentialFromGenerator({
  studentId,
  registrationId = null,
  courseId = null,
  certType = 'completion',
  certCode = null,
  title = null,
  issueDate = null,
  metadata = {},
  adminUser = null,
  req = null,
  originUrl = null
}) {
  const db = getDb();
  const rawType = String(certType || 'completion').trim().toLowerCase();
  const normalizedType = ['project', 'attendance'].includes(rawType)
    ? rawType
    : (['offer_letter', 'offerletter', 'offer'].includes(rawType) ? 'offer_letter' : 'completion');

  let regRow = null;
  if (registrationId) {
    regRow = db.prepare(`
      SELECT r.id, r.student_id, r.course_id, c.title AS course_title, COALESCE(NULLIF(LOWER(TRIM(r.program_type)), ''), c.category, 'training') AS program_type
      FROM registrations r
      JOIN courses c ON r.course_id = c.id
      WHERE r.id = ? AND r.deleted_at IS NULL
    `).get(parseInt(registrationId, 10));
  }
  if (!regRow && studentId && courseId) {
    regRow = db.prepare(`
      SELECT r.id, r.student_id, r.course_id, c.title AS course_title, COALESCE(NULLIF(LOWER(TRIM(r.program_type)), ''), c.category, 'training') AS program_type
      FROM registrations r
      JOIN courses c ON r.course_id = c.id
      WHERE r.student_id = ? AND r.course_id = ? AND r.deleted_at IS NULL AND COALESCE(LOWER(r.status), '') != 'cancelled'
      ORDER BY r.id DESC LIMIT 1
    `).get(studentId, courseId);
  }
  if (!regRow && studentId && !courseId) {
    regRow = db.prepare(`
      SELECT r.id, r.student_id, r.course_id, c.title AS course_title, COALESCE(NULLIF(LOWER(TRIM(r.program_type)), ''), c.category, 'training') AS program_type
      FROM registrations r
      JOIN courses c ON r.course_id = c.id
      WHERE r.student_id = ? AND r.deleted_at IS NULL AND COALESCE(LOWER(r.status), '') != 'cancelled'
      ORDER BY r.id DESC LIMIT 1
    `).get(studentId);
  }

  const resolvedStudentId = regRow ? regRow.student_id : parseInt(studentId, 10);
  const resolvedCourseId = regRow ? regRow.course_id : parseInt(courseId, 10);
  const resolvedRegId = regRow ? regRow.id : null;
  if (!resolvedStudentId || !resolvedCourseId || !resolvedRegId) {
    return { ok: false, status: 400, message: 'Existing student and enrolled course are required.' };
  }

  const gate = validateCredentialIssuanceEligibility(resolvedRegId, normalizedType);
  if (!gate.ok) {
    return { ok: false, status: gate.status || 400, code: gate.code, message: gate.message };
  }

  const resolvedIssueDate = (issueDate && String(issueDate).trim()) ? String(issueDate).trim().slice(0, 10) : getTodayIST();
  const isInternProg = regRow && String(regRow.program_type || '').toLowerCase() === 'internship';
  const typeLabelMap = {
    project: 'Project Completion Certificate',
    offer_letter: 'Offer Letter',
    attendance: 'Attendance Certificate',
    completion: isInternProg ? 'Certificate of Internship' : 'Course Completion Certificate'
  };
  const resolvedTitle = (title && String(title).trim()) || `${(regRow && regRow.course_title) || 'Program'} - ${typeLabelMap[normalizedType]}`;

  let existing = resolvedRegId ? Certificate.findByRegistrationAndType(resolvedRegId, normalizedType) : null;
  if (!existing) {
    existing = db.prepare(`
      SELECT * FROM certificates
      WHERE student_id = ? AND course_id = ? AND COALESCE(type, 'completion') = ?
      ORDER BY id DESC LIMIT 1
    `).get(resolvedStudentId, resolvedCourseId, normalizedType);
  }

  let finalCode = (certCode && String(certCode).trim()) || (existing && existing.certificate_id) || generateCertificateId(db);
  // Prevent unique collision against a different certificate row
  const collision = db.prepare('SELECT id FROM certificates WHERE UPPER(TRIM(certificate_id)) = UPPER(TRIM(?))').get(finalCode);
  if (collision && (!existing || collision.id !== existing.id)) {
    finalCode = generateCertificateId(db);
  }

  const verifyUrl = buildVerifyUrl(finalCode, originUrl);
  const qrDataUrl = await QRCode.toDataURL(verifyUrl).catch(() => verifyUrl);
  const mergedMetadata = {
    ...(existing && existing.metadata ? (() => { try { return JSON.parse(existing.metadata); } catch (_) { return {}; } })() : {}),
    ...(metadata && typeof metadata === 'object' ? metadata : {}),
    certType: normalizedType,
    issuedFromGenerator: true,
    updatedAt: new Date().toISOString()
  };

  let certRow = existing ? Certificate.findById(existing.id) : null;
  if (!certRow) {
    certRow = Certificate.createDirectIssued({
      certificateId: finalCode,
      studentId: resolvedStudentId,
      courseId: resolvedCourseId,
      registrationId: resolvedRegId,
      type: normalizedType,
      title: resolvedTitle,
      issueDate: resolvedIssueDate,
      verificationUrl: verifyUrl,
      qrCode: qrDataUrl,
      approvedBy: adminUser ? adminUser.id : null,
      metadata: mergedMetadata
    });
  } else {
    db.prepare('UPDATE certificates SET title = ?, registration_id = COALESCE(registration_id, ?) WHERE id = ?')
      .run(resolvedTitle, resolvedRegId, certRow.id);
    certRow = Certificate.findById(certRow.id);
  }

  const draftForRender = {
    ...certRow,
    type: normalizedType,
    certificate_id: finalCode,
    verification_url: verifyUrl,
    issue_date: resolvedIssueDate
  };
  const artifacts = await ensureCertificateArtifacts(draftForRender, { forceRegenerate: true, docType: normalizedType });

  const updated = Certificate.approveAndIssue(certRow.id, {
    certificateId: finalCode,
    approvedBy: adminUser ? adminUser.id : null,
    pdfPath: artifacts.pdfUrl,
    pngPath: artifacts.pngUrl,
    verificationUrl: verifyUrl,
    qrCode: qrDataUrl,
    issueDate: resolvedIssueDate,
    metadata: mergedMetadata
  });

  if (req) {
    logAudit(req, {
      action: 'ISSUE_CREDENTIAL_GENERATOR',
      module: 'certificates',
      entityType: 'certificate',
      entityId: updated.id,
      newValues: { certificate_id: updated.certificate_id, type: normalizedType, student_id: resolvedStudentId, registration_id: resolvedRegId }
    });
  }

  Notification.notifyStudentByDbId(updated.student_id, {
    actorUserId: adminUser ? adminUser.id : null,
    actorName: 'Admin',
    eventType: 'certificate:issued',
    title: `${typeLabelMap[normalizedType]} Issued`,
    message: `Your ${typeLabelMap[normalizedType]} (${updated.certificate_id}) for "${updated.course_title}" has been sent to your course dashboard.`,
    targetUrl: `/student/courses/${updated.registration_id || ''}`
  });

  syncService.broadcast('certificate:issued', {
    id: updated.id,
    certificateId: updated.certificate_id,
    certType: normalizedType,
    studentId: updated.student_id,
    registrationId: updated.registration_id,
    courseId: updated.course_id,
    pdfPath: artifacts.pdfUrl,
    pngPath: artifacts.pngUrl,
    message: `${typeLabelMap[normalizedType]} (${updated.certificate_id}) sent to ${updated.student_name}.`
  });

  return { ok: true, certificate: updated, artifacts };
}

function holdCertificate(certId, reason, adminUser, req) {
  const existing = Certificate.findById(certId);
  if (!existing) return { ok: false, status: 404, message: 'Certificate not found.' };
  if (!reason || !String(reason).trim()) return { ok: false, status: 400, message: 'A hold reason is required.' };

  const updated = Certificate.hold(existing.id, { reason: String(reason).trim(), adminId: adminUser ? adminUser.id : null });

  if (req) {
    logAudit(req, {
      action: 'HOLD_CERTIFICATE',
      module: 'certificates',
      entityType: 'certificate',
      entityId: updated.id,
      newValues: { approval_status: 'on_hold', hold_reason: reason }
    });
  }

  Notification.notifyStudentByDbId(updated.student_id, {
    actorUserId: adminUser ? adminUser.id : null,
    actorName: 'Admin',
    eventType: 'certificate:hold',
    title: 'Certificate Placed On Hold',
    message: `Your certificate for "${updated.course_title}" was placed on hold: ${reason}`,
    targetUrl: `/student/courses/${updated.registration_id || ''}`
  });

  syncService.broadcast('certificate:hold', {
    id: updated.id,
    studentId: updated.student_id,
    registrationId: updated.registration_id,
    reason
  });

  return { ok: true, certificate: updated };
}

function rejectCertificate(certId, reason, adminUser, req) {
  const existing = Certificate.findById(certId);
  if (!existing) return { ok: false, status: 404, message: 'Certificate not found.' };
  if (!reason || !String(reason).trim()) return { ok: false, status: 400, message: 'A rejection reason is required.' };

  const updated = Certificate.reject(existing.id, { reason: String(reason).trim(), adminId: adminUser ? adminUser.id : null });

  if (req) {
    logAudit(req, {
      action: 'REJECT_CERTIFICATE',
      module: 'certificates',
      entityType: 'certificate',
      entityId: updated.id,
      newValues: { approval_status: 'rejected', rejected_reason: reason }
    });
  }

  Notification.notifyStudentByDbId(updated.student_id, {
    actorUserId: adminUser ? adminUser.id : null,
    actorName: 'Admin',
    eventType: 'certificate:rejected',
    title: 'Certificate Request Rejected',
    message: `Your certificate for "${updated.course_title}" was not approved: ${reason}`,
    targetUrl: `/student/courses/${updated.registration_id || ''}`
  });

  syncService.broadcast('certificate:rejected', {
    id: updated.id,
    studentId: updated.student_id,
    registrationId: updated.registration_id,
    reason
  });

  return { ok: true, certificate: updated };
}

function buildVerificationPublicPayload(certRow) {
  if (!certRow) return null;
  const isValid = certRow.status === 'issued' && certRow.approval_status === 'approved';
  let publicMeta = {};
  if (isValid && certRow.metadata) {
    try {
      const parsed = typeof certRow.metadata === 'string' ? JSON.parse(certRow.metadata) : certRow.metadata;
      if (parsed && typeof parsed === 'object') {
        const allowKeys = ['projectTitle', 'startDate', 'endDate', 'duration', 'desc', 'roleTitle', 'location', 'stipendAmount', 'signatoryName', 'month', 'days', 'trainer', 'fill100', 'certType'];
        allowKeys.forEach(k => {
          if (parsed[k] !== undefined && parsed[k] !== null) publicMeta[k] = parsed[k];
        });
      }
    } catch (_) {}
  }
  const certType = String(certRow.type || publicMeta.certType || 'completion').trim().toLowerCase();
  return {
    valid: isValid,
    certificate_id: certRow.certificate_id,
    type: certType,
    title: certRow.title || certRow.course_title,
    student_name: certRow.student_name,
    student_id: certRow.student_code,
    student_college: isValid ? (certRow.student_college || '') : undefined,
    student_department: isValid ? (certRow.student_department || '') : undefined,
    year_of_study: isValid ? (certRow.year_of_study || '') : undefined,
    course_title: certRow.course_title,
    program_type: certRow.program_type || certRow.course_category || 'training',
    category: certRow.course_category,
    batch_name: certRow.batch_name,
    trainer_name: isValid ? (certRow.trainer_name || '') : undefined,
    duration: certRow.course_duration,
    duration_days: isValid ? (certRow.duration_days || '') : undefined,
    start_date: isValid ? (certRow.start_date || '') : undefined,
    end_date: isValid ? (certRow.end_date || '') : undefined,
    issue_date: certRow.issue_date,
    status: certRow.status,
    approval_status: certRow.approval_status,
    metadata: isValid ? publicMeta : undefined,
    verification_url: certRow.verification_url || buildVerifyUrl(certRow.certificate_id)
  };
}

module.exports = {
  evaluateRegistrationEligibility,
  evaluateAndRequestApproval,
  validateCredentialIssuanceEligibility,
  approveCertificate,
  approveRegistrationDirect,
  issueCredentialFromGenerator,
  holdCertificate,
  rejectCertificate,
  ensureCertificateArtifacts,
  generateCertificatePdfBuffer,
  generateCertificatePngBuffer,
  buildVerificationPublicPayload,
  buildVerifyUrl
};
