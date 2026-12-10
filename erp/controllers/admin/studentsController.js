const logger = require('../../utils/logger');
const { getDb, flushDbToDisk } = require('../../config/database');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const syncService = require('../../services/syncService');
const { logAudit } = require('../../services/auditService');
const { normalizeNamePair, formatDisplayName } = require('../../utils/helpers');
const authController = require('../authController');

exports.index = (req, res) => {
  try {
    const db = getDb();
    
    // Students list with registrations count
    const students = db.prepare(`
      SELECT 
        s.id, s.student_id, s.photo, s.college AS college_name, s.degree, s.phone AS whatsapp_no,
        s.first_name, s.last_name, s.email, s.department, s.year_of_study, s.status, s.created_at,
        (SELECT COUNT(*) FROM registrations r WHERE r.student_id = s.id AND r.deleted_at IS NULL) as course_count
      FROM students s
      WHERE s.deleted_at IS NULL
      ORDER BY s.created_at DESC
    `).all();

    res.render('admin/students/index', {
      layout: 'layouts/admin',
      title: 'Students Directory | AROX ERP',
      pageTitle: 'Students',
      currentPath: '/admin/students',
      user: req.user,
      students
    });
  } catch (error) {
    logger.error('Students Index Error:', error);
    res.status(500).render('website/error', { 
      layout: 'layouts/admin', 
      code: 500,
      message: 'Failed to load students.',
      user: req.user || { first_name: 'Admin', last_name: '', role: 'admin' }
    });
  }
};

exports.show = (req, res) => {
  try {
    const db = getDb();
    const studentId = req.params.id;

    // Get student + user details
    const student = db.prepare(`
      SELECT 
        s.*, s.college AS college_name, s.phone AS whatsapp_no
      FROM students s
      WHERE s.id = ? AND s.deleted_at IS NULL
    `).get(studentId);

    if (!student) {
      return res.status(404).render('website/error', { 
        layout: 'layouts/admin', 
        code: 404,
        message: 'Student not found.',
        user: req.user || { first_name: 'Admin', last_name: '', role: 'admin' }
      });
    }

    // Get their registrations with course & assigned batch details
    const rawRegistrations = db.prepare(`
      SELECT 
        r.*,
        LOWER(COALESCE(NULLIF(TRIM(r.program_type), ''), c.category, 'training')) as course_type,
        c.title as course_title,
        c.description as course_description,
        c.duration as course_duration,
        c.mode as course_mode,
        c.schedule_days as course_schedule_days,
        c.class_timing as course_class_timing,
        c.trainer_name as course_trainer_name,
        c.batch_name as course_batch_name,
        b.mode as batch_mode,
        b.schedule_days as batch_schedule_days,
        b.class_timing as batch_class_timing,
        b.classroom_location as batch_classroom_location,
        b.trainer_name as batch_trainer_name,
        dt.label as track_label,
        dt.duration_days as track_duration_days,
        COALESCE(r.start_date, b.start_date, c.start_date) as effective_start_date,
        COALESCE(r.end_date, b.end_date, c.end_date) as effective_end_date,
        COALESCE(NULLIF(TRIM(b.name), ''), CASE WHEN r.batch_id IS NOT NULL THEN NULLIF(TRIM(r.batch_name), '') ELSE NULL END) as assigned_batch_name
      FROM registrations r
      LEFT JOIN courses c ON r.course_id = c.id
      LEFT JOIN batches b ON r.batch_id = b.id AND b.deleted_at IS NULL
      LEFT JOIN duration_tracks dt ON r.duration_track_id = dt.id
      WHERE r.student_id = ? AND r.deleted_at IS NULL
      ORDER BY r.created_at DESC
    `).all(studentId);

    const issuedCertsAll = db.prepare(`
      SELECT id, certificate_id, student_id, course_id, registration_id, type, title,
             issue_date, approved_at, created_at, verification_url, status, approval_status, metadata
      FROM certificates
      WHERE student_id = ?
        AND status = 'issued'
        AND approval_status = 'approved'
      ORDER BY COALESCE(issue_date, approved_at, created_at) DESC, id DESC
    `).all(studentId);

    const registrations = rawRegistrations.map(reg => {
      const startB = reg.effective_start_date ? String(reg.effective_start_date).slice(0, 10) : null;
      const endB = reg.effective_end_date ? String(reg.effective_end_date).slice(0, 10) : null;
      const validEnd = endB && (!startB || endB >= startB) ? endB : null;
      let attPercent = 0;
      let attTotal = 0;
      let attPresent = 0;
      if (reg.course_id) {
        const attRow = db.prepare(`
          SELECT COUNT(*) AS total,
                 SUM(CASE WHEN LOWER(COALESCE(status, '')) = 'present' THEN 1 ELSE 0 END) AS present
          FROM attendance
          WHERE student_id = ? AND course_id = ?
            AND LOWER(COALESCE(status, '')) != 'holiday'
            ${startB ? 'AND DATE(date) >= DATE(?)' : ''}
            ${validEnd ? 'AND DATE(date) <= DATE(?)' : ''}
        `).get(studentId, reg.course_id, ...(startB ? [startB] : []), ...(validEnd ? [validEnd] : []));
        attTotal = Number((attRow && attRow.total) || 0);
        attPresent = Number((attRow && attRow.present) || 0);
        attPercent = attTotal > 0 ? Math.round((attPresent / attTotal) * 100) : 0;
      }

      const matchedCerts = issuedCertsAll.filter(c =>
        (c.registration_id && Number(c.registration_id) === Number(reg.id))
        || (!c.registration_id && reg.course_id && Number(c.course_id) === Number(reg.course_id))
      );

      return {
        ...reg,
        attendance_percent: attPercent,
        attendance_total: attTotal,
        attendance_present: attPresent,
        issued_certificates: matchedCerts
      };
    });

    res.render('admin/students/show', {
      layout: 'layouts/admin',
      title: `${formatDisplayName(student.first_name, student.last_name, student.email)} | AROX ERP`,
      pageTitle: 'Student Profile',
      currentPath: '/admin/students',
      user: req.user,
      student,
      registrations
    });
  } catch (error) {
    logger.error('Student Details Error:', error);
    res.status(500).render('website/error', { 
      layout: 'layouts/admin', 
      code: 500,
      message: 'Failed to load student details.',
      user: req.user || { first_name: 'Admin', last_name: '', role: 'admin' }
    });
  }
};

