const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const { getDb, flushDbToDisk } = require('../../config/database');
const { splitFullName } = require('../../utils/helpers');
const authController = require('../../controllers/authController');
const { authenticate } = require('../../middleware/auth');
const roleGuard = require('../../middleware/roleGuard');
const upload = require('../../middleware/upload');
const logger = require('../../utils/logger');
const authConfig = require('../../config/auth');
const { attendanceLimiter } = require('../../middleware/rateLimiter');
const syncService = require('../../services/syncService');
const { logAudit } = require('../../services/auditService');

// Secure all student API endpoints
router.use(authenticate);
router.use(roleGuard('student'));

/**
 * POST /api/student/assignment/submit
 * Handles uploading assignment file
 */
router.post('/assignment/submit', upload.single('submission'), async (req, res) => {
  try {
    const { assignment_id, submission_text } = req.body;
    const db = getDb();
    
    if (!assignment_id) {
      return res.status(400).json({ success: false, message: 'Assignment ID is required.' });
    }

    const student = db.prepare('SELECT id FROM students WHERE user_id = ?').get(req.user.id);
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student profile not found.' });
    }

    // Verify assignment exists and is active
    const assignment = db.prepare('SELECT id FROM assignments WHERE id = ? AND is_active = 1').get(assignment_id);
    if (!assignment) {
      return res.status(404).json({ success: false, message: 'Assignment not found or inactive.' });
    }

    // Determine path
    let fileRelativePath = null;
    if (req.file) {
      fileRelativePath = `/uploads/submissions/${req.file.filename}`;
    }

    // Check if submission already exists
    const existing = db.prepare('SELECT id, status FROM assignment_submissions WHERE assignment_id = ? AND student_id = ?').get(assignment_id, student.id);
    
    if (existing) {
      if (['reviewed', 'graded'].includes(existing.status)) {
        return res.status(400).json({ success: false, message: 'Cannot update assignment. It has already been reviewed or graded.' });
      }

      // Update existing
      db.prepare(`
        UPDATE assignment_submissions 
        SET submission_path = COALESCE(?, submission_path), 
            submission_text = ?, 
            status = 'submitted', 
            submitted_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(fileRelativePath, submission_text || '', existing.id);
    } else {
      // Create new
      db.prepare(`
        INSERT INTO assignment_submissions (assignment_id, student_id, submission_path, submission_text, status)
        VALUES (?, ?, ?, ?, 'submitted')
      `).run(assignment_id, student.id, fileRelativePath, submission_text || '');
    }

    const Notification = require('../../models/Notification');
    const stuInfo = db.prepare('SELECT first_name, last_name FROM students WHERE id = ?').get(student.id);
    const stuActorName = stuInfo ? `${stuInfo.first_name || ''} ${stuInfo.last_name || ''}`.trim() : 'Student';
    Notification.notifyAdmins({
      actorUserId: req.user.id,
      actorName: stuActorName,
      eventType: 'assignment:submitted',
      title: 'Assignment Submitted',
      message: `${stuActorName} submitted assignment #${assignment_id}.`,
      targetUrl: '/admin/enrollments'
    });
    flushDbToDisk();

    res.json({
      success: true,
      message: 'Assignment submitted successfully!',
      filePath: fileRelativePath
    });
  } catch (error) {
    logger.error('Assignment submission error:', error);
    res.status(500).json({ success: false, message: 'Internal server error.' });
  }
});

/**
 * POST /api/student/project/submit
 * Handles submitting project link and details
 */
