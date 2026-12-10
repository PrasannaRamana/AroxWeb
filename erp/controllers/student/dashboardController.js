const { getDb } = require('../../config/database');
const logger = require('../../utils/logger');
const batchService = require('../../services/batchService');
const { getIstNowInfo, evaluateCourseAttendanceWindow, reconcileExpiredTodayAbsentForStudent } = require('../../services/attendanceWindowService');
const { resolveProgramHeroImage } = require('../../data/websiteCatalog');

function resolveOverrideForDate(db, { registrationId, batchId, courseId, targetDate }) {
  if (!db || !targetDate) return null;
  try {
    return db.prepare(`
      SELECT *
      FROM class_schedule_overrides
      WHERE DATE(override_date) = DATE(?)
        AND (
          (scope_type = 'registration' AND scope_id = ?)
          OR (scope_type = 'batch' AND scope_id = ?)
          OR (scope_type = 'course' AND scope_id = ?)
        )
      ORDER BY CASE scope_type WHEN 'registration' THEN 1 WHEN 'batch' THEN 2 ELSE 3 END ASC, id DESC
      LIMIT 1
    `).get(targetDate, registrationId || 0, batchId || 0, courseId || 0) || null;
  } catch (_) {
    return null;
  }
}

function getStudentOverviewEnrollments(db, studentId, serverToday = batchService.getTodayIST()) {
  if (!db || !studentId) return [];
  const istInfo = getIstNowInfo();
  if (serverToday && serverToday !== istInfo.todayStr) istInfo.todayStr = serverToday;

  const rawCourses = db.prepare(`
    SELECT r.id, r.registration_id as reg_display_id, r.status, r.mode as reg_mode, r.program_type,
           r.balance_amount, r.paid_amount, r.total_amount, r.created_at,
           r.batch_id, r.batch_name as reg_batch_name, r.duration_track_id, r.duration_days, r.duration_mode,
           r.requested_schedule_days, r.confirmed_schedule_days, r.prev_class_timing as reg_prev_class_timing, r.class_timing_changed_at as reg_class_timing_changed_at,
           r.start_date, r.end_date, r.assignment_confirmed,
           r.trainer_id as reg_trainer_id, r.trainer_name as reg_trainer_name,
           r.class_timing as reg_class_timing, r.classroom_location as reg_classroom_location,
           r.class_available as reg_class_available, r.trainer_available_today as reg_trainer_available_today, r.trainer_status_note as reg_trainer_status_note,
           dt.label as track_label, dt.duration_days as track_duration_days,
           b.name as b_name, b.batch_code, b.trainer_id as batch_trainer_id, b.trainer_name as batch_trainer_name,
           b.class_timing as batch_class_timing, b.prev_class_timing as batch_prev_class_timing, b.class_timing_changed_at as batch_class_timing_changed_at,
           b.classroom_location as batch_classroom_location,
           b.schedule_days as batch_schedule_days, b.start_date as batch_start_date, b.end_date as batch_end_date, b.mode as batch_mode,
           b.class_available as batch_class_available, b.trainer_available_today as batch_trainer_available_today, b.trainer_status_note as batch_trainer_status_note,
           c.id as course_id, c.title as course_title, c.slug, c.category, c.image as course_image, c.duration, c.curriculum,
           c.trainer_id as course_trainer_id, c.trainer_name as course_trainer_name,
           c.batch_name as course_batch_name, c.start_date as course_start_date, c.mode as course_mode,
           c.class_timing, c.prev_class_timing, c.class_timing_changed_at, c.schedule_days as course_schedule_days,
           c.class_available, c.trainer_available_today,
           c.trainer_status_note, c.classroom_location, c.updated_at as schedule_updated_at,
           (SELECT a.status FROM attendance a WHERE a.student_id = r.student_id AND a.course_id = r.course_id AND a.date = ? LIMIT 1) as todayAttendanceStatus,
           (SELECT COUNT(*) FROM attendance a WHERE a.student_id = r.student_id AND a.course_id = r.course_id AND LOWER(COALESCE(a.status, '')) != 'holiday') as att_total,
           (SELECT COUNT(*) FROM attendance a WHERE a.student_id = r.student_id AND a.course_id = r.course_id AND LOWER(COALESCE(a.status, '')) = 'present') as att_present,
           (SELECT COUNT(*) FROM attendance a WHERE a.student_id = r.student_id AND a.course_id = r.course_id AND LOWER(COALESCE(a.status, '')) = 'absent') as att_absent,
           (SELECT COUNT(*) FROM attendance a WHERE a.student_id = r.student_id AND a.course_id = r.course_id AND LOWER(COALESCE(a.status, '')) = 'holiday') as att_holiday,
           (SELECT COUNT(*) FROM student_module_progress mp WHERE mp.registration_id = r.id AND mp.is_completed = 1) as mod_completed_count
    FROM registrations r
    JOIN courses c ON r.course_id = c.id
    LEFT JOIN batches b ON r.batch_id = b.id
    LEFT JOIN duration_tracks dt ON r.duration_track_id = dt.id
    WHERE r.student_id = ? AND r.deleted_at IS NULL AND LOWER(COALESCE(r.status, '')) != 'cancelled'
    ORDER BY r.created_at DESC, r.id DESC
  `).all(serverToday, studentId);

  return rawCourses.map(c => {
    const timeline = batchService.computeEnrollmentTimeline(c, serverToday);
    const regLow = String(c.status || '').toLowerCase();
    const attTot = parseInt(c.att_total, 10) || 0;
    const attPres = parseInt(c.att_present, 10) || 0;
    const attAbs = parseInt(c.att_absent, 10) || 0;
    const attHol = parseInt(c.att_holiday, 10) || 0;
    const courseAttPct = attTot > 0 ? Math.round((attPres / attTot) * 100) : 0;

    let totalMods = 0;
    try {
      const parsedCurr = JSON.parse(c.curriculum || '[]');
      if (Array.isArray(parsedCurr)) totalMods = parsedCurr.length;
    } catch (_) {}
    const completedMods = parseInt(c.mod_completed_count, 10) || 0;
    const curriculumPercent = regLow === 'completed'
      ? 100
      : (totalMods > 0 ? Math.min(100, Math.round((completedMods / totalMods) * 100)) : 0);

    const completionPercent = regLow === 'completed'
      ? 100
      : (completedMods > 0 ? curriculumPercent : timeline.durationPercent);

    const totalFee = Number(c.total_amount || 0);
    const paidFee = Number(c.paid_amount || 0);
    const balFee = Number(c.balance_amount || 0);
    const feePct = totalFee > 0 ? Math.min(100, Math.round((paidFee / totalFee) * 100)) : 0;

    const rawProgType = String(c.program_type || c.category || 'training').trim().toLowerCase();
    const programType = rawProgType.includes('internship') ? 'internship' : 'training';
    const heroImage = resolveProgramHeroImage({
      slug: c.slug,
      title: c.course_title,
      programType,
      image: c.course_image
    });

    const effectiveTiming = timeline.isPendingAssignment ? null : (timeline.effectiveTiming || null);
    const effectiveBatch = timeline.isPendingAssignment ? null : (timeline.effectiveBatchName || null);
    const effectiveTrainer = timeline.isPendingAssignment ? null : (timeline.effectiveTrainerName || null);
    const effectiveLocation = timeline.isPendingAssignment ? null : (timeline.effectiveLocation || null);
    const confirmedModeRaw = c.reg_mode || c.batch_mode || c.course_mode || '';
    const confirmedMode = confirmedModeRaw ? String(confirmedModeRaw).trim().toLowerCase() : null;

    const confirmedScheduleDays = timeline.isPendingAssignment ? null : (timeline.confirmedScheduleDays || null);
    const requestedScheduleDays = timeline.requestedScheduleDays || null;
    const hasConfirmedSchedule = Boolean(!timeline.isPendingAssignment && (effectiveTiming || confirmedScheduleDays));
    const hasConfirmedAvailability = Boolean(
      !timeline.isPendingAssignment &&
      (Number(c.assignment_confirmed || 0) === 1 || c.batch_id) &&
      (effectiveBatch || effectiveTiming)
    );

    const effClassAvailRaw = c.batch_id && c.batch_class_available !== undefined && c.batch_class_available !== null
      ? c.batch_class_available
      : (c.reg_class_available !== undefined && c.reg_class_available !== null ? c.reg_class_available : c.class_available);
    const effTrainerAvailRaw = c.batch_id && c.batch_trainer_available_today !== undefined && c.batch_trainer_available_today !== null
      ? c.batch_trainer_available_today
      : (c.reg_trainer_available_today !== undefined && c.reg_trainer_available_today !== null ? c.reg_trainer_available_today : c.trainer_available_today);
    const effStatusNote = (c.batch_id && c.batch_trainer_status_note)
      ? c.batch_trainer_status_note
      : (c.reg_trainer_status_note || c.trainer_status_note || '');

    const todayOverride = resolveOverrideForDate(db, {
      registrationId: c.id,
      batchId: c.batch_id,
      courseId: c.course_id,
      targetDate: serverToday
    });

    const attLow = String(c.todayAttendanceStatus || '').trim().toLowerCase();
    const isHolidayToday = Boolean(
      attLow === 'holiday' ||
      (todayOverride && (Number(todayOverride.is_holiday) === 1 || String(todayOverride.override_type || '').toLowerCase() === 'holiday'))
    );
    const isTimeChangedToday = Boolean(
      !isHolidayToday &&
      todayOverride &&
      ['time_change', 'rescheduled'].includes(String(todayOverride.override_type || '').toLowerCase())
    );
    const isCancelledToday = Boolean(
      !isHolidayToday &&
      todayOverride &&
      String(todayOverride.override_type || '').toLowerCase() === 'cancelled'
    );
    const isScheduledToday = hasConfirmedAvailability
      ? (isTimeChangedToday || batchService.isScheduledClassDay(serverToday, confirmedScheduleDays || 'Mon-Sat'))
      : false;

    const classAvailableFlag = isHolidayToday || isCancelledToday
      ? false
      : (todayOverride && todayOverride.class_available !== undefined && todayOverride.class_available !== null
          ? (todayOverride.class_available !== 0 && todayOverride.class_available !== '0')
          : (effClassAvailRaw !== 0 && effClassAvailRaw !== '0'));

    const effectiveTodayTiming = timeline.isPendingAssignment
      ? null
      : (isHolidayToday
          ? null
          : (todayOverride && todayOverride.class_timing ? todayOverride.class_timing : effectiveTiming));

    const winEval = hasConfirmedAvailability
      ? evaluateCourseAttendanceWindow({
          ...c,
          start_date: timeline.startDate,
          end_date: timeline.endDate,
          class_timing: effectiveTodayTiming,
          confirmed_schedule_days: confirmedScheduleDays,
          class_available: classAvailableFlag ? 1 : 0
        }, istInfo, todayOverride)
      : { state: 'pending_assignment', canMark: false, reason: 'Pending Admin confirmation' };

    let todayClassState = 'available';
    if (!hasConfirmedAvailability) todayClassState = 'pending';
    else if (isHolidayToday) todayClassState = 'holiday';
    else if (isCancelledToday || !classAvailableFlag || !isScheduledToday) todayClassState = 'no_class';
    else if (isTimeChangedToday) todayClassState = 'time_changed';

    let todayAttendanceState = 'not_open';
    if (!hasConfirmedAvailability) todayAttendanceState = 'not_open';
    else if (isHolidayToday || attLow === 'holiday') todayAttendanceState = 'holiday';
    else if (attLow === 'present') todayAttendanceState = 'present';
    else if (attLow === 'absent') todayAttendanceState = 'absent';
    else if (!isScheduledToday || !classAvailableFlag) todayAttendanceState = 'not_scheduled';
    else if (winEval && winEval.canMark) todayAttendanceState = 'pending';
    else todayAttendanceState = 'not_open';

    return {
      ...c,
      timeline,
      programType,
      heroImage,
      scheduleDays: confirmedScheduleDays,
      confirmedScheduleDays,
      requestedScheduleDays,
      hasConfirmedSchedule,
      hasConfirmedAvailability,
      confirmedMode,
      isPendingAssignment: timeline.isPendingAssignment,
      batch_name: effectiveBatch,
      trainer_name: effectiveTrainer,
      class_timing: effectiveTiming,
      prev_class_timing: timeline.prevClassTiming,
      class_timing_changed_at: timeline.classTimingChangedAt,
      effectiveTodayTiming,
      todayOverride,
      todayClassState,
      todayAttendanceState,
      isHolidayToday,
      isTimeChangedToday,
      isScheduledToday,
      todayWindowEval: winEval,
      classroom_location: (todayOverride && todayOverride.classroom_location) ? todayOverride.classroom_location : effectiveLocation,
      start_date: timeline.startDate,
      end_date: timeline.endDate,
      duration: timeline.durationLabel,
      durationPercent: timeline.durationPercent,
      curriculumPercent,
      isVerifiedCompleted: regLow === 'completed',
      mode: confirmedMode || timeline.effectiveMode,
      class_available: classAvailableFlag,
      trainer_available_today: effTrainerAvailRaw !== 0 && effTrainerAvailRaw !== '0',
      trainer_status_note: (todayOverride && todayOverride.note) ? todayOverride.note : effStatusNote,
      att_present: attPres,
      att_absent: attAbs,
      att_holiday: attHol,
      att_total: attTot,
      courseAttPct,
      completionPercent,
      feePct,
      totalFee,
      paidFee,
      balFee
    };
  });
}

