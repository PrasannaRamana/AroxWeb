const { getDb, flushDbToDisk } = require('../../config/database');
const logger = require('../../utils/logger');
const syncService = require('../../services/syncService');
const { logAudit } = require('../../services/auditService');
const batchService = require('../../services/batchService');
const {
  reconcileExpiredTodayAbsentAllStudents,
  reconcileHistoricalMissedSessions,
  listOverridesInRange
} = require('../../services/attendanceWindowService');

const VALID_STATUSES = ['present', 'absent', 'holiday'];
const VALID_METHODS = ['manual', 'qr', 'online', 'offline', 'gps'];

function getTodayDateString() {
  const now = new Date();
  const ist = new Date(now.getTime() + (330 * 60 * 1000));
  return ist.toISOString().split('T')[0];
}

function getCurrentTimeString() {
  const now = new Date();
  return now.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
}

const adminAttendanceController = {
  /**
   * GET /admin/attendance
   * Full attendance manager console with live roster, quick mark, edit, and bulk actions
   */
  renderPage(req, res) {
    try {
      const db = getDb();
      reconcileHistoricalMissedSessions(db);
      reconcileExpiredTodayAbsentAllStudents(db);
      const filterDate = req.query.date !== undefined ? req.query.date : getTodayDateString();
      const filterCourseId = req.query.course_id ? parseInt(req.query.course_id, 10) : '';
      const filterStatus = req.query.status || '';
      const search = (req.query.search || '').trim();

      const courses = db.prepare(`
        SELECT id, title, mode, class_timing, class_available, trainer_available_today
        FROM courses
        ORDER BY title ASC
      `).all();

      let batches = [];
      try {
        batches = db.prepare(`
          SELECT id, course_id, name, batch_code, schedule_days, mode
          FROM batches
          WHERE deleted_at IS NULL
          ORDER BY name ASC
        `).all();
      } catch (_) {}

      // Roster of students + their enrolled courses & batches (for student/course/college/batch filtering)
      const studentEnrollments = db.prepare(`
        SELECT s.id AS student_id, s.student_id AS student_code, s.first_name, s.last_name, s.email, s.phone,
               s.college AS student_college, s.department AS student_department,
               r.id AS registration_id, r.course_id, r.batch_id,
               COALESCE(NULLIF(TRIM(r.batch_name), ''), b.name, c.batch_name) AS batch_name,
               COALESCE(r.start_date, b.start_date, c.start_date) AS start_date,
               COALESCE(r.end_date, b.end_date, c.end_date) AS end_date,
               c.title AS course_title, COALESCE(r.mode, b.mode, c.mode, 'online') AS course_mode,
               COALESCE(NULLIF(TRIM(r.class_timing), ''), NULLIF(TRIM(b.class_timing), ''), c.class_timing) AS class_timing,
               COALESCE(r.confirmed_schedule_days, b.schedule_days, 'Mon-Sat') AS schedule_days
        FROM students s
        JOIN registrations r ON r.student_id = s.id
        JOIN courses c ON r.course_id = c.id
        LEFT JOIN batches b ON r.batch_id = b.id
        WHERE r.deleted_at IS NULL AND s.deleted_at IS NULL AND r.status IN ('pending', 'confirmed', 'active', 'completed', 'enrolled')
        ORDER BY s.first_name ASC, c.title ASC
      `).all();

      const allStudents = db.prepare(`
        SELECT id, student_id AS student_code, first_name, last_name, email
        FROM students
        WHERE deleted_at IS NULL
        ORDER BY first_name ASC, last_name ASC
      `).all();

      let where = '1=1';
      const params = {};

      if (filterDate) {
        where += ' AND a.date = @date';
        params.date = filterDate;
      }
      if (filterCourseId) {
        where += ' AND a.course_id = @course_id';
        params.course_id = filterCourseId;
      }
      if (filterStatus && VALID_STATUSES.includes(filterStatus)) {
        where += ' AND a.status = @status';
        params.status = filterStatus;
      }
      if (search) {
        where += ' AND (s.first_name LIKE @q OR s.last_name LIKE @q OR s.student_id LIKE @q OR c.title LIKE @q)';
        params.q = `%${search}%`;
      }

      const records = db.prepare(`
        SELECT a.*,
          s.student_id AS student_code,
          TRIM(s.first_name || ' ' || COALESCE(s.last_name, '')) AS student_name,
          s.email AS student_email,
          c.title AS course_title,
          c.mode AS course_mode,
          COALESCE(NULLIF(TRIM(u.first_name || ' ' || COALESCE(u.last_name, '')), ''), u.email) AS marked_by_name
        FROM attendance a
        JOIN students s ON a.student_id = s.id
        JOIN courses c ON a.course_id = c.id
        LEFT JOIN users u ON a.marked_by = u.id
        WHERE ${where}
        ORDER BY a.date DESC, a.id DESC
      `).all(params);

      // Summary counts for filtered date (or overall when date cleared)
      const summaryRow = db.prepare(`
        SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present_count,
          SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent_count,
          SUM(CASE WHEN a.status = 'holiday' THEN 1 ELSE 0 END) AS holiday_count
        FROM attendance a
        ${filterDate ? 'WHERE a.date = @date' : ''}
      `).get(filterDate ? { date: filterDate } : {});

      res.render('admin/attendance/index', {
        title: 'Attendance Management - AROX Admin',
        pageTitle: 'Attendance Management',
        activePage: 'attendance',
        layout: 'layouts/admin',
        user: req.user,
        records,
        courses,
        batches,
        studentEnrollments,
        allStudents,
        summary: {
          total: summaryRow?.total || 0,
          present: summaryRow?.present_count || 0,
          absent: summaryRow?.absent_count || 0,
          holiday: summaryRow?.holiday_count || 0
        },
        filters: {
          date: filterDate,
          course_id: filterCourseId,
          status: filterStatus,
          search
        },
        todayDate: getTodayDateString()
      });
    } catch (err) {
      logger.error('Admin attendance render error:', err);
      res.status(500).render('website/error', {
        layout: false,
        title: 'Error',
        code: 500,
        message: 'Failed to load attendance manager: ' + err.message,
        user: req.user
      });
    }
  },

  /**
   * GET /api/admin/attendance
   */
  list(req, res) {
    try {
      const db = getDb();
      reconcileHistoricalMissedSessions(db);
      reconcileExpiredTodayAbsentAllStudents(db);
      let where = '1=1';
      const params = {};

      if (req.query.date) {
        where += ' AND a.date = @date';
        params.date = req.query.date;
      }
      if (req.query.course_id) {
        where += ' AND a.course_id = @course_id';
        params.course_id = parseInt(req.query.course_id, 10);
      }
      if (req.query.student_id) {
        where += ' AND a.student_id = @student_id';
        params.student_id = parseInt(req.query.student_id, 10);
      }
      if (req.query.status && VALID_STATUSES.includes(req.query.status)) {
        where += ' AND a.status = @status';
        params.status = req.query.status;
      }

      const records = db.prepare(`
        SELECT a.*,
          s.student_id AS student_code,
          TRIM(s.first_name || ' ' || COALESCE(s.last_name, '')) AS student_name,
          c.title AS course_title,
          c.mode AS course_mode
        FROM attendance a
        JOIN students s ON a.student_id = s.id
        JOIN courses c ON a.course_id = c.id
        WHERE ${where}
        ORDER BY a.date DESC, a.id DESC
      `).all(params);

      res.json({ success: true, data: records });
    } catch (err) {
      logger.error('Admin attendance list error:', err);
      res.status(500).json({ success: false, message: 'Failed to load attendance records.' });
    }
  },

  /**
   * POST /api/admin/attendance
   * Create or update (override) attendance for any student/course/date
   */
  upsert(req, res) {
    try {
      const db = getDb();
      const studentId = parseInt(req.body.student_id, 10);
      const courseId = parseInt(req.body.course_id, 10);
      const date = (req.body.date || getTodayDateString()).trim();
      const status = (req.body.status || 'present').trim().toLowerCase();
      const method = VALID_METHODS.includes(req.body.method) ? req.body.method : 'manual';
      const checkInTime = req.body.check_in_time !== undefined
        ? req.body.check_in_time
        : ((status === 'absent' || status === 'holiday') ? null : getCurrentTimeString());
      const checkOutTime = req.body.check_out_time || null;
      const remarks = req.body.remarks ? String(req.body.remarks).trim() : null;

      if (!studentId || !courseId) {
        return res.status(400).json({ success: false, message: 'Student and Course are required.' });
      }
      if (!VALID_STATUSES.includes(status)) {
        return res.status(400).json({ success: false, message: 'Invalid attendance status. Only present, absent, or holiday is allowed.' });
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return res.status(400).json({ success: false, message: 'Date must be YYYY-MM-DD.' });
      }
      const todayStr = getTodayDateString();
      if (date > todayStr && status !== 'holiday') {
        return res.status(400).json({ success: false, message: `Attendance cannot be marked for future dates (${date} > ${todayStr}).` });
      }

      const student = db.prepare('SELECT id, first_name, last_name FROM students WHERE id = ? AND deleted_at IS NULL').get(studentId);
      const course = db.prepare('SELECT id, title FROM courses WHERE id = ?').get(courseId);
      if (!student || !course) {
        return res.status(404).json({ success: false, message: 'Student or course not found.' });
      }

      const regBounds = db.prepare(`
        SELECT id, start_date, end_date
        FROM registrations
        WHERE student_id = ? AND course_id = ? AND deleted_at IS NULL AND COALESCE(LOWER(status), '') != 'cancelled'
        ORDER BY id DESC LIMIT 1
      `).get(studentId, courseId);
      const overrideDates = req.body.override_dates === true || req.body.override_dates === 'true';
      if (regBounds && status !== 'holiday' && !overrideDates) {
        const sBound = regBounds.start_date ? String(regBounds.start_date).slice(0, 10) : null;
        const eBound = regBounds.end_date ? String(regBounds.end_date).slice(0, 10) : null;
        if (sBound && date < sBound) {
          return res.status(400).json({ success: false, message: `Cannot mark non-holiday attendance before student enrollment start date (${sBound}).` });
        }
        if (eBound && date > eBound) {
          return res.status(400).json({ success: false, message: `Cannot mark non-holiday attendance after student enrollment end date (${eBound}).` });
        }
      }

      const existingRow = db.prepare('SELECT id, status FROM attendance WHERE student_id = ? AND course_id = ? AND date = ?').get(studentId, courseId, date);
      const forceHolidayOverwrite = req.body.force_override_holiday === true || req.body.force_override_holiday === 'true';
      if (existingRow && existingRow.status === 'holiday' && status !== 'holiday' && !forceHolidayOverwrite) {
        return res.status(409).json({
          success: false,
          message: `Date ${date} is marked as an Official Holiday. Edit that row directly in the ledger or enable holiday override to change it.`
        });
      }

      const reasonVal = req.body.reason ? String(req.body.reason).trim() : remarks;

      db.prepare(`
        INSERT INTO attendance (student_id, course_id, date, status, check_in_time, check_out_time, method, remarks, reason, marked_by, updated_by_admin, updated_at)
        VALUES (@student_id, @course_id, @date, @status, @check_in_time, @check_out_time, @method, @remarks, @reason, @marked_by, 1, CURRENT_TIMESTAMP)
        ON CONFLICT(student_id, course_id, date) DO UPDATE SET
          status = excluded.status,
          check_in_time = CASE WHEN excluded.status IN ('absent', 'holiday') THEN NULL ELSE COALESCE(excluded.check_in_time, attendance.check_in_time) END,
          check_out_time = excluded.check_out_time,
          method = excluded.method,
          remarks = excluded.remarks,
          reason = COALESCE(excluded.reason, attendance.reason),
          marked_by = excluded.marked_by,
          updated_by_admin = 1,
          updated_at = CURRENT_TIMESTAMP
      `).run({
        student_id: studentId,
        course_id: courseId,
        date,
        status,
        check_in_time: checkInTime,
        check_out_time: checkOutTime,
        method,
        remarks,
        reason: reasonVal || 'Admin manual update',
        marked_by: req.user.id
      });

      const saved = db.prepare('SELECT * FROM attendance WHERE student_id = ? AND course_id = ? AND date = ?').get(studentId, courseId, date);
      try {
        db.prepare(`
          INSERT INTO attendance_audit_logs (student_id, course_id, registration_id, date, previous_status, new_status, action_type, reason, actor_user_id, actor_name, actor_role)
          VALUES (?, ?, ?, ?, ?, ?, 'admin_upsert', ?, ?, ?, 'admin')
        `).run(studentId, courseId, regBounds ? regBounds.id : null, date, existingRow ? existingRow.status : null, status, reasonVal || remarks || 'Admin update', req.user.id, req.user.name || req.user.email);
      } catch (_) {}
      flushDbToDisk();

      logAudit(req, {
        action: 'ADMIN_UPSERT_ATTENDANCE',
        module: 'attendance',
        entityType: 'attendance',
        entityId: saved ? saved.id : null,
        newValues: { studentId, courseId, date, status, method, remarks }
      });

      syncService.broadcast('attendance:marked', {
        studentId,
        courseId,
        date,
        status,
        updatedByAdmin: true,
        message: `Admin marked ${student.first_name} (${course.title}) as ${status.toUpperCase()} for ${date}.`
      });

      const Notification = require('../../models/Notification');
      Notification.notifyStudentByDbId(studentId, {
        actorUserId: req.user.id,
        actorName: 'Admin',
        eventType: 'attendance:marked',
        title: 'Attendance Updated',
        message: `Admin marked your ${course.title} attendance for ${date} as ${status.toUpperCase()}.`,
        targetUrl: '/student/attendance'
      });

      try {
        const regMatch = db.prepare('SELECT id FROM registrations WHERE student_id = ? AND course_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1').get(studentId, courseId);
        if (regMatch) require('../../services/certificateService').evaluateAndRequestApproval(regMatch.id, req.user.id);
      } catch (_) {}

      res.json({ success: true, message: 'Attendance saved successfully.', data: saved });
    } catch (err) {
      logger.error('Admin attendance upsert error:', err);
      res.status(500).json({ success: false, message: 'Failed to save attendance: ' + err.message });
    }
  },

  /**
   * PUT /api/admin/attendance/:id
   */
  updateById(req, res) {
    try {
      const db = getDb();
      const id = parseInt(req.params.id, 10);
      const existing = db.prepare('SELECT * FROM attendance WHERE id = ?').get(id);
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Attendance record not found.' });
      }

      const status = req.body.status ? String(req.body.status).trim().toLowerCase() : existing.status;
      if (!VALID_STATUSES.includes(status)) {
        return res.status(400).json({ success: false, message: 'Invalid attendance status.' });
      }

      const method = req.body.method && VALID_METHODS.includes(req.body.method) ? req.body.method : existing.method;
      const date = req.body.date && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date) ? req.body.date : existing.date;
      const checkInTime = req.body.check_in_time !== undefined ? req.body.check_in_time : existing.check_in_time;
      const checkOutTime = req.body.check_out_time !== undefined ? req.body.check_out_time : existing.check_out_time;
      const remarks = req.body.remarks !== undefined ? (req.body.remarks ? String(req.body.remarks).trim() : null) : existing.remarks;

      db.prepare(`
        UPDATE attendance
        SET date = @date, status = @status, method = @method, check_in_time = @check_in_time,
            check_out_time = @check_out_time, remarks = @remarks, marked_by = @marked_by,
            updated_by_admin = 1, updated_at = CURRENT_TIMESTAMP
        WHERE id = @id
      `).run({
        id,
        date,
        status,
        method,
        check_in_time: checkInTime,
        check_out_time: checkOutTime,
        remarks,
        marked_by: req.user.id
      });

      const updated = db.prepare('SELECT * FROM attendance WHERE id = ?').get(id);
      flushDbToDisk();

      logAudit(req, {
        action: 'ADMIN_UPDATE_ATTENDANCE_RECORD',
        module: 'attendance',
        entityType: 'attendance',
        entityId: id,
        oldValues: { status: existing.status, date: existing.date, method: existing.method },
        newValues: { status, date, method, remarks }
      });

      syncService.broadcast('attendance:marked', {
        studentId: existing.student_id,
        courseId: existing.course_id,
        date,
        status,
        updatedByAdmin: true,
        message: `Admin updated attendance #${id} to ${status.toUpperCase()}.`
      });

      const Notification = require('../../models/Notification');
      Notification.notifyStudentByDbId(existing.student_id, {
        actorUserId: req.user.id,
        actorName: 'Admin',
        eventType: 'attendance:marked',
        title: 'Attendance Updated',
        message: `Admin updated your attendance for ${date} to ${status.toUpperCase()}.`,
        targetUrl: '/student/attendance'
      });

      res.json({ success: true, message: 'Attendance record updated.', data: updated });
    } catch (err) {
      logger.error('Admin attendance update error:', err);
      res.status(500).json({ success: false, message: 'Failed to update attendance: ' + err.message });
    }
  },

  /**
   * POST /api/admin/attendance/bulk
   * Bulk mark multiple students/courses at once
   */
  bulkMark(req, res) {
    try {
      const db = getDb();
      const date = (req.body.date || getTodayDateString()).trim();
      const status = (req.body.status || 'present').trim().toLowerCase();
      const method = VALID_METHODS.includes(req.body.method) ? req.body.method : 'manual';
      const remarks = req.body.remarks ? String(req.body.remarks).trim() : 'Bulk marked by Admin';
      const entries = Array.isArray(req.body.entries) ? req.body.entries : [];

      if (!VALID_STATUSES.includes(status)) {
        return res.status(400).json({ success: false, message: 'Invalid attendance status.' });
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return res.status(400).json({ success: false, message: 'Date must be YYYY-MM-DD.' });
      }
      const todayStr = getTodayDateString();
      if (date > todayStr && status !== 'holiday') {
        return res.status(400).json({ success: false, message: `Bulk attendance cannot mark future dates (${date} > ${todayStr}).` });
      }
      if (entries.length === 0) {
        return res.status(400).json({ success: false, message: 'Select at least one student to mark.' });
      }

      const customCheckIn = req.body.check_in_time !== undefined && String(req.body.check_in_time || '').trim()
        ? String(req.body.check_in_time).trim()
        : null;
      const defaultTime = (status === 'absent' || status === 'holiday') ? null : (customCheckIn || getCurrentTimeString());
      const reasonVal = req.body.reason ? String(req.body.reason).trim() : remarks;
      const overrideDates = req.body.override_dates === true || req.body.override_dates === 'true';
      const stmt = db.prepare(`
        INSERT INTO attendance (student_id, course_id, date, status, check_in_time, method, remarks, reason, marked_by, updated_by_admin, updated_at)
        VALUES (@student_id, @course_id, @date, @status, @check_in_time, @method, @remarks, @reason, @marked_by, 1, CURRENT_TIMESTAMP)
        ON CONFLICT(student_id, course_id, date) DO UPDATE SET
          status = excluded.status,
          check_in_time = CASE WHEN excluded.status IN ('absent', 'holiday') THEN NULL ELSE COALESCE(excluded.check_in_time, attendance.check_in_time) END,
          method = excluded.method,
          remarks = excluded.remarks,
          reason = COALESCE(excluded.reason, attendance.reason),
          marked_by = excluded.marked_by,
          updated_by_admin = 1,
          updated_at = CURRENT_TIMESTAMP
        WHERE attendance.status != 'holiday' OR excluded.status = 'holiday'
      `);

      let count = 0;
      let skippedOutOfRange = 0;
      const tx = db.transaction(() => {
        for (const item of entries) {
          const sid = parseInt(item.student_id, 10);
          const cid = parseInt(item.course_id, 10);
          if (!sid || !cid) continue;
          if (status !== 'holiday' && !overrideDates) {
            const enrBounds = db.prepare(`
              SELECT COALESCE(r.start_date, b.start_date, c.start_date) AS start_date,
                     COALESCE(r.end_date, b.end_date, c.end_date) AS end_date
              FROM registrations r
              JOIN courses c ON r.course_id = c.id
              LEFT JOIN batches b ON r.batch_id = b.id
              WHERE r.student_id = ? AND r.course_id = ? AND r.deleted_at IS NULL AND COALESCE(LOWER(r.status), '') != 'cancelled'
              ORDER BY r.id DESC LIMIT 1
            `).get(sid, cid);
            if (enrBounds) {
              const sB = enrBounds.start_date ? String(enrBounds.start_date).slice(0, 10) : null;
              const eB = enrBounds.end_date ? String(enrBounds.end_date).slice(0, 10) : null;
              if ((sB && date < sB) || (eB && date > eB)) {
                skippedOutOfRange++;
                continue;
              }
            }
          }
          const runRes = stmt.run({
            student_id: sid,
            course_id: cid,
            date,
            status,
            check_in_time: defaultTime,
            method,
            remarks,
            reason: reasonVal || 'Bulk daily attendance by Admin',
            marked_by: req.user.id
          });
          if (runRes && runRes.changes > 0) count++;
        }
      });
      tx();
      flushDbToDisk();

      logAudit(req, {
        action: 'ADMIN_BULK_MARK_ATTENDANCE',
        module: 'attendance',
        entityType: 'attendance',
        entityId: null,
        newValues: { date, status, method, count, reason: reasonVal, studentIds: entries.map(e => e.student_id) }
      });

      syncService.broadcast('attendance:marked', {
        date,
        status,
        count,
        updatedByAdmin: true,
        message: `Admin bulk-marked ${count} attendance records as ${status.toUpperCase()} for ${date}.`
      });

      const Notification = require('../../models/Notification');
      const uniqueStudentDbIds = [...new Set(entries.map(e => parseInt(e.student_id, 10)).filter(Boolean))];
      uniqueStudentDbIds.forEach(sid => {
        Notification.notifyStudentByDbId(sid, {
          actorUserId: req.user.id,
          actorName: 'Admin',
          eventType: 'attendance:marked',
          title: 'Attendance Marked',
          message: `Admin marked your attendance for ${date} as ${status.toUpperCase()}.`,
          targetUrl: '/student/attendance'
        });
      });

      res.json({
        success: true,
        message: `Updated attendance for ${count} enrollment(s).${skippedOutOfRange ? ` (${skippedOutOfRange} outside enrollment dates skipped; existing Holidays preserved.)` : ''}`,
        count,
        skippedOutOfRange
      });
    } catch (err) {
      logger.error('Admin bulk attendance error:', err);
      res.status(500).json({ success: false, message: 'Bulk attendance failed: ' + err.message });
    }
  },

  /**
   * DELETE /api/admin/attendance/:id
   */
  deleteById(req, res) {
    try {
      const db = getDb();
      const id = parseInt(req.params.id, 10);
      const existing = db.prepare('SELECT * FROM attendance WHERE id = ?').get(id);
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Attendance record not found.' });
      }

      db.prepare('DELETE FROM attendance WHERE id = ?').run(id);
      flushDbToDisk();

      logAudit(req, {
        action: 'ADMIN_DELETE_ATTENDANCE',
        module: 'attendance',
        entityType: 'attendance',
        entityId: id,
        oldValues: { student_id: existing.student_id, course_id: existing.course_id, date: existing.date, status: existing.status }
      });

      res.json({ success: true, message: 'Attendance record deleted.' });
    } catch (err) {
      logger.error('Admin attendance delete error:', err);
      res.status(500).json({ success: false, message: 'Failed to delete attendance.' });
    }
  },

  /**
   * POST /api/admin/attendance/full-100
   * Controlled Full-Course 100% Attendance (Modes 3 & 4 ONLY: Individual or Explicit Selected Students).
   * Global all-student blind override is strictly disabled. Never creates future fake dates.
   */
  markFull100(req, res) {
    try {
      const db = getDb();
      const studentId = req.body.student_id ? parseInt(req.body.student_id, 10) : null;
      const courseId = req.body.course_id ? parseInt(req.body.course_id, 10) : null;
      const rawStudentIds = Array.isArray(req.body.student_ids)
        ? req.body.student_ids.map(v => parseInt(v, 10)).filter(v => Number.isInteger(v) && v > 0)
        : [];
      const rawEntries = Array.isArray(req.body.entries) ? req.body.entries : [];
      const sessionCount = parseInt(req.body.session_count, 10) || 30;
      const reason = String(req.body.reason || req.body.remarks || '').trim();

      if (!studentId && rawStudentIds.length === 0 && rawEntries.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'Please explicitly select a student or specific enrolled students (global all-student 100% override is disabled).'
        });
      }
      if (!reason) {
        return res.status(400).json({
          success: false,
          message: 'An audit reason / justification is required to grant 100% attendance.'
        });
      }

      let enrollments = [];
      if (rawEntries.length > 0) {
        for (const item of rawEntries) {
          const sid = parseInt(item.student_id, 10);
          const cid = parseInt(item.course_id, 10);
          if (!sid || !cid) continue;
          const match = db.prepare(`
            SELECT r.id AS registration_id, r.student_id, r.course_id, r.batch_id,
                   COALESCE(r.start_date, b.start_date, c.start_date) as start_date,
                   COALESCE(r.end_date, b.end_date, c.end_date) as end_date,
                   COALESCE(r.confirmed_schedule_days, b.schedule_days, 'Mon-Sat') as schedule_days,
                   s.first_name, s.last_name, c.title as course_title
            FROM registrations r
            JOIN students s ON r.student_id = s.id
            JOIN courses c ON r.course_id = c.id
            LEFT JOIN batches b ON r.batch_id = b.id
            WHERE r.student_id = ? AND r.course_id = ? AND r.deleted_at IS NULL AND s.deleted_at IS NULL AND COALESCE(LOWER(r.status), '') != 'cancelled'
            ORDER BY r.id DESC LIMIT 1
          `).get(sid, cid);
          if (match) enrollments.push(match);
        }
      } else if (rawStudentIds.length > 0) {
        const placeholders = rawStudentIds.map(() => '?').join(',');
        if (courseId) {
          enrollments = db.prepare(`
            SELECT r.id AS registration_id, r.student_id, r.course_id, r.batch_id,
                   COALESCE(r.start_date, b.start_date, c.start_date) as start_date,
                   COALESCE(r.end_date, b.end_date, c.end_date) as end_date,
                   COALESCE(r.confirmed_schedule_days, b.schedule_days, 'Mon-Sat') as schedule_days,
                   s.first_name, s.last_name, c.title as course_title
            FROM registrations r
            JOIN students s ON r.student_id = s.id
            JOIN courses c ON r.course_id = c.id
            LEFT JOIN batches b ON r.batch_id = b.id
            WHERE r.student_id IN (${placeholders}) AND r.course_id = ? AND r.deleted_at IS NULL AND s.deleted_at IS NULL AND COALESCE(LOWER(r.status), '') != 'cancelled'
          `).all(...rawStudentIds, courseId);
        } else {
          enrollments = db.prepare(`
            SELECT r.id AS registration_id, r.student_id, r.course_id, r.batch_id,
                   COALESCE(r.start_date, b.start_date, c.start_date) as start_date,
                   COALESCE(r.end_date, b.end_date, c.end_date) as end_date,
                   COALESCE(r.confirmed_schedule_days, b.schedule_days, 'Mon-Sat') as schedule_days,
                   s.first_name, s.last_name, c.title as course_title
            FROM registrations r
            JOIN students s ON r.student_id = s.id
            JOIN courses c ON r.course_id = c.id
            LEFT JOIN batches b ON r.batch_id = b.id
            WHERE r.student_id IN (${placeholders}) AND r.deleted_at IS NULL AND s.deleted_at IS NULL AND COALESCE(LOWER(r.status), '') != 'cancelled'
          `).all(...rawStudentIds);
        }
      } else if (studentId && courseId) {
        enrollments = db.prepare(`
          SELECT r.id AS registration_id, r.student_id, r.course_id, r.batch_id,
                 COALESCE(r.start_date, b.start_date, c.start_date) as start_date,
                 COALESCE(r.end_date, b.end_date, c.end_date) as end_date,
                 COALESCE(r.confirmed_schedule_days, b.schedule_days, 'Mon-Sat') as schedule_days,
                 s.first_name, s.last_name, c.title as course_title
          FROM registrations r
          JOIN students s ON r.student_id = s.id
          JOIN courses c ON r.course_id = c.id
          LEFT JOIN batches b ON r.batch_id = b.id
          WHERE r.student_id = ? AND r.course_id = ? AND r.deleted_at IS NULL AND s.deleted_at IS NULL AND COALESCE(LOWER(r.status), '') != 'cancelled'
        `).all(studentId, courseId);
      } else if (studentId) {
        enrollments = db.prepare(`
          SELECT r.id AS registration_id, r.student_id, r.course_id, r.batch_id,
                 COALESCE(r.start_date, b.start_date, c.start_date) as start_date,
                 COALESCE(r.end_date, b.end_date, c.end_date) as end_date,
                 COALESCE(r.confirmed_schedule_days, b.schedule_days, 'Mon-Sat') as schedule_days,
                 s.first_name, s.last_name, c.title as course_title
          FROM registrations r
          JOIN students s ON r.student_id = s.id
          JOIN courses c ON r.course_id = c.id
          LEFT JOIN batches b ON r.batch_id = b.id
          WHERE r.student_id = ? AND r.deleted_at IS NULL AND s.deleted_at IS NULL AND COALESCE(LOWER(r.status), '') != 'cancelled'
        `).all(studentId);
      }

      if (enrollments.length === 0) {
        return res.status(400).json({ success: false, message: 'No active enrolled records found for the selected student(s) and course.' });
      }

      const todayStr = getTodayDateString();
      const maxSessions = Math.min(Math.max(sessionCount, 1), 366);

      function buildValidCourseDates(enr) {
        const startBound = enr.start_date ? String(enr.start_date).slice(0, 10) : null;
        const endBound = enr.end_date ? String(enr.end_date).slice(0, 10) : todayStr;
        const capDate = endBound < todayStr ? endBound : todayStr;
        if (startBound && startBound > todayStr) {
          return { dates: [], startBound, capDate };
        }
        const rangeStart = startBound || (() => {
          const dt = new Date(capDate + 'T12:00:00Z');
          dt.setUTCDate(dt.getUTCDate() - 45);
          return dt.toISOString().split('T')[0];
        })();
        const overrideMap = listOverridesInRange(db, {
          registrationId: enr.registration_id,
          batchId: enr.batch_id,
          courseId: enr.course_id,
          startDate: rangeStart,
          endDate: capDate
        });
        const isHolidayOrCancelOverride = (dStr) => {
          const ov = overrideMap[dStr];
          if (!ov) return false;
          const ot = String(ov.override_type || '').toLowerCase();
          return Number(ov.is_holiday) === 1 || ot === 'holiday' || ot === 'cancelled';
        };
        const isRescheduledOverride = (dStr) => {
          const ov = overrideMap[dStr];
          if (!ov) return false;
          const ot = String(ov.override_type || '').toLowerCase();
          return ot === 'time_change' || ot === 'rescheduled';
        };

        const dates = [];
        const isValidDay = (dStr, utcDay) => {
          if (isHolidayOrCancelOverride(dStr)) return false;
          if (isRescheduledOverride(dStr)) return true;
          return enr.schedule_days
            ? batchService.isScheduledClassDay(dStr, enr.schedule_days)
            : (utcDay !== 0 && utcDay !== 6);
        };
        if (startBound) {
          let cur = new Date(startBound + 'T12:00:00Z');
          const endObj = new Date(capDate + 'T12:00:00Z');
          while (cur <= endObj && dates.length < maxSessions) {
            const dStr = cur.toISOString().split('T')[0];
            if (isValidDay(dStr, cur.getUTCDay())) {
              dates.push(dStr);
            }
            cur.setUTCDate(cur.getUTCDate() + 1);
          }
          if (dates.length === 0 && capDate >= startBound && !isHolidayOrCancelOverride(capDate)) dates.push(capDate);
        } else {
          if (!isHolidayOrCancelOverride(capDate)) dates.push(capDate);
          const cur = new Date(capDate + 'T12:00:00Z');
          let guard = 0;
          while (dates.length < Math.min(maxSessions, 30) && guard++ < 90) {
            cur.setUTCDate(cur.getUTCDate() - 1);
            const dStr = cur.toISOString().split('T')[0];
            if (isValidDay(dStr, cur.getUTCDay())) {
              dates.push(dStr);
            }
          }
        }
        return { dates: dates.filter(d => d <= todayStr).sort(), startBound, capDate };
      }

      const custom100CheckIn = req.body.check_in_time !== undefined && String(req.body.check_in_time || '').trim()
        ? String(req.body.check_in_time).trim()
        : null;

      const upsertStmt = db.prepare(`
        INSERT INTO attendance (
          student_id, course_id, date, status, check_in_time, check_out_time, method, remarks, reason, marked_by, updated_by_admin, updated_at
        ) VALUES (
          @student_id, @course_id, @date, 'present', @check_in_time, '05:30 PM', 'manual', @remarks, @reason, @marked_by, 1, CURRENT_TIMESTAMP
        )
        ON CONFLICT(student_id, course_id, date) DO UPDATE SET
          status = 'present',
          check_in_time = CASE WHEN @explicit_check_in = 1 THEN @check_in_time ELSE COALESCE(attendance.check_in_time, @check_in_time) END,
          method = 'manual',
          remarks = excluded.remarks,
          reason = excluded.reason,
          marked_by = excluded.marked_by,
          updated_by_admin = 1,
          updated_at = CURRENT_TIMESTAMP
        WHERE attendance.status != 'holiday'
      `);

      let totalUpdated = 0;
      const tx = db.transaction(() => {
        for (const enr of enrollments) {
          const { dates: validDates, startBound, capDate } = buildValidCourseDates(enr);
          // Only convert non-holiday existing attendance strictly within this student's enrollment [startBound, capDate]
          db.prepare(`
            UPDATE attendance
            SET status = 'present',
                remarks = ?,
                reason = ?,
                updated_by_admin = 1,
                updated_at = CURRENT_TIMESTAMP
            WHERE student_id = ? AND course_id = ?
              AND status != 'holiday'
              AND date >= COALESCE(?, '0000-01-01')
              AND date <= ?
          `).run(`100% Verified (${reason})`, reason, enr.student_id, enr.course_id, startBound || null, capDate);

          for (const dt of validDates) {
            const info = upsertStmt.run({
              student_id: enr.student_id,
              course_id: enr.course_id,
              date: dt,
              check_in_time: custom100CheckIn || '09:30 AM',
              explicit_check_in: custom100CheckIn ? 1 : 0,
              remarks: `100% Verified (${reason})`,
              reason,
              marked_by: req.user.id
            });
            if (info && info.changes > 0) totalUpdated++;
          }
        }
      });
      tx();
      flushDbToDisk();

      if (totalUpdated === 0) {
        return res.status(400).json({ success: false, message: 'Selected course(s) have not started yet; no valid elapsed dates to mark.' });
      }

      logAudit(req, {
        action: 'ADMIN_OVERRIDE_100_PERCENT_ATTENDANCE',
        module: 'attendance',
        entityType: 'attendance',
        entityId: enrollments[0]?.student_id || null,
        newValues: {
          studentId,
          studentIds: enrollments.map(e => e.student_id),
          courseId,
          enrollmentsCount: enrollments.length,
          totalUpdated,
          reason,
          status: 'present',
          percentage: 100
        }
      });

      syncService.broadcast('attendance:marked', {
        studentId,
        courseId,
        percentage: 100,
        status: 'present',
        updatedByAdmin: true,
        message: `Admin granted 100% attendance for ${enrollments.length} enrollment(s).`
      });

      const Notification = require('../../models/Notification');
      const distinctIds = [...new Set(enrollments.map(enr => enr.student_id).filter(Boolean))];
      distinctIds.forEach(sid => {
        Notification.notifyStudentByDbId(sid, {
          actorUserId: req.user.id,
          actorName: 'Admin',
          eventType: 'attendance:marked',
          title: '100% Attendance Granted',
          message: `Admin updated your course attendance to 100% Verified (${reason}).`,
          targetUrl: '/student/attendance'
        });
      });

      try {
        const certificateService = require('../../services/certificateService');
        for (const enr of enrollments) {
          const rMatch = db.prepare('SELECT id FROM registrations WHERE student_id = ? AND course_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1').get(enr.student_id, enr.course_id);
          if (rMatch) certificateService.evaluateAndRequestApproval(rMatch.id, req.user.id);
        }
      } catch (_) {}

      res.json({
        success: true,
        message: `100% Full Attendance granted for ${enrollments.length} enrollment(s) (${totalUpdated} valid sessions through ${todayStr}).`,
        enrollmentsCount: enrollments.length,
        recordsUpdated: totalUpdated
      });
    } catch (err) {
      logger.error('Admin markFull100 error:', err);
      res.status(500).json({ success: false, message: 'Failed to apply 100% attendance: ' + err.message });
    }
  }
};

module.exports = adminAttendanceController;