router.post('/project/submit', upload.single('submission'), async (req, res) => {
  try {
    const { project_id, title, description, github_link, demo_link } = req.body;
    const db = getDb();
    
    if (!project_id) {
      return res.status(400).json({ success: false, message: 'Project ID is required.' });
    }

    const student = db.prepare('SELECT id FROM students WHERE user_id = ?').get(req.user.id);
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student profile not found.' });
    }

    // Verify project exists
    const project = db.prepare('SELECT id FROM projects WHERE id = ? AND is_active = 1').get(project_id);
    if (!project) {
      return res.status(404).json({ success: false, message: 'Project not found.' });
    }

    let fileRelativePath = null;
    if (req.file) {
      fileRelativePath = `/uploads/submissions/${req.file.filename}`;
    }

    const existing = db.prepare('SELECT id, status FROM project_submissions WHERE project_id = ? AND student_id = ?').get(project_id, student.id);

    if (existing) {
      if (['approved', 'under_review'].includes(existing.status) && existing.status !== 'resubmit') {
        // If under review or approved, block resubmission unless explicitly requested
        return res.status(400).json({ success: false, message: 'Project submission is already under review or approved.' });
      }

      db.prepare(`
        UPDATE project_submissions 
        SET title = ?, description = ?, github_link = ?, demo_link = ?, 
            file_path = COALESCE(?, file_path), status = 'submitted', submitted_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(title || '', description || '', github_link || '', demo_link || '', fileRelativePath, existing.id);
    } else {
      db.prepare(`
        INSERT INTO project_submissions (project_id, student_id, title, description, github_link, demo_link, file_path, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'submitted')
      `).run(project_id, student.id, title || '', description || '', github_link || '', demo_link || '', fileRelativePath);
    }

    const Notification = require('../../models/Notification');
    const stuInfo = db.prepare('SELECT first_name, last_name FROM students WHERE id = ?').get(student.id);
    const stuActorName = stuInfo ? `${stuInfo.first_name || ''} ${stuInfo.last_name || ''}`.trim() : 'Student';
    Notification.notifyAdmins({
      actorUserId: req.user.id,
      actorName: stuActorName,
      eventType: 'project:submitted',
      title: 'Project Submitted',
      message: `${stuActorName} submitted project "${title || '#' + project_id}".`,
      targetUrl: '/admin/enrollments'
    });
    flushDbToDisk();

    res.json({ success: true, message: 'Project submitted successfully!' });
  } catch (error) {
    logger.error('Project submission error:', error);
    res.status(500).json({ success: false, message: 'Internal server error.' });
  }
});

/**
 * POST /api/student/profile/update
 * Handles updating student profile details & completing first-login onboarding
 */
router.post('/profile/update', upload.single('photo'), async (req, res) => {
  try {
    const db = getDb();
    const {
      first_name, last_name, full_name, phone, gender, dob, address, city, state, pincode,
      college, university, degree, department, year_of_study, graduation_year, roll_number,
      complete_onboarding, return_to
    } = req.body;

    const student = db.prepare('SELECT * FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student profile not found.' });
    }

    const rawNameInput = (full_name !== undefined && String(full_name).trim())
      ? String(full_name).trim()
      : (first_name !== undefined ? String(first_name).trim() : (student.first_name || ''));
    const effectivePhone = (phone !== undefined && String(phone).trim())
      ? String(phone).trim().replace(/^\+91\s*/, '').replace(/\s+/g, '')
      : (student.phone || '');

    if (!rawNameInput) {
      return res.status(400).json({ success: false, message: 'Full name is required.' });
    }
    if (!effectivePhone || effectivePhone === 'N/A') {
      return res.status(400).json({ success: false, message: 'Phone number is required.' });
    }

    const { computeYearOfStudy } = require('../../utils/helpers');
    const isOnboarding = complete_onboarding === '1' || complete_onboarding === 'true' || complete_onboarding === true;
    const effGender = gender !== undefined ? String(gender).trim().toLowerCase() : (student.gender || '');
    const effCollege = college !== undefined ? String(college).trim() : (student.college || '');
    const effUniversity = university !== undefined ? String(university).trim() : (student.university || '');
    const effDegree = degree !== undefined ? String(degree).trim() : (student.degree || '');
    const effDepartment = department !== undefined ? String(department).trim() : (student.department || '');
    const effGradYear = graduation_year !== undefined ? String(graduation_year).trim() : (student.graduation_year || '');
    const rawReqYear = year_of_study !== undefined ? String(year_of_study).trim() : '';
    const computedYear = computeYearOfStudy(effDegree, effGradYear);
    const isExplicitWorkProf = rawReqYear.toLowerCase() === 'working professional';
    const degreeOrGradChanged = (
      (degree !== undefined && effDegree !== String(student.degree || '').trim()) ||
      (graduation_year !== undefined && effGradYear !== String(student.graduation_year || '').trim())
    );
    let effYearOfStudy = rawReqYear || (student.year_of_study || '');
    if (!isExplicitWorkProf && computedYear) {
      if (isOnboarding || !effYearOfStudy || degreeOrGradChanged || year_of_study === undefined) {
        effYearOfStudy = computedYear;
      }
    }

    if (isOnboarding) {
      if (!/^[6-9]?\d{10}$/.test(effectivePhone.replace(/^\+?91/, ''))) {
        return res.status(400).json({ success: false, message: 'Please enter a valid 10-digit contact number.' });
      }
      if (!['male', 'female', 'other'].includes(effGender)) {
        return res.status(400).json({ success: false, message: 'Please select your gender.' });
      }
      if (!effCollege || !effUniversity || !effDegree || !effDepartment || !effGradYear) {
        return res.status(400).json({ success: false, message: 'Please fill in all required college and academic details.' });
      }
    }

    let cleanFirst = rawNameInput;
    let cleanLast = last_name !== undefined ? String(last_name).trim() : (student.last_name || '');
    if ((last_name === undefined || full_name !== undefined) && rawNameInput.includes(' ')) {
      const parsed = splitFullName(rawNameInput, rawNameInput, '');
      cleanFirst = parsed.first_name;
      cleanLast = parsed.last_name;
    } else if (cleanLast && !cleanFirst.includes(' ') && cleanFirst.toLowerCase() === cleanLast.toLowerCase()) {
      cleanLast = '';
    }

    let photoPath = student.photo;
    if (req.file) {
      photoPath = `/uploads/photos/${req.file.filename}`;
    }

    const hasCompleteDetails = Boolean(
      cleanFirst &&
      effectivePhone && effectivePhone !== 'N/A' &&
      ['male', 'female', 'other'].includes(effGender) &&
      effCollege && effCollege !== 'AROX Tech Academy' &&
      effUniversity && effDegree && effDepartment && effGradYear
    );
    const nextProfileCompleted = (isOnboarding || hasCompleteDetails || Number(student.profile_completed || 0) === 1) ? 1 : 0;

    db.prepare(`
      UPDATE students 
      SET first_name = ?, last_name = ?, phone = ?, gender = COALESCE(?, gender), dob = COALESCE(?, dob), 
          address = COALESCE(?, address), city = COALESCE(?, city), state = COALESCE(?, state), pincode = COALESCE(?, pincode), photo = ?,
          college = COALESCE(?, college), university = COALESCE(?, university), degree = COALESCE(?, degree), department = COALESCE(?, department), 
          year_of_study = COALESCE(?, year_of_study), graduation_year = COALESCE(?, graduation_year), roll_number = COALESCE(?, roll_number),
          profile_completed = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      cleanFirst, cleanLast, effectivePhone, effGender || null, dob || null,
      address || null, city || null, state || null, pincode || null, photoPath,
      effCollege || null, effUniversity || null, effDegree || null, effDepartment || null,
      effYearOfStudy || null, effGradYear || null, roll_number || null, nextProfileCompleted, student.id
    );

    db.prepare('UPDATE users SET first_name = ?, last_name = ?, phone = ?, photo = COALESCE(?, photo), updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(cleanFirst, cleanLast, effectivePhone, photoPath || null, req.user.id);

    flushDbToDisk();

    const safeReturnTo = (return_to && String(return_to).startsWith('/') && !String(return_to).startsWith('//'))
      ? String(return_to)
      : '/student/dashboard';

    res.json({
      success: true,
      message: isOnboarding ? 'Profile setup completed!' : 'Profile updated successfully!',
      photo: photoPath,
      year_of_study: effYearOfStudy || '',
      profile_completed: nextProfileCompleted,
      redirectUrl: safeReturnTo
    });
  } catch (error) {
    logger.error('Profile update error:', error);
    res.status(500).json({ success: false, message: 'Internal server error.' });
  }
});

/**
 * POST /api/student/profile/password
 * Handles changing student account password
 */
router.post('/profile/password', async (req, res) => {
  try {
    const { current_password, new_password } = req.body;
    const db = getDb();

    if (!current_password || !new_password) {
      return res.status(400).json({ success: false, message: 'Current password and new password are required.' });
    }
    if (!String(new_password).trim() || String(new_password).length < 6) {
      return res.status(400).json({ success: false, message: 'New password must be at least 6 characters long.' });
    }

    const user = db.prepare(`
      SELECT u.*, r.name as role_name
      FROM users u
      LEFT JOIN roles r ON u.role_id = r.id
      WHERE u.id = ? AND u.deleted_at IS NULL
    `).get(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    let isMatch = false;
    if (user.password_hash) {
      isMatch = await bcrypt.compare(current_password, user.password_hash);
    }
    if (!isMatch && authController.isDemoFallbackAllowed(user, current_password)) {
      isMatch = true;
    }
    if (!isMatch) {
      return res.status(400).json({ success: false, message: 'Incorrect current password.' });
    }

    const { nextTv } = await authController.applyPasswordUpdate(user.id, new_password);
    const refreshedToken = authController.signUserToken(user, user.role_name || 'student', nextTv);
    const cookieOpts = authController.getCookieOpts();
    res.cookie('student_token', refreshedToken, cookieOpts);
    if (req.cookies && req.cookies.token) {
      try {
        const jwt = require('jsonwebtoken');
        const authConfig = require('../../config/auth');
        const decodedGen = jwt.verify(req.cookies.token, authConfig.secret);
        if (decodedGen && Number(decodedGen.id) === Number(user.id)) {
          res.cookie('token', refreshedToken, cookieOpts);
        }
      } catch (_) {}
    }

    res.json({ success: true, message: 'Password changed successfully!', data: { token: refreshedToken, userId: user.id, role: user.role_name || 'student' } });
  } catch (error) {
    logger.error('Password change error:', error);
    res.status(500).json({ success: false, message: 'Internal server error.' });
  }
});

/**
 * POST /api/student/attendance/mark
 * Marks attendance for today with server-side IST date validation and rate limiting
 */
router.post('/attendance/mark', attendanceLimiter, async (req, res) => {
  try {
    const { course_id } = req.body;
    const db = getDb();

    if (!course_id) {
      return res.status(400).json({ success: false, message: 'Course ID is required.' });
    }

    const student = db.prepare('SELECT id, first_name, last_name FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student profile not found.' });
    }

    // Strict IST current server date & time
    const istNow = new Date(Date.now() + 330 * 60000);
    const todayStr = istNow.toISOString().split('T')[0];
    const timeStr = istNow.toISOString().slice(11, 16);

    if (req.body.date && String(req.body.date).trim() !== todayStr) {
      return res.status(403).json({ success: false, message: `Attendance can strictly be marked for today (${todayStr}) only.` });
    }

    const requestedStatus = req.body.status ? String(req.body.status).trim().toLowerCase() : 'present';
    if (!['present', 'absent'].includes(requestedStatus)) {
      return res.status(400).json({ success: false, message: 'Invalid status. Only "present" or "absent" is allowed.' });
    }

    // Verify active non-deleted registration + conducting window configuration
    const {
      getIstNowInfo,
      evaluateCourseAttendanceWindow,
      resolveOverrideForDate,
      resolveAttendanceMethodForEnrollment,
      reconcileExpiredTodayAbsentForStudent
    } = require('../../services/attendanceWindowService');
    const { formatDisplayName } = require('../../utils/helpers');
    const istInfo = getIstNowInfo();

    const registration = db.prepare(`
      SELECT r.id, r.batch_id, r.trainer_id, r.assignment_confirmed,
             r.trainer_id AS reg_trainer_id, r.batch_name AS reg_batch_name,
             COALESCE(r.start_date, b.start_date, c.start_date) as start_date,
             COALESCE(r.end_date, b.end_date, c.end_date) as end_date,
             r.status, COALESCE(r.confirmed_schedule_days, b.schedule_days, 'Mon-Sat') as schedule_days,
             COALESCE(NULLIF(TRIM(r.class_timing), ''), NULLIF(TRIM(b.class_timing), ''), c.class_timing) as class_timing,
             COALESCE(b.class_available, c.class_available, 1) as class_available,
             COALESCE(r.mode, b.mode, c.mode, 'online') as effective_mode
      FROM registrations r
      JOIN courses c ON r.course_id = c.id
      LEFT JOIN batches b ON r.batch_id = b.id
      WHERE r.student_id = ? AND r.course_id = ? AND r.deleted_at IS NULL AND COALESCE(LOWER(r.status), '') != 'cancelled'
      ORDER BY r.id DESC LIMIT 1
    `).get(student.id, course_id);
    if (!registration) {
      return res.status(400).json({ success: false, message: 'You are not actively registered for this course.' });
    }

    const today = new Date(todayStr + 'T00:00:00Z');
    if (registration.start_date) {
      const start = new Date(String(registration.start_date).slice(0, 10) + 'T00:00:00Z');
      if (!isNaN(start.getTime()) && today < start) {
        return res.status(400).json({ success: false, message: 'Attendance marking has not started yet (Course start date: ' + registration.start_date + ').' });
      }
    }
    if (registration.end_date) {
      const end = new Date(String(registration.end_date).slice(0, 10) + 'T00:00:00Z');
      if (!isNaN(end.getTime()) && today > end) {
        return res.status(400).json({ success: false, message: 'Attendance marking has ended (Course end date: ' + registration.end_date + ').' });
      }
    }

    // Check if today is a holiday or outside scheduled class days / override window
    const existing = db.prepare('SELECT id, status, remarks FROM attendance WHERE student_id = ? AND course_id = ? AND date = ?').get(student.id, course_id, todayStr);
    if (existing && String(existing.status || '').toLowerCase() === 'holiday') {
      return res.status(403).json({ success: false, message: 'Today is marked as a Holiday by Admin.' });
    }

    const todayOverride = resolveOverrideForDate(db, {
      registrationId: registration.id,
      batchId: registration.batch_id,
      courseId: course_id,
      targetDate: todayStr
    });
    const windowEval = evaluateCourseAttendanceWindow(registration, istInfo, todayOverride);
    if (!windowEval.canMark) {
      if (windowEval.state === 'closed') {
        reconcileExpiredTodayAbsentForStudent(db, student.id, istInfo);
        return res.status(403).json({
          success: false,
          autoAbsentMarked: true,
          message: `Class conducting window closed (${windowEval.windowLabel} IST). Today's attendance has been recorded as Absent.`
        });
      }
      return res.status(403).json({ success: false, message: windowEval.reason || 'Attendance window is not open right now.' });
    }

    if (existing) {
      return res.status(400).json({ success: false, message: 'Attendance already marked for today and locked. Contact Admin to update.' });
    }

    const status = requestedStatus;
    const method = resolveAttendanceMethodForEnrollment(registration.effective_mode, req.body.method);
    const remarks = req.body.remarks ? String(req.body.remarks).trim() : null;

    // Mark attendance
    const insertResult = db.prepare(`
      INSERT INTO attendance (student_id, course_id, date, status, check_in_time, method, remarks, marked_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(student.id, course_id, todayStr, status, status === 'absent' ? null : timeStr, method, remarks, req.user.id);

    try {
      db.prepare(`
        INSERT INTO attendance_audit_logs (student_id, course_id, registration_id, date, previous_status, new_status, action_type, reason, actor_user_id, actor_name, actor_role)
        VALUES (?, ?, ?, ?, NULL, ?, 'self_mark', ?, ?, ?, 'student')
      `).run(student.id, course_id, registration.id, todayStr, status, remarks || `Self marked (${method})`, req.user.id, formatDisplayName(student.first_name, student.last_name, 'Student'));
    } catch (_) {}

    flushDbToDisk();

    logAudit(req, {
      action: 'MARK_ATTENDANCE',
      module: 'attendance',
      entityType: 'attendance',
      entityId: insertResult.lastInsertRowid,
      newValues: { student_id: student.id, course_id, date: todayStr, status, method, check_in_time: timeStr }
    });

    const stuDisplay = formatDisplayName(student.first_name, student.last_name, 'Student');
    syncService.broadcast('attendance:marked', {
      studentId: student.id,
      studentName: stuDisplay,
      courseId: course_id,
      date: todayStr,
      status,
      method,
      time: timeStr,
      message: `${stuDisplay} marked ${status} attendance for today (${todayStr}).`
    });

    const Notification = require('../../models/Notification');
    Notification.notifyAdmins({
      actorUserId: req.user.id,
      actorName: stuDisplay,
      eventType: 'attendance:marked',
      title: 'Student Attendance Marked',
      message: `${stuDisplay} marked ${status} (${method}) attendance for today (${todayStr}).`,
      targetUrl: '/admin/attendance'
    });
    const courseRow = db.prepare('SELECT trainer_id, title FROM courses WHERE id = ?').get(course_id);
    const effectiveTrainerId = registration.trainer_id || (courseRow && courseRow.trainer_id);
    if (effectiveTrainerId) {
      Notification.createTargeted({
        recipientUserId: effectiveTrainerId,
        recipientRole: 'employee',
        actorUserId: req.user.id,
        actorName: stuDisplay,
        eventType: 'attendance:marked',
        title: 'Course Attendance Logged',
        message: `${stuDisplay} marked ${status} (${method}) in ${(courseRow && courseRow.title) || 'Course'} (${todayStr}).`,
        targetUrl: '/employee/internships'
      });
    }

    try {
      const certificateService = require('../../services/certificateService');
      const attReg = db.prepare("SELECT id FROM registrations WHERE student_id = ? AND course_id = ? AND deleted_at IS NULL AND COALESCE(LOWER(status), '') != 'cancelled' ORDER BY id DESC LIMIT 1").get(student.id, course_id);
      if (attReg) certificateService.evaluateAndRequestApproval(attReg.id, req.user.id);
    } catch (certEvalErr) {
      logger.warn('Student attendance mark cert check skipped:', certEvalErr.message);
    }

    res.json({ success: true, message: 'Attendance marked successfully!', status, method, time: timeStr, date: todayStr });
  } catch (error) {
    logger.error('Mark attendance error:', error);
    res.status(500).json({ success: false, message: 'Internal server error.' });
  }
});

/**
 * PUT /api/student/attendance/today
 * Allows a student to mark OR update their own attendance strictly for TODAY (IST) within course dates
 */
router.put('/attendance/today', attendanceLimiter, async (req, res) => {
  try {
    const { course_id } = req.body;
    const db = getDb();

    if (!course_id) {
      return res.status(400).json({ success: false, message: 'Course ID is required.' });
    }

    const student = db.prepare('SELECT id, first_name, last_name FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student profile not found.' });
    }

    const istNow = new Date(Date.now() + 330 * 60000);
    const todayStr = istNow.toISOString().split('T')[0];
    const timeStr = istNow.toISOString().slice(11, 16);

    if (req.body.date && String(req.body.date).trim() !== todayStr) {
      return res.status(403).json({ success: false, message: `Historical or future attendance (${req.body.date}) cannot be modified by students.` });
    }

    const requestedStatus = req.body.status ? String(req.body.status).trim().toLowerCase() : 'present';
    if (!['present', 'absent'].includes(requestedStatus)) {
      return res.status(400).json({ success: false, message: 'Invalid status. Only "present" or "absent" is allowed.' });
    }

    const {
      getIstNowInfo,
      evaluateCourseAttendanceWindow,
      resolveOverrideForDate,
      resolveAttendanceMethodForEnrollment,
      reconcileExpiredTodayAbsentForStudent
    } = require('../../services/attendanceWindowService');
    const { formatDisplayName } = require('../../utils/helpers');
    const istInfo = getIstNowInfo();

    const registration = db.prepare(`
      SELECT r.id, r.batch_id, r.trainer_id, r.assignment_confirmed,
             r.trainer_id AS reg_trainer_id, r.batch_name AS reg_batch_name,
             COALESCE(r.start_date, b.start_date, c.start_date) as start_date,
             COALESCE(r.end_date, b.end_date, c.end_date) as end_date,
             r.status, COALESCE(r.confirmed_schedule_days, b.schedule_days, 'Mon-Sat') as schedule_days,
             COALESCE(NULLIF(TRIM(r.class_timing), ''), NULLIF(TRIM(b.class_timing), ''), c.class_timing) as class_timing,
             COALESCE(b.class_available, c.class_available, 1) as class_available,
             COALESCE(r.mode, b.mode, c.mode, 'online') as effective_mode
      FROM registrations r
      JOIN courses c ON r.course_id = c.id
      LEFT JOIN batches b ON r.batch_id = b.id
      WHERE r.student_id = ? AND r.course_id = ? AND r.deleted_at IS NULL AND COALESCE(LOWER(r.status), '') != 'cancelled'
      ORDER BY r.id DESC LIMIT 1
    `).get(student.id, course_id);
    if (!registration) {
      return res.status(400).json({ success: false, message: 'You are not actively registered for this course.' });
    }

    const today = new Date(todayStr + 'T00:00:00Z');
    if (registration.start_date) {
      const start = new Date(String(registration.start_date).slice(0, 10) + 'T00:00:00Z');
      if (!isNaN(start.getTime()) && today < start) {
        return res.status(400).json({ success: false, message: 'Attendance marking has not started yet (Course start date: ' + registration.start_date + ').' });
      }
    }
    if (registration.end_date) {
      const end = new Date(String(registration.end_date).slice(0, 10) + 'T00:00:00Z');
      if (!isNaN(end.getTime()) && today > end) {
        return res.status(400).json({ success: false, message: 'Attendance marking has ended (Course end date: ' + registration.end_date + ').' });
      }
    }

    const existing = db.prepare('SELECT id, check_in_time, status, remarks FROM attendance WHERE student_id = ? AND course_id = ? AND date = ?').get(student.id, course_id, todayStr);
    if (existing && String(existing.status || '').toLowerCase() === 'holiday') {
      return res.status(403).json({ success: false, message: 'Today is marked as a Holiday by Admin.' });
    }

    const todayOverride = resolveOverrideForDate(db, {
      registrationId: registration.id,
      batchId: registration.batch_id,
      courseId: course_id,
      targetDate: todayStr
    });
    const windowEval = evaluateCourseAttendanceWindow(registration, istInfo, todayOverride);
    if (!windowEval.canMark) {
      if (windowEval.state === 'closed') {
        reconcileExpiredTodayAbsentForStudent(db, student.id, istInfo);
        return res.status(403).json({
          success: false,
          autoAbsentMarked: true,
          message: `Class conducting window closed (${windowEval.windowLabel} IST). Today's attendance cannot be modified and is set to Absent.`
        });
      }
      return res.status(403).json({ success: false, message: windowEval.reason || 'Attendance window is not open right now.' });
    }

    const status = requestedStatus;
    const method = resolveAttendanceMethodForEnrollment(registration.effective_mode, req.body.method);
    const remarks = req.body.remarks !== undefined ? (req.body.remarks ? String(req.body.remarks).trim() : null) : null;

    if (existing) {
      return res.status(403).json({
        success: false,
        locked: true,
        message: 'Today\'s attendance has already been marked and locked. Contact Admin if any correction is required.'
      });
    }

    db.prepare(`
      INSERT INTO attendance (student_id, course_id, date, status, check_in_time, method, remarks, marked_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(student.id, course_id, todayStr, status, status === 'absent' ? null : timeStr, method, remarks, req.user.id);

    const saved = db.prepare('SELECT * FROM attendance WHERE student_id = ? AND course_id = ? AND date = ?').get(student.id, course_id, todayStr);

    try {
      db.prepare(`
        INSERT INTO attendance_audit_logs (student_id, course_id, registration_id, date, previous_status, new_status, action_type, reason, actor_user_id, actor_name, actor_role)
        VALUES (?, ?, ?, ?, ?, ?, 'self_mark', ?, ?, ?, 'student')
      `).run(student.id, course_id, registration.id, todayStr, existing ? existing.status : null, status, remarks || `Self update (${method})`, req.user.id, formatDisplayName(student.first_name, student.last_name, 'Student'));
    } catch (_) {}

    flushDbToDisk();

    logAudit(req, {
      action: existing ? 'STUDENT_UPDATE_TODAY_ATTENDANCE' : 'MARK_ATTENDANCE',
      module: 'attendance',
      entityType: 'attendance',
      entityId: saved ? saved.id : null,
      newValues: { student_id: student.id, course_id, date: todayStr, status, method, remarks }
    });

    const stuDisplay = formatDisplayName(student.first_name, student.last_name, 'Student');
    syncService.broadcast('attendance:marked', {
      studentId: student.id,
      studentName: stuDisplay,
      courseId: course_id,
      date: todayStr,
      status,
      method,
      time: saved ? saved.check_in_time : timeStr,
      message: `${stuDisplay} updated today's attendance (${todayStr}) to ${status.toUpperCase()}.`
    });

    const Notification = require('../../models/Notification');
    Notification.notifyAdmins({
      actorUserId: req.user.id,
      actorName: stuDisplay,
      eventType: 'attendance:marked',
      title: 'Student Attendance Updated',
      message: `${stuDisplay} updated today's attendance (${todayStr}) to ${status.toUpperCase()}.`,
      targetUrl: '/admin/attendance'
    });
    const courseRow = db.prepare('SELECT trainer_id, title FROM courses WHERE id = ?').get(course_id);
    const effectiveTrainerId = registration.trainer_id || (courseRow && courseRow.trainer_id);
    if (effectiveTrainerId) {
      Notification.createTargeted({
        recipientUserId: effectiveTrainerId,
        recipientRole: 'employee',
        actorUserId: req.user.id,
        actorName: stuDisplay,
        eventType: 'attendance:marked',
        title: 'Course Attendance Updated',
        message: `${stuDisplay} updated today's attendance (${todayStr}) to ${status.toUpperCase()}.`,
        targetUrl: '/employee/internships'
      });
    }

    try {
      const certificateService = require('../../services/certificateService');
      certificateService.evaluateAndRequestApproval(registration.id, req.user.id);
    } catch (certEvalErr) {
      logger.warn('Student attendance update cert check skipped:', certEvalErr.message);
    }

    res.json({
      success: true,
      message: existing ? 'Today\'s attendance updated successfully!' : 'Attendance marked successfully!',
      data: saved,
      time: saved ? saved.check_in_time : timeStr,
      date: todayStr
    });
  } catch (error) {
    logger.error('Update today attendance error:', error);
    res.status(500).json({ success: false, message: 'Internal server error.' });
  }
});