exports.create = async (req, res) => {
  try {
    const { first_name, last_name, email, phone, college, department, degree, year_of_study } = req.body;
    const db = getDb();

    if (!first_name || !String(first_name).trim() || !email || !String(email).trim()) {
      return res.status(400).json({ error: 'First name and email are required.' });
    }

    const parsedName = normalizeNamePair(first_name, last_name);
    const cleanFirst = parsedName.first_name;
    const cleanLast = parsedName.last_name;
    const displayName = formatDisplayName(cleanFirst, cleanLast, email);

    const cleanEmail = String(email || '').trim().toLowerCase();
    const existing = db.prepare('SELECT id FROM students WHERE LOWER(TRIM(email)) = ? AND deleted_at IS NULL').get(cleanEmail);
    if (existing) {
      return res.status(409).json({ error: 'Student with this email already exists.' });
    }
    const existingUser = db.prepare('SELECT id FROM users WHERE LOWER(TRIM(email)) = ? AND deleted_at IS NULL').get(cleanEmail);
    if (existingUser) {
      return res.status(409).json({ error: 'User account with this email already exists.' });
    }

    const emailPrefix = cleanEmail.includes('@') ? cleanEmail.split('@')[0] : cleanEmail;
    const defaultPassHash = await bcrypt.hash(emailPrefix, 10);
    const userRes = db.prepare(`
      INSERT INTO users (email, password_hash, role_id, first_name, last_name, phone, status, email_verified, password_changed)
      VALUES (?, ?, 3, ?, ?, ?, 'active', 1, 0)
    `).run(cleanEmail, defaultPassHash, cleanFirst, cleanLast, phone || null);

    const userId = userRes.lastInsertRowid;
    const { generateStudentId } = require('../../utils/helpers');
    const studentIdStr = generateStudentId(db);

    const studentRes = db.prepare(`
      INSERT INTO students (
        user_id, student_id, first_name, last_name, email, phone,
        college, department, degree, year_of_study, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    `).run(
      userId, studentIdStr, cleanFirst, cleanLast, cleanEmail, phone || null,
      college || null, department || null, degree || null, year_of_study || null
    );

    const studentDbId = studentRes.lastInsertRowid;

    logAudit(req, {
      action: 'CREATE_STUDENT',
      module: 'students',
      entityType: 'student',
      entityId: studentDbId,
      newValues: { first_name: cleanFirst, last_name: cleanLast, email: cleanEmail, phone, college }
    });

    syncService.broadcast('student:created', {
      id: studentDbId,
      name: displayName,
      message: `New student ${displayName} enrolled.`
    });

    try {
      const Notification = require('../../models/Notification');
      Notification.notifyAdmins({
        actorUserId: req.user ? req.user.id : null,
        actorName: req.user ? formatDisplayName(req.user.first_name, req.user.last_name, 'Admin') : displayName,
        eventType: 'student:created',
        title: 'New Student Account Created',
        message: `${displayName} (${cleanEmail}) was added as a Student account.`,
        targetUrl: '/admin/students'
      });
    } catch (_) {}

    flushDbToDisk();
    res.status(201).json({ success: true, message: 'Student created successfully.', id: studentDbId });
  } catch (error) {
    logger.error('Student Create Error:', error);
    res.status(500).json({ error: 'Failed to create student: ' + error.message });
  }
};

