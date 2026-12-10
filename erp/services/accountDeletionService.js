const fs = require('fs');
const path = require('path');
const { flushDbToDisk } = require('../config/database');

const PUBLIC_UPLOADS_DIR = path.resolve(__dirname, '..', 'public', 'uploads');

function collectUploadPath(list, relOrUrl) {
  if (!relOrUrl || typeof relOrUrl !== 'string') return;
  const clean = relOrUrl.trim().split('?')[0];
  if (!clean.startsWith('/uploads/')) return;
  const sub = clean.replace(/^\/uploads\/+/, '');
  if (!sub || sub.includes('..')) return;
  const resolved = path.resolve(PUBLIC_UPLOADS_DIR, sub);
  if (resolved.startsWith(PUBLIC_UPLOADS_DIR + path.sep)) {
    list.push(resolved);
  }
}

function removeFilesQuietly(filePaths) {
  for (const absPath of filePaths) {
    try {
      if (absPath && fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
        fs.unlinkSync(absPath);
      }
    } catch (_) {}
  }
}

function deleteStudentRecordsTx(db, studentId) {
  const regIds = db
    .prepare('SELECT id FROM registrations WHERE student_id = ?')
    .all(studentId)
    .map(r => r.id);

  db.prepare('DELETE FROM certificate_downloads WHERE student_id = ?').run(studentId);
  db.prepare('DELETE FROM certificates WHERE student_id = ?').run(studentId);
  if (regIds.length > 0) {
    const ph = regIds.map(() => '?').join(', ');
    db.prepare(`DELETE FROM certificate_downloads WHERE registration_id IN (${ph})`).run(...regIds);
    db.prepare(`DELETE FROM certificates WHERE registration_id IN (${ph})`).run(...regIds);
    db.prepare(`DELETE FROM payments WHERE registration_id IN (${ph})`).run(...regIds);
    db.prepare(`DELETE FROM student_module_progress WHERE registration_id IN (${ph})`).run(...regIds);
  }

  db.prepare('DELETE FROM attendance_audit_logs WHERE student_id = ?').run(studentId);
  db.prepare('DELETE FROM attendance WHERE student_id = ?').run(studentId);
  db.prepare('DELETE FROM assignment_submissions WHERE student_id = ?').run(studentId);
  db.prepare('DELETE FROM project_submissions WHERE student_id = ?').run(studentId);
  db.prepare('DELETE FROM student_module_progress WHERE student_id = ?').run(studentId);
  db.prepare('DELETE FROM payments WHERE student_id = ?').run(studentId);
  db.prepare('UPDATE call_reports SET student_id = NULL WHERE student_id = ?').run(studentId);
  db.prepare('DELETE FROM registrations WHERE student_id = ?').run(studentId);
  db.prepare('DELETE FROM students WHERE id = ?').run(studentId);
}

