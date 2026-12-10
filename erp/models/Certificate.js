const { getDb } = require('../config/database');

class Certificate {
  static findById(id) {
    const db = getDb();
    return db.prepare(`
      SELECT c.*,
             TRIM(s.first_name || ' ' || COALESCE(s.last_name, '')) AS student_name,
             s.student_id AS student_code,
             s.college AS student_college,
             s.department AS student_department,
             cr.title AS course_title,
             cr.category AS course_category,
             COALESCE(NULLIF(LOWER(TRIM(r.program_type)), ''), cr.category, 'training') AS program_type,
             r.requirements AS reg_requirements,
             COALESCE(r.mode, cr.mode, 'online') AS enrollment_mode,
             cr.duration AS course_duration,
             COALESCE(r.batch_name, cr.batch_name) AS batch_name,
             COALESCE(r.start_date, cr.start_date) AS start_date,
             COALESCE(r.end_date, cr.end_date) AS end_date,
             r.registration_id AS reg_code,
             r.status AS reg_status,
             TRIM(u.first_name || ' ' || COALESCE(u.last_name, '')) AS approved_by_name
      FROM certificates c
      JOIN students s ON c.student_id = s.id
      JOIN courses cr ON c.course_id = cr.id
      LEFT JOIN registrations r ON c.registration_id = r.id
      LEFT JOIN users u ON c.approved_by = u.id
      WHERE c.id = ?
    `).get(id);
  }

  static findByCertificateId(certCode) {
    if (!certCode) return null;
    const db = getDb();
    return db.prepare(`
      SELECT c.*,
             TRIM(s.first_name || ' ' || COALESCE(s.last_name, '')) AS student_name,
             s.student_id AS student_code,
             s.college AS student_college,
             s.department AS student_department,
             s.year_of_study AS year_of_study,
             cr.title AS course_title,
             cr.category AS course_category,
             COALESCE(NULLIF(LOWER(TRIM(r.program_type)), ''), cr.category, 'training') AS program_type,
             r.requirements AS reg_requirements,
             COALESCE(r.mode, cr.mode, 'online') AS enrollment_mode,
             cr.duration AS course_duration,
             COALESCE(r.batch_name, cr.batch_name) AS batch_name,
             COALESCE(r.trainer_name, cr.trainer_name) AS trainer_name,
             COALESCE(r.start_date, cr.start_date) AS start_date,
             COALESCE(r.end_date, cr.end_date) AS end_date,
             r.duration_days AS duration_days,
             r.registration_id AS reg_code,
             r.status AS reg_status
      FROM certificates c
      JOIN students s ON c.student_id = s.id
      JOIN courses cr ON c.course_id = cr.id
      LEFT JOIN registrations r ON c.registration_id = r.id
      WHERE UPPER(TRIM(c.certificate_id)) = UPPER(TRIM(?))
        AND s.deleted_at IS NULL
        AND (r.id IS NULL OR r.deleted_at IS NULL)
    `).get(String(certCode));
  }

  static findByRegistrationAndType(registrationId, type = 'completion') {
    const db = getDb();
    return db.prepare(`
      SELECT c.*,
             TRIM(s.first_name || ' ' || COALESCE(s.last_name, '')) AS student_name,
             s.student_id AS student_code,
             cr.title AS course_title,
             cr.category AS course_category,
             COALESCE(NULLIF(LOWER(TRIM(r.program_type)), ''), cr.category, 'training') AS program_type,
             r.requirements AS reg_requirements,
             COALESCE(r.mode, cr.mode, 'online') AS enrollment_mode,
             cr.duration AS course_duration,
             COALESCE(r.batch_name, cr.batch_name) AS batch_name,
             COALESCE(r.start_date, cr.start_date) AS start_date,
             COALESCE(r.end_date, cr.end_date) AS end_date,
             r.registration_id AS reg_code,
             r.status AS reg_status
      FROM certificates c
      JOIN students s ON c.student_id = s.id
      JOIN courses cr ON c.course_id = cr.id
      LEFT JOIN registrations r ON c.registration_id = r.id
      WHERE c.registration_id = ? AND COALESCE(c.type, 'completion') = ?
      ORDER BY c.id DESC
      LIMIT 1
    `).get(registrationId, type);
  }

  static findByRegistration(registrationId) {
    const db = getDb();
    return db.prepare(`
      SELECT c.*
      FROM certificates c
      WHERE c.registration_id = ?
      ORDER BY c.id DESC
    `).all(registrationId) || [];
  }

  static findByStudentId(studentId) {
    const db = getDb();
    return db.prepare(`
      SELECT c.*,
             cr.title AS course_title,
             cr.category AS course_category,
             COALESCE(NULLIF(LOWER(TRIM(r.program_type)), ''), cr.category, 'training') AS program_type,
             r.requirements AS reg_requirements,
             r.registration_id AS reg_code,
             r.status AS reg_status
      FROM certificates c
      JOIN courses cr ON c.course_id = cr.id
      LEFT JOIN registrations r ON c.registration_id = r.id
      WHERE c.student_id = ?
      ORDER BY c.id DESC
    `).all(studentId) || [];
  }