exports.update = (req, res) => {
  try {
    const { id } = req.params;
    const { first_name, last_name, email, phone, college, department, degree, year_of_study, status, address, city } = req.body;
    const db = getDb();

    const student = db.prepare('SELECT * FROM students WHERE id = ?').get(id);
    if (!student) return res.status(404).json({ error: 'Student not found.' });

    const parsedName = first_name !== undefined
      ? normalizeNamePair(first_name, last_name)
      : normalizeNamePair(student.first_name, last_name !== undefined ? last_name : student.last_name);
    const cleanEmail = email ? String(email).trim().toLowerCase() : student.email;

    if (cleanEmail && cleanEmail !== String(student.email || '').toLowerCase()) {
      const dupStu = db.prepare('SELECT id FROM students WHERE LOWER(TRIM(email)) = ? AND id != ? AND deleted_at IS NULL').get(cleanEmail, student.id);
      if (dupStu) return res.status(409).json({ error: 'Another student already uses this email address.' });
      if (student.user_id) {
        const dupUser = db.prepare('SELECT id FROM users WHERE LOWER(TRIM(email)) = ? AND id != ? AND deleted_at IS NULL').get(cleanEmail, student.user_id);
        if (dupUser) return res.status(409).json({ error: 'Another user account already uses this email address.' });
      }
    }

    db.prepare(`
      UPDATE students SET
        first_name = ?,
        last_name = ?,
        email = ?,
        phone = COALESCE(?, phone),
        college = COALESCE(?, college),
        department = COALESCE(?, department),
        degree = COALESCE(?, degree),
        year_of_study = COALESCE(?, year_of_study),
        status = COALESCE(?, status),
        address = COALESCE(?, address),
        city = COALESCE(?, city),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      parsedName.first_name || student.first_name,
      parsedName.last_name,
      cleanEmail,
      phone !== undefined ? phone : null,
      college !== undefined ? college : null,
      department !== undefined ? department : null,
      degree !== undefined ? degree : null,
      year_of_study !== undefined ? year_of_study : null,
      status || null,
      address !== undefined ? address : null,
      city !== undefined ? city : null,
      id
    );

    if (student.user_id) {
      db.prepare(`
        UPDATE users SET
          first_name = ?,
          last_name = ?,
          email = ?,
          phone = COALESCE(?, phone),
          status = COALESCE(?, status),
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        parsedName.first_name || student.first_name,
        parsedName.last_name,
        cleanEmail,
        phone !== undefined ? phone : null,
        status || null,
        student.user_id
      );
    }

    logAudit(req, {
      action: 'UPDATE_STUDENT',
      module: 'students',
      entityType: 'student',
      entityId: id,
      oldValues: student,
      newValues: req.body
    });

    const displayName = formatDisplayName(parsedName.first_name || student.first_name, parsedName.last_name, cleanEmail);
    syncService.broadcast('student:updated', {
      id,
      name: displayName,
      message: `Student details for #${student.student_id} updated.`
    });

    const Notification = require('../../models/Notification');
    Notification.notifyStudentByDbId(id, {
      actorUserId: req.user.id,
      actorName: 'Admin',
      eventType: 'student:updated',
      title: 'Profile Updated',
      message: `Admin updated your student profile (#${student.student_id}).`,
      targetUrl: '/student/settings'
    });

    flushDbToDisk();
    res.json({ success: true, message: 'Student profile updated successfully.' });
  } catch (error) {
    logger.error('Student Update Error:', error);
    res.status(500).json({ error: 'Failed to update student: ' + error.message });
  }
};