function cleanupUserReferencesTx(db, targetUser) {
  const uid = targetUser.id;
  db.prepare('DELETE FROM employee_proofs WHERE employee_id = ?').run(uid);
  db.prepare('DELETE FROM employee_targets WHERE employee_id = ?').run(uid);
  db.prepare('DELETE FROM employee_tasks WHERE assigned_to = ?').run(uid);
  db.prepare('DELETE FROM follow_ups WHERE employee_id = ?').run(uid);
  db.prepare('DELETE FROM call_reports WHERE employee_id = ?').run(uid);
  db.prepare('DELETE FROM reviews WHERE user_id = ?').run(uid);
  db.prepare('DELETE FROM notification_reads WHERE user_id = ?').run(uid);
  db.prepare('DELETE FROM notifications WHERE recipient_user_id = ?').run(uid);

  if (targetUser.referral_code) {
    db.prepare('DELETE FROM referrals WHERE employee_id = ? OR UPPER(code) = UPPER(?)').run(uid, targetUser.referral_code);
  } else {
    db.prepare('DELETE FROM referrals WHERE employee_id = ?').run(uid);
  }

  db.prepare('UPDATE clients SET assigned_to = NULL WHERE assigned_to = ?').run(uid);
  db.prepare('UPDATE leads SET assigned_to = NULL WHERE assigned_to = ?').run(uid);
  db.prepare('UPDATE students SET referred_by = NULL WHERE referred_by = ?').run(uid);
  db.prepare('UPDATE employee_tasks SET assigned_by = NULL WHERE assigned_by = ?').run(uid);
  db.prepare('UPDATE employee_proofs SET reviewed_by = NULL WHERE reviewed_by = ?').run(uid);
  db.prepare('UPDATE reviews SET acknowledged_by = NULL WHERE acknowledged_by = ?').run(uid);
  db.prepare('UPDATE activity_logs SET user_id = NULL WHERE user_id = ?').run(uid);
  db.prepare('UPDATE batches SET trainer_id = NULL WHERE trainer_id = ?').run(uid);
  db.prepare('UPDATE courses SET trainer_id = NULL WHERE trainer_id = ?').run(uid);
  db.prepare('UPDATE registrations SET trainer_id = NULL WHERE trainer_id = ?').run(uid);
  db.prepare('UPDATE attendance SET marked_by = NULL WHERE marked_by = ?').run(uid);
  db.prepare('UPDATE assignment_submissions SET graded_by = NULL WHERE graded_by = ?').run(uid);
  db.prepare('UPDATE project_submissions SET reviewed_by = NULL WHERE reviewed_by = ?').run(uid);
  db.prepare('UPDATE assignments SET created_by = NULL WHERE created_by = ?').run(uid);
  db.prepare('UPDATE projects SET created_by = NULL WHERE created_by = ?').run(uid);
  db.prepare('UPDATE templates SET created_by = NULL WHERE created_by = ?').run(uid);
  db.prepare('UPDATE certificates SET generated_by = NULL WHERE generated_by = ?').run(uid);
  db.prepare('UPDATE certificates SET approved_by = NULL WHERE approved_by = ?').run(uid);
  db.prepare('UPDATE contact_messages SET replied_by = NULL WHERE replied_by = ?').run(uid);
  db.prepare('UPDATE notifications SET actor_user_id = NULL WHERE actor_user_id = ?').run(uid);
  db.prepare('UPDATE payments SET verified_by = NULL WHERE verified_by = ?').run(uid);
  db.prepare('UPDATE attendance_audit_logs SET actor_user_id = NULL WHERE actor_user_id = ?').run(uid);
  db.prepare('UPDATE audit_logs SET user_id = NULL WHERE user_id = ?').run(uid);
  db.prepare('DELETE FROM users WHERE id = ?').run(uid);
}

function collectStudentFiles(db, studentRow, outList) {
  if (!studentRow) return;
  collectUploadPath(outList, studentRow.photo);
  const regs = db.prepare('SELECT offer_letter_path FROM registrations WHERE student_id = ?').all(studentRow.id);
  for (const r of regs) collectUploadPath(outList, r.offer_letter_path);
  const certs = db.prepare('SELECT file_path, png_path FROM certificates WHERE student_id = ?').all(studentRow.id);
  for (const c of certs) {
    collectUploadPath(outList, c.file_path);
    collectUploadPath(outList, c.png_path);
  }
  const pays = db.prepare('SELECT receipt_path, invoice_path FROM payments WHERE student_id = ?').all(studentRow.id);
  for (const p of pays) {
    collectUploadPath(outList, p.receipt_path);
    collectUploadPath(outList, p.invoice_path);
  }
  const asubs = db.prepare('SELECT submission_path FROM assignment_submissions WHERE student_id = ?').all(studentRow.id);
  for (const a of asubs) collectUploadPath(outList, a.submission_path);
  const psubs = db.prepare('SELECT file_path FROM project_submissions WHERE student_id = ?').all(studentRow.id);
  for (const ps of psubs) collectUploadPath(outList, ps.file_path);
}

function collectUserFiles(db, userRow, outList) {
  if (!userRow) return;
  collectUploadPath(outList, userRow.photo);
  const proofs = db.prepare('SELECT file_name, file_path FROM employee_proofs WHERE employee_id = ?').all(userRow.id);
  for (const pr of proofs) {
    collectUploadPath(outList, pr.file_path);
    if (pr.file_name) collectUploadPath(outList, `/uploads/proofs/${pr.file_name}`);
  }
}

/**
 * Permanently removes a student profile, all dependent academic/payment/certificate
 * records, and their linked user login account from the database.
 */
