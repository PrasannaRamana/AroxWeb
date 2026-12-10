const { getDb } = require('../config/database');
const path = require('path');
const fs = require('fs');
const Payment = require('../models/Payment');
const Registration = require('../models/Registration');
const paymentService = require('../services/paymentService');
const settingsService = require('../services/settingsService');
const upload = require('../middleware/upload');
const QRCode = require('qrcode');
const { generatePaymentId, generateInvoiceNumber, calculateGST } = require('../utils/helpers');
const logger = require('../utils/logger');

function resolveUploadedQrDiskPath(qrUrl) {
  if (!qrUrl) return null;
  const clean = String(qrUrl).split('?')[0].trim();
  const baseName = path.basename(clean);
  if (!baseName) return null;
  const candidates = [
    path.join(upload.baseUploadDir, 'qr', baseName),
    path.join(__dirname, '..', 'public', 'uploads', 'qr', baseName)
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const paymentController = {
  /**
   * GET /api/payments/config
   * Returns active UPI ID, payee name, uploaded custom QR image URL, and live QR endpoint URL
   */
  getConfig(req, res) {
    try {
      const cfg = settingsService.getPaymentSettings();
      const upiId = (cfg.upi_id || '').trim();
      const upiName = cfg.upi_name || 'AROX Tech Pvt. Ltd.';
      const customQrUrl = (cfg.qr_image_url || '').trim();
      const hasCustomQr = Boolean(resolveUploadedQrDiskPath(customQrUrl) || customQrUrl);
      const amount = parseFloat(req.query.amount) || 0;
      const note = (req.query.note || 'AROX Tech Course Fee').toString().slice(0, 60);
      let upiUri = upiId ? `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(upiName)}&cu=INR&tn=${encodeURIComponent(note)}` : '';
      if (upiUri && amount > 0) upiUri += `&am=${amount.toFixed(2)}`;
      const qrUrl = (hasCustomQr || upiId)
        ? `/api/payments/qr?${amount > 0 ? 'amount=' + encodeURIComponent(amount.toFixed(2)) + '&' : ''}note=${encodeURIComponent(note)}`
        : '';
      res.json({
        success: true,
        data: {
          ...cfg,
          upi_id: upiId,
          upi_name: upiName,
          upi_uri: upiUri,
          qr_image_url: customQrUrl,
          has_qr: Boolean(hasCustomQr || upiId),
          qr_url: qrUrl
        }
      });
    } catch (err) {
      logger.error('Payment config error:', err);
      res.status(500).json({ success: false, message: 'Failed to load payment configuration.' });
    }
  },

  /**
   * GET /api/payments/qr
   * Serves Admin-uploaded custom QR code image OR dynamically renders scannable UPI QR PNG
   */
  async generateQrPng(req, res) {
    try {
      const cfg = settingsService.getPaymentSettings();
      const customDiskPath = resolveUploadedQrDiskPath(cfg.qr_image_url);
      if (customDiskPath) {
        res.set('Cache-Control', 'no-cache, no-store, max-age=0');
        return res.sendFile(path.resolve(customDiskPath));
      }

      const upiId = (cfg.upi_id || '').trim();
      if (!upiId) {
        return res.status(404).json({ success: false, message: 'Merchant UPI ID or QR image is not configured.' });
      }
      const upiName = cfg.upi_name || 'AROX Tech Pvt. Ltd.';
      const amount = parseFloat(req.query.amount) || 0;
      const note = (req.query.note || 'AROX Tech Fee Payment').toString().slice(0, 60);

      let upiUri = `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(upiName)}&cu=INR&tn=${encodeURIComponent(note)}`;
      if (amount > 0) {
        upiUri += `&am=${amount.toFixed(2)}`;
      }

      const buffer = await QRCode.toBuffer(upiUri, {
        type: 'png',
        width: 320,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#0B1F3A',
          light: '#FFFFFF'
        }
      });

      res.set('Content-Type', 'image/png');
      res.set('Cache-Control', 'no-cache, no-store, max-age=0');
      res.send(buffer);
    } catch (err) {
      logger.error('QR generation error:', err);
      res.status(500).json({ success: false, message: 'Failed to generate UPI QR.' });
    }
  },

  /**
   * POST /api/payments/qr-image
   * Admin uploads a custom payment QR code image and syncs it across all panels
   */
  async uploadQrImage(req, res) {
    try {
      if (!req.file) {
        return res.status(400).json({ success: false, message: 'Please choose a QR code image file (PNG, JPG, WEBP).' });
      }

      const prevCfg = settingsService.getPaymentSettings();
      const oldDiskPath = resolveUploadedQrDiskPath(prevCfg.qr_image_url);
      const qrImageUrl = `/uploads/qr/${req.file.filename}`;

      const updatePayload = { qr_image_url: qrImageUrl };
      if (req.body && req.body.upi_id !== undefined && String(req.body.upi_id).trim()) {
        updatePayload.upi_id = String(req.body.upi_id).trim();
      }
      if (req.body && req.body.upi_name !== undefined && String(req.body.upi_name).trim()) {
        updatePayload.upi_name = String(req.body.upi_name).trim();
      }

      settingsService.updateSection('payment', updatePayload, req);

      if (oldDiskPath && path.resolve(oldDiskPath) !== path.resolve(req.file.path)) {
        try { fs.unlinkSync(oldDiskPath); } catch (_) {}
      }

      const syncService = require('../services/syncService');
      const { logAudit } = require('../services/auditService');
      logAudit(req, {
        action: 'UPLOAD_PAYMENT_QR',
        module: 'payments',
        entityType: 'settings',
        entityId: 'payment',
        newValues: { qr_image_url: qrImageUrl }
      });

      syncService.broadcast('payment:qr_updated', {
        qr_image_url: qrImageUrl,
        upi_id: updatePayload.upi_id || prevCfg.upi_id || '',
        upi_name: updatePayload.upi_name || prevCfg.upi_name || 'AROX Tech Pvt. Ltd.',
        message: 'Official payment QR code updated by Admin.'
      });
      syncService.broadcast('payment:updated', {
        qr_image_url: qrImageUrl,
        message: 'Payment QR code synced across all student pages.'
      });

      return res.json({
        success: true,
        message: 'Payment QR code uploaded and synced across Admin & Student portals.',
        data: settingsService.getPaymentSettings()
      });
    } catch (err) {
      logger.error('Upload QR image error:', err);
      return res.status(500).json({ success: false, message: 'Failed to upload QR code image.' });
    }
  },

  /**
   * DELETE /api/payments/qr-image
   * Admin removes custom uploaded QR code image (falls back to dynamic UPI QR if configured)
   */
  async deleteQrImage(req, res) {
    try {
      const prevCfg = settingsService.getPaymentSettings();
      const oldDiskPath = resolveUploadedQrDiskPath(prevCfg.qr_image_url);

      settingsService.updateSection('payment', { qr_image_url: '' }, req);
      if (oldDiskPath) {
        try { fs.unlinkSync(oldDiskPath); } catch (_) {}
      }

      const syncService = require('../services/syncService');
      const { logAudit } = require('../services/auditService');
      logAudit(req, {
        action: 'REMOVE_PAYMENT_QR',
        module: 'payments',
        entityType: 'settings',
        entityId: 'payment',
        oldValues: { qr_image_url: prevCfg.qr_image_url || null }
      });

      syncService.broadcast('payment:qr_updated', {
        qr_image_url: '',
        upi_id: prevCfg.upi_id || '',
        message: 'Custom payment QR image removed.'
      });
      syncService.broadcast('payment:updated', {
        qr_image_url: '',
        message: 'Custom payment QR image removed.'
      });

      return res.json({
        success: true,
        message: 'Custom QR code removed.',
        data: settingsService.getPaymentSettings()
      });
    } catch (err) {
      logger.error('Delete QR image error:', err);
      return res.status(500).json({ success: false, message: 'Failed to remove QR code image.' });
    }
  },
  /**
   * POST /api/payments
   * Process a mock payment
   */
  async processPayment(req, res) {
    try {
      const { registration_id, amount, payment_method, payment_type } = req.body;

      if (!registration_id || !amount) {
        return res.status(400).json({ success: false, message: 'registration_id and amount are required.' });
      }

      // Get registration
      const registration = Registration.findByRegistrationId(registration_id);
      if (!registration) {
        return res.status(404).json({ success: false, message: 'Registration not found.' });
      }

      // Process mock payment
      const result = await paymentService.processPayment({
        amount,
        method: payment_method,
        studentId: registration.student_id,
        registrationId: registration.id
      });

      if (!result.success) {
        return res.status(400).json({
          success: false,
          message: result.message
        });
      }

      // Calculate GST breakdown
      const gstInfo = calculateGST(amount);

      // Save payment record
      const payment = Payment.create({
        payment_id: result.paymentId,
        registration_id: registration.id,
        student_id: registration.student_id,
        amount: gstInfo.baseAmount,
        gst_amount: gstInfo.gstAmount,
        total_amount: amount,
        payment_method,
        payment_type: payment_type || 'full',
        transaction_id: result.transactionId,
        status: 'completed',
        invoice_number: result.invoiceNumber,
        paid_at: new Date().toISOString()
      });

      // Update registration payment status
      const newPaidAmount = (registration.paid_amount || 0) + amount;
      const newBalance = Math.max(0, (registration.total_amount || 0) - newPaidAmount);
      Registration.updatePayment(registration.id, newPaidAmount, newBalance);

      if (newBalance <= 0) {
        Registration.updateStatus(registration.id, 'active');
      }

      res.json({
        success: true,
        message: 'Payment processed successfully! ✅',
        data: {
          paymentId: result.paymentId,
          transactionId: result.transactionId,
          invoiceNumber: result.invoiceNumber,
          amount,
          gst: gstInfo.gstAmount,
          status: 'completed'
        }
      });
    } catch (error) {
      logger.error('Payment error:', error);
      res.status(500).json({ success: false, message: 'Payment processing failed.' });
    }
  },

  /**
   * POST /api/payments/submit-proof
   * Student uploads payment screenshot and transaction ID for verification
   */
  async submitProof(req, res) {
    try {
      const { registration_id, amount, payment_method, transaction_id, proof_type, notes, payment_date } = req.body;
      const db = getDb();

      if (!req.user) {
        return res.status(401).json({ success: false, message: 'Authentication required to submit payment proof.' });
      }

      if (!registration_id) {
        return res.status(400).json({ success: false, message: 'registration_id is required.' });
      }

      // Find non-deleted registration by ID (number or registration_id string)
      let reg = null;
      if (!isNaN(registration_id) && Number.isInteger(Number(registration_id))) {
        reg = db.prepare('SELECT * FROM registrations WHERE id = ? AND deleted_at IS NULL').get(parseInt(registration_id, 10));
      }
      if (!reg) {
        reg = db.prepare('SELECT * FROM registrations WHERE registration_id = ? AND deleted_at IS NULL').get(String(registration_id));
      }

      if (!reg) {
        return res.status(404).json({ success: false, message: 'Registration record not found.' });
      }

      // Enforce ownership for students (IDOR protection); only student owner or admin/super_admin allowed
      if (req.user.role === 'student') {
        const ownStudent = db.prepare('SELECT id FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
        if (!ownStudent || reg.student_id !== ownStudent.id) {
          return res.status(403).json({ success: false, message: 'Access denied. You can only submit proof for your own registration.' });
        }
      } else if (!['admin', 'super_admin'].includes(req.user.role)) {
        return res.status(403).json({ success: false, message: 'Only the enrolled student or an admin can submit payment proof.' });
      }

      const rawAmount = amount !== undefined && amount !== '' ? parseFloat(amount) : (parseFloat(reg.balance_amount) || parseFloat(reg.total_amount) || 0);
      if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
        return res.status(400).json({ success: false, message: 'A valid positive payment amount is required.' });
      }
      if (Number(reg.total_amount || 0) > 0) {
        const currentBal = Number(reg.balance_amount || 0);
        if (currentBal <= 0) {
          return res.status(400).json({ success: false, message: 'Fee balance for this enrollment is already paid in full.' });
        }
        if (rawAmount > currentBal) {
          return res.status(400).json({ success: false, message: `Payment amount (₹${rawAmount}) exceeds outstanding balance (₹${currentBal}).` });
        }
      }

      const dupCheck = Payment.assertNoDuplicateUtr(db, transaction_id);
      if (dupCheck.duplicate) {
        return res.status(409).json({
          success: false,
          message: `Transaction / UTR reference "${dupCheck.cleanTxn}" has already been submitted (${dupCheck.existing.payment_id}).`
        });
      }

      const receiptPath = req.file ? `/uploads/receipts/${req.file.filename}` : null;
      const parsedAmount = rawAmount;
      const paymentId = generatePaymentId();
      const invoiceNumber = generateInvoiceNumber();
      const gstInfo = calculateGST(parsedAmount);
      const validPaidDate = payment_date && /^\d{4}-\d{2}-\d{2}$/.test(String(payment_date).trim())
        ? String(payment_date).trim()
        : null;

      // Always insert as 'pending'; never accept verification status from client
      db.prepare(`
        INSERT INTO payments (
          payment_id, registration_id, student_id, amount, gst_amount, total_amount,
          payment_method, payment_type, transaction_id, status, invoice_number, receipt_path, notes,
          entry_type, created_by, paid_at, created_at
        ) VALUES (
          @payment_id, @registration_id, @student_id, @amount, @gst_amount, @total_amount,
          @payment_method, @payment_type, @transaction_id, 'pending', @invoice_number, @receipt_path, @notes,
          'payment', @created_by, COALESCE(@paid_at, CURRENT_TIMESTAMP), CURRENT_TIMESTAMP
        )
      `).run({
        payment_id: paymentId,
        registration_id: reg.id,
        student_id: reg.student_id,
        amount: gstInfo.baseAmount,
        gst_amount: gstInfo.gstAmount,
        total_amount: parsedAmount,
        payment_method: payment_method || 'upi',
        payment_type: parsedAmount >= (reg.total_amount || 0) ? 'full' : 'advance',
        transaction_id: transaction_id || 'PENDING-VERIFICATION',
        invoice_number: invoiceNumber,
        receipt_path: receiptPath,
        notes: proof_type ? `[${proof_type}] ${notes || 'Submitted via Student Portal'}` : (notes || 'Submitted via Student Portal for Verification'),
        created_by: req.user ? req.user.id : null,
        paid_at: validPaidDate ? `${validPaidDate} 12:00:00` : null
      });

      const { logAudit } = require('../services/auditService');
      logAudit(req, {
        action: 'SUBMIT_PAYMENT_PROOF',
        module: 'payments',
        entityType: 'payment',
        entityId: paymentId,
        newValues: { registration_id: reg.id, student_id: reg.student_id, amount: parsedAmount, transaction_id, status: 'pending' }
      });

      // Update registration notes to indicate pending verification
      try {
        db.prepare(`
          UPDATE registrations 
          SET notes = coalesce(notes || ' | ', '') || 'Payment proof submitted (UTR: ' || @utr || ')'
          WHERE id = @id
        `).run({ utr: transaction_id || 'N/A', id: reg.id });
      } catch (e) {
        logger.warn('Could not update registration notes:', e.message);
      }

      logger.info(`Payment proof submitted: ${paymentId} for registration ${reg.registration_id} by student ${reg.student_id}`);

      try { require('../config/database').flushDbToDisk(); } catch (_) {}

      // Broadcast Triangular Sync event
      const syncService = require('../services/syncService');
      syncService.broadcast('payment:created', {
        paymentId,
        studentId: reg.student_id,
        amount: parsedAmount,
        message: `New payment proof of ₹${parsedAmount.toLocaleString('en-IN')} submitted by student.`
      });

      const Notification = require('../models/Notification');
      Notification.notifyAdmins({
        actorUserId: req.user ? req.user.id : null,
        actorName: req.user ? `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() : 'Student',
        eventType: 'payment:created',
        title: 'Payment Proof Submitted',
        message: `New payment proof of ₹${parsedAmount.toLocaleString('en-IN')} submitted for verification.`,
        targetUrl: '/admin/payments'
      });

      res.json({
        success: true,
        message: 'Payment screenshot submitted successfully! Our admin team will verify it shortly. ✅',
        data: {
          paymentId,
          transactionId: transaction_id,
          receiptPath,
          status: 'pending'
        }
      });
    } catch (error) {
      logger.error('Payment proof submission error:', error);
      res.status(500).json({ success: false, message: 'Failed to submit payment proof. ' + error.message });
    }
  },

  /**
   * POST /api/payments/submit-proof-split
   * Student submits one UPI/bank payment proof atomically allocated across multiple enrolled courses
   */
  async submitProofSplit(req, res) {
    try {
      const db = getDb();
      if (!req.user) {
        return res.status(401).json({ success: false, message: 'Authentication required.' });
      }

      let allocations = req.body.allocations;
      if (typeof allocations === 'string') {
        try { allocations = JSON.parse(allocations); } catch (_) { allocations = []; }
      }
      if (!Array.isArray(allocations) || allocations.length === 0) {
        return res.status(400).json({ success: false, message: 'Provide at least one course allocation with a positive amount.' });
      }

      const { payment_method, transaction_id, proof_type, notes, payment_date } = req.body;
      const dupCheck = Payment.assertNoDuplicateUtr(db, transaction_id);
      if (dupCheck.duplicate) {
        return res.status(409).json({
          success: false,
          message: `Transaction / UTR reference "${dupCheck.cleanTxn}" has already been submitted (${dupCheck.existing.payment_id}).`
        });
      }

      const ownStudent = req.user.role === 'student'
        ? db.prepare('SELECT id FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id)
        : null;
      if (req.user.role === 'student' && !ownStudent) {
        return res.status(404).json({ success: false, message: 'Student profile not found.' });
      }

      const validated = [];
      let targetStudentId = ownStudent ? ownStudent.id : null;
      const seenRegIds = new Set();

      for (const item of allocations) {
        const rawKey = item && (item.registration_id || item.id);
        const amt = Number(item && item.amount);
        if (!rawKey || !Number.isFinite(amt) || amt <= 0) {
          return res.status(400).json({ success: false, message: 'Every course allocation requires a registration ID and positive amount.' });
        }
        const reg = (!isNaN(rawKey) && Number.isInteger(Number(rawKey)))
          ? db.prepare('SELECT * FROM registrations WHERE id = ? AND deleted_at IS NULL').get(parseInt(rawKey, 10))
          : db.prepare('SELECT * FROM registrations WHERE registration_id = ? AND deleted_at IS NULL').get(String(rawKey));
        if (!reg) {
          return res.status(404).json({ success: false, message: `Enrollment "${rawKey}" not found.` });
        }
        if (seenRegIds.has(reg.id)) {
          return res.status(400).json({ success: false, message: 'Duplicate course enrollment in split allocation.' });
        }
        seenRegIds.add(reg.id);

        if (req.user.role === 'student' && reg.student_id !== ownStudent.id) {
          return res.status(403).json({ success: false, message: 'Access denied on another student registration.' });
        }
        if (targetStudentId && reg.student_id !== targetStudentId) {
          return res.status(400).json({ success: false, message: 'All split allocations must belong to the same student.' });
        }
        targetStudentId = reg.student_id;

        if (Number(reg.total_amount || 0) > 0) {
          const curBal = Number(reg.balance_amount || 0);
          if (curBal <= 0) {
            return res.status(400).json({ success: false, message: `Enrollment #${reg.registration_id} is already paid in full.` });
          }
          if (amt > curBal) {
            return res.status(400).json({ success: false, message: `Allocation ₹${amt} exceeds balance ₹${curBal} on #${reg.registration_id}.` });
          }
        }
        validated.push({ reg, amount: Number(amt.toFixed(2)) });
      }

      const receiptPath = req.file ? `/uploads/receipts/${req.file.filename}` : null;
      const allocGroupId = 'ALLOC-' + Date.now().toString(36).toUpperCase() + '-' + Math.floor(100 + Math.random() * 899);
      const validPaidDate = payment_date && /^\d{4}-\d{2}-\d{2}$/.test(String(payment_date).trim())
        ? `${String(payment_date).trim()} 12:00:00`
        : null;
      const baseNote = proof_type ? `[${proof_type}] ${notes || 'Multi-course split payment proof'}` : (notes || 'Multi-course split payment proof');
      const createdIds = [];
      let totalSplitAmount = 0;

      const tx = db.transaction(() => {
        for (const entry of validated) {
          const payCode = generatePaymentId();
          const invCode = generateInvoiceNumber();
          const gstInfo = calculateGST(entry.amount);
          totalSplitAmount += entry.amount;

          db.prepare(`
            INSERT INTO payments (
              payment_id, registration_id, student_id, amount, gst_amount, total_amount,
              payment_method, payment_type, transaction_id, status, invoice_number, receipt_path, notes,
              entry_type, allocation_group_id, reason, created_by, paid_at, created_at
            ) VALUES (
              @payment_id, @registration_id, @student_id, @amount, @gst_amount, @total_amount,
              @payment_method, @payment_type, @transaction_id, 'pending', @invoice_number, @receipt_path, @notes,
              'payment', @allocation_group_id, @reason, @created_by, COALESCE(@paid_at, CURRENT_TIMESTAMP), CURRENT_TIMESTAMP
            )
          `).run({
            payment_id: payCode,
            registration_id: entry.reg.id,
            student_id: entry.reg.student_id,
            amount: gstInfo.baseAmount,
            gst_amount: gstInfo.gstAmount,
            total_amount: entry.amount,
            payment_method: payment_method || 'upi',
            payment_type: entry.amount >= (entry.reg.total_amount || 0) ? 'full' : 'advance',
            transaction_id: transaction_id || 'PENDING-VERIFICATION',
            invoice_number: invCode,
            receipt_path: receiptPath,
            notes: `${baseNote} (Split Group: ${allocGroupId})`,
            allocation_group_id: allocGroupId,
            reason: `Split allocation across ${validated.length} courses (${allocGroupId})`,
            created_by: req.user.id,
            paid_at: validPaidDate
          });
          createdIds.push(payCode);
        }
      });
      tx();
      try { require('../config/database').flushDbToDisk(); } catch (_) {}

      const { logAudit } = require('../services/auditService');
      logAudit(req, {
        action: 'SUBMIT_SPLIT_PAYMENT_PROOF',
        module: 'payments',
        entityType: 'payment_split',
        entityId: allocGroupId,
        newValues: { allocationGroupId: allocGroupId, totalSplitAmount, paymentIds: createdIds, transaction_id }
      });

      const syncService = require('../services/syncService');
      syncService.broadcast('payment:created', {
        allocationGroupId: allocGroupId,
        studentId: targetStudentId,
        amount: totalSplitAmount,
        message: `Multi-course split payment proof of ₹${totalSplitAmount.toLocaleString('en-IN')} (${validated.length} courses) submitted.`
      });

      const Notification = require('../models/Notification');
      Notification.notifyAdmins({
        actorUserId: req.user.id,
        actorName: `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || 'Student',
        eventType: 'payment:created',
        title: 'Split Payment Proof Submitted',
        message: `Multi-course payment proof totaling ₹${totalSplitAmount.toLocaleString('en-IN')} (${validated.length} enrollments) needs verification.`,
        targetUrl: '/admin/payments'
      });

      res.json({
        success: true,
        message: `Split payment proof across ${validated.length} courses submitted for verification!`,
        data: { allocationGroupId: allocGroupId, paymentIds: createdIds, totalAmount: totalSplitAmount, status: 'pending' }
      });
    } catch (error) {
      logger.error('Split payment proof error:', error);
      res.status(500).json({ success: false, message: 'Failed to submit split proof: ' + error.message });
    }
  },

  /**
   * PUT /api/payments/:id
   * Allows updating ONLY unconfirmed ('pending' / 'failed') draft proofs; confirmed rows are immutable!
   */
  async updatePayment(req, res) {
    try {
      const { id } = req.params;
      const { amount, status, payment_method, transaction_id, notes } = req.body;
      const db = getDb();
      const user = req.user;
      const syncService = require('../services/syncService');
      const { logAudit } = require('../services/auditService');

      let payment = null;
      if (!isNaN(id) && Number.isInteger(Number(id))) {
        payment = db.prepare('SELECT * FROM payments WHERE id = ? AND deleted_at IS NULL').get(parseInt(id, 10));
      }
      if (!payment) {
        payment = db.prepare('SELECT * FROM payments WHERE payment_id = ? AND deleted_at IS NULL').get(String(id));
      }

      if (!payment) {
        return res.status(404).json({ success: false, message: 'Payment record not found.' });
      }

      // IMMUTABLE LEDGER GUARD: Confirmed / verified payments CANNOT be altered in place!
      if (['completed', 'verified'].includes(String(payment.status || '').toLowerCase())) {
        return res.status(409).json({
          success: false,
          code: 'PAYMENT_IMMUTABLE',
          message: `Payment #${payment.payment_id} is already verified/completed and cannot be overwritten in place. Create an Adjustment or Reversal entry instead.`
        });
      }

      if (transaction_id && String(transaction_id).trim() !== String(payment.transaction_id || '').trim()) {
        const dup = Payment.assertNoDuplicateUtr(db, transaction_id, payment.id, payment.allocation_group_id || null);
        if (dup.duplicate) {
          return res.status(409).json({
            success: false,
            message: `Transaction / UTR reference "${dup.cleanTxn}" already exists (${dup.existing.payment_id}).`
          });
        }
      }

      const oldValues = { ...payment };
      const newAmount = amount !== undefined ? parseFloat(amount) : payment.total_amount;
      const newStatus = status || payment.status;
      const gstInfo = calculateGST(newAmount);

      const verifierName = user ? `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.email : 'Staff';
      const isVerified = (newStatus === 'completed' || newStatus === 'verified');

      const tx = db.transaction(() => {
        db.prepare(`
          UPDATE payments 
          SET total_amount = @total_amount,
              amount = @amount,
              gst_amount = @gst_amount,
              status = @status,
              payment_method = coalesce(@payment_method, payment_method),
              transaction_id = coalesce(@transaction_id, transaction_id),
              notes = coalesce(@notes, notes),
              verified_by = @verified_by,
              verified_by_name = @verified_by_name,
              verified_at = @verified_at,
              paid_at = @paid_at
          WHERE id = @id
        `).run({
          total_amount: newAmount,
          amount: gstInfo.baseAmount,
          gst_amount: gstInfo.gstAmount,
          status: newStatus,
          payment_method: payment_method || null,
          transaction_id: transaction_id || null,
          notes: notes || null,
          verified_by: isVerified ? (user ? user.id : null) : payment.verified_by,
          verified_by_name: isVerified ? verifierName : payment.verified_by_name,
          verified_at: isVerified ? (payment.verified_at || new Date().toISOString()) : null,
          paid_at: isVerified ? (payment.paid_at || new Date().toISOString()) : payment.paid_at,
          id: payment.id
        });

        Payment.recalculateRegistrationTotals(db, payment.registration_id);
      });

      tx();
      try { require('../config/database').flushDbToDisk(); } catch (_) {}

      if (isVerified) {
        try {
          require('../services/certificateService').evaluateAndRequestApproval(payment.registration_id, user ? user.id : null);
        } catch (_) {}
      }

      // Log audit
      logAudit(req, {
        action: 'UPDATE_PAYMENT',
        module: 'payments',
        entityType: 'payment',
        entityId: payment.id,
        oldValues,
        newValues: { total_amount: newAmount, status: newStatus, verified_by_name: verifierName }
      });

      // Broadcast Triangular Sync event to Admin, Employee, and Student
      syncService.broadcast('payment:updated', {
        paymentId: payment.payment_id,
        studentId: payment.student_id,
        amount: newAmount,
        status: newStatus,
        verifiedBy: verifierName,
        message: `Payment #${payment.payment_id} updated: ₹${newAmount.toLocaleString('en-IN')} (${newStatus}) by ${verifierName}.`
      });

      const Notification = require('../models/Notification');
      Notification.notifyStudentByDbId(payment.student_id, {
        actorUserId: user ? user.id : null,
        actorName: verifierName,
        eventType: 'payment:updated',
        title: 'Payment Updated',
        message: `Your payment #${payment.payment_id} (₹${Number(newAmount || 0).toLocaleString('en-IN')}) status is now ${newStatus}.`,
        targetUrl: '/student/payments'
      });

      res.json({
        success: true,
        message: 'Payment updated and synced successfully across all panels! ✅',
        data: {
          id: payment.id,
          paymentId: payment.payment_id,
          amount: newAmount,
          status: newStatus,
          verifiedBy: verifierName
        }
      });
    } catch (error) {
      logger.error('Payment update error:', error);
      res.status(500).json({ success: false, message: 'Failed to update payment: ' + error.message });
    }
  },

  /**
   * POST /api/payments/:id/verify
   * Admin or Employee approves or rejects a payment proof
   */
  async verifyPayment(req, res) {
    try {
      const { id } = req.params;
      const { status, admin_notes } = req.body; // status: 'completed' or 'failed'
      const db = getDb();
      const user = req.user;
      const syncService = require('../services/syncService');
      const { logAudit } = require('../services/auditService');

      if (!status || !['completed', 'failed'].includes(status)) {
        return res.status(400).json({ success: false, message: 'Valid status (completed or failed) is required.' });
      }

      let payment = null;
      if (!isNaN(id) && Number.isInteger(Number(id))) {
        payment = db.prepare('SELECT * FROM payments WHERE id = ?').get(parseInt(id, 10));
      }
      if (!payment) {
        payment = db.prepare('SELECT * FROM payments WHERE payment_id = ?').get(String(id));
      }

      if (!payment) {
        return res.status(404).json({ success: false, message: 'Payment record not found.' });
      }

      const verifierName = user ? `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.email : 'Staff';
      const verifierId = user ? user.id : null;
      const oldValues = { ...payment };

      if (status === 'completed') {
        const regCheck = db.prepare('SELECT id, total_amount, paid_amount, balance_amount FROM registrations WHERE id = ?').get(payment.registration_id);
        if (regCheck && Number(regCheck.total_amount || 0) > 0) {
          const currentBal = Math.max(0, Number(regCheck.total_amount || 0) - Number(regCheck.paid_amount || 0));
          if (currentBal <= 0) {
            return res.status(400).json({ success: false, message: 'All fees are already paid for this student enrollment.' });
          }
          if (Number(payment.total_amount || 0) > currentBal) {
            return res.status(400).json({
              success: false,
              message: `Payment amount (₹${Number(payment.total_amount || 0)}) exceeds remaining balance (₹${currentBal}) on fixed course fee (₹${regCheck.total_amount}).`
            });
          }
        }
        if (String(payment.status || '').toLowerCase() === 'failed') {
          const dupCheck = Payment.assertNoDuplicateUtr(db, payment.transaction_id, payment.id, payment.allocation_group_id || null);
          if (dupCheck.duplicate) {
            return res.status(409).json({
              success: false,
              message: `Cannot re-approve: UTR "${dupCheck.cleanTxn}" is already active on ${dupCheck.existing.payment_id}.`
            });
          }
        }
        const tx = db.transaction(() => {
          db.prepare(`
            UPDATE payments 
            SET status = 'completed', 
                paid_at = CURRENT_TIMESTAMP, 
                verified_by = @verified_by,
                verified_by_name = @verified_by_name,
                verified_at = CURRENT_TIMESTAMP,
                notes = coalesce(notes || ' | ', '') || @admin_notes
            WHERE id = @id
          `).run({ 
            id: payment.id, 
            verified_by: verifierId,
            verified_by_name: verifierName,
            admin_notes: admin_notes ? `Verified by ${verifierName}: ${admin_notes}` : `Verified by ${verifierName}` 
          });

          Payment.recalculateRegistrationTotals(db, payment.registration_id);
          const reg = db.prepare('SELECT course_id FROM registrations WHERE id = ?').get(payment.registration_id);
          if (reg) {
            try {
              db.prepare(`
                UPDATE courses 
                SET total_enrolled = (SELECT COUNT(*) FROM registrations WHERE course_id = @courseId AND status IN ('confirmed', 'active', 'completed'))
                WHERE id = @courseId
              `).run({ courseId: reg.course_id });
            } catch (e) {
              logger.warn('Could not update course enrollment count:', e.message);
            }
          }
        });

        tx();
        try { require('../config/database').flushDbToDisk(); } catch (_) {}

        // Audit log
        logAudit(req, {
          action: 'VERIFY_PAYMENT',
          module: 'payments',
          entityType: 'payment',
          entityId: payment.id,
          oldValues,
          newValues: { status: 'completed', verified_by: verifierId, verified_by_name: verifierName }
        });

        // Triangular Sync broadcast
        syncService.broadcast('payment:verified', {
          paymentId: payment.payment_id,
          studentId: payment.student_id,
          amount: payment.total_amount,
          verifiedBy: verifierName,
          status: 'completed',
          message: `Payment of ₹${Number(payment.total_amount || 0).toLocaleString('en-IN')} verified by ${verifierName}.`
        });

        const Notification = require('../models/Notification');
        Notification.notifyStudentByDbId(payment.student_id, {
          actorUserId: verifierId,
          actorName: verifierName,
          eventType: 'payment:verified',
          title: 'Payment Verified',
          message: `Your payment of ₹${Number(payment.total_amount || 0).toLocaleString('en-IN')} was approved by ${verifierName}.`,
          targetUrl: '/student/payments'
        });

        try {
          require('../services/certificateService').evaluateAndRequestApproval(payment.registration_id, verifierId);
        } catch (_) {}

        logger.info(`Payment ${payment.payment_id} approved by ${verifierName}.`);
        return res.json({ success: true, message: `Payment approved and verified by ${verifierName}! 🎉` });
      } else {
        if (['completed', 'verified'].includes(String(payment.status || '').toLowerCase())) {
          return res.status(409).json({
            success: false,
            code: 'PAYMENT_IMMUTABLE',
            message: 'Completed payments are immutable ledger records and cannot be rejected directly. Use Reversal instead.'
          });
        }
        // Reject pending payment proof
        db.prepare(`
          UPDATE payments 
          SET status = 'failed', 
              verified_by = @verified_by,
              verified_by_name = @verified_by_name,
              verified_at = CURRENT_TIMESTAMP,
              notes = coalesce(notes || ' | ', '') || @admin_notes
          WHERE id = @id
        `).run({ 
          id: payment.id, 
          verified_by: verifierId,
          verified_by_name: verifierName,
          admin_notes: admin_notes ? `Rejected by ${verifierName}: ${admin_notes}` : `Rejected by ${verifierName}` 
        });
        try { require('../config/database').flushDbToDisk(); } catch (_) {}

        // Audit log
        logAudit(req, {
          action: 'REJECT_PAYMENT',
          module: 'payments',
          entityType: 'payment',
          entityId: payment.id,
          oldValues,
          newValues: { status: 'failed', verified_by_name: verifierName }
        });

        // Triangular Sync broadcast
        syncService.broadcast('payment:updated', {
          paymentId: payment.payment_id,
          studentId: payment.student_id,
          status: 'failed',
          verifiedBy: verifierName,
          message: `Payment #${payment.payment_id} marked as failed by ${verifierName}.`
        });

        const Notification = require('../models/Notification');
        Notification.notifyStudentByDbId(payment.student_id, {
          actorUserId: verifierId,
          actorName: verifierName,
          eventType: 'payment:updated',
          title: 'Payment Proof Needs Action',
          message: `Your payment #${payment.payment_id} was marked as rejected by ${verifierName}. Please re-submit.`,
          targetUrl: '/student/payments'
        });

        logger.info(`Payment ${payment.payment_id} rejected by ${verifierName}.`);
        return res.json({ success: true, message: 'Payment rejected. Student will need to re-submit proof.' });
      }
    } catch (error) {
      logger.error('Payment verification error:', error);
      res.status(500).json({ success: false, message: 'Failed to verify payment: ' + error.message });
    }
  },

  /**
   * POST /api/payments/:id/adjust
   * Audited Adjustment or Full Reversal linked to original immutable payment transaction
   */
  async adjustOrReversePayment(req, res) {
    try {
      const { id } = req.params;
      const { mode = 'adjustment', delta_amount, reason, payment_method, notes } = req.body;
      const db = getDb();
      const user = req.user;
      const syncService = require('../services/syncService');
      const { logAudit } = require('../services/auditService');

      const cleanReason = String(reason || notes || '').trim();
      if (!cleanReason) {
        return res.status(400).json({ success: false, message: 'An explicit audit reason is required for payment Adjustment or Reversal.' });
      }

      const payment = (!isNaN(id) && Number.isInteger(Number(id)))
        ? db.prepare('SELECT * FROM payments WHERE id = ? AND deleted_at IS NULL').get(parseInt(id, 10))
        : db.prepare('SELECT * FROM payments WHERE payment_id = ? AND deleted_at IS NULL').get(String(id));

      if (!payment) {
        return res.status(404).json({ success: false, message: 'Original payment transaction not found.' });
      }
      if (!['completed', 'verified'].includes(String(payment.status || '').toLowerCase())) {
        return res.status(400).json({ success: false, message: 'Only verified/completed payments can be adjusted or reversed.' });
      }

      const adjMode = String(mode || 'adjustment').toLowerCase();
      if (!['reversal', 'adjustment'].includes(adjMode)) {
        return res.status(400).json({ success: false, message: 'mode must be either "reversal" or "adjustment".' });
      }

      let signedTotal = 0;
      let signedBase = 0;
      let signedGst = 0;

      if (adjMode === 'reversal') {
        const alreadyReversed = db.prepare(`
          SELECT id, payment_id FROM payments
          WHERE reversed_payment_id = ? AND deleted_at IS NULL AND status IN ('completed', 'verified')
          LIMIT 1
        `).get(payment.id);
        if (alreadyReversed) {
          return res.status(409).json({
            success: false,
            message: `Payment #${payment.payment_id} has already been reversed (${alreadyReversed.payment_id}).`
          });
        }
        signedTotal = -Math.abs(Number(payment.total_amount || payment.amount || 0));
        signedBase = -Math.abs(Number(payment.amount || payment.total_amount || 0));
        signedGst = -Math.abs(Number(payment.gst_amount || 0));
      } else {
        const parsedDelta = Number(delta_amount);
        if (!Number.isFinite(parsedDelta) || parsedDelta === 0) {
          return res.status(400).json({ success: false, message: 'Non-zero numeric delta_amount is required for adjustment.' });
        }
        const netPaidRow = db.prepare(`
          SELECT COALESCE(SUM(total_amount), 0) AS net_paid
          FROM payments WHERE registration_id = ? AND deleted_at IS NULL AND status IN ('completed', 'verified')
        `).get(payment.registration_id);
        const currentNet = Number(netPaidRow ? netPaidRow.net_paid : 0);
        if (currentNet + parsedDelta < 0) {
          return res.status(400).json({
            success: false,
            message: `Adjustment (₹${parsedDelta}) would make net paid negative (current net paid: ₹${currentNet}).`
          });
        }
        if (parsedDelta > 0) {
          const regCap = db.prepare('SELECT total_amount FROM registrations WHERE id = ?').get(payment.registration_id);
          if (regCap && Number(regCap.total_amount || 0) > 0 && (currentNet + parsedDelta) > Number(regCap.total_amount)) {
            return res.status(400).json({
              success: false,
              message: `Adjustment (+₹${parsedDelta}) would make net paid (₹${currentNet + parsedDelta}) exceed student's fixed course fee (₹${regCap.total_amount}).`
            });
          }
        }
        signedTotal = Number(parsedDelta.toFixed(2));
        signedBase = signedTotal;
        signedGst = 0;
      }

      const verifierName = `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.email || 'Admin';
      const ledgerCode = generatePaymentId();
      const invCode = generateInvoiceNumber();
      const txnRef = (adjMode === 'reversal' ? 'REV-' : 'ADJ-') +
        String(payment.transaction_id || payment.payment_id).replace(/[^A-Z0-9-]/gi, '').slice(0, 14) + '-' +
        Date.now().toString().slice(-4);

      let createdRow = null;
      let regTotals = null;

      const tx = db.transaction(() => {
        const ins = db.prepare(`
          INSERT INTO payments (
            payment_id, registration_id, student_id, amount, gst_amount, total_amount,
            payment_method, payment_type, transaction_id, status, invoice_number, notes,
            verified_by, verified_by_name, verified_at, paid_at, created_at,
            entry_type, parent_transaction_id, reversed_payment_id, allocation_group_id, reason, created_by
          ) VALUES (
            @payment_id, @registration_id, @student_id, @amount, @gst_amount, @total_amount,
            @payment_method, @payment_type, @transaction_id, 'completed', @invoice_number, @notes,
            @verified_by, @verified_by_name, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP,
            @entry_type, @parent_transaction_id, @reversed_payment_id, @allocation_group_id, @reason, @created_by
          )
        `).run({
          payment_id: ledgerCode,
          registration_id: payment.registration_id,
          student_id: payment.student_id,
          amount: signedBase,
          gst_amount: signedGst,
          total_amount: signedTotal,
          payment_method: payment_method || payment.payment_method || 'upi',
          payment_type: adjMode === 'reversal' ? 'refund' : (signedTotal < 0 ? 'refund' : 'advance'),
          transaction_id: txnRef,
          invoice_number: invCode,
          notes: `[${adjMode.toUpperCase()} of ${payment.payment_id}] ${cleanReason}`,
          verified_by: user.id,
          verified_by_name: verifierName,
          entry_type: adjMode,
          parent_transaction_id: payment.id,
          reversed_payment_id: adjMode === 'reversal' ? payment.id : null,
          allocation_group_id: payment.allocation_group_id || null,
          reason: cleanReason,
          created_by: user.id
        });
        createdRow = db.prepare('SELECT * FROM payments WHERE id = ?').get(ins.lastInsertRowid);
        regTotals = Payment.recalculateRegistrationTotals(db, payment.registration_id);
      });
      tx();
      try { require('../config/database').flushDbToDisk(); } catch (_) {}

      logAudit(req, {
        action: adjMode === 'reversal' ? 'ADMIN_REVERSE_PAYMENT' : 'ADMIN_ADJUST_PAYMENT',
        module: 'payments',
        entityType: 'payment',
        entityId: createdRow.id,
        oldValues: { originalPaymentId: payment.payment_id, originalAmount: payment.total_amount },
        newValues: { ledgerCode, mode: adjMode, delta: signedTotal, reason: cleanReason, regTotals }
      });

      syncService.broadcast('payment:updated', {
        paymentId: ledgerCode,
        parentPaymentId: payment.payment_id,
        studentId: payment.student_id,
        amount: signedTotal,
        entryType: adjMode,
        status: 'completed',
        message: `${adjMode === 'reversal' ? 'Reversal' : 'Adjustment'} of ₹${signedTotal.toLocaleString('en-IN')} linked to #${payment.payment_id}.`
      });

      const Notification = require('../models/Notification');
      Notification.notifyStudentByDbId(payment.student_id, {
        actorUserId: user.id,
        actorName: verifierName,
        eventType: 'payment:updated',
        title: adjMode === 'reversal' ? 'Payment Reversal Logged' : 'Payment Ledger Adjustment',
        message: `Admin logged a ${adjMode} (${signedTotal >= 0 ? '+' : ''}₹${signedTotal.toLocaleString('en-IN')}) on payment #${payment.payment_id}: ${cleanReason}`,
        targetUrl: '/student/payments'
      });

      res.status(201).json({
        success: true,
        message: `${adjMode === 'reversal' ? 'Reversal' : 'Adjustment'} entry recorded immutably (${ledgerCode}).`,
        data: { entry: createdRow, registrationTotals: regTotals }
      });
    } catch (error) {
      logger.error('Adjust/reverse payment error:', error);
      res.status(500).json({ success: false, message: 'Failed to process payment adjustment: ' + error.message });
    }
  },

  /**
   * DELETE /api/payments/:id
   * Payments are immutable financial ledger records and must NEVER be deleted
   */
  preventDelete(req, res) {
    return res.status(403).json({
      success: false,
      code: 'PAYMENT_IMMUTABLE',
      message: 'Payment ledger transactions are immutable and cannot be deleted. Create an Adjustment or Reversal entry instead.'
    });
  },

  /**
   * POST /api/payments/admin-record
   * Admin records a direct / offline / UPI payment on behalf of a student
   */
  async adminRecordPayment(req, res) {
    try {
      const { registration_id, amount, payment_method, transaction_id, status, notes, reason } = req.body;
      const db = getDb();
      const syncService = require('../services/syncService');
      const { logAudit } = require('../services/auditService');

      const parsedAmount = parseFloat(amount);
      if (!registration_id || isNaN(parsedAmount) || parsedAmount <= 0) {
        return res.status(400).json({ success: false, message: 'Valid registration and positive amount are required.' });
      }

      let reg = null;
      if (!isNaN(registration_id) && Number.isInteger(Number(registration_id))) {
        reg = db.prepare('SELECT * FROM registrations WHERE id = ? AND deleted_at IS NULL').get(parseInt(registration_id, 10));
      } else {
        reg = db.prepare('SELECT * FROM registrations WHERE registration_id = ? AND deleted_at IS NULL').get(String(registration_id));
      }
      if (!reg) {
        return res.status(404).json({ success: false, message: 'Registration record not found.' });
      }

      if (Number(reg.total_amount || 0) > 0) {
        const currentBal = Math.max(0, Number(reg.total_amount || 0) - Number(reg.paid_amount || 0));
        if (currentBal <= 0) {
          return res.status(400).json({ success: false, message: 'All fees are already paid for this student enrollment.' });
        }
        if (parsedAmount > currentBal) {
          return res.status(400).json({
            success: false,
            message: `Payment amount (₹${parsedAmount}) exceeds remaining balance (₹${currentBal}) on fixed course fee (₹${reg.total_amount}).`
          });
        }
      }

      const dupCheck = Payment.assertNoDuplicateUtr(db, transaction_id);
      if (dupCheck.duplicate) {
        return res.status(409).json({
          success: false,
          message: `Transaction / UTR reference "${dupCheck.cleanTxn}" already exists (${dupCheck.existing.payment_id}).`
        });
      }

      const finalStatus = ['completed', 'pending'].includes(status) ? status : 'completed';
      const verifierName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || req.user.email;
      const paymentId = generatePaymentId();
      const invoiceNumber = generateInvoiceNumber();
      const gstInfo = calculateGST(parsedAmount);
      const txnId = (transaction_id && String(transaction_id).trim()) || `UPI-${Date.now().toString().slice(-6)}`;
      const entryNote = notes || `Recorded by ${verifierName} (${settingsService.getPaymentSettings().upi_id})`;

      let regTotals = null;
      const tx = db.transaction(() => {
        db.prepare(`
          INSERT INTO payments (
            payment_id, registration_id, student_id, amount, gst_amount, total_amount,
            payment_method, payment_type, transaction_id, status, invoice_number, notes,
            verified_by, verified_by_name, verified_at, paid_at, created_at,
            entry_type, reason, created_by
          ) VALUES (
            @payment_id, @registration_id, @student_id, @amount, @gst_amount, @total_amount,
            @payment_method, @payment_type, @transaction_id, @status, @invoice_number, @notes,
            @verified_by, @verified_by_name, CURRENT_TIMESTAMP,
            CASE WHEN @status = 'completed' THEN CURRENT_TIMESTAMP ELSE NULL END,
            CURRENT_TIMESTAMP,
            'payment', @reason, @created_by
          )
        `).run({
          payment_id: paymentId,
          registration_id: reg.id,
          student_id: reg.student_id,
          amount: gstInfo.baseAmount,
          gst_amount: gstInfo.gstAmount,
          total_amount: parsedAmount,
          payment_method: payment_method || 'upi',
          payment_type: parsedAmount >= (reg.total_amount || 0) ? 'full' : 'advance',
          transaction_id: txnId,
          status: finalStatus,
          invoice_number: invoiceNumber,
          notes: entryNote,
          verified_by: finalStatus === 'completed' ? req.user.id : null,
          verified_by_name: finalStatus === 'completed' ? verifierName : null,
          reason: reason ? String(reason).trim() : entryNote,
          created_by: req.user.id
        });

        regTotals = Payment.recalculateRegistrationTotals(db, reg.id);
      });

      tx();
      try { require('../config/database').flushDbToDisk(); } catch (_) {}

      if (finalStatus === 'completed') {
        try {
          require('../services/certificateService').evaluateAndRequestApproval(reg.id, req.user.id);
        } catch (_) {}
      }

      logAudit(req, {
        action: 'ADMIN_RECORD_PAYMENT',
        module: 'payments',
        entityType: 'payment',
        entityId: paymentId,
        newValues: { registration_id: reg.id, amount: parsedAmount, status: finalStatus, payment_method: payment_method || 'upi', regTotals }
      });

      syncService.broadcast('payment:verified', {
        paymentId,
        studentId: reg.student_id,
        amount: parsedAmount,
        status: finalStatus,
        verifiedBy: verifierName,
        message: `Payment of ₹${parsedAmount.toLocaleString('en-IN')} (${finalStatus}) recorded by ${verifierName}.`
      });

      const Notification = require('../models/Notification');
      Notification.notifyStudentByDbId(reg.student_id, {
        actorUserId: req.user.id,
        actorName: verifierName,
        eventType: 'payment:verified',
        title: 'Payment Recorded',
        message: `Admin recorded a payment of ₹${parsedAmount.toLocaleString('en-IN')} (${finalStatus}) on your account.`,
        targetUrl: '/student/payments'
      });

      res.json({ success: true, message: 'Payment recorded and student ledger updated.', data: { paymentId, transactionId: txnId, status: finalStatus, registrationTotals: regTotals } });
    } catch (error) {
      logger.error('Admin record payment error:', error);
      res.status(500).json({ success: false, message: 'Failed to record payment: ' + error.message });
    }
  },

  /**
   * POST /api/payments/admin-record-split
   * Atomically allocate a single payment across multiple courses for a student
   */
  async adminRecordSplitPayment(req, res) {
    try {
      const { student_id, payment_method, transaction_id, status, notes, reason, allocations } = req.body;
      const db = getDb();
      const syncService = require('../services/syncService');
      const { logAudit } = require('../services/auditService');

      if (!Array.isArray(allocations) || allocations.length === 0) {
        return res.status(400).json({ success: false, message: 'Provide at least one course allocation with a positive amount.' });
      }

      const dupCheck = Payment.assertNoDuplicateUtr(db, transaction_id);
      if (dupCheck.duplicate) {
        return res.status(409).json({
          success: false,
          message: `Transaction / UTR reference "${dupCheck.cleanTxn}" already exists (${dupCheck.existing.payment_id}).`
        });
      }

      const validated = [];
      let resolvedStudentId = student_id ? parseInt(student_id, 10) : null;
      const seenRegIds = new Set();

      for (const item of allocations) {
        const regKey = item && (item.registration_id || item.id);
        const amt = Number(item && item.amount);
        if (!regKey || !Number.isFinite(amt) || amt <= 0) {
          return res.status(400).json({ success: false, message: 'Each split allocation requires a valid enrollment and positive amount.' });
        }
        const reg = (!isNaN(regKey) && Number.isInteger(Number(regKey)))
          ? db.prepare('SELECT * FROM registrations WHERE id = ? AND deleted_at IS NULL').get(parseInt(regKey, 10))
          : db.prepare('SELECT * FROM registrations WHERE registration_id = ? AND deleted_at IS NULL').get(String(regKey));
        if (!reg) {
          return res.status(404).json({ success: false, message: `Enrollment "${regKey}" not found.` });
        }
        if (seenRegIds.has(reg.id)) {
          return res.status(400).json({ success: false, message: 'Duplicate enrollment selected inside split allocation.' });
        }
        seenRegIds.add(reg.id);

        if (resolvedStudentId && reg.student_id !== resolvedStudentId) {
          return res.status(400).json({ success: false, message: 'All split allocations must belong to the same student.' });
        }
        resolvedStudentId = reg.student_id;

        if (Number(reg.total_amount || 0) > 0) {
          const currentBal = Math.max(0, Number(reg.total_amount || 0) - Number(reg.paid_amount || 0));
          if (currentBal <= 0) {
            return res.status(400).json({ success: false, message: `All fees are already paid on #${reg.registration_id}.` });
          }
          if (amt > currentBal) {
            return res.status(400).json({
              success: false,
              message: `Allocation ₹${amt} exceeds remaining balance (₹${currentBal}) on #${reg.registration_id}.`
            });
          }
        }
        validated.push({ reg, amount: Number(amt.toFixed(2)) });
      }

      const finalStatus = ['completed', 'pending'].includes(status) ? status : 'completed';
      const verifierName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || req.user.email;
      const allocGroupId = 'ALLOC-' + Date.now().toString(36).toUpperCase() + '-' + Math.floor(100 + Math.random() * 899);
      const txnId = (transaction_id && String(transaction_id).trim()) || `SPLIT-${Date.now().toString().slice(-6)}`;
      const cleanReason = String(reason || notes || `Multi-course split payment (${allocGroupId})`).trim();

      const createdEntries = [];
      let totalAllocated = 0;

      const tx = db.transaction(() => {
        for (const entry of validated) {
          const payCode = generatePaymentId();
          const invCode = generateInvoiceNumber();
          const gstInfo = calculateGST(entry.amount);
          totalAllocated += entry.amount;

          db.prepare(`
            INSERT INTO payments (
              payment_id, registration_id, student_id, amount, gst_amount, total_amount,
              payment_method, payment_type, transaction_id, status, invoice_number, notes,
              verified_by, verified_by_name, verified_at, paid_at, created_at,
              entry_type, allocation_group_id, reason, created_by
            ) VALUES (
              @payment_id, @registration_id, @student_id, @amount, @gst_amount, @total_amount,
              @payment_method, @payment_type, @transaction_id, @status, @invoice_number, @notes,
              @verified_by, @verified_by_name, CURRENT_TIMESTAMP,
              CASE WHEN @status = 'completed' THEN CURRENT_TIMESTAMP ELSE NULL END,
              CURRENT_TIMESTAMP,
              'payment', @allocation_group_id, @reason, @created_by
            )
          `).run({
            payment_id: payCode,
            registration_id: entry.reg.id,
            student_id: entry.reg.student_id,
            amount: gstInfo.baseAmount,
            gst_amount: gstInfo.gstAmount,
            total_amount: entry.amount,
            payment_method: payment_method || 'upi',
            payment_type: entry.amount >= (entry.reg.total_amount || 0) ? 'full' : 'advance',
            transaction_id: txnId,
            status: finalStatus,
            invoice_number: invCode,
            notes: `${notes || 'Multi-course split'} (Group: ${allocGroupId})`,
            verified_by: finalStatus === 'completed' ? req.user.id : null,
            verified_by_name: finalStatus === 'completed' ? verifierName : null,
            allocation_group_id: allocGroupId,
            reason: cleanReason,
            created_by: req.user.id
          });

          const totals = Payment.recalculateRegistrationTotals(db, entry.reg.id);
          createdEntries.push({
            paymentId: payCode,
            registrationId: entry.reg.registration_id,
            amount: entry.amount,
            totals
          });
        }
      });
      tx();
      try { require('../config/database').flushDbToDisk(); } catch (_) {}

      if (finalStatus === 'completed') {
        try {
          const certSvc = require('../services/certificateService');
          validated.forEach(v => certSvc.evaluateAndRequestApproval(v.reg.id, req.user.id));
        } catch (_) {}
      }

      logAudit(req, {
        action: 'ADMIN_RECORD_SPLIT_PAYMENT',
        module: 'payments',
        entityType: 'payment_split',
        entityId: allocGroupId,
        newValues: { allocGroupId, studentId: resolvedStudentId, totalAllocated, createdEntries }
      });

      syncService.broadcast('payment:verified', {
        allocationGroupId: allocGroupId,
        studentId: resolvedStudentId,
        amount: totalAllocated,
        status: finalStatus,
        verifiedBy: verifierName,
        message: `Split payment of ₹${totalAllocated.toLocaleString('en-IN')} across ${validated.length} course(s) recorded by ${verifierName}.`
      });

      const Notification = require('../models/Notification');
      Notification.notifyStudentByDbId(resolvedStudentId, {
        actorUserId: req.user.id,
        actorName: verifierName,
        eventType: 'payment:verified',
        title: 'Multi-Course Payment Recorded',
        message: `Admin allocated ₹${totalAllocated.toLocaleString('en-IN')} across ${validated.length} enrolled course(s).`,
        targetUrl: '/student/payments'
      });

      res.status(201).json({
        success: true,
        message: `Atomic split payment of ₹${totalAllocated.toLocaleString('en-IN')} allocated across ${validated.length} enrollment(s).`,
        data: { allocationGroupId: allocGroupId, transactionId: txnId, totalAmount: totalAllocated, entries: createdEntries }
      });
    } catch (error) {
      logger.error('Admin split payment error:', error);
      res.status(500).json({ success: false, message: 'Failed to process split payment: ' + error.message });
    }
  },

  /**
   * POST /api/payments/verify-coupon
   */
  verifyCoupon(req, res) {
    try {
      const { code, amount } = req.body;
      
      if (!code) {
        return res.status(400).json({ success: false, message: 'Coupon code is required.' });
      }

      const db = getDb();
      const result = paymentService.verifyCoupon(db, code, amount || 0);

      res.json({
        success: result.valid,
        message: result.message,
        data: result.valid ? result.coupon : null
      });
    } catch (error) {
      logger.error('Coupon verification error:', error);
      res.status(500).json({ success: false, message: 'Failed to verify coupon.' });
    }
  }
};

module.exports = paymentController;