/**
 * POST /admin/students/:id/reset-password
 * POST /api/admin/students/:id/reset-password
 */
exports.resetPassword = async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const db = getDb();
    const student = db.prepare('SELECT * FROM students WHERE id = ? AND deleted_at IS NULL').get(id);
    let targetUserId = student ? student.user_id : null;
    if (student && !targetUserId && student.email) {
      const fallbackUser = db.prepare('SELECT id FROM users WHERE LOWER(TRIM(email)) = LOWER(TRIM(?)) AND deleted_at IS NULL').get(student.email);
      if (fallbackUser) {
        targetUserId = fallbackUser.id;
        db.prepare('UPDATE students SET user_id = ? WHERE id = ?').run(targetUserId, student.id);
      }
    }
    if (!student || !targetUserId) {
      return res.status(404).json({ success: false, message: 'Student user account not found.' });
    }

    const rawProvided = req.body && req.body.new_password !== undefined ? String(req.body.new_password) : '';
    const providedPassword = rawProvided.trim() === '' ? '' : rawProvided;
    if (rawProvided !== '' && (!providedPassword || providedPassword.length < 6)) {
      return res.status(400).json({ success: false, message: 'New password must be at least 6 non-space characters long.' });
    }

    const isAutoTemp = !providedPassword;
    const tempPass = providedPassword || `Arox#${crypto.randomBytes(4).toString('hex')}`;
    await authController.applyPasswordUpdate(targetUserId, tempPass, { clearResetToken: true });

    logAudit(req, {
      action: 'RESET_STUDENT_PASSWORD',
      module: 'students',
      entityType: 'student',
      entityId: student.id,
      newValues: { mode: isAutoTemp ? 'temporary_generated' : 'admin_manual_reset', studentId: student.student_id }
    });

    const Notification = require('../../models/Notification');
    try {
      Notification.notifyStudentByDbId(student.id, {
        actorUserId: req.user.id,
        actorName: formatDisplayName(req.user.first_name, req.user.last_name, 'Admin'),
        eventType: 'security:password_reset',
        title: 'Password Reset by Administrator',
        message: 'An administrator has reset your Student Portal password. Please log in using the updated credentials.',
        targetUrl: '/student/settings#security'
      });
    } catch (_) {}

    res.json({
      success: true,
      mode: isAutoTemp ? 'temporary' : 'manual',
      temporaryPassword: isAutoTemp ? tempPass : undefined,
      message: isAutoTemp
        ? `Temporary password generated for ${student.student_id} and prior sessions invalidated.`
        : `Password reset for ${student.student_id} and prior sessions invalidated.`
    });
  } catch (error) {
    logger.error('Student Reset Password Error:', error);
    res.status(500).json({ success: false, message: 'Failed to reset student password.' });
  }
};

exports.delete = (req, res) => {
  try {
    const { id } = req.params;
    const db = getDb();
    const { permanentlyDeleteStudent } = require('../../services/accountDeletionService');

    const result = permanentlyDeleteStudent(db, id, {
      actorUserId: req.user ? req.user.id : null
    });
    if (!result.found) return res.status(404).json({ error: 'Student not found.' });

    logAudit(req, {
      action: 'DELETE_STUDENT',
      module: 'students',
      entityType: 'student',
      entityId: id,
      oldValues: result.student
    });

    res.json({
      success: true,
      message: 'Student account and all linked records permanently deleted from the database.'
    });
  } catch (error) {
    logger.error('Student Delete Error:', error);
    res.status(error.statusCode || 500).json({ error: 'Failed to delete student: ' + error.message });
  }
};