/**
 * GET /api/student/attendance/calendar
 * Returns enrollment calendar days, summary counters (Holiday excluded from denominator), and today's window state.
 */
router.get('/attendance/calendar', (req, res) => {
  try {
    const db = getDb();
    const courseId = parseInt(req.query.course_id, 10);
    if (!courseId) return res.status(400).json({ success: false, message: 'course_id query parameter is required.' });

    const student = db.prepare('SELECT id, first_name, last_name FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
    if (!student) return res.status(404).json({ success: false, message: 'Student profile not found.' });

    const {
      getIstNowInfo,
      evaluateCourseAttendanceWindow,
      resolveOverrideForDate,
      listOverridesInRange,
      reconcileExpiredTodayAbsentForStudent,
      reconcileHistoricalMissedSessions
    } = require('../../services/attendanceWindowService');
    const batchService = require('../../services/batchService');
    const istInfo = getIstNowInfo();
    reconcileHistoricalMissedSessions(db, student.id, istInfo);
    reconcileExpiredTodayAbsentForStudent(db, student.id, istInfo);

    const reg = db.prepare(`
      SELECT r.id, r.course_id, r.batch_id, r.assignment_confirmed,
             r.trainer_id AS reg_trainer_id, r.batch_name AS reg_batch_name,
             COALESCE(r.start_date, b.start_date, c.start_date) AS start_date,
             COALESCE(r.end_date, b.end_date, c.end_date) AS end_date,
             COALESCE(NULLIF(TRIM(r.batch_name), ''), b.name) AS batch_name,
             COALESCE(r.confirmed_schedule_days, b.schedule_days, 'Mon-Sat') AS schedule_days,
             COALESCE(NULLIF(TRIM(r.class_timing), ''), NULLIF(TRIM(b.class_timing), ''), c.class_timing) AS class_timing,
             COALESCE(b.class_available, c.class_available, 1) AS class_available,
             COALESCE(r.mode, b.mode, c.mode, 'online') AS effective_mode,
             c.title AS course_title
      FROM registrations r
      JOIN courses c ON r.course_id = c.id
      LEFT JOIN batches b ON r.batch_id = b.id
      WHERE r.student_id = ? AND r.course_id = ? AND r.deleted_at IS NULL AND COALESCE(LOWER(r.status), '') != 'cancelled'
      ORDER BY r.id DESC LIMIT 1
    `).get(student.id, courseId);
    if (!reg) return res.status(404).json({ success: false, message: 'Active enrollment not found.' });

    const monthParam = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? String(req.query.month) : istInfo.todayStr.slice(0, 7);
    const [mYear, mMonth] = monthParam.split('-').map(Number);
    const monthStartStr = `${mYear}-${String(mMonth).padStart(2, '0')}-01`;
    const lastDayNum = new Date(Date.UTC(mYear, mMonth, 0)).getUTCDate();
    const monthEndStr = `${mYear}-${String(mMonth).padStart(2, '0')}-${String(lastDayNum).padStart(2, '0')}`;

    const records = db.prepare(`
      SELECT date, status, check_in_time, check_out_time, method, remarks, reason, updated_by_admin
      FROM attendance
      WHERE student_id = ? AND course_id = ?
      ORDER BY date ASC
    `).all(student.id, courseId);

    const startBound = reg.start_date ? String(reg.start_date).slice(0, 10) : null;
    const endBound = reg.end_date ? String(reg.end_date).slice(0, 10) : null;
    const boundedRecords = records.filter(r => {
      if (startBound && r.date < startBound) return false;
      if (endBound && r.date > endBound) return false;
      return true;
    });

    const nonHoliday = boundedRecords.filter(r => r.status !== 'holiday');
    const presentCount = nonHoliday.filter(r => r.status === 'present').length;
    const absentCount = nonHoliday.filter(r => r.status === 'absent').length;
    const holidayCount = boundedRecords.filter(r => r.status === 'holiday').length;
    const rate = nonHoliday.length > 0 ? Math.round((presentCount / nonHoliday.length) * 100) : 0;

    const daysMap = {};
    records.forEach(r => {
      daysMap[String(r.date).slice(0, 10)] = { ...r };
    });

    const overrideMap = listOverridesInRange(db, {
      registrationId: reg.id,
      batchId: reg.batch_id,
      courseId,
      startDate: monthStartStr,
      endDate: monthEndStr
    });
    const scheduleMap = {};
    for (let dNum = 1; dNum <= lastDayNum; dNum++) {
      const ds = `${mYear}-${String(mMonth).padStart(2, '0')}-${String(dNum).padStart(2, '0')}`;
      const inRange = (!startBound || ds >= startBound) && (!endBound || ds <= endBound);
      const ov = overrideMap[ds] || null;
      const ovType = ov ? String(ov.override_type || '').toLowerCase() : '';
      const isOvHoliday = Boolean(ov && (Number(ov.is_holiday) === 1 || ovType === 'holiday'));
      const isOvCancel = Boolean(ov && ovType === 'cancelled');
      const isOvResched = Boolean(ov && (ovType === 'time_change' || ovType === 'rescheduled'));
      const isRegularScheduled = batchService.isScheduledClassDay(ds, reg.schedule_days || 'Mon-Sat');
      scheduleMap[ds] = {
        inRange,
        isScheduled: inRange && (isOvResched || (isRegularScheduled && !isOvHoliday && !isOvCancel)),
        isHoliday: isOvHoliday || (daysMap[ds] && daysMap[ds].status === 'holiday'),
        isCancelled: isOvCancel,
        override: ov ? { type: ov.override_type, note: ov.note, class_timing: ov.class_timing } : null
      };
      if (isOvHoliday && !daysMap[ds]) {
        daysMap[ds] = {
          date: ds,
          status: 'holiday',
          reason: ov.note || 'Official Holiday',
          remarks: ov.note || 'Scheduled Holiday (Admin Override)',
          updated_by_admin: 1,
          fromOverride: true
        };
      }
    }

    const todayRec = daysMap[istInfo.todayStr] || null;
    const todayOverride = overrideMap[istInfo.todayStr] || resolveOverrideForDate(db, {
      registrationId: reg.id,
      batchId: reg.batch_id,
      courseId,
      targetDate: istInfo.todayStr
    });
    const windowEval = evaluateCourseAttendanceWindow(reg, istInfo, todayOverride);
    const isHolidayToday = Boolean((todayRec && todayRec.status === 'holiday') || windowEval.state === 'holiday');
    const canMarkToday = windowEval.canMark && !isHolidayToday && !todayRec;

    res.json({
      success: true,
      data: {
        courseId,
        courseTitle: reg.course_title,
        batchName: reg.batch_name || 'Pending Batch Assignment',
        mode: reg.effective_mode,
        scheduleDays: reg.schedule_days,
        enrollmentStart: startBound,
        enrollmentEnd: endBound,
        month: monthParam,
        todayStr: istInfo.todayStr,
        istTime: istInfo.istTime12Hr,
        windowEval,
        todayOverride,
        canMarkToday,
        todayRecord: todayRec,
        scheduleMap,
        summary: {
          present: presentCount,
          absent: absentCount,
          holiday: holidayCount,
          countedTotal: nonHoliday.length,
          percentage: rate
        },
        days: daysMap
      }
    });
  } catch (err) {
    logger.error('Student calendar attendance error:', err);
    res.status(500).json({ success: false, message: 'Failed to load attendance calendar.' });
  }
});

/**
 * POST /api/student/courses/:registrationId/modules/:moduleIndex/toggle
 * Interactive module checklist toggle persisted in student_module_progress.
 */
router.post('/courses/:registrationId/modules/:moduleIndex/toggle', (req, res) => {
  try {
    const db = getDb();
    const regId = parseInt(req.params.registrationId, 10);
    const modIdx = parseInt(req.params.moduleIndex, 10);
    if (!regId || isNaN(modIdx) || modIdx < 0) {
      return res.status(400).json({ success: false, message: 'Invalid registration or module index.' });
    }
    const student = db.prepare('SELECT id FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
    if (!student) return res.status(404).json({ success: false, message: 'Student profile not found.' });

    const reg = db.prepare('SELECT id, course_id FROM registrations WHERE id = ? AND student_id = ? AND deleted_at IS NULL').get(regId, student.id);
    if (!reg) return res.status(404).json({ success: false, message: 'Course registration not found.' });

    const existing = db.prepare('SELECT id, is_completed FROM student_module_progress WHERE registration_id = ? AND module_index = ?').get(reg.id, modIdx);
    const nextVal = req.body.is_completed !== undefined ? (req.body.is_completed ? 1 : 0) : (existing && existing.is_completed === 1 ? 0 : 1);

    if (existing) {
      db.prepare(`
        UPDATE student_module_progress
        SET is_completed = ?,
            completed_at = CASE WHEN ? = 1 THEN COALESCE(completed_at, CURRENT_TIMESTAMP) ELSE NULL END,
            module_title = COALESCE(?, module_title),
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(nextVal, nextVal, req.body.module_title || null, existing.id);
    } else {
      db.prepare(`
        INSERT INTO student_module_progress (registration_id, student_id, course_id, module_index, module_title, is_completed, completed_at)
        VALUES (?, ?, ?, ?, ?, ?, CASE WHEN ? = 1 THEN CURRENT_TIMESTAMP ELSE NULL END)
      `).run(reg.id, student.id, reg.course_id, modIdx, req.body.module_title || `Module ${modIdx + 1}`, nextVal, nextVal);
    }
    flushDbToDisk();
    res.json({ success: true, moduleIndex: modIdx, is_completed: nextVal === 1 });
  } catch (err) {
    logger.error('Module toggle error:', err);
    res.status(500).json({ success: false, message: 'Failed to update module progress.' });
  }
});

/**
 * GET /api/student/overview/enrollments
 * Live enrollment snapshot for in-place Student Overview card sync without page reloads
 */
router.get('/overview/enrollments', (req, res) => {
  try {
    const db = getDb();
    const student = db.prepare('SELECT id FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
    if (!student) {
      return res.json({ success: true, enrollments: [] });
    }
    const { getStudentOverviewEnrollments } = require('../../controllers/student/dashboardController');
    const enrollments = getStudentOverviewEnrollments(db, student.id);
    res.json({ success: true, enrollments });
  } catch (err) {
    logger.error('Student overview enrollments API error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch enrolled courses.' });
  }
});

module.exports = router;