function permanentlyDeleteStudent(db, studentId, { actorUserId = null } = {}) {
  const sid = parseInt(studentId, 10);
  if (!sid) return { found: false };

  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(sid);
  if (!student) return { found: false };

  let linkedUser = null;
  if (student.user_id) {
    linkedUser = db
      .prepare('SELECT u.*, r.name AS role_name FROM users u LEFT JOIN roles r ON u.role_id = r.id WHERE u.id = ?')
      .get(student.user_id);
  }
  if (!linkedUser && student.email) {
    linkedUser = db
      .prepare('SELECT u.*, r.name AS role_name FROM users u LEFT JOIN roles r ON u.role_id = r.id WHERE LOWER(TRIM(u.email)) = LOWER(TRIM(?)) AND u.role_id = 3')
      .get(student.email);
  }

  const canDeleteLinkedUser = Boolean(
    linkedUser &&
    Number(linkedUser.id) !== Number(actorUserId) &&
    !['admin', 'super_admin'].includes(String(linkedUser.role_name || '').toLowerCase())
  );

  const filesToRemove = [];
  collectStudentFiles(db, student, filesToRemove);
  if (canDeleteLinkedUser) collectUserFiles(db, linkedUser, filesToRemove);

  const runTx = db.transaction(() => {
    deleteStudentRecordsTx(db, student.id);
    if (canDeleteLinkedUser) {
      cleanupUserReferencesTx(db, linkedUser);
    }
  });
  runTx();
  flushDbToDisk();
  removeFilesQuietly(filesToRemove);

  return {
    found: true,
    student,
    deletedUserId: canDeleteLinkedUser ? linkedUser.id : null,
    deletedEmail: (canDeleteLinkedUser ? linkedUser.email : student.email) || null
  };
}

/**
 * Permanently removes an employee or user account (and any linked student record)
 * from the database, preventing future logins with those credentials.
 */
function permanentlyDeleteUser(db, userId, { actorUserId = null } = {}) {
  const uid = parseInt(userId, 10);
  if (!uid) return { found: false };

  if (actorUserId !== null && Number(uid) === Number(actorUserId)) {
    const err = new Error('Cannot delete yourself');
    err.statusCode = 400;
    throw err;
  }

  const targetUser = db
    .prepare('SELECT u.*, r.name AS role_name FROM users u LEFT JOIN roles r ON u.role_id = r.id WHERE u.id = ?')
    .get(uid);
  if (!targetUser) return { found: false };

  const roleName = String(targetUser.role_name || '').toLowerCase();
  if (roleName === 'admin' || roleName === 'super_admin') {
    const adminCount = db.prepare(`
      SELECT COUNT(*) AS count
      FROM users u
      JOIN roles r ON u.role_id = r.id
      WHERE (r.name = 'admin' OR r.name = 'super_admin') AND u.deleted_at IS NULL
    `).get().count;
    if (adminCount <= 1) {
      const err = new Error('Cannot delete the last admin account');
      err.statusCode = 400;
      throw err;
    }
  }

  const linkedStudents = targetUser.email && roleName === 'student'
    ? db.prepare('SELECT * FROM students WHERE user_id = ? OR (user_id IS NULL AND LOWER(TRIM(email)) = LOWER(TRIM(?)))').all(uid, targetUser.email)
    : db.prepare('SELECT * FROM students WHERE user_id = ?').all(uid);

  const filesToRemove = [];
  collectUserFiles(db, targetUser, filesToRemove);
  for (const stu of linkedStudents) {
    collectStudentFiles(db, stu, filesToRemove);
  }

  const runTx = db.transaction(() => {
    for (const stu of linkedStudents) {
      deleteStudentRecordsTx(db, stu.id);
    }
    cleanupUserReferencesTx(db, targetUser);
  });
  runTx();
  flushDbToDisk();
  removeFilesQuietly(filesToRemove);

  return {
    found: true,
    user: targetUser,
    deletedStudentIds: linkedStudents.map(s => s.id)
  };
}

/**
 * Permanently removes a single enrollment/registration record and all child
 * data (certificates, downloads, payments, module progress, and course-scoped
 * attendance/submissions when no remaining enrollment exists for that course).
 */
