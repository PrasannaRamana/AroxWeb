const { getDb } = require('../../config/database');
const logger = require('../../utils/logger');
const batchService = require('../../services/batchService');
const {
  getIstNowInfo,
  evaluateCourseAttendanceWindow,
  resolveOverrideForDate,
  reconcileExpiredTodayAbsentForStudent,
  reconcileHistoricalMissedSessions
} = require('../../services/attendanceWindowService');

exports.index = (req, res) => {
  try {
    const db = getDb();
    const student = db.prepare('SELECT id, student_id, first_name, last_name, email, photo FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
    const istInfo = getIstNowInfo();
    const serverToday = istInfo.todayStr;
    const serverTimeIst = istInfo.istTime12Hr;

    if (!student) {
      return res.render('student/attendance/index', {
        layout: 'layouts/student',
        title: 'Attendance | AROX ERP',
        pageTitle: 'Attendance Calendar',
        currentPath: '/student/attendance',
        user: req.user,
        student: null,
        courses: [],
        serverToday,
        serverTimeIst
      });
    }

    // Auto-mark missed scheduled sessions + today's expired session window
    reconcileHistoricalMissedSessions(db, student.id, istInfo);
    reconcileExpiredTodayAbsentForStudent(db, student.id, istInfo);

    // Fetch student's active/registered courses with centralized batch & individual timeline
    const registeredCourses = db.prepare(`
      SELECT 
        r.id as registration_id,
        r.status as reg_status,
        r.batch_id, r.batch_name as reg_batch_name, r.duration_track_id, r.duration_days,
        r.assignment_confirmed, r.trainer_id as reg_trainer_id, r.trainer_name as reg_trainer_name,
        r.class_timing as reg_class_timing, r.classroom_location as reg_classroom_location,
        r.confirmed_schedule_days, r.requested_schedule_days, r.duration_mode,
        COALESCE(r.start_date, b.start_date, c.start_date) as start_date,
        COALESCE(r.end_date, b.end_date, c.end_date) as end_date,
        COALESCE(r.mode, b.mode, c.mode, 'online') as course_mode,
        COALESCE(r.confirmed_schedule_days, b.schedule_days, 'Mon-Sat') as schedule_days,
        b.name as b_name, b.batch_code, b.trainer_id as batch_trainer_id, b.trainer_name as batch_trainer_name,
        b.class_timing as batch_class_timing, b.classroom_location as batch_classroom_location,
        b.class_available as batch_class_available,
        dt.label as track_label, dt.duration_days as track_duration_days,
        c.id as course_id,
        c.title as course_title,
        c.duration as course_duration,
        c.class_timing,
        COALESCE(b.class_available, r.class_available, c.class_available, 1) as class_available,
        COALESCE(b.trainer_available_today, r.trainer_available_today, c.trainer_available_today, 1) as trainer_available_today,
        c.trainer_name,
        c.batch_name as course_batch_name,
        c.trainer_id as course_trainer_id,
        c.classroom_location
      FROM registrations r
      JOIN courses c ON r.course_id = c.id
      LEFT JOIN batches b ON r.batch_id = b.id
      LEFT JOIN duration_tracks dt ON r.duration_track_id = dt.id
      WHERE r.student_id = ? AND r.deleted_at IS NULL AND LOWER(COALESCE(r.status, '')) != 'cancelled'
      ORDER BY r.created_at DESC
    `).all(student.id) || [];

    const coursesWithAttendance = registeredCourses.map(course => {
      const timeline = batchService.computeEnrollmentTimeline(course, serverToday);
      const records = db.prepare(`
        SELECT id, date, status, check_in_time, check_out_time, method, remarks, reason, updated_by_admin
        FROM attendance
        WHERE student_id = ? AND course_id = ?
        ORDER BY date ASC
      `).all(student.id, course.course_id) || [];

      const startBound = timeline.startDate;
      const endBound = timeline.endDate;
      const bounded = records.filter(r => {
        if (startBound && r.date < startBound) return false;
        if (endBound && r.date > endBound) return false;
        return true;
      });

      const nonHoliday = bounded.filter(r => r.status !== 'holiday');
      const presentCount = nonHoliday.filter(r => r.status === 'present').length;
      const absentCount = nonHoliday.filter(r => r.status === 'absent').length;
      const holidayCount = bounded.filter(r => r.status === 'holiday').length;
      const totalRecorded = nonHoliday.length;
      const percentage = totalRecorded > 0 ? Math.round((presentCount / totalRecorded) * 100) : 0;
      const hasAdminOverride = records.some(r => r.updated_by_admin === 1);

      const todayOverride = resolveOverrideForDate(db, {
        registrationId: course.registration_id,
        batchId: course.batch_id,
        courseId: course.course_id,
        targetDate: serverToday
      });
      const todayRecord = records.find(r => r.date === serverToday) || null;
      const windowEval = evaluateCourseAttendanceWindow({
        ...course,
        start_date: startBound,
        end_date: endBound,
        class_timing: timeline.isPendingAssignment ? '' : (timeline.effectiveTiming || course.class_timing)
      }, istInfo, todayOverride);
      const isHolidayToday = Boolean((todayRecord && todayRecord.status === 'holiday') || windowEval.state === 'holiday');
      const isMarkedToday = Boolean(todayRecord);
      const canMarkToday = windowEval.canMark && !isHolidayToday && !isMarkedToday;

      return {
        ...course,
        batch_name: timeline.isPendingAssignment ? 'Pending Batch Assignment' : timeline.effectiveBatchName,
        trainer_name: timeline.isPendingAssignment ? 'Trainer Pending Assignment' : timeline.effectiveTrainerName,
        class_timing: timeline.isPendingAssignment ? 'Timing TBA' : timeline.effectiveTiming,
        isPendingAssignment: timeline.isPendingAssignment,
        start_date: startBound,
        end_date: endBound,
        course_duration: timeline.durationLabel,
        schedule_days: timeline.isPendingAssignment ? 'Schedule Pending' : timeline.scheduleDays,
        presentCount,
        presentDays: presentCount,
        absentCount,
        holidayCount,
        totalRecorded,
        totalDays: timeline.totalDays,
        remainingDays: timeline.remainingDays,
        percentage,
        hasAdminOverride,
        isMarkedToday,
        isHolidayToday,
        todayOverride,
        todayRecord,
        canMarkToday,
        dateRestrictionReason: isHolidayToday ? (todayOverride && todayOverride.note ? `Holiday: ${todayOverride.note}` : 'Marked as Holiday by Admin') : (windowEval.reason || ''),
        windowEval,
        records
      };
    });

    res.render('student/attendance/index', {
      layout: 'layouts/student',
      title: 'Attendance Calendar | AROX ERP',
      pageTitle: 'Attendance Calendar',
      currentPath: '/student/attendance',
      user: req.user,
      student,
      courses: coursesWithAttendance,
      serverToday,
      serverTimeIst
    });
  } catch (error) {
    logger.error('Student Attendance index error:', error);
    res.status(500).render('website/error', {
      layout: 'layouts/student',
      title: 'Error - Student Portal',
      code: 500,
      message: 'Failed to load attendance records.',
      user: req.user || { first_name: 'Student', last_name: '', role: 'student' }
    });
  }
};

