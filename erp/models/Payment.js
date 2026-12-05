const { getDb } = require('../config/database');

class Payment {
  static findById(id) {
    const db = getDb();
    return db.prepare(`
      SELECT p.*, s.first_name, s.last_name, s.email as student_email, s.student_id as student_code,
             r.registration_id as reg_code, c.title as course_title
      FROM payments p
      LEFT JOIN students s ON p.student_id = s.id
      LEFT JOIN registrations r ON p.registration_id = r.id
      LEFT JOIN courses c ON r.course_id = c.id
      WHERE p.id = ?
    `).get(id);
  }

  static findByPaymentId(paymentId) {
    const db = getDb();
    return db.prepare(`
      SELECT p.*, s.first_name, s.last_name, s.email as student_email,
             r.registration_id as reg_code
      FROM payments p
      LEFT JOIN students s ON p.student_id = s.id
      LEFT JOIN registrations r ON p.registration_id = r.id
      WHERE p.payment_id = ?
    `).get(paymentId);
  }

  static create(data) {
    const db = getDb();
    const payload = {
      payment_id: data.payment_id,
      registration_id: data.registration_id,
      student_id: data.student_id,
      amount: data.amount,
      gst_amount: data.gst_amount !== undefined ? data.gst_amount : 0,
      total_amount: data.total_amount,
      payment_method: data.payment_method || 'upi',
      payment_type: data.payment_type || 'full',
      transaction_id: data.transaction_id || null,
      status: data.status || 'completed',
      invoice_number: data.invoice_number || null,
      paid_at: data.paid_at || null,
      entry_type: data.entry_type || 'payment',
      parent_transaction_id: data.parent_transaction_id || null,
      reversed_payment_id: data.reversed_payment_id || null,
      allocation_group_id: data.allocation_group_id || null,
      reason: data.reason || null,
      created_by: data.created_by || null
    };
    const result = db.prepare(`
      INSERT INTO payments (
        payment_id, registration_id, student_id,
        amount, gst_amount, total_amount,
        payment_method, payment_type, transaction_id,
        status, invoice_number, paid_at,
        entry_type, parent_transaction_id, reversed_payment_id,
        allocation_group_id, reason, created_by
      ) VALUES (
        @payment_id, @registration_id, @student_id,
        @amount, @gst_amount, @total_amount,
        @payment_method, @payment_type, @transaction_id,
        @status, @invoice_number, @paid_at,
        @entry_type, @parent_transaction_id, @reversed_payment_id,
        @allocation_group_id, @reason, @created_by
      )
    `).run(payload);

    return { id: result.lastInsertRowid, ...payload };
  }

  static recalculateRegistrationTotals(db, registrationId) {
    const conn = db || getDb();
    const reg = conn.prepare('SELECT id, total_amount, status, course_id FROM registrations WHERE id = ?').get(registrationId);
    if (!reg) return null;
    const sumRow = conn.prepare(`
      SELECT COALESCE(SUM(total_amount), 0) AS total_paid
      FROM payments
      WHERE registration_id = ?
        AND deleted_at IS NULL
        AND status IN ('completed', 'verified')
    `).get(reg.id);

    const netPaid = Math.max(0, Number(((sumRow && sumRow.total_paid) || 0).toFixed(2)));
    const newBalance = Math.max(0, Number((Number(reg.total_amount || 0) - netPaid).toFixed(2)));
    const curStatus = String(reg.status || '').toLowerCase();
    const regStatus = ['completed', 'active', 'cancelled', 'dropped'].includes(curStatus)
      ? reg.status
      : ((netPaid > 0 && newBalance <= 0 && Number(reg.total_amount || 0) > 0) ? 'confirmed' : reg.status);

    conn.prepare(`
      UPDATE registrations
      SET paid_amount = ?, balance_amount = ?, status = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(netPaid, newBalance, regStatus, reg.id);

    return { totalPaid: netPaid, newBalance, status: regStatus };
  }

  static assertNoDuplicateUtr(db, transactionId, excludeId = null, allowAllocationGroupId = null) {
    const conn = db || getDb();
    const cleanTxn = String(transactionId || '').trim();
    if (!cleanTxn || ['PENDING-VERIFICATION', 'N/A', 'CASH', 'NONE'].includes(cleanTxn.toUpperCase())) {
      return { duplicate: false, cleanTxn };
    }
    const existing = conn.prepare(`
      SELECT id, payment_id, allocation_group_id
      FROM payments
      WHERE deleted_at IS NULL
        AND LOWER(COALESCE(status, '')) != 'failed'
        AND UPPER(TRIM(transaction_id)) = UPPER(?)
        ${excludeId ? 'AND id != ?' : ''}
        ${allowAllocationGroupId ? "AND COALESCE(allocation_group_id, '') != ?" : ''}
      LIMIT 1
    `).get(
      ...[
        cleanTxn,
        ...(excludeId ? [excludeId] : []),
        ...(allowAllocationGroupId ? [allowAllocationGroupId] : [])
      ]
    );
    return { duplicate: Boolean(existing), existing, cleanTxn };
  }

  static deleteById() {
    const err = new Error('Payments are immutable ledger entries and cannot be deleted. Use an Adjustment or Reversal entry instead.');
    err.statusCode = 403;
    throw err;
  }

  static updateStatus(id, status) {
    const db = getDb();
    db.prepare('UPDATE payments SET status = ? WHERE id = ?').run(status, id);
  }

  static getByStudentId(studentId) {
    const db = getDb();
    return db.prepare(`
      SELECT p.*, r.registration_id as reg_code, c.title as course_title
      FROM payments p
      LEFT JOIN registrations r ON p.registration_id = r.id
      LEFT JOIN courses c ON r.course_id = c.id
      WHERE p.student_id = ?
      ORDER BY p.created_at DESC
    `).all(studentId);
  }

  static getByRegistrationId(registrationId) {
    const db = getDb();
    return db.prepare('SELECT * FROM payments WHERE registration_id = ? ORDER BY created_at DESC').all(registrationId);
  }

  static getTotalRevenue() {
    const db = getDb();
    const result = db.prepare("SELECT COALESCE(SUM(total_amount), 0) as total FROM payments WHERE status = 'completed'").get();
    return result.total;
  }

  static getTodayRevenue() {
    const db = getDb();
    const result = db.prepare("SELECT COALESCE(SUM(total_amount), 0) as total FROM payments WHERE status = 'completed' AND DATE(paid_at) = DATE('now')").get();
    return result.total;
  }

  static getPendingCount() {
    const db = getDb();
    return db.prepare("SELECT COUNT(*) as count FROM payments WHERE status = 'pending'").get().count;
  }
}

module.exports = Payment;
