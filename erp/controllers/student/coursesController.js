const { getDb } = require('../../config/database');
const logger = require('../../utils/logger');
const batchService = require('../../services/batchService');
const { findWebsiteCourseMatch, extractCourseRichData } = require('../../data/websiteCatalog');

function safeParseArray(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  try {
    const str = String(raw).trim();
    if (str.startsWith('[')) {
      const p = JSON.parse(str);
      return Array.isArray(p) ? p : [];
    }
    return str.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
  } catch (_) {
    return [];
  }
}

exports.index = (req, res) => {
  try {
    const db = getDb();
    const student = db.prepare('SELECT id, student_id, first_name, last_name, email, phone, photo, referral_code, referred_by FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
    
    if (!student) {
      return res.render('student/courses/index', {
        layout: 'layouts/student',
        title: 'My Courses | AROX ERP',
        pageTitle: 'My Courses',
        currentPath: '/student/courses',
        user: req.user,
        student: null,
        courses: []
      });
    }

    const todayStr = batchService.getTodayIST();

    const rawCourses = db.prepare(`
      SELECT c.*,
             r.id as registration_id,
             r.registration_id as reg_code,
             r.status as reg_status,
             r.created_at as enrolled_at,
             r.offer_letter_generated,
             r.assignment_confirmed,
             r.batch_id,
             r.batch_name as reg_batch_name,
             r.duration_track_id, r.duration_days,
             r.start_date, r.end_date,
             r.trainer_id as reg_trainer_id, r.trainer_name as reg_trainer_name,
             r.class_timing as reg_class_timing, r.classroom_location as reg_classroom_location,
             COALESCE(r.mode, b.mode, c.mode, 'online') as reg_mode,
             b.name as b_name, b.batch_code, b.trainer_id as batch_trainer_id, b.trainer_name as batch_trainer_name,
             b.class_timing as batch_class_timing, b.classroom_location as batch_classroom_location,
             b.schedule_days as batch_schedule_days, b.start_date as batch_start_date, b.end_date as batch_end_date,
             dt.label as track_label, dt.duration_days as track_duration_days,
             c.trainer_id as course_trainer_id, c.trainer_name as course_trainer_name, c.batch_name as course_batch_name,
             c.start_date as course_start_date,
             r.total_amount, r.paid_amount, r.balance_amount,
             (SELECT COUNT(*) FROM certificates cert WHERE cert.registration_id = r.id AND cert.status = 'issued' AND cert.approval_status = 'approved') as approved_cert_count,
             (SELECT COUNT(*) FROM student_module_progress mp WHERE mp.registration_id = r.id AND mp.is_completed = 1) as mod_completed_count
      FROM registrations r
      JOIN courses c ON r.course_id = c.id
      LEFT JOIN batches b ON r.batch_id = b.id
      LEFT JOIN duration_tracks dt ON r.duration_track_id = dt.id
      WHERE r.student_id = ? AND r.deleted_at IS NULL
      ORDER BY r.created_at DESC, r.id DESC
    `).all(student.id);

    const courses = rawCourses.map(course => {
      const timeline = batchService.computeEnrollmentTimeline(course, todayStr);
      const startBound = timeline.startDate;
      const endBound = timeline.endDate;
      const attRow = db.prepare(`
        SELECT COUNT(*) as total,
               SUM(CASE WHEN LOWER(COALESCE(status, '')) = 'present' THEN 1 ELSE 0 END) as present
        FROM attendance
        WHERE student_id = ? AND course_id = ?
          AND LOWER(COALESCE(status, '')) != 'holiday'
          ${startBound ? 'AND DATE(date) >= DATE(?)' : ''}
          ${endBound ? 'AND DATE(date) <= DATE(?)' : ''}
      `).get(student.id, course.id, ...(startBound ? [startBound] : []), ...(endBound ? [endBound] : []));
      const totalAtt = attRow ? parseInt(attRow.total, 10) || 0 : 0;
      const presentAtt = attRow ? parseInt(attRow.present, 10) || 0 : 0;
      const attPct = totalAtt > 0 ? Math.round((presentAtt / totalAtt) * 100) : 0;
      const regStatusLow = String(course.reg_status || '').toLowerCase();

      let totalMods = 0;
      const parsedCurr = safeParseArray(course.curriculum);
      totalMods = parsedCurr.length;
      const completedMods = parseInt(course.mod_completed_count, 10) || 0;
      const modulePct = totalMods > 0 ? Math.min(100, Math.round((completedMods / totalMods) * 100)) : 0;
      const isVerifiedCompleted = regStatusLow === 'completed';

      return {
        ...course,
        timeline,
        isPendingAssignment: timeline.isPendingAssignment,
        isVerifiedCompleted,
        reg_batch_name: timeline.isPendingAssignment ? 'Not Assigned' : timeline.effectiveBatchName,
        trainer_name: timeline.isPendingAssignment ? 'Awaiting Assignment' : timeline.effectiveTrainerName,
        class_timing: timeline.isPendingAssignment ? 'Schedule Pending' : timeline.effectiveTiming,
        duration: timeline.durationLabel,
        start_date: timeline.startDate,
        end_date: timeline.endDate,
        attendance_percent: attPct,
        module_progress_percent: isVerifiedCompleted ? 100 : modulePct,
        curriculum_percent: isVerifiedCompleted ? 100 : modulePct,
        duration_percent: isVerifiedCompleted ? 100 : timeline.durationPercent,
        progress_percent: isVerifiedCompleted ? 100 : modulePct,
        approved_cert_count: parseInt(course.approved_cert_count, 10) || 0
      };
    });

    res.render('student/courses/index', {
      layout: 'layouts/student',
      title: 'My Courses | AROX ERP',
      pageTitle: 'My Courses',
      currentPath: '/student/courses',
      user: req.user,
      student,
      courses
    });
  } catch (error) {
    logger.error('Student Courses List Error:', error);
    res.status(500).render('website/error', {
      layout: 'layouts/student',
      title: 'Error - Student Portal',
      code: 500,
      message: 'Something went wrong loading courses. Please try again later.',
      user: req.user || { first_name: 'Student', last_name: '', role: 'student' }
    });
  }
};

exports.show = (req, res) => {
  try {
    const db = getDb();
    const student = db.prepare('SELECT id, student_id, first_name, last_name, email, phone, photo, college, department, referral_code, referred_by FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
    
    if (!student) {
      return res.redirect('/student/dashboard');
    }

    const regId = req.params.id; // registration_id or course_id

    // Verify student owns this non-deleted registration without column collision
    const registrationRaw = db.prepare(`
      SELECT c.title as course_title, c.slug as course_slug, c.duration as course_duration,
             c.category, c.curriculum, c.skills, c.projects as course_projects_json,
             c.learning_outcomes, c.tech_stack,
             c.trainer_id as course_trainer_id, c.trainer_name as course_trainer_name, c.trainer_title,
             c.batch_name as course_batch_name, c.start_date as course_start_date, c.end_date as course_end_date,
             c.class_timing, c.class_available as course_class_available, c.trainer_available_today as course_trainer_available_today, c.trainer_status_note as course_trainer_status_note, c.classroom_location,
             c.description, c.short_description, c.status as course_status, c.mode as course_mode,
             r.*,
             r.batch_name as reg_batch_name,
             r.trainer_id as reg_trainer_id, r.trainer_name as reg_trainer_name,
             r.class_timing as reg_class_timing, r.classroom_location as reg_classroom_location,
             b.name as b_name, b.batch_code, b.trainer_id as batch_trainer_id, b.trainer_name as batch_trainer_name,
             b.class_timing as batch_class_timing, b.classroom_location as batch_classroom_location,
             b.class_available as batch_class_available, b.trainer_available_today as batch_trainer_available_today, b.trainer_status_note as batch_trainer_status_note,
             b.schedule_days as batch_schedule_days, b.start_date as batch_start_date, b.end_date as batch_end_date, b.mode as batch_mode,
             dt.label as track_label, dt.duration_days as track_duration_days
      FROM registrations r
      JOIN courses c ON r.course_id = c.id
      LEFT JOIN batches b ON r.batch_id = b.id
      LEFT JOIN duration_tracks dt ON r.duration_track_id = dt.id
      WHERE (r.id = ? OR r.course_id = ?) AND r.student_id = ? AND r.deleted_at IS NULL
      ORDER BY (CASE WHEN r.id = ? THEN 0 ELSE 1 END), r.id DESC
      LIMIT 1
    `).get(regId, regId, student.id, regId);

    if (!registrationRaw) {
      return res.status(404).render('website/error', {
        layout: 'layouts/student',
        title: 'Not Found - Student Portal',
        code: 404,
        message: 'Registration not found or access denied.',
        user: req.user || { first_name: 'Student', last_name: '', role: 'student' }
      });
    }

    const {
      getIstNowInfo,
      evaluateCourseAttendanceWindow,
      reconcileExpiredTodayAbsentForStudent
    } = require('../../services/attendanceWindowService');
    const istInfo = getIstNowInfo();
    const todayStr = istInfo.todayStr;
    reconcileExpiredTodayAbsentForStudent(db, student.id, istInfo);

    const timeline = batchService.computeEnrollmentTimeline(registrationRaw, todayStr);
    const registration = {
      ...registrationRaw,
      timeline,
      isPendingAssignment: timeline.isPendingAssignment,
      batch_name: timeline.isPendingAssignment ? 'Not Assigned' : timeline.effectiveBatchName,
      trainer_name: timeline.isPendingAssignment ? 'Awaiting Assignment' : timeline.effectiveTrainerName,
      class_timing: timeline.isPendingAssignment ? 'Schedule Pending' : timeline.effectiveTiming,
      effectiveTodayTiming: timeline.isPendingAssignment ? null : (timeline.effectiveTiming || null),
      todayClassState: timeline.isPendingAssignment ? 'pending' : 'available',
      classroom_location: timeline.isPendingAssignment ? 'Not Announced' : (timeline.effectiveLocation || 'Not Announced'),
      start_date: timeline.startDate,
      end_date: timeline.endDate,
      course_duration: timeline.durationLabel,
      mode: timeline.effectiveMode,
      schedule_days: timeline.confirmedScheduleDays || timeline.requestedScheduleDays || 'Schedule Pending',
      requested_schedule_days: timeline.requestedScheduleDays || null,
      confirmed_schedule_days: timeline.confirmedScheduleDays || null
    };

    // Hydrate syllabus/outcomes/techStack/projects from DB or Website catalog fallback cleanly
    let curriculum = safeParseArray(registration.curriculum);
    let skillsList = safeParseArray(registration.skills);
    let learningOutcomes = safeParseArray(registration.learning_outcomes);
    let techStack = safeParseArray(registration.tech_stack);
    let websiteProjects = safeParseArray(registration.course_projects_json);

    if (curriculum.length === 0 || skillsList.length === 0 || learningOutcomes.length === 0 || websiteProjects.length === 0) {
      const webMatch = findWebsiteCourseMatch({
        slug: registration.course_slug,
        title: registration.course_title,
        programType: registration.program_type || registration.category
      });
      if (webMatch) {
        const rich = extractCourseRichData(webMatch);
        if (rich) {
          if (curriculum.length === 0) curriculum = rich.curriculum || [];
          if (skillsList.length === 0) skillsList = rich.skills || [];
          if (learningOutcomes.length === 0) learningOutcomes = rich.outcomes || [];
          if (techStack.length === 0) techStack = rich.tech_stack || rich.skills || [];
          if (websiteProjects.length === 0) websiteProjects = rich.projects || [];
          if (!registration.description) registration.description = rich.description;
        }
      }
    }
    if (skillsList.length === 0 && techStack.length > 0) skillsList = techStack.slice();
    if (skillsList.length === 0 && curriculum.length > 0) {
      skillsList = curriculum.map(m => (m && (m.title || m.module)) ? String(m.title || m.module).trim() : '').filter(Boolean).slice(0, 6);
    }

    // Read interactive module progress from student_module_progress
    const moduleProgressRows = db.prepare(`
      SELECT module_index, is_completed FROM student_module_progress WHERE registration_id = ?
    `).all(registration.id) || [];
    const completedModSet = new Set(moduleProgressRows.filter(r => r.is_completed === 1).map(r => Number(r.module_index)));
    const regStatusLow = String(registration.status || '').toLowerCase();

    let totalTopics = 0;
    let coveredTopicsCount = 0;
    const curriculumWithProgress = curriculum.map((mod, mIdx) => {
      const modTitle = (mod && (mod.module || mod.title)) ? String(mod.module || mod.title) : `Module ${mIdx + 1}`;
      const lessons = (mod && Array.isArray(mod.lessons)) ? mod.lessons : (mod && Array.isArray(mod.points) ? mod.points : []);
      const isModCompleted = regStatusLow === 'completed' || completedModSet.has(mIdx);
      const lessonStatuses = lessons.map(title => ({ title, covered: isModCompleted }));
      totalTopics += lessons.length;
      if (isModCompleted) coveredTopicsCount += lessons.length;
      return {
        ...mod,
        module: modTitle,
        lessons,
        lessonStatuses,
        isCompleted: isModCompleted,
        coveredCount: isModCompleted ? lessons.length : 0,
        totalCount: lessons.length,
        moduleProgressPct: isModCompleted ? 100 : 0
      };
    });

    const moduleCoveragePct = curriculum.length > 0
      ? (regStatusLow === 'completed'
        ? 100
        : Math.round((curriculumWithProgress.filter(m => m.isCompleted).length / curriculum.length) * 100))
      : (regStatusLow === 'completed' ? 100 : 0);
    const curriculumPercent = moduleCoveragePct;
    const durationPercent = regStatusLow === 'completed' ? 100 : timeline.durationPercent;
    const progressPercent = curriculumPercent;

    // 1. Strict 3-Status Daily Attendance bounded to individual enrollment dates (Holiday excluded from % denominator)
    let attendance = [];
    try {
      attendance = db.prepare(`
        SELECT date, status, check_in_time, check_out_time, method, remarks, reason, updated_by_admin
        FROM attendance
        WHERE student_id = ? AND course_id = ?
        ORDER BY date DESC
      `).all(student.id, registration.course_id);
    } catch (e) {
      logger.warn('Attendance query failed:', e.message);
    }

    const boundedAttendance = attendance.filter(r => {
      if (timeline.startDate && r.date < timeline.startDate) return false;
      if (timeline.endDate && r.date > timeline.endDate) return false;
      return true;
    });
    const nonHolidayAtt = boundedAttendance.filter(r => r.status !== 'holiday');
    const attPresent = nonHolidayAtt.filter(r => r.status === 'present').length;
    const attAbsent = nonHolidayAtt.filter(r => r.status === 'absent').length;
    const attHoliday = boundedAttendance.filter(r => r.status === 'holiday').length;
    const attendanceSummary = {
      present: attPresent,
      absent: attAbsent,
      holiday: attHoliday,
      total: nonHolidayAtt.length
    };
    const attendancePercent = nonHolidayAtt.length > 0 ? Math.round((attPresent / nonHolidayAtt.length) * 100) : 0;

    let todayOverride = null;
    try {
      todayOverride = db.prepare(`
        SELECT * FROM class_schedule_overrides
        WHERE DATE(override_date) = DATE(?)
          AND ((scope_type = 'registration' AND scope_id = ?) OR (scope_type = 'batch' AND scope_id = ?) OR (scope_type = 'course' AND scope_id = ?))
        ORDER BY CASE scope_type WHEN 'registration' THEN 1 WHEN 'batch' THEN 2 ELSE 3 END ASC, id DESC
        LIMIT 1
      `).get(todayStr, registration.id, registrationRaw.batch_id || 0, registrationRaw.course_id || 0) || null;
    } catch (_) {}

    const todayWindowEval = evaluateCourseAttendanceWindow({
      ...registrationRaw,
      start_date: timeline.startDate,
      end_date: timeline.endDate,
      confirmed_schedule_days: timeline.confirmedScheduleDays,
      class_timing: (todayOverride && todayOverride.class_timing) ? todayOverride.class_timing : (timeline.effectiveTiming || registrationRaw.class_timing)
    }, istInfo, todayOverride);

    let todayAttendance = attendance.find(a => a.date === todayStr) || null;
    if (todayAttendance && todayAttendance.status === 'holiday') {
      todayWindowEval.canMark = false;
      todayWindowEval.isHoliday = true;
      todayWindowEval.reason = 'Today is marked as a Holiday by Admin.';
    }

    const attStLow = todayAttendance ? String(todayAttendance.status || '').trim().toLowerCase() : '';
    const isHolidayToday = Boolean(
      attStLow === 'holiday' ||
      todayWindowEval.isHoliday ||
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
    const isScheduledToday = !timeline.isPendingAssignment
      ? (isTimeChangedToday || batchService.isScheduledClassDay(todayStr, timeline.confirmedScheduleDays || 'Mon-Sat'))
      : false;
    const effClassAvail = registrationRaw.batch_id && registrationRaw.batch_class_available !== undefined && registrationRaw.batch_class_available !== null
      ? (registrationRaw.batch_class_available !== 0 && registrationRaw.batch_class_available !== '0')
      : (registrationRaw.class_available !== undefined && registrationRaw.class_available !== null
          ? (registrationRaw.class_available !== 0 && registrationRaw.class_available !== '0')
          : (registrationRaw.course_class_available !== 0 && registrationRaw.course_class_available !== '0'));
    registration.class_available = effClassAvail;
    registration.trainer_available_today = registrationRaw.batch_id && registrationRaw.batch_trainer_available_today !== undefined && registrationRaw.batch_trainer_available_today !== null
      ? (registrationRaw.batch_trainer_available_today !== 0 && registrationRaw.batch_trainer_available_today !== '0')
      : (registrationRaw.trainer_available_today !== undefined && registrationRaw.trainer_available_today !== null
          ? (registrationRaw.trainer_available_today !== 0 && registrationRaw.trainer_available_today !== '0')
          : (registrationRaw.course_trainer_available_today !== 0 && registrationRaw.course_trainer_available_today !== '0'));
    registration.trainer_status_note = (registrationRaw.batch_id && registrationRaw.batch_trainer_status_note)
      ? registrationRaw.batch_trainer_status_note
      : (registrationRaw.trainer_status_note || registrationRaw.course_trainer_status_note || '');

    registration.effectiveTodayTiming = timeline.isPendingAssignment
      ? null
      : (isHolidayToday
          ? null
          : ((todayOverride && todayOverride.class_timing) ? todayOverride.class_timing : (timeline.effectiveTiming || null)));

    if (timeline.isPendingAssignment) registration.todayClassState = 'pending';
    else if (isHolidayToday) registration.todayClassState = 'holiday';
    else if (isCancelledToday || !effClassAvail || !isScheduledToday) registration.todayClassState = 'no_class';
    else if (isTimeChangedToday) registration.todayClassState = 'time_changed';
    else registration.todayClassState = 'available';

    // 2. Assignments & Submissions
    let assignments = [];
    try {
      assignments = db.prepare(`
        SELECT a.*, s.submission_path, s.submission_text, s.marks, s.feedback, s.status as submission_status, s.submitted_at
        FROM assignments a
        LEFT JOIN assignment_submissions s ON a.id = s.assignment_id AND s.student_id = ?
        WHERE a.course_id = ? AND a.is_active = 1
        ORDER BY a.due_date ASC
      `).all(student.id, registration.course_id);
    } catch (e) {
      logger.warn('Assignments query failed:', e.message);
    }

    // 3. Projects & Submissions (auto-sync a course capstone project entry if website course specifies projects and DB has none yet)
    let projects = [];
    try {
      projects = db.prepare(`
        SELECT p.*, s.id as submission_id, s.title as submission_title, s.description as submission_desc, s.file_path, s.github_link, s.demo_link,
               s.marks, s.feedback, s.status as submission_status, s.submitted_at
        FROM projects p
        LEFT JOIN project_submissions s ON p.id = s.project_id AND s.student_id = ?
        WHERE p.course_id = ? AND p.is_active = 1
        ORDER BY p.due_date ASC
      `).all(student.id, registration.course_id);

      if (projects.length === 0 && websiteProjects.length > 0) {
        const firstProj = websiteProjects[0];
        const insP = db.prepare(`
          INSERT INTO projects (course_id, title, description, requirements, max_marks, is_active)
          VALUES (?, ?, ?, ?, 100, 1)
        `).run(
          registration.course_id,
          firstProj.title || `${registration.course_title} Capstone Project`,
          firstProj.desc || firstProj.subtitle || 'Complete and submit the applied capstone project for mentor review.',
          Array.isArray(firstProj.tags) ? firstProj.tags.join(', ') : ''
        );
        if (insP && insP.lastInsertRowid) {
          projects = db.prepare(`
            SELECT p.*, s.id as submission_id, s.title as submission_title, s.description as submission_desc, s.file_path, s.github_link, s.demo_link,
                   s.marks, s.feedback, s.status as submission_status, s.submitted_at
            FROM projects p
            LEFT JOIN project_submissions s ON p.id = s.project_id AND s.student_id = ?
            WHERE p.course_id = ? AND p.is_active = 1
            ORDER BY p.due_date ASC
          `).all(student.id, registration.course_id);
        }
      }
    } catch (e) {
      logger.warn('Projects query failed:', e.message);
    }

    // 4. Certificates & read-only eligibility status
    let certificates = [];
    let completionCert = null;
    let certEligibility = null;
    try {
      const CertificateModel = require('../../models/Certificate');
      const certificateService = require('../../services/certificateService');
      certificates = CertificateModel.findByRegistration(registration.id);
      completionCert = CertificateModel.findByRegistrationAndType(registration.id, 'completion');
      certEligibility = certificateService.evaluateRegistrationEligibility(registration.id);
    } catch (e) {
      logger.warn('Certificates query failed:', e.message);
    }

    // Parse student's requested certificate types (Offer Letter, Completion, Attendance, Project)
    const rawReqStr = String(registration.requirements || '').toLowerCase();
    const selectedCertTypes = rawReqStr
      ? {
          offerLetter: /offer/.test(rawReqStr),
          completion: /completion|graduation|certificate|internship|training/.test(rawReqStr),
          attendance: /attendance/.test(rawReqStr),
          project: /project/.test(rawReqStr),
          raw: registration.requirements
        }
      : { offerLetter: true, completion: true, attendance: true, project: true, raw: '' };

    // 5. Fetch Payments
    let payments = [];
    try {
      payments = db.prepare(`
        SELECT * FROM payments 
        WHERE registration_id = ? AND deleted_at IS NULL
        ORDER BY created_at DESC
      `).all(registration.id);
    } catch (e) {
      logger.warn('Payments query failed:', e.message);
    }

    res.render('student/courses/show', {
      layout: 'layouts/student',
      title: `${registration.course_title} | AROX ERP`,
      pageTitle: 'Course Details',
      currentPath: '/student/courses',
      serverToday: todayStr,
      todayWindowEval,
      todayOverride,
      curriculumPercent,
      durationPercent,
      user: req.user,
      student,
      registration,
      timeline,
      curriculum,
      curriculumWithProgress,
      skillsList,
      learningOutcomes,
      techStack,
      websiteProjects,
      selectedCertTypes,
      coveredTopicsSummary: {
        totalModules: curriculum.length,
        completedModules: curriculumWithProgress.filter(m => m.isCompleted).length,
        totalTopics,
        coveredTopicsCount,
        moduleCoveragePct,
        durationPercent: timeline.durationPercent
      },
      attendance,
      todayAttendance,
      attendancePercent,
      attendanceSummary,
      progressPercent,
      assignments,
      projects,
      certificates,
      completionCert,
      certEligibility,
      payments
    });
  } catch (error) {
    logger.error('Student Course Details Error:', error);
    res.status(500).render('website/error', {
      layout: 'layouts/student',
      title: 'Error - Student Portal',
      code: 500,
      message: 'Something went wrong loading course details. Please try again later.',
      user: req.user || { first_name: 'Student', last_name: '', role: 'student' }
    });
  }
};