function permanentlyDeleteRegistration(db, idOrCode) {
  const raw = String(idOrCode || '').trim();
  if (!raw) return { found: false };
  const isNumeric = /^\d+$/.test(raw);
  const reg = db.prepare(`
    SELECT r.*,
           s.first_name, s.last_name, s.student_id AS student_code, s.referred_by AS student_referred_by,
           c.title AS course_title
    FROM registrations r
    LEFT JOIN students s ON r.student_id = s.id
    LEFT JOIN courses c ON r.course_id = c.id
    WHERE ${isNumeric ? 'r.id = ?' : 'r.registration_id = ?'}
      AND r.deleted_at IS NULL
  `).get(isNumeric ? parseInt(raw, 10) : raw);

  if (!reg) return { found: false };

  const filesToRemove = [];
  collectUploadPath(filesToRemove, reg.offer_letter_path);
  const certs = db.prepare('SELECT file_path, png_path FROM certificates WHERE registration_id = ?').all(reg.id);
  for (const c of certs) {
    collectUploadPath(filesToRemove, c.file_path);
    collectUploadPath(filesToRemove, c.png_path);
  }
  const pays = db.prepare('SELECT receipt_path, invoice_path FROM payments WHERE registration_id = ?').all(reg.id);
  for (const p of pays) {
    collectUploadPath(filesToRemove, p.receipt_path);
    collectUploadPath(filesToRemove, p.invoice_path);
  }

  const remainingSameCourse = (reg.student_id && reg.course_id)
    ? (db.prepare('SELECT COUNT(*) AS cnt FROM registrations WHERE student_id = ? AND course_id = ? AND id != ? AND deleted_at IS NULL').get(reg.student_id, reg.course_id, reg.id)?.cnt || 0)
    : 0;

  if (remainingSameCourse === 0 && reg.student_id && reg.course_id) {
    const asubs = db.prepare(`
      SELECT submission_path FROM assignment_submissions
      WHERE student_id = ? AND assignment_id IN (SELECT id FROM assignments WHERE course_id = ?)
    `).all(reg.student_id, reg.course_id);
    for (const a of asubs) collectUploadPath(filesToRemove, a.submission_path);

    const psubs = db.prepare(`
      SELECT file_path FROM project_submissions
      WHERE student_id = ? AND project_id IN (SELECT id FROM projects WHERE course_id = ?)
    `).all(reg.student_id, reg.course_id);
    for (const ps of psubs) collectUploadPath(filesToRemove, ps.file_path);
  }

  const runTx = db.transaction(() => {
    db.prepare('DELETE FROM certificate_downloads WHERE registration_id = ?').run(reg.id);
    db.prepare('DELETE FROM certificates WHERE registration_id = ?').run(reg.id);
    db.prepare('DELETE FROM payments WHERE registration_id = ?').run(reg.id);
    db.prepare('DELETE FROM student_module_progress WHERE registration_id = ?').run(reg.id);
    db.prepare('DELETE FROM attendance_audit_logs WHERE registration_id = ?').run(reg.id);
    if (remainingSameCourse === 0 && reg.student_id && reg.course_id) {
      db.prepare('DELETE FROM attendance WHERE student_id = ? AND course_id = ?').run(reg.student_id, reg.course_id);
      db.prepare('DELETE FROM attendance_audit_logs WHERE student_id = ? AND course_id = ?').run(reg.student_id, reg.course_id);
      db.prepare('DELETE FROM assignment_submissions WHERE student_id = ? AND assignment_id IN (SELECT id FROM assignments WHERE course_id = ?)').run(reg.student_id, reg.course_id);
      db.prepare('DELETE FROM project_submissions WHERE student_id = ? AND project_id IN (SELECT id FROM projects WHERE course_id = ?)').run(reg.student_id, reg.course_id);
    }
    db.prepare('DELETE FROM registrations WHERE id = ?').run(reg.id);
  });
  runTx();
  flushDbToDisk();
  removeFilesQuietly(filesToRemove);

  return {
    found: true,
    registration: reg
  };
}

module.exports = {
  permanentlyDeleteStudent,
  permanentlyDeleteUser,
  permanentlyDeleteRegistration
};