exports.getStudentOverviewEnrollments = getStudentOverviewEnrollments;

exports.index = (req, res) => {
  try {
    const db = getDb();
    
    // Find student record associated with user (includes photo & student_id)
    const student = db.prepare('SELECT * FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
    
    if (!student) {
      return res.render('student/dashboard', {
        layout: 'layouts/student',
        title: 'Student Dashboard | AROX ERP',
        pageTitle: 'Dashboard',
        currentPath: '/student/dashboard',
        user: req.user,
        student: null,
        stats: {
          enrolled: 0,
          completed: 0,
          attendance: 0,
          completionProgress: 0,
          feeClearancePercent: 0,
          pendingPayments: 0,
          totalPayments: 0,
          paidPayments: 0,
          paymentStatusLabel: 'Fee Pending Setup',
          presentCount: 0,
          absentCount: 0,
          holidayCount: 0,
          totalAttendance: 0
        },
        courses: [],
        enrollments: [],
        recentPayments: [],
        upcomingClasses: [],
        latestRegistration: null
      });
    }

    const istInfo = getIstNowInfo();
    const serverToday = istInfo.todayStr;
    reconcileExpiredTodayAbsentForStudent(db, student.id, istInfo);

    // 1. Course Stats
    const enrolledRow = db.prepare(`
      SELECT COUNT(*) as count FROM registrations 
      WHERE student_id = ? AND deleted_at IS NULL AND LOWER(COALESCE(status, '')) IN ('confirmed', 'active', 'pending', 'enrolled')
    `).get(student.id);
    const enrolledCount = enrolledRow ? parseInt(enrolledRow.count, 10) || 0 : 0;

    const completedRow = db.prepare(`
      SELECT COUNT(*) as count FROM registrations 
      WHERE student_id = ? AND deleted_at IS NULL AND LOWER(COALESCE(status, '')) = 'completed'
    `).get(student.id);
    const issuedCertRow = db.prepare(`
      SELECT COUNT(*) as count FROM certificates
      WHERE student_id = ? AND status = 'issued' AND approval_status = 'approved'
    `).get(student.id);
    const completedCount = (issuedCertRow ? parseInt(issuedCertRow.count, 10) || 0 : 0) || (completedRow ? parseInt(completedRow.count, 10) || 0 : 0);

    // 2. Strict 3-Status Attendance Stats ('present', 'absent', 'holiday' -> holiday excluded from denominator)
    const attendanceRow = db.prepare(`
      SELECT
        SUM(CASE WHEN LOWER(COALESCE(status, '')) != 'holiday' THEN 1 ELSE 0 END) as counted_total,
        SUM(CASE WHEN LOWER(COALESCE(status, '')) = 'present' THEN 1 ELSE 0 END) as present_only,
        SUM(CASE WHEN LOWER(COALESCE(status, '')) = 'absent' THEN 1 ELSE 0 END) as absent_only,
        SUM(CASE WHEN LOWER(COALESCE(status, '')) = 'holiday' THEN 1 ELSE 0 END) as holiday_only
      FROM attendance WHERE student_id = ?
    `).get(student.id);
    
    const totalAttendance = attendanceRow ? parseInt(attendanceRow.counted_total, 10) || 0 : 0;
    const presentCount = attendanceRow ? parseInt(attendanceRow.present_only, 10) || 0 : 0;
    const absentCount = attendanceRow ? parseInt(attendanceRow.absent_only, 10) || 0 : 0;
    const holidayCount = attendanceRow ? parseInt(attendanceRow.holiday_only, 10) || 0 : 0;
    
    const attendanceRate = totalAttendance > 0
      ? Math.round((presentCount / totalAttendance) * 100)
      : 0;

    // 3. Payments sum across active enrollments
    const paymentRow = db.prepare(`
      SELECT SUM(balance_amount) as pending, SUM(total_amount) as total, SUM(paid_amount) as paid 
      FROM registrations 
      WHERE student_id = ? AND deleted_at IS NULL AND LOWER(COALESCE(status, '')) != 'cancelled'
    `).get(student.id);
    const pendingPayments = paymentRow && paymentRow.pending ? parseFloat(paymentRow.pending) || 0 : 0;
    const totalPayments = paymentRow && paymentRow.total ? parseFloat(paymentRow.total) || 0 : 0;
    const paidPayments = paymentRow && paymentRow.paid ? parseFloat(paymentRow.paid) || 0 : 0;
    const feeClearancePercent = totalPayments > 0 ? Math.min(100, Math.round((paidPayments / totalPayments) * 100)) : 0;
    let paymentStatusLabel = 'Fee Pending Setup';
    if (totalPayments > 0) {
      if (pendingPayments <= 0) paymentStatusLabel = 'Paid in Full';
      else if (paidPayments > 0) paymentStatusLabel = 'Partially Paid';
      else paymentStatusLabel = 'Payment Pending';
    }

    // 4. Enrolled Courses with Batch Hierarchy, Pending Assignment state, Website Hero Images & Strict 3-Status Attendance
    const courses = getStudentOverviewEnrollments(db, student.id, serverToday);

    const completionProgress = courses.length > 0
      ? Math.round(courses.reduce((sum, c) => sum + c.completionPercent, 0) / courses.length)
      : 0;

    // 5. Recent Payments
    const recentPayments = db.prepare(`
      SELECT p.*, c.title as course_title
      FROM payments p
      JOIN registrations r ON p.registration_id = r.id
      JOIN courses c ON r.course_id = c.id
      WHERE p.student_id = ? AND p.deleted_at IS NULL AND r.deleted_at IS NULL
      ORDER BY p.paid_at DESC, p.created_at DESC
      LIMIT 5
    `).all(student.id);

    // 6. Latest Registration (for offer letter banner)
    const latestRegistration = db.prepare(`
      SELECT registration_id, offer_letter_generated, offer_letter_path
      FROM registrations
      WHERE student_id = ? AND deleted_at IS NULL
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    `).get(student.id);

    // 7. Upcoming Classes (excludes unassigned pending batch entries cleanly with TBA labels)
    let upcomingClasses = [];
    try {
      upcomingClasses = courses
        .filter(c => c.start_date)
        .map(c => {
          const startDate = new Date(c.start_date + 'T00:00:00Z');
          const now = new Date();
          let classDate = isNaN(startDate.getTime()) ? new Date() : new Date(startDate);
          while (classDate < now) {
            classDate.setDate(classDate.getDate() + 7);
          }
          return {
            course_id: c.course_id,
            course_title: c.course_title,
            mode: c.mode || 'online',
            duration: c.duration,
            trainer_name: c.trainer_name || 'Trainer Pending Assignment',
            class_available: c.class_available,
            trainer_available_today: c.trainer_available_today,
            trainer_status_note: c.trainer_status_note || '',
            classroom_location: c.classroom_location || 'Location TBA',
            date: classDate,
            month: classDate.toLocaleString('en-IN', { month: 'short' }).toUpperCase(),
            day: classDate.getDate(),
            time: c.class_timing || 'Timing TBA'
          };
        })
        .sort((a, b) => a.date - b.date)
        .slice(0, 3);
    } catch (e) {
      logger.warn('Could not compute upcoming classes:', e.message);
    }

    res.render('student/dashboard', {
      layout: 'layouts/student',
      title: 'Student Dashboard | AROX ERP',
      pageTitle: 'Overview',
      currentPath: '/student/dashboard',
      user: req.user,
      student,
      stats: {
        enrolled: enrolledCount,
        completed: completedCount,
        attendance: attendanceRate,
        completionProgress,
        feeClearancePercent,
        pendingPayments,
        totalPayments,
        paidPayments,
        paymentStatusLabel,
        presentCount,
        absentCount,
        holidayCount,
        totalAttendance
      },
      courses,
      enrollments: courses,
      recentPayments,
      latestRegistration,
      upcomingClasses
    });
  } catch (error) {
    logger.error('Student Dashboard Error:', error);
    res.status(500).render('website/error', {
      layout: 'layouts/student',
      title: 'Error - Student Portal',
      code: 500,
      message: 'Something went wrong loading your dashboard. Please try again later.',
      user: req.user || { first_name: 'Student', last_name: '', role: 'student' }
    });
  }
};