  static listAll(filters = {}) {
    const db = getDb();
    let sql = `
      SELECT c.*,
             TRIM(s.first_name || ' ' || COALESCE(s.last_name, '')) AS student_name,
             s.student_id AS student_code,
             s.email AS student_email,
             cr.title AS course_title,
             cr.category AS course_category,
             COALESCE(NULLIF(LOWER(TRIM(r.program_type)), ''), cr.category, 'training') AS program_type,
             r.requirements AS reg_requirements,
             cr.duration AS course_duration,
             COALESCE(r.batch_name, cr.batch_name) AS batch_name,
             r.registration_id AS reg_code,
             r.status AS reg_status,
             TRIM(u.first_name || ' ' || COALESCE(u.last_name, '')) AS approved_by_name
      FROM certificates c
      JOIN students s ON c.student_id = s.id
      JOIN courses cr ON c.course_id = cr.id
      LEFT JOIN registrations r ON c.registration_id = r.id
      LEFT JOIN users u ON c.approved_by = u.id
      WHERE s.deleted_at IS NULL AND (r.id IS NULL OR r.deleted_at IS NULL)
    `;
    const params = [];
    if (filters.approval_status && filters.approval_status !== 'all') {
      sql += ' AND COALESCE(c.approval_status, \'pending_approval\') = ?';
      params.push(filters.approval_status);
    }
    if (filters.status && filters.status !== 'all') {
      sql += ' AND c.status = ?';
      params.push(filters.status);
    }
    sql += `
      ORDER BY
        CASE COALESCE(c.approval_status, 'pending_approval')
          WHEN 'pending_approval' THEN 0
          WHEN 'on_hold' THEN 1
          WHEN 'approved' THEN 2
          ELSE 3
        END,
        c.id DESC
    `;
    return db.prepare(sql).all(...params) || [];
  }

  static upsertPending({
    certificateId,
    studentId,
    courseId,
    registrationId,
    type = 'completion',
    title,
    metadata
  }) {
    const db = getDb();
    const existing = this.findByRegistrationAndType(registrationId, type);
    const metaJson = metadata ? (typeof metadata === 'string' ? metadata : JSON.stringify(metadata)) : null;

    if (existing) {
      // Never auto-downgrade or overwrite an approved/issued/held/rejected certificate automatically
      if (['approved', 'on_hold', 'rejected'].includes(existing.approval_status) || existing.status === 'issued') {
        return { certificate: existing, newlyQueued: false };
      }
      db.prepare(`
        UPDATE certificates
        SET title = COALESCE(?, title),
            metadata = COALESCE(?, metadata),
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(title || null, metaJson, existing.id);
      return { certificate: this.findById(existing.id), newlyQueued: false };
    }

    const res = db.prepare(`
      INSERT INTO certificates (
        certificate_id, student_id, course_id, registration_id, type, title,
        status, approval_status, metadata, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'draft', 'pending_approval', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    `).run(certificateId, studentId, courseId, registrationId, type, title || null, metaJson);

    return { certificate: this.findById(res.lastInsertRowid), newlyQueued: true };
  }

  static approveAndIssue(id, {
    certificateId,
    approvedBy,
    pdfPath,
    pngPath,
    verificationUrl,
    qrCode,
    metadata,
    issueDate
  }) {
    const db = getDb();
    const metaJson = metadata ? (typeof metadata === 'string' ? metadata : JSON.stringify(metadata)) : null;
    db.prepare(`
      UPDATE certificates
      SET certificate_id = COALESCE(?, certificate_id),
          status = 'issued',
          approval_status = 'approved',
          approved_by = ?,
          approved_at = CURRENT_TIMESTAMP,
          hold_reason = NULL,
          rejected_reason = NULL,
          file_path = COALESCE(?, file_path),
          png_path = COALESCE(?, png_path),
          verification_url = COALESCE(?, verification_url),
          qr_code = COALESCE(?, qr_code),
          metadata = COALESCE(?, metadata),
          issue_date = COALESCE(?, issue_date, DATE('now')),
          reissue_count = COALESCE(reissue_count, 0) + 1,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      certificateId || null,
      approvedBy || null,
      pdfPath || null,
      pngPath || null,
      verificationUrl || null,
      qrCode || null,
      metaJson,
      issueDate || null,
      id
    );
    return this.findById(id);
  }

  static hold(id, { reason, adminId }) {
    const db = getDb();
    db.prepare(`
      UPDATE certificates
      SET approval_status = 'on_hold',
          hold_reason = ?,
          status = 'draft',
          generated_by = COALESCE(?, generated_by),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(reason || 'Held by Admin for review', adminId || null, id);
    return this.findById(id);
  }

  static reject(id, { reason, adminId }) {
    const db = getDb();
    db.prepare(`
      UPDATE certificates
      SET approval_status = 'rejected',
          rejected_reason = ?,
          status = 'revoked',
          generated_by = COALESCE(?, generated_by),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(reason || 'Rejected by Admin', adminId || null, id);
    return this.findById(id);
  }

  static createDirectIssued({
    certificateId,
    studentId,
    courseId,
    registrationId,
    type = 'completion',
    title,
    issueDate,
    verificationUrl,
    qrCode,
    pdfPath,
    pngPath,
    approvedBy,
    metadata
  }) {
    const db = getDb();
    const metaJson = metadata ? (typeof metadata === 'string' ? metadata : JSON.stringify(metadata)) : null;
    const res = db.prepare(`
      INSERT INTO certificates (
        certificate_id, student_id, course_id, registration_id, type, title,
        issue_date, qr_code, file_path, png_path, verification_url,
        status, approval_status, approved_by, approved_at, generated_by,
        metadata, reissue_count, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?,
        COALESCE(?, DATE('now')), ?, ?, ?, ?,
        'issued', 'approved', ?, CURRENT_TIMESTAMP, ?,
        ?, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      )
    `).run(
      certificateId,
      studentId,
      courseId,
      registrationId || null,
      type,
      title || null,
      issueDate || null,
      qrCode || null,
      pdfPath || null,
      pngPath || null,
      verificationUrl || null,
      approvedBy || null,
      approvedBy || null,
      metaJson
    );
    return this.findById(res.lastInsertRowid);
  }
}

module.exports = Certificate;
