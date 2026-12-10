const { Client, Lead, FollowUp, EmployeeTask, EmployeeTarget, User, Student, Course } = require('../models');
const EmployeeProof = require('../models/EmployeeProof');
const logger = require('../utils/logger');
const { getDb, flushDbToDisk } = require('../config/database');
const { splitFullName, formatDisplayName } = require('../utils/helpers');
const fs = require('fs');
const path = require('path');

const PROGRAM_TYPE_SQL = "LOWER(COALESCE(NULLIF(TRIM(r.program_type), ''), CASE WHEN r.internship_id IS NOT NULL THEN 'internship' ELSE COALESCE(c.category, 'training') END))";

/**
 * Resolve the employee's unique referral code and build SQL scope filters
 * so employees only ever see students and internship enrollments attributed to their own code.
 */
function getEmployeeReferralScope(db, reqUser) {
  const roleLower = String((reqUser && reqUser.role) || '').toLowerCase();
  const isAdmin = ['admin', 'super_admin'].includes(roleLower);
  const empRow = db.prepare('SELECT id, first_name, last_name, email, referral_code FROM users WHERE id = ?').get(reqUser.id);
  let referralCode = empRow && empRow.referral_code ? empRow.referral_code.trim().toUpperCase() : null;

  if (!referralCode && empRow && !isAdmin) {
    referralCode = User.ensureEmployeeReferralCode(empRow.id, empRow.first_name, empRow.last_name, empRow.email);
  }

  const refParam = referralCode || '';
  // Students page: strictly students whose NEW account registration used this employee's referral code.
  const whereClause = isAdmin
    ? 's.deleted_at IS NULL'
    : `s.deleted_at IS NULL AND (
         s.referred_by = @empId
         ${refParam ? "OR UPPER(TRIM(COALESCE(s.referral_code, ''))) = UPPER(@empRefCode)" : ''}
         OR EXISTS (
           SELECT 1 FROM referrals rfs
           WHERE LOWER(TRIM(rfs.code)) = LOWER(TRIM(COALESCE(s.referral_code, '')))
             AND rfs.employee_id = @empId
         )
       )`;

  const regRefCond = isAdmin
    ? '1=1'
    : `(
         r.referred_by = @empId
         OR (
           COALESCE(NULLIF(TRIM(r.referral_code), ''), '') != ''
           AND (
             ${refParam ? "UPPER(TRIM(r.referral_code)) = UPPER(@empRefCode) OR " : ''}
             EXISTS (SELECT 1 FROM referrals rf WHERE LOWER(TRIM(rf.code)) = LOWER(TRIM(r.referral_code)) AND rf.employee_id = @empId)
           )
         )
       )`;

  // Referred Enrollments page: strictly course enrollments (Training/Internship) submitted with this employee's referral code,
  // regardless of whether the student account was new or already existing. Never auto-inherit from student registration referral.
  const internshipWhereClause = isAdmin
    ? 's.deleted_at IS NULL AND r.deleted_at IS NULL'
    : `s.deleted_at IS NULL AND r.deleted_at IS NULL AND ${regRefCond}`;

  return {
    isAdmin,
    employeeId: reqUser.id,
    referralCode,
    whereClause,
    regRefCond,
    internshipWhereClause,
    params: { empId: reqUser.id, empRefCode: refParam }
  };
}

/**
 * Attach ONLY enrolled courses/internships attributed to this employee's referral code onto each unique student row.
 */
function hydrateReferredStudents(db, studentRows, scope) {
  if (!studentRows || studentRows.length === 0) return [];
  const safeIds = studentRows.map(s => parseInt(s.id, 10)).filter(n => Number.isFinite(n) && n > 0);
  if (safeIds.length === 0) return [];
  const regRefSql = (scope && scope.regRefCond) ? scope.regRefCond : '1=1';
  const regRows = db.prepare(`
    SELECT
      r.id,
      r.registration_id,
      r.student_id,
      r.course_id,
      r.internship_id,
      c.title as course_title,
      ${PROGRAM_TYPE_SQL} as program_type,
      COALESCE(r.batch_name, c.batch_name) as batch_name,
      COALESCE(r.mode, c.mode, 'online') as mode,
      r.start_date,
      r.end_date,
      r.status,
      r.referral_code,
      r.created_at
    FROM registrations r
    JOIN courses c ON r.course_id = c.id
    WHERE r.student_id IN (${safeIds.join(', ')})
      AND r.deleted_at IS NULL
      AND ${regRefSql}
    ORDER BY r.created_at DESC, r.id DESC
  `).all((scope && scope.params) ? scope.params : {});

  const byStudent = new Map();
  for (const reg of regRows) {
    if (!byStudent.has(reg.student_id)) byStudent.set(reg.student_id, []);
    byStudent.get(reg.student_id).push({
      id: reg.id,
      registration_id: reg.registration_id,
      course_id: reg.course_id,
      course_title: reg.course_title,
      program_type: reg.program_type === 'internship' ? 'internship' : 'training',
      batch_name: reg.batch_name || 'Default Batch',
      mode: reg.mode || 'online',
      start_date: reg.start_date || null,
      end_date: reg.end_date || null,
      status: reg.status || 'confirmed',
      referral_code: reg.referral_code || null,
      created_at: reg.created_at
    });
  }

  return studentRows.map(s => {
    const programs = byStudent.get(s.id) || [];
    const activePrograms = programs.filter(p => String(p.status || '').toLowerCase() !== 'cancelled');
    const latestActive = activePrograms[0] || null;
    const isEnrolled = activePrograms.length > 0;
    const effectiveReferralCode = (s.referral_code && String(s.referral_code).trim()) || (!scope.isAdmin ? scope.referralCode : null);

    return {
      ...s,
      programs,
      active_programs: activePrograms,
      program_count: activePrograms.length,
      internship_count: activePrograms.filter(p => p.program_type === 'internship').length,
      training_count: activePrograms.filter(p => p.program_type !== 'internship').length,
      is_enrolled: isEnrolled,
      enrollment_status: isEnrolled ? 'enrolled' : 'not_enrolled',
      effective_referral_code: effectiveReferralCode,
      course_title: latestActive ? latestActive.course_title : null,
      batch_name: latestActive ? latestActive.batch_name : null,
      reg_status: latestActive ? latestActive.status : null
    };
  });
}

const employeeController = {
  /**
   * GET /employee/dashboard
   */
  async dashboard(req, res) {
    try {
      const db = getDb();
      const employeeId = req.user.id;
      const todayDate = new Date().toISOString().split('T')[0];
      const CallReport = require('../models/CallReport');
      const scope = getEmployeeReferralScope(db, req.user);

      // KPI data
      const clientStats = Client.getStats(employeeId);
      const pipelineStats = Lead.getPipelineStats(employeeId);
      const followUpStats = FollowUp.getStats(employeeId);
      const taskStats = EmployeeTask.getStats(employeeId);
      const callStats = CallReport.getPerformanceSummary({ employee_id: employeeId });
      const performance = EmployeeTarget.getPerformanceMetrics(employeeId);

      // Strictly only students referred by this employee's unique referral code
      const totalRefRow = db.prepare(`SELECT COUNT(*) as cnt FROM students s WHERE ${scope.whereClause}`).get(scope.params);
      const referredStudentsCount = totalRefRow ? parseInt(totalRefRow.cnt, 10) || 0 : 0;

      const regRefCond = scope.regRefCond;

      const referredStudents = db.prepare(`
        SELECT s.id, s.student_id, s.first_name, s.last_name, s.email, s.phone, s.college,
               s.referral_code, s.created_at,
               (SELECT c.title FROM registrations r JOIN courses c ON r.course_id = c.id WHERE r.student_id = s.id AND r.deleted_at IS NULL AND ${regRefCond} ORDER BY r.created_at DESC, r.id DESC LIMIT 1) as course_title,
               (SELECT r.status FROM registrations r WHERE r.student_id = s.id AND r.deleted_at IS NULL AND ${regRefCond} ORDER BY r.created_at DESC, r.id DESC LIMIT 1) as reg_status
        FROM students s
        WHERE ${scope.whereClause}
        ORDER BY s.created_at DESC
        LIMIT 25
      `).all(scope.params);

      // Strictly only course enrollments where THIS employee's referral code was used (both new and existing students)
      const totalRefEnrollRow = db.prepare(`
        SELECT COUNT(*) as cnt
        FROM registrations r
        JOIN students s ON r.student_id = s.id
        WHERE ${scope.internshipWhereClause}
      `).get(scope.params);
      const referredEnrollmentsCount = totalRefEnrollRow ? parseInt(totalRefEnrollRow.cnt, 10) || 0 : 0;

      const referredEnrollments = db.prepare(`
        SELECT r.id, r.registration_id, r.status as reg_status, r.referral_code, r.created_at,
               ${PROGRAM_TYPE_SQL} as program_type,
               c.title as course_title,
               s.student_id as student_code, s.first_name, s.last_name, s.email, s.phone, s.college
        FROM registrations r
        JOIN students s ON r.student_id = s.id
        JOIN courses c ON r.course_id = c.id
        WHERE ${scope.internshipWhereClause}
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT 25
      `).all(scope.params) || [];

      // Assigned mentor courses for this employee (batch-level, unassigned student-level, and course-level trainer assignments)
      const batchService = require('../services/batchService');
      const mentorFullName = formatDisplayName(req.user.first_name, req.user.last_name, '');
      const calcEndFallback = (startVal, durDaysVal, durStrVal) => {
        if (!startVal) return null;
        try {
          const days = (durDaysVal && Number(durDaysVal) > 0)
            ? Number(durDaysVal)
            : batchService.parseDurationDays(durStrVal || '30 Days').duration_days;
          return batchService.calculateExpectedEndDate(String(startVal).slice(0, 10), days).expected_end_date;
        } catch (_) {
          return null;
        }
      };

      const batchMentorRows = db.prepare(`
        SELECT b.id AS batch_id, b.name AS batch_name, b.program_type AS batch_program_type,
               b.mode AS batch_mode, b.class_timing AS batch_class_timing,
               b.classroom_location AS batch_classroom_location, b.schedule_days AS batch_schedule_days,
               b.start_date AS batch_start_date, b.end_date AS batch_end_date,
               b.class_available AS batch_class_available,
               c.id AS id, c.title, c.slug, c.category, c.mode, c.duration, c.class_timing,
               c.classroom_location, c.start_date, c.end_date, c.class_available,
               (SELECT COUNT(DISTINCT r.student_id) FROM registrations r WHERE r.batch_id = b.id AND r.deleted_at IS NULL AND COALESCE(LOWER(r.status), '') NOT IN ('cancelled', 'dropped')) AS enrolled_count
        FROM batches b
        JOIN courses c ON b.course_id = c.id
        WHERE b.deleted_at IS NULL AND c.deleted_at IS NULL AND c.is_active = 1
          AND b.trainer_id = ?
        ORDER BY b.id DESC
      `).all(employeeId) || [];

      const unbatchedStudentRows = db.prepare(`
        SELECT r.id AS registration_id, r.program_type AS reg_program_type, r.mode AS reg_mode,
               r.class_timing AS reg_class_timing, r.classroom_location AS reg_classroom_location,
               r.confirmed_schedule_days, r.requested_schedule_days, r.duration_days,
               r.start_date AS reg_start_date, r.end_date AS reg_end_date, r.status AS reg_status,
               r.class_available AS reg_class_available,
               s.student_id AS student_code, s.first_name, s.last_name, s.email AS student_email, s.phone AS student_phone,
               c.id AS id, c.title, c.slug, c.category, c.mode, c.duration, c.class_timing,
               c.classroom_location, c.start_date, c.end_date, c.class_available
        FROM registrations r
        JOIN students s ON r.student_id = s.id
        JOIN courses c ON r.course_id = c.id
        WHERE r.batch_id IS NULL AND r.deleted_at IS NULL AND s.deleted_at IS NULL AND c.deleted_at IS NULL
          AND COALESCE(LOWER(r.status), '') NOT IN ('cancelled', 'dropped')
          AND (
            r.trainer_id = ?
            OR (r.trainer_id IS NULL AND ? != '' AND LOWER(TRIM(COALESCE(r.trainer_name, ''))) = LOWER(TRIM(?)))
          )
        ORDER BY r.id DESC
      `).all(employeeId, mentorFullName, mentorFullName) || [];

      const coveredCourseIds = new Set(batchMentorRows.map(b => Number(b.id)));
      const courseMentorRows = db.prepare(`
        SELECT c.*,
               (SELECT COUNT(DISTINCT r.student_id) FROM registrations r WHERE r.course_id = c.id AND r.deleted_at IS NULL AND COALESCE(LOWER(r.status), '') != 'cancelled') AS enrolled_count
        FROM courses c
        WHERE c.is_active = 1 AND c.deleted_at IS NULL
          AND (
            c.trainer_id = ?
            OR (c.trainer_id IS NULL AND ? != '' AND LOWER(TRIM(COALESCE(c.trainer_name, ''))) = LOWER(TRIM(?)))
          )
        ORDER BY c.id DESC
      `).all(employeeId, mentorFullName, mentorFullName).filter(c => !coveredCourseIds.has(Number(c.id))) || [];

      const mentorCourses = [
        ...batchMentorRows.map(b => {
          const effStart = b.batch_start_date || b.start_date || null;
          const effEnd = b.batch_end_date || b.end_date || calcEndFallback(effStart, null, b.duration);
          return {
            id: b.id,
            title: b.title,
            slug: b.slug,
            category: b.batch_program_type || b.category,
            mode: b.batch_mode || b.mode,
            batch_name: b.batch_name,
            schedule_days: b.batch_schedule_days || null,
            class_timing: b.batch_class_timing || b.class_timing,
            classroom_location: b.batch_classroom_location || b.classroom_location,
            class_available: b.batch_class_available !== undefined && b.batch_class_available !== null ? b.batch_class_available : b.class_available,
            start_date: effStart ? String(effStart).slice(0, 10) : null,
            end_date: effEnd ? String(effEnd).slice(0, 10) : null,
            enrolled_count: Number(b.enrolled_count || 0),
            is_unbatched_student: false
          };
        }),
        ...unbatchedStudentRows.map(r => {
          const effStart = r.reg_start_date || r.start_date || null;
          const effEnd = r.reg_end_date || r.end_date || calcEndFallback(effStart, r.duration_days, r.duration);
          const stuName = formatDisplayName(r.first_name, r.last_name, r.student_email || r.student_code || 'Student');
          return {
            id: r.id,
            registration_id: r.registration_id,
            title: r.title,
            slug: r.slug,
            category: r.reg_program_type || r.category,
            mode: r.reg_mode || r.mode,
            batch_name: 'Unassigned Batch',
            student_name: stuName,
            student_code: r.student_code || null,
            student_email: r.student_email || null,
            student_phone: r.student_phone || null,
            schedule_days: r.confirmed_schedule_days || r.requested_schedule_days || null,
            class_timing: r.reg_class_timing || r.class_timing,
            classroom_location: r.reg_classroom_location || r.classroom_location,
            class_available: r.reg_class_available !== undefined && r.reg_class_available !== null ? r.reg_class_available : r.class_available,
            start_date: effStart ? String(effStart).slice(0, 10) : null,
            end_date: effEnd ? String(effEnd).slice(0, 10) : null,
            enrolled_count: 1,
            is_unbatched_student: true
          };
        }),
        ...courseMentorRows.map(c => {
          const effStart = c.start_date || null;
          const effEnd = c.end_date || calcEndFallback(effStart, null, c.duration);
          return {
            ...c,
            start_date: effStart ? String(effStart).slice(0, 10) : null,
            end_date: effEnd ? String(effEnd).slice(0, 10) : null,
            enrolled_count: Number(c.enrolled_count || 0),
            is_unbatched_student: false
          };
        })
      ];

      // Assigned tasks for priority queue
      const myTasks = EmployeeTask.findAll({ assigned_to: employeeId });

      // Today's Follow-ups
      const todayFollowUps = FollowUp.findAll({
        employee_id: employeeId,
        filter: 'today'
      });

      // Priority Tasks
      const pendingTasks = myTasks.filter(t => t.status !== 'completed').slice(0, 6);

      // Recent Leads
      const recentLeads = Lead.findAll({
        assigned_to: employeeId
      }).slice(0, 5);

      // Recent Calls Logged
      const recentCalls = CallReport.findAll({
        employee_id: employeeId
      }).slice(0, 5);

      res.render('employee/dashboard', {
        layout: 'layouts/employee',
        title: 'Employee Dashboard - AROX ERP',
        pageTitle: 'Dashboard Overview',
        currentPath: '/employee/dashboard',
        user: req.user,
        referralCode: scope.referralCode,
        referredStudents,
        referredStudentsCount,
        referredEnrollments,
        referredEnrollmentsCount,
        mentorCourses,
        myTasks,
        clientStats,
        pipelineStats,
        followUpStats,
        taskStats,
        callStats,
        performance,
        todayFollowUps,
        pendingTasks,
        recentLeads,
        recentCalls
      });
    } catch (error) {
      logger.error('Employee dashboard error:', error);
      res.status(500).render('website/error', {
        layout: 'layouts/employee',
        title: 'Error - AROX ERP',
        code: 500,
        message: 'Failed to load employee dashboard.',
        user: req.user
      });
    }
  },

  /**
   * GET /employee/clients
   */
  async clients(req, res) {
    try {
      const employeeId = req.user.id;
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);
      const { search, industry, location, status } = req.query;

      const clients = Client.findAll({
        search,
        industry,
        location,
        status,
        ...(isAdmin ? {} : { assigned_or_unassigned: employeeId })
      });

      const stats = Client.getStats(isAdmin ? null : employeeId);

      res.render('employee/clients', {
        layout: 'layouts/employee',
        title: 'Find & Manage Clients - AROX ERP',
        pageTitle: 'Find Clients',
        currentPath: '/employee/clients',
        user: req.user,
        clients,
        stats,
        filters: { search, industry, location, status }
      });
    } catch (error) {
      logger.error('Employee clients error:', error);
      res.status(500).render('website/error', {
        layout: 'layouts/employee',
        title: 'Error - AROX ERP',
        code: 500,
        message: 'Failed to load client directory.',
        user: req.user
      });
    }
  },

  /**
   * GET /employee/leads
   */
  async leads(req, res) {
    try {
      const employeeId = req.user.id;
      const { search, stage, priority, source, view = 'kanban' } = req.query;

      const leads = Lead.findAll({
        search,
        stage,
        priority,
        source,
        assigned_to: employeeId
      });

      const pipelineStats = Lead.getPipelineStats(employeeId);
      const allClients = Client.findAll();

      // Group leads by stage for Kanban view
      const kanbanLeads = {
        new: leads.filter(l => l.stage === 'new'),
        contacted: leads.filter(l => l.stage === 'contacted'),
        discussion: leads.filter(l => l.stage === 'discussion'),
        proposal: leads.filter(l => l.stage === 'proposal'),
        won: leads.filter(l => l.stage === 'won'),
        lost: leads.filter(l => l.stage === 'lost')
      };

      res.render('employee/leads', {
        layout: 'layouts/employee',
        title: 'Manage Leads & Pipeline - AROX ERP',
        pageTitle: 'Manage Leads',
        currentPath: '/employee/leads',
        user: req.user,
        leads,
        kanbanLeads,
        pipelineStats,
        clients: allClients,
        activeView: view,
        filters: { search, stage, priority, source }
      });
    } catch (error) {
      logger.error('Employee leads error:', error);
      res.status(500).render('website/error', {
        layout: 'layouts/employee',
        title: 'Error - AROX ERP',
        code: 500,
        message: 'Failed to load leads pipeline.',
        user: req.user
      });
    }
  },

  /**
   * GET /employee/follow-ups
   */
  async followUps(req, res) {
    try {
      const employeeId = req.user.id;
      const { tab = 'today' } = req.query;

      const followUps = FollowUp.findAll({
        employee_id: employeeId,
        filter: tab
      });

      const stats = FollowUp.getStats(employeeId);
      const myLeads = Lead.findAll({ assigned_to: employeeId });
      const myClients = Client.findAll();

      res.render('employee/follow-ups', {
        layout: 'layouts/employee',
        title: 'Follow-up Communications - AROX ERP',
        pageTitle: 'Follow-ups',
        currentPath: '/employee/follow-ups',
        user: req.user,
        followUps,
        stats,
        leads: myLeads,
        clients: myClients,
        activeTab: tab
      });
    } catch (error) {
      logger.error('Employee follow-ups error:', error);
      res.status(500).render('website/error', {
        layout: 'layouts/employee',
        title: 'Error - AROX ERP',
        code: 500,
        message: 'Failed to load follow-up schedules.',
        user: req.user
      });
    }
  },

  /**
   * GET /employee/tasks
   */
  async tasks(req, res) {
    try {
      const employeeId = req.user.id;
      const { status = 'all', priority, category, search } = req.query;

      const tasks = EmployeeTask.findAll({
        assigned_to: employeeId,
        status,
        priority,
        category,
        search
      });

      const stats = EmployeeTask.getStats(employeeId);
      const myLeads = Lead.findAll({ assigned_to: employeeId });
      const uploadedProofs = EmployeeProof.getByEmployee(employeeId);

      res.render('employee/tasks', {
        layout: 'layouts/employee',
        title: 'My Tasks - AROX ERP',
        pageTitle: 'Tasks & To-Dos',
        currentPath: '/employee/tasks',
        user: req.user,
        tasks,
        stats,
        leads: myLeads,
        uploadedProofs,
        activeStatus: status,
        filters: { priority, category, search }
      });
    } catch (error) {
      logger.error('Employee tasks error:', error);
      res.status(500).render('website/error', {
        layout: 'layouts/employee',
        title: 'Error - AROX ERP',
        code: 500,
        message: 'Failed to load employee tasks.',
        user: req.user
      });
    }
  },

  /**
   * GET /employee/performance
   */
  async performance(req, res) {
    try {
      const employeeId = req.user.id;
      const currentMonth = new Date().getMonth() + 1;
      const currentYear = new Date().getFullYear();

      const metrics = EmployeeTarget.getPerformanceMetrics(employeeId, currentMonth, currentYear);
      const pipelineStats = Lead.getPipelineStats(employeeId);
      const followUpStats = FollowUp.getStats(employeeId);
      const taskStats = EmployeeTask.getStats(employeeId);

      // Recent closed leads
      const wonDeals = Lead.findAll({
        assigned_to: employeeId,
        stage: 'won'
      });

      res.render('employee/performance', {
        layout: 'layouts/employee',
        title: 'Performance & KPI Metrics - AROX ERP',
        pageTitle: 'My Performance',
        currentPath: '/employee/performance',
        user: req.user,
        metrics,
        pipelineStats,
        followUpStats,
        taskStats,
        wonDeals
      });
    } catch (error) {
      logger.error('Employee performance error:', error);
      res.status(500).render('website/error', {
        layout: 'layouts/employee',
        title: 'Error - AROX ERP',
        code: 500,
        message: 'Failed to load performance metrics.',
        user: req.user
      });
    }
  },

  /**
   * GET /employee/students
   */
  async students(req, res) {
    try {
      const db = getDb();
      const scope = getEmployeeReferralScope(db, req.user);
      const search = (req.query.search || '').trim();
      let extraWhere = '';
      const params = { ...scope.params };
      if (search) {
        extraWhere = ' AND (s.first_name LIKE @q OR s.last_name LIKE @q OR s.email LIKE @q OR s.student_id LIKE @q OR s.college LIKE @q)';
        params.q = `%${search}%`;
      }

      const rawStudents = db.prepare(`
        SELECT 
          s.id, s.student_id, s.first_name, s.last_name, s.email, s.phone,
          s.college, s.department, s.degree, s.year_of_study, s.status, s.referral_code, s.referred_by, s.created_at
        FROM students s
        WHERE ${scope.whereClause}${extraWhere}
        ORDER BY s.created_at DESC, s.id DESC
      `).all(params) || [];

      const students = hydrateReferredStudents(db, rawStudents, scope);
      const totalReferredCount = students.length;
      const enrolledCount = students.filter(s => s.is_enrolled).length;
      const notEnrolledCount = totalReferredCount - enrolledCount;
      const collegesCount = new Set(students.map(s => (s.college || '').trim()).filter(Boolean)).size;

      res.render('employee/students', {
        layout: 'layouts/employee',
        title: 'Referred Students - AROX ERP',
        pageTitle: 'My Referred Students',
        currentPath: '/employee/students',
        user: req.user,
        referralCode: scope.referralCode,
        isAdminView: scope.isAdmin,
        students,
        totalReferredCount,
        enrolledCount,
        notEnrolledCount,
        collegesCount,
        search
      });
    } catch (error) {
      logger.error('Employee students error:', error);
      res.status(500).render('website/error', {
        layout: 'layouts/employee',
        title: 'Error - AROX ERP',
        code: 500,
        message: 'Failed to load student directory.',
        user: req.user
      });
    }
  },

  /**
   * GET /api/employee/students/:id
   * Read-only student details with all enrolled courses & internships (scoped to authorized employee)
   */
  async studentDetail(req, res) {
    try {
      const db = getDb();
      const scope = getEmployeeReferralScope(db, req.user);
      const rawId = String(req.params.id || '').trim();
      const isNumeric = /^\d+$/.test(rawId);

      const exists = isNumeric
        ? db.prepare('SELECT id FROM students WHERE id = ? AND deleted_at IS NULL').get(parseInt(rawId, 10))
        : db.prepare('SELECT id FROM students WHERE student_id = ? AND deleted_at IS NULL').get(rawId);

      if (!exists) {
        return res.status(404).json({ success: false, message: 'Student not found.' });
      }

      const authorizedRow = db.prepare(`
        SELECT s.id, s.student_id, s.first_name, s.last_name, s.email, s.phone,
               s.college, s.department, s.degree, s.year_of_study, s.status, s.referral_code, s.referred_by, s.created_at
        FROM students s
        WHERE s.id = @targetId AND (${scope.whereClause})
      `).get({ ...scope.params, targetId: exists.id });

      if (!authorizedRow) {
        return res.status(403).json({ success: false, message: 'Access denied: you are not authorized to view this student.' });
      }

      const [student] = hydrateReferredStudents(db, [authorizedRow], scope);
      return res.json({ success: true, data: { student } });
    } catch (error) {
      logger.error('Employee studentDetail error:', error);
      return res.status(500).json({ success: false, message: 'Failed to load student details.' });
    }
  },

  /**
   * GET /employee/profile
   */
  async profile(req, res) {
    try {
      const db = getDb();
      const employeeId = req.user.id;
      const user = User.findById(employeeId);
      const scope = getEmployeeReferralScope(db, req.user);
      const metrics = EmployeeTarget.getPerformanceMetrics(employeeId);

      res.render('employee/profile', {
        layout: 'layouts/employee',
        title: 'My Profile - AROX ERP',
        pageTitle: 'My Profile',
        currentPath: '/employee/profile',
        user: req.user,
        profile: user,
        referralCode: scope.referralCode || (user && user.referral_code) || null,
        metrics
      });
    } catch (error) {
      logger.error('Employee profile error:', error);
      res.status(500).render('website/error', {
        layout: 'layouts/employee',
        title: 'Error - AROX ERP',
        code: 500,
        message: 'Failed to load employee profile.',
        user: req.user
      });
    }
  },

  /**
   * POST /api/employee/profile
   * POST /api/employee/profile/update
   */
  async updateProfile(req, res) {
    try {
      const db = getDb();
      const { first_name, last_name, phone, department, designation } = req.body;
      if (!first_name || !String(first_name).trim()) {
        return res.status(400).json({ success: false, message: 'First name is required.' });
      }
      const { normalizeNamePair } = require('../utils/helpers');
      const parsed = normalizeNamePair(first_name, last_name);
      const current = db.prepare('SELECT id, photo FROM users WHERE id = ? AND deleted_at IS NULL').get(req.user.id);
      if (!current) {
        return res.status(404).json({ success: false, message: 'Employee user not found.' });
      }
      const photoPath = req.file ? `/uploads/photos/${req.file.filename}` : current.photo;

      db.prepare(`
        UPDATE users
        SET first_name = ?,
            last_name = ?,
            phone = COALESCE(?, phone),
            department = COALESCE(?, department),
            designation = COALESCE(?, designation),
            photo = COALESCE(?, photo),
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        parsed.first_name,
        parsed.last_name,
        phone !== undefined ? String(phone).trim() : null,
        department !== undefined ? String(department).trim() : null,
        designation !== undefined ? String(designation).trim() : null,
        photoPath || null,
        req.user.id
      );

      flushDbToDisk();
      res.json({
        success: true,
        message: 'Profile updated successfully!',
        photo: photoPath || null,
        name: formatDisplayName(parsed.first_name, parsed.last_name, req.user.email)
      });
    } catch (error) {
      logger.error('Employee updateProfile error:', error);
      res.status(500).json({ success: false, message: 'Failed to update profile.' });
    }
  },

  // ============================================
  // API ACTIONS (POST / PUT / DELETE)
  // ============================================

  /**
   * POST /api/employee/clients
   */
  async createClient(req, res) {
    try {
      const syncService = require('../services/syncService');
      const { logAudit } = require('../services/auditService');

      const data = {
        ...req.body,
        assigned_to: req.body.assigned_to || req.user.id
      };
      const client = Client.create(data);

      logAudit(req, {
        action: 'CREATE_CLIENT',
        module: 'clients',
        entityType: 'client',
        entityId: client.id,
        newValues: client
      });

      syncService.broadcast('client:created', {
        id: client.id,
        companyName: client.company_name,
        message: `Client ${client.company_name} added.`
      });

      const Notification = require('../models/Notification');
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const actorName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || req.user.email;
      if (['admin', 'super_admin'].includes(roleLower)) {
        if (client.assigned_to && Number(client.assigned_to) !== Number(req.user.id)) {
          Notification.createTargeted({
            recipientUserId: client.assigned_to,
            recipientRole: 'employee',
            actorUserId: req.user.id,
            actorName,
            eventType: 'client:created',
            title: 'Client Assigned',
            message: `${actorName} assigned client ${client.company_name} to you.`,
            targetUrl: '/employee/clients'
          });
        }
      } else {
        Notification.notifyAdmins({
          actorUserId: req.user.id,
          actorName,
          eventType: 'client:created',
          title: 'New Client Added',
          message: `${actorName} added client ${client.company_name}.`,
          targetUrl: '/admin/clients'
        });
      }

      res.json({ success: true, message: 'Client added successfully!', client });
    } catch (e) {
      logger.error('createClient error:', e);
      res.status(500).json({ success: false, message: e.message });
    }
  },

  /**
   * PUT /api/employee/clients/:id
   */
  async updateClient(req, res) {
    try {
      const syncService = require('../services/syncService');
      const { logAudit } = require('../services/auditService');
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);

      const oldClient = Client.findById(req.params.id);
      if (!oldClient) return res.status(404).json({ success: false, message: 'Client not found.' });
      if (!isAdmin && oldClient.assigned_to && oldClient.assigned_to !== req.user.id) {
        return res.status(403).json({ success: false, message: 'You can only update clients assigned to you.' });
      }

      const client = Client.update(req.params.id, req.body);

      logAudit(req, {
        action: 'UPDATE_CLIENT',
        module: 'clients',
        entityType: 'client',
        entityId: req.params.id,
        oldValues: oldClient,
        newValues: req.body
      });

      syncService.broadcast('client:updated', {
        id: req.params.id,
        companyName: client ? client.company_name : 'Client',
        message: `Client ${client ? client.company_name : ''} updated.`
      });

      const Notification = require('../models/Notification');
      const actorName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || req.user.email;
      if (isAdmin && client && client.assigned_to && Number(client.assigned_to) !== Number(req.user.id)) {
        Notification.createTargeted({
          recipientUserId: client.assigned_to,
          recipientRole: 'employee',
          actorUserId: req.user.id,
          actorName,
          eventType: 'client:updated',
          title: 'Client Updated',
          message: `${actorName} updated client ${client.company_name}.`,
          targetUrl: '/employee/clients'
        });
      } else if (!isAdmin) {
        Notification.notifyAdmins({
          actorUserId: req.user.id,
          actorName,
          eventType: 'client:updated',
          title: 'Client Updated',
          message: `${actorName} updated client ${client ? client.company_name : ''}.`,
          targetUrl: '/admin/clients'
        });
      }

      res.json({ success: true, message: 'Client updated successfully!', client });
    } catch (e) {
      logger.error('updateClient error:', e);
      res.status(500).json({ success: false, message: e.message });
    }
  },

  /**
   * DELETE /api/employee/clients/:id
   */
  async deleteClient(req, res) {
    try {
      const syncService = require('../services/syncService');
      const { logAudit } = require('../services/auditService');
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);

      const oldClient = Client.findById(req.params.id);
      if (!oldClient) return res.status(404).json({ success: false, message: 'Client not found.' });
      if (!isAdmin && oldClient.assigned_to && oldClient.assigned_to !== req.user.id) {
        return res.status(403).json({ success: false, message: 'Only Admin or assigned owner can delete this client.' });
      }

      Client.delete(req.params.id);

      logAudit(req, {
        action: 'DELETE_CLIENT',
        module: 'clients',
        entityType: 'client',
        entityId: req.params.id,
        oldValues: oldClient
      });

      res.json({ success: true, message: 'Client deleted successfully without broken references.' });
    } catch (e) {
      logger.error('deleteClient error:', e);
      res.status(500).json({ success: false, message: e.message });
    }
  },

  /**
   * POST /api/employee/leads
   */
  async createLead(req, res) {
    try {
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);
      const data = {
        ...req.body,
        assigned_to: isAdmin ? (req.body.assigned_to || req.user.id) : req.user.id
      };
      const lead = Lead.create(data);
      const Notification = require('../models/Notification');
      const actorName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || req.user.email;
      if (isAdmin && lead && lead.assigned_to && Number(lead.assigned_to) !== Number(req.user.id)) {
        Notification.createTargeted({
          recipientUserId: lead.assigned_to,
          recipientRole: 'employee',
          actorUserId: req.user.id,
          actorName,
          eventType: 'lead:assigned',
          title: 'New Lead Assigned',
          message: `${actorName} assigned lead "${lead.company_name || lead.contact_name || 'Lead'}" to you.`,
          targetUrl: '/employee/leads'
        });
      } else if (!isAdmin && lead) {
        Notification.notifyAdmins({
          actorUserId: req.user.id,
          actorName,
          eventType: 'lead:created',
          title: 'New Sales Lead Added',
          message: `${actorName} added a lead: ${lead.company_name || lead.contact_name || 'Prospect'}.`,
          targetUrl: '/admin/reports'
        });
      }
      res.json({ success: true, message: 'Lead added to pipeline!', lead });
    } catch (e) {
      logger.error('createLead error:', e);
      res.status(500).json({ success: false, message: e.message });
    }
  },

  /**
   * PUT /api/employee/leads/:id/stage
   */
  async updateLeadStage(req, res) {
    try {
      const { stage } = req.body;
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);
      const existing = Lead.findById(req.params.id);
      if (!existing) return res.status(404).json({ success: false, message: 'Lead not found.' });
      if (!isAdmin && existing.assigned_to && existing.assigned_to !== req.user.id) {
        return res.status(403).json({ success: false, message: 'You can only move your own leads.' });
      }
      const lead = Lead.updateStage(req.params.id, stage);
      const Notification = require('../models/Notification');
      const actorName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || req.user.email;
      if (isAdmin && lead && lead.assigned_to && Number(lead.assigned_to) !== Number(req.user.id)) {
        Notification.createTargeted({
          recipientUserId: lead.assigned_to,
          recipientRole: 'employee',
          actorUserId: req.user.id,
          actorName,
          eventType: 'lead:updated',
          title: 'Lead Stage Updated',
          message: `${actorName} moved lead "${lead.company_name || lead.contact_name || 'Lead'}" to ${stage}.`,
          targetUrl: '/employee/leads'
        });
      } else if (!isAdmin && lead) {
        Notification.notifyAdmins({
          actorUserId: req.user.id,
          actorName,
          eventType: 'lead:updated',
          title: 'Sales Pipeline Updated',
          message: `${actorName} moved "${lead.company_name || lead.contact_name || 'Lead'}" to ${stage}.`,
          targetUrl: '/admin/reports'
        });
      }
      res.json({ success: true, message: `Lead moved to ${stage}`, lead });
    } catch (e) {
      logger.error('updateLeadStage error:', e);
      res.status(500).json({ success: false, message: e.message });
    }
  },

  /**
   * PUT /api/employee/leads/:id
   */
  async updateLead(req, res) {
    try {
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);
      const existing = Lead.findById(req.params.id);
      if (!existing) return res.status(404).json({ success: false, message: 'Lead not found.' });
      if (!isAdmin && existing.assigned_to && existing.assigned_to !== req.user.id) {
        return res.status(403).json({ success: false, message: 'You can only update your own leads.' });
      }
      const lead = Lead.update(req.params.id, req.body);
      res.json({ success: true, message: 'Lead updated successfully!', lead });
    } catch (e) {
      logger.error('updateLead error:', e);
      res.status(500).json({ success: false, message: e.message });
    }
  },

  /**
   * DELETE /api/employee/leads/:id
   */
  async deleteLead(req, res) {
    try {
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);
      const existing = Lead.findById(req.params.id);
      if (!existing) return res.status(404).json({ success: false, message: 'Lead not found.' });
      if (!isAdmin && existing.assigned_to && existing.assigned_to !== req.user.id) {
        return res.status(403).json({ success: false, message: 'Only Admin or assigned owner can delete this lead.' });
      }
      Lead.delete(req.params.id);
      res.json({ success: true, message: 'Lead deleted successfully!' });
    } catch (e) {
      logger.error('deleteLead error:', e);
      res.status(500).json({ success: false, message: e.message });
    }
  },

  /**
   * POST /api/employee/follow-ups
   */
  async createFollowUp(req, res) {
    try {
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);
      const data = {
        ...req.body,
        employee_id: isAdmin ? (req.body.employee_id || req.user.id) : req.user.id
      };
      const followUp = FollowUp.create(data);
      const Notification = require('../models/Notification');
      const actorName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || req.user.email;
      if (isAdmin && followUp && followUp.employee_id && Number(followUp.employee_id) !== Number(req.user.id)) {
        Notification.createTargeted({
          recipientUserId: followUp.employee_id,
          recipientRole: 'employee',
          actorUserId: req.user.id,
          actorName,
          eventType: 'followup:assigned',
          title: 'Follow-Up Assigned',
          message: `${actorName} scheduled a follow-up for you.`,
          targetUrl: '/employee/leads'
        });
      }
      res.json({ success: true, message: 'Follow-up scheduled successfully!', followUp });
    } catch (e) {
      logger.error('createFollowUp error:', e);
      res.status(500).json({ success: false, message: e.message });
    }
  },

  /**
   * PUT /api/employee/follow-ups/:id/complete
   */
  async completeFollowUp(req, res) {
    try {
      const { outcome, notes } = req.body;
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);
      const existing = FollowUp.findById ? FollowUp.findById(req.params.id) : null;
      if (existing && !isAdmin && existing.employee_id && existing.employee_id !== req.user.id) {
        return res.status(403).json({ success: false, message: 'You can only complete your own follow-ups.' });
      }
      const followUp = FollowUp.complete(req.params.id, outcome, notes);
      if (!isAdmin && followUp) {
        const Notification = require('../models/Notification');
        const actorName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || req.user.email;
        Notification.notifyAdmins({
          actorUserId: req.user.id,
          actorName,
          eventType: 'followup:completed',
          title: 'Follow-Up Completed',
          message: `${actorName} marked follow-up #${followUp.id} as completed (${outcome || 'Done'}).`,
          targetUrl: '/admin/reports'
        });
      }
      res.json({ success: true, message: 'Follow-up logged as completed!', followUp });
    } catch (e) {
      logger.error('completeFollowUp error:', e);
      res.status(500).json({ success: false, message: e.message });
    }
  },

  /**
   * DELETE /api/employee/follow-ups/:id
   */
  async deleteFollowUp(req, res) {
    try {
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);
      const existing = FollowUp.findById ? FollowUp.findById(req.params.id) : null;
      if (existing && !isAdmin && existing.employee_id && existing.employee_id !== req.user.id) {
        return res.status(403).json({ success: false, message: 'You can only delete your own follow-ups.' });
      }
      FollowUp.delete(req.params.id);
      res.json({ success: true, message: 'Follow-up removed successfully!' });
    } catch (e) {
      logger.error('deleteFollowUp error:', e);
      res.status(500).json({ success: false, message: e.message });
    }
  },

  /**
   * POST /api/employee/tasks
   * Admin can assign the same task to multiple employees; regular employees can only create self-tasks.
   */
  async createTask(req, res) {
    try {
      const syncService = require('../services/syncService');
      const { logAudit } = require('../services/auditService');
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);
      const assignerName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || req.user.email;

      // Support single or multiple employee assignment
      let assigneeIds = [];
      if (Array.isArray(req.body.assigned_to_ids)) {
        assigneeIds = req.body.assigned_to_ids.map(v => parseInt(v, 10)).filter(v => Number.isInteger(v) && v > 0);
      } else if (typeof req.body.assigned_to_ids === 'string' && req.body.assigned_to_ids.trim()) {
        assigneeIds = req.body.assigned_to_ids.split(',').map(v => parseInt(v.trim(), 10)).filter(v => Number.isInteger(v) && v > 0);
      } else if (Array.isArray(req.body.assigned_to)) {
        assigneeIds = req.body.assigned_to.map(v => parseInt(v, 10)).filter(v => Number.isInteger(v) && v > 0);
      } else if (req.body.assigned_to) {
        const single = parseInt(req.body.assigned_to, 10);
        if (Number.isInteger(single) && single > 0) assigneeIds = [single];
      }

      if (assigneeIds.length === 0) {
        assigneeIds = [req.user.id];
      }

      if (!isAdmin) {
        if (assigneeIds.length > 1 || assigneeIds[0] !== req.user.id) {
          if (req.file && req.file.path) {
            try { require('fs').unlinkSync(req.file.path); } catch (e) {}
          }
          return res.status(403).json({
            success: false,
            message: 'Only Admins can assign tasks to other or multiple employees.'
          });
        }
      }

      const path = require('path');
      const taskPayload = {
        ...req.body,
        assigned_by: req.user.id,
        assigned_by_name: assignerName
      };
      if (taskPayload.status === 'pending') taskPayload.status = 'todo';
      if (req.body.link_url && String(req.body.link_url).trim()) {
        const rawUrl = String(req.body.link_url).trim();
        let parsedUrl = null;
        try { parsedUrl = new URL(rawUrl); } catch (_) {}
        if (!parsedUrl || !['http:', 'https:'].includes(parsedUrl.protocol)) {
          if (req.file && req.file.path) { try { require('fs').unlinkSync(req.file.path); } catch (e) {} }
          return res.status(400).json({ success: false, message: 'Task link URL must be a valid http(s) URL (e.g. Google Doc / Form / Sheet link).' });
        }
        taskPayload.link_url = rawUrl;
        taskPayload.link_title = req.body.link_title ? String(req.body.link_title).trim() : null;
        taskPayload.link_type = req.body.link_type ? String(req.body.link_type).trim() : 'Google Doc';
      } else {
        taskPayload.link_url = null;
        taskPayload.link_title = null;
        taskPayload.link_type = null;
      }
      if (req.file) {
        const ext = path.extname(req.file.originalname || req.file.filename).toLowerCase().replace('.', '');
        taskPayload.attachment_name = req.file.filename;
        taskPayload.attachment_original_name = req.file.originalname;
        taskPayload.attachment_path = `/uploads/tasks/${req.file.filename}`;
        taskPayload.attachment_ext = ext;
        taskPayload.attachment_size = req.file.size || 0;
      }

      const createdTasks = assigneeIds.length > 1
        ? EmployeeTask.createMany(assigneeIds, taskPayload)
        : [EmployeeTask.create({ ...taskPayload, assigned_to: assigneeIds[0] })];
      const task = createdTasks[0];
      flushDbToDisk();

      try {
        logAudit(req, {
          action: 'CREATE',
          module: 'tasks',
          entityType: 'employee_tasks',
          entityId: String(task.id),
          oldValues: null,
          newValues: { title: task.title, assigned_to_ids: assigneeIds, priority: task.priority }
        });
      } catch (logErr) {
        logger.warn('Failed to log audit for createTask:', logErr.message);
      }

      syncService.broadcast('task:created', {
        id: task.id,
        count: createdTasks.length,
        title: task.title,
        assignedTo: assigneeIds,
        priority: task.priority,
        updatedBy: assignerName,
        timestamp: new Date().toISOString(),
        message: createdTasks.length > 1
          ? `Task "${task.title}" assigned to ${createdTasks.length} employees.`
          : `New task "${task.title}" created.`
      });

      const Notification = require('../models/Notification');
      Notification.notifyUsers(assigneeIds, {
        recipientRole: 'employee',
        actorUserId: req.user.id,
        actorName: assignerName,
        eventType: 'task:created',
        title: 'New Task Assigned',
        message: `${assignerName} assigned task "${task.title}" to you.`,
        targetUrl: '/employee/tasks'
      });

      res.json({
        success: true,
        message: createdTasks.length > 1
          ? `Task assigned to ${createdTasks.length} employees successfully!`
          : 'Task created successfully!',
        task,
        tasks: createdTasks
      });
    } catch (e) {
      logger.error('createTask error:', e);
      res.status(500).json({ success: false, message: e.message });
    }
  },

  /**
   * PUT /api/employee/tasks/:id/status
   */
  async updateTaskStatus(req, res) {
    try {
      const syncService = require('../services/syncService');
      const { logAudit } = require('../services/auditService');
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);

      const { status } = req.body;
      const oldTask = EmployeeTask.findById(req.params.id);
      if (!oldTask) {
        return res.status(404).json({ success: false, message: 'Task not found.' });
      }
      if (isAdmin || Number(oldTask.assigned_to) !== Number(req.user.id)) {
        return res.status(403).json({ success: false, message: 'Task status can only be updated by the assigned employee.' });
      }

      const task = EmployeeTask.updateStatus(req.params.id, status);

      try {
        logAudit(req, {
          action: 'UPDATE',
          module: 'tasks',
          entityType: 'employee_tasks',
          entityId: String(req.params.id),
          oldValues: { status: oldTask.status },
          newValues: { status }
        });
      } catch (logErr) {
        logger.warn('Failed to log audit for updateTaskStatus:', logErr.message);
      }

      syncService.broadcast('task:updated', {
        id: req.params.id,
        title: task ? task.title : 'Task',
        status: status,
        updatedBy: req.user.full_name || req.user.email,
        timestamp: new Date().toISOString()
      });

      const Notification = require('../models/Notification');
      const actorName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || req.user.email;
      if (isAdmin && task && task.assigned_to) {
        Notification.createTargeted({
          recipientUserId: task.assigned_to,
          recipientRole: 'employee',
          actorUserId: req.user.id,
          actorName,
          eventType: 'task:updated',
          title: 'Task Status Updated',
          message: `${actorName} updated task "${task.title}" to ${status}.`,
          targetUrl: '/employee/tasks'
        });
      } else if (!isAdmin && task) {
        Notification.notifyAdmins({
          actorUserId: req.user.id,
          actorName,
          eventType: 'task:updated',
          title: 'Employee Task Progress',
          message: `${actorName} marked "${task.title}" as ${status}.`,
          targetUrl: '/admin/tasks'
        });
      }

      res.json({ success: true, message: `Task status updated to ${status}`, task });
    } catch (e) {
      logger.error('updateTaskStatus error:', e);
      res.status(500).json({ success: false, message: e.message });
    }
  },

  /**
   * PUT /api/employee/tasks/:id
   */
  async updateTask(req, res) {
    try {
      const syncService = require('../services/syncService');
      const { logAudit } = require('../services/auditService');
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);

      const oldTask = EmployeeTask.findById(req.params.id);
      if (!oldTask) {
        return res.status(404).json({ success: false, message: 'Task not found.' });
      }
      if (!isAdmin) {
        if (oldTask.assigned_to !== req.user.id && oldTask.assigned_by !== req.user.id) {
          return res.status(403).json({ success: false, message: 'Access denied.' });
        }
        // Admin-assigned tasks are Show-Only for employees except status updates
        if (oldTask.assigned_by && oldTask.assigned_by !== req.user.id) {
          if (req.file && req.file.path) {
            try { require('fs').unlinkSync(req.file.path); } catch (e) {}
          }
          return res.status(403).json({
            success: false,
            message: 'Admin-assigned tasks cannot be edited by employees. Use status update or upload work proof instead.'
          });
        }
      }

      const path = require('path');
      const updateData = { ...req.body };
      if (isAdmin) {
        delete updateData.status;
      } else if (updateData.status === 'pending') {
        updateData.status = 'todo';
      }
      if (req.body.link_url !== undefined) {
        const rawUrl = String(req.body.link_url || '').trim();
        if (rawUrl) {
          let parsedUrl = null;
          try { parsedUrl = new URL(rawUrl); } catch (_) {}
          if (!parsedUrl || !['http:', 'https:'].includes(parsedUrl.protocol)) {
            if (req.file && req.file.path) { try { require('fs').unlinkSync(req.file.path); } catch (e) {} }
            return res.status(400).json({ success: false, message: 'Task link URL must be a valid http(s) URL.' });
          }
          updateData.link_url = rawUrl;
          updateData.link_title = req.body.link_title ? String(req.body.link_title).trim() : null;
          updateData.link_type = req.body.link_type ? String(req.body.link_type).trim() : 'Google Doc';
        } else {
          updateData.link_url = null;
          updateData.link_title = null;
          updateData.link_type = null;
        }
      }
      if (req.file) {
        const ext = path.extname(req.file.originalname || req.file.filename).toLowerCase().replace('.', '');
        updateData.attachment_name = req.file.filename;
        updateData.attachment_original_name = req.file.originalname;
        updateData.attachment_path = `/uploads/tasks/${req.file.filename}`;
        updateData.attachment_ext = ext;
        updateData.attachment_size = req.file.size || 0;
      }

      const task = EmployeeTask.update(req.params.id, updateData);
      flushDbToDisk();

      try {
        logAudit(req, {
          action: 'UPDATE',
          module: 'tasks',
          entityType: 'employee_tasks',
          entityId: String(req.params.id),
          oldValues: oldTask,
          newValues: req.body
        });
      } catch (logErr) {
        logger.warn('Failed to log audit for updateTask:', logErr.message);
      }

      syncService.broadcast('task:updated', {
        id: req.params.id,
        title: task ? task.title : 'Task',
        status: task ? task.status : req.body.status,
        updatedBy: req.user.full_name || req.user.email,
        timestamp: new Date().toISOString()
      });

      const Notification = require('../models/Notification');
      const actorName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || req.user.email;
      if (isAdmin && task && task.assigned_to) {
        Notification.createTargeted({
          recipientUserId: task.assigned_to,
          recipientRole: 'employee',
          actorUserId: req.user.id,
          actorName,
          eventType: 'task:updated',
          title: 'Task Updated',
          message: `${actorName} updated task "${task.title}".`,
          targetUrl: '/employee/tasks'
        });
      } else if (!isAdmin && task) {
        Notification.notifyAdmins({
          actorUserId: req.user.id,
          actorName,
          eventType: 'task:updated',
          title: 'Task Updated',
          message: `${actorName} updated task "${task.title}".`,
          targetUrl: '/admin/tasks'
        });
      }

      res.json({ success: true, message: 'Task updated successfully!', task });
    } catch (e) {
      logger.error('updateTask error:', e);
      res.status(500).json({ success: false, message: e.message });
    }
  },

  /**
   * DELETE /api/employee/tasks/:id
   */
  async deleteTask(req, res) {
    try {
      const syncService = require('../services/syncService');
      const { logAudit } = require('../services/auditService');
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);

      const oldTask = EmployeeTask.findById(req.params.id);
      if (!oldTask) {
        return res.status(404).json({ success: false, message: 'Task not found.' });
      }
      if (!isAdmin && oldTask.assigned_by !== req.user.id) {
        return res.status(403).json({
          success: false,
          message: 'Admin-assigned tasks can only be deleted by an Admin.'
        });
      }

      EmployeeTask.delete(req.params.id);

      try {
        logAudit(req, {
          action: 'DELETE',
          module: 'tasks',
          entityType: 'employee_tasks',
          entityId: String(req.params.id),
          oldValues: oldTask,
          newValues: null
        });
      } catch (logErr) {
        logger.warn('Failed to log audit for deleteTask:', logErr.message);
      }

      res.json({ success: true, message: 'Task deleted successfully!' });
    } catch (e) {
      logger.error('deleteTask error:', e);
      res.status(500).json({ success: false, message: e.message });
    }
  },

  /**
   * GET /api/employee/tasks/:id/attachment
   * Serves attached task document (.xlsx, .docx, .pdf, .pptx) inline or as download (?download=1)
   */
  async downloadTaskAttachment(req, res) {
    try {
      const path = require('path');
      const fs = require('fs');
      const os = require('os');
      const task = EmployeeTask.findById(req.params.id);
      if (!task) {
        return res.status(404).json({ success: false, message: 'Task not found.' });
      }
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);
      if (!isAdmin && task.assigned_to !== req.user.id && task.assigned_by !== req.user.id) {
        return res.status(403).json({ success: false, message: 'Access denied for this task attachment.' });
      }
      if (!task.attachment_name && !task.attachment_path) {
        return res.status(404).json({ success: false, message: 'No attachment found for this task.' });
      }

      const fileName = task.attachment_name || path.basename(task.attachment_path);
      const candidates = [
        path.join(__dirname, '..', 'public', 'uploads', 'tasks', fileName),
        path.join(os.tmpdir(), 'uploads', 'tasks', fileName)
      ];
      const filePath = candidates.find(p => fs.existsSync(p));
      if (!filePath) {
        return res.status(404).json({ success: false, message: 'Attachment file could not be located on disk.' });
      }

      const mimeMap = {
        pdf: 'application/pdf',
        xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
      };
      const ext = String(task.attachment_ext || path.extname(fileName).slice(1)).toLowerCase();
      const downloadName = String(task.attachment_original_name || fileName).replace(/["\r\n]/g, '_');
      const disposition = req.query.download === '1' ? 'attachment' : 'inline';

      res.setHeader('Content-Type', mimeMap[ext] || 'application/octet-stream');
      res.setHeader('Content-Disposition', `${disposition}; filename="${downloadName}"`);
      return res.sendFile(path.resolve(filePath));
    } catch (e) {
      logger.error('downloadTaskAttachment error:', e);
      return res.status(500).json({ success: false, message: e.message });
    }
  },

  /**
   * GET /api/employee/tasks/:id/attachment/preview
   * Returns structured preview data for .xlsx, .docx, .pptx or inline URL for .pdf
   */
  async previewTaskAttachment(req, res) {
    try {
      const path = require('path');
      const fs = require('fs');
      const os = require('os');
      const { buildDocumentPreview } = require('../utils/docPreview');
      const task = EmployeeTask.findById(req.params.id);
      if (!task) {
        return res.status(404).json({ success: false, message: 'Task not found.' });
      }
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);
      if (!isAdmin && task.assigned_to !== req.user.id && task.assigned_by !== req.user.id) {
        return res.status(403).json({ success: false, message: 'Access denied for this task attachment.' });
      }
      if (!task.attachment_name && !task.attachment_path) {
        return res.status(404).json({ success: false, message: 'No attachment found for this task.' });
      }

      const fileName = task.attachment_name || path.basename(task.attachment_path);
      const candidates = [
        path.join(__dirname, '..', 'public', 'uploads', 'tasks', fileName),
        path.join(os.tmpdir(), 'uploads', 'tasks', fileName)
      ];
      const filePath = candidates.find(p => fs.existsSync(p));
      if (!filePath) {
        return res.status(404).json({ success: false, message: 'Attachment file could not be located on disk.' });
      }

      const ext = String(task.attachment_ext || path.extname(fileName).slice(1)).toLowerCase();
      const rawUrl = `/api/employee/tasks/${task.id}/attachment`;
      const buffer = ext === 'pdf' ? null : fs.readFileSync(filePath);
      const preview = buildDocumentPreview(buffer, ext, task.attachment_original_name || fileName, rawUrl);
      return res.json({ success: true, preview });
    } catch (e) {
      logger.error('previewTaskAttachment error:', e);
      return res.status(500).json({ success: false, message: e.message || 'Could not generate preview.' });
    }
  },

  /**
   * GET /api/employee/proofs/:id/attachment
   * Download or view uploaded work proof document
   */
  async downloadProof(req, res) {
    try {
      const os = require('os');
      const proof = EmployeeProof.findById(req.params.id);
      if (!proof) return res.status(404).json({ success: false, message: 'Proof document not found.' });
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);
      if (!isAdmin && proof.employee_id !== req.user.id) {
        return res.status(403).json({ success: false, message: 'Access denied for this proof document.' });
      }
      const fileName = proof.file_name || path.basename(proof.file_path || '');
      const candidates = [
        path.join(__dirname, '..', 'public', 'uploads', 'proofs', fileName),
        path.join(os.tmpdir(), 'uploads', 'proofs', fileName)
      ];
      const filePath = candidates.find(p => fs.existsSync(p));
      if (!filePath) return res.status(404).json({ success: false, message: 'Proof file not found on disk.' });

      const mimeMap = {
        pdf: 'application/pdf',
        xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
      };
      const ext = String(proof.file_ext || path.extname(fileName).slice(1)).toLowerCase();
      const dlName = String(proof.original_name || fileName).replace(/["\r\n]/g, '_');
      const disposition = req.query.download === '1' ? 'attachment' : 'inline';
      res.setHeader('Content-Type', mimeMap[ext] || 'application/octet-stream');
      res.setHeader('Content-Disposition', `${disposition}; filename="${dlName}"`);
      return res.sendFile(path.resolve(filePath));
    } catch (e) {
      logger.error('downloadProof error:', e);
      return res.status(500).json({ success: false, message: e.message });
    }
  },

  /**
   * GET /api/employee/proofs/:id/attachment/preview
   */
  async previewProof(req, res) {
    try {
      const os = require('os');
      const { buildDocumentPreview } = require('../utils/docPreview');
      const proof = EmployeeProof.findById(req.params.id);
      if (!proof) return res.status(404).json({ success: false, message: 'Proof document not found.' });
      const roleLower = String((req.user && req.user.role) || '').toLowerCase();
      const isAdmin = ['admin', 'super_admin'].includes(roleLower);
      if (!isAdmin && proof.employee_id !== req.user.id) {
        return res.status(403).json({ success: false, message: 'Access denied for this proof document.' });
      }
      const fileName = proof.file_name || path.basename(proof.file_path || '');
      const candidates = [
        path.join(__dirname, '..', 'public', 'uploads', 'proofs', fileName),
        path.join(os.tmpdir(), 'uploads', 'proofs', fileName)
      ];
      const filePath = candidates.find(p => fs.existsSync(p));
      if (!filePath) return res.status(404).json({ success: false, message: 'Proof file not found on disk.' });

      const ext = String(proof.file_ext || path.extname(fileName).slice(1)).toLowerCase();
      const rawUrl = `/api/employee/proofs/${proof.id}/attachment`;
      const buffer = ext === 'pdf' ? null : fs.readFileSync(filePath);
      const preview = buildDocumentPreview(buffer, ext, proof.original_name || fileName, rawUrl);
      return res.json({ success: true, preview });
    } catch (e) {
      logger.error('previewProof error:', e);
      return res.status(500).json({ success: false, message: e.message || 'Could not generate preview.' });
    }
  },

  /**
   * GET /employee/internships (Referred Courses & Internships)
   * Displays unique enrollments (training + internship) attributed to the logged-in employee without financial/fee data.
   */
  async internships(req, res) {
    try {
      const db = getDb();
      const scope = getEmployeeReferralScope(db, req.user);
      const batchService = require('../services/batchService');
      const todayStr = batchService.getTodayIST();
      const typeParam = String(req.query.type || req.query.program_type || 'all').trim().toLowerCase();
      const typeSql = typeParam === 'training'
        ? ` AND ${PROGRAM_TYPE_SQL} = 'training'`
        : (typeParam === 'internship' ? ` AND ${PROGRAM_TYPE_SQL} = 'internship'` : '');

      const rawRows = db.prepare(`
        SELECT 
          r.id, r.registration_id, r.student_id, r.course_id, r.internship_id,
          r.duration_track_id, r.duration_days, r.duration_unit, r.assignment_confirmed,
          r.batch_id, r.batch_name as reg_batch_name,
          r.trainer_id as reg_trainer_id, r.trainer_name as reg_trainer_name,
          r.class_timing as reg_class_timing, r.classroom_location as reg_classroom_location,
          r.start_date, r.end_date, r.mode, r.status, r.notes, r.requirements, r.created_at,
          ${PROGRAM_TYPE_SQL} as program_type,
          s.student_id as student_code,
          s.first_name, s.last_name, s.email, s.phone, s.college, s.department, s.degree, s.year_of_study,
          s.referral_code as student_referral_code,
          c.title as course_title, c.batch_name as course_batch, c.duration as course_duration,
          c.trainer_name as course_trainer_name, c.class_timing as course_class_timing, c.classroom_location as course_classroom_location,
          b.name as b_name, b.batch_code, b.trainer_name as batch_trainer_name, b.class_timing as batch_class_timing, b.classroom_location as batch_classroom_location,
          dt.label as track_label, dt.duration_days as track_duration_days,
          COALESCE(r.mode, b.mode, c.mode, 'online') as course_mode, c.category,
          r.referral_code,
          NULLIF(TRIM(r.referral_code), '') as effective_referral_code
        FROM registrations r
        JOIN students s ON r.student_id = s.id
        JOIN courses c ON r.course_id = c.id
        LEFT JOIN batches b ON r.batch_id = b.id
        LEFT JOIN duration_tracks dt ON r.duration_track_id = dt.id
        WHERE (${scope.internshipWhereClause})${typeSql}
        ORDER BY r.created_at DESC, r.id DESC
      `).all(scope.params) || [];

      const internships = rawRows.map(item => {
        const tl = batchService.computeEnrollmentTimeline(item, todayStr);
        return {
          ...item,
          program_type: item.program_type === 'internship' ? 'internship' : 'training',
          isPendingAssignment: tl.isPendingAssignment,
          batch_name: tl.isPendingAssignment ? 'Pending Batch Assignment' : tl.effectiveBatchName,
          trainer_name: tl.isPendingAssignment ? 'Trainer Pending Assignment' : tl.effectiveTrainerName,
          class_timing: tl.isPendingAssignment ? 'Timing TBA' : tl.effectiveTiming,
          classroom_location: tl.isPendingAssignment ? 'Location TBA' : tl.effectiveLocation,
          start_date: tl.startDate,
          end_date: tl.endDate,
          course_duration: tl.durationLabel
        };
      });

      const courses = db.prepare('SELECT id, title, duration, mode, batch_name, category FROM courses WHERE is_active = 1 AND deleted_at IS NULL').all() || [];

      res.render('employee/internships', {
        layout: 'layouts/employee',
        title: 'Referred Enrollments - Employee Portal',
        pageTitle: 'Referred Enrollments',
        currentPath: '/employee/internships',
        user: req.user,
        referralCode: scope.referralCode,
        isAdminView: false,
        initialTypeFilter: typeParam,
        internships,
        courses
      });
    } catch (error) {
      logger.error('Employee internships error:', error);
      res.status(500).render('website/error', {
        layout: 'layouts/employee',
        title: 'Error - AROX ERP',
        code: 500,
        message: 'Failed to load referred courses and internships.',
        user: req.user
      });
    }
  },

  /**
   * GET /api/employee/internships/:id
   * Read-only enrollment detail (scoped to authorized employee, strictly excludes financial/fee fields)
   */
  async internshipDetail(req, res) {
    try {
      const db = getDb();
      const scope = getEmployeeReferralScope(db, req.user);
      const batchService = require('../services/batchService');
      const rawId = String(req.params.id || '').trim();
      const isNumeric = /^\d+$/.test(rawId);

      const exists = db.prepare(`
        SELECT r.id
        FROM registrations r
        JOIN students s ON r.student_id = s.id
        JOIN courses c ON r.course_id = c.id
        WHERE ${isNumeric ? 'r.id = ?' : 'r.registration_id = ?'}
          AND r.deleted_at IS NULL
          AND s.deleted_at IS NULL
      `).get(isNumeric ? parseInt(rawId, 10) : rawId);

      if (!exists) {
        return res.status(404).json({ success: false, message: 'Enrollment record not found.' });
      }

      const rawItem = db.prepare(`
        SELECT
          r.id, r.registration_id, r.student_id, r.course_id, r.internship_id,
          r.duration_track_id, r.duration_days, r.duration_unit, r.assignment_confirmed,
          r.batch_id, r.batch_name as reg_batch_name,
          r.trainer_name as reg_trainer_name, r.class_timing as reg_class_timing, r.classroom_location as reg_classroom_location,
          r.start_date, r.end_date, r.mode, r.status, r.notes, r.requirements, r.created_at,
          ${PROGRAM_TYPE_SQL} as program_type,
          s.student_id as student_code,
          s.first_name, s.last_name, s.email, s.phone, s.college, s.department, s.degree, s.year_of_study,
          c.title as course_title, c.batch_name as course_batch, c.duration as course_duration,
          b.name as b_name, b.batch_code, b.trainer_name as batch_trainer_name, b.class_timing as batch_class_timing, b.classroom_location as batch_classroom_location,
          dt.label as track_label, dt.duration_days as track_duration_days,
          COALESCE(r.mode, b.mode, c.mode, 'online') as course_mode,
          r.referral_code,
          NULLIF(TRIM(r.referral_code), '') as effective_referral_code
        FROM registrations r
        JOIN students s ON r.student_id = s.id
        JOIN courses c ON r.course_id = c.id
        LEFT JOIN batches b ON r.batch_id = b.id
        LEFT JOIN duration_tracks dt ON r.duration_track_id = dt.id
        WHERE r.id = @regId AND (${scope.internshipWhereClause})
      `).get({ ...scope.params, regId: exists.id });

      if (!rawItem) {
        return res.status(403).json({ success: false, message: 'Access denied: you are not authorized to view this enrollment.' });
      }

      const tl = batchService.computeEnrollmentTimeline(rawItem, batchService.getTodayIST());
      const internship = {
        ...rawItem,
        program_type: rawItem.program_type === 'internship' ? 'internship' : 'training',
        isPendingAssignment: tl.isPendingAssignment,
        batch_name: tl.isPendingAssignment ? 'Pending Batch Assignment' : tl.effectiveBatchName,
        trainer_name: tl.isPendingAssignment ? 'Trainer Pending Assignment' : tl.effectiveTrainerName,
        class_timing: tl.isPendingAssignment ? 'Timing TBA' : tl.effectiveTiming,
        classroom_location: tl.isPendingAssignment ? 'Location TBA' : tl.effectiveLocation,
        start_date: tl.startDate,
        end_date: tl.endDate,
        course_duration: tl.durationLabel
      };

      return res.json({ success: true, data: { internship } });
    } catch (error) {
      logger.error('Employee internshipDetail error:', error);
      return res.status(500).json({ success: false, message: 'Failed to load enrollment details.' });
    }
  },

  /**
   * GET /employee/call-reports
   * Employee logs and views their call reports (student dropdown scoped to referred students)
   */
  async callReports(req, res) {
    try {
      const db = getDb();
      const CallReport = require('../models/CallReport');
      const employeeId = req.user.id;
      const scope = getEmployeeReferralScope(db, req.user);

      const reports = CallReport.findAll({ employee_id: employeeId });
      const stats = CallReport.getPerformanceSummary({ employee_id: employeeId });

      // Load only this employee's referred students + assigned/active clients
      const students = db.prepare(`SELECT s.id, (s.first_name || ' ' || s.last_name) as name, s.email, s.phone FROM students s WHERE ${scope.whereClause} ORDER BY s.first_name ASC`).all(scope.params) || [];
      const clients = scope.isAdmin
        ? db.prepare('SELECT id, company_name as name, contact_person, email, phone FROM clients WHERE deleted_at IS NULL ORDER BY company_name ASC').all() || []
        : db.prepare('SELECT id, company_name as name, contact_person, email, phone FROM clients WHERE deleted_at IS NULL AND (assigned_to = ? OR assigned_to IS NULL) ORDER BY company_name ASC').all(employeeId) || [];

      res.render('employee/call-reports', {
        layout: 'layouts/employee',
        title: 'Call Reports - Employee Portal',
        pageTitle: 'Call Reports',
        currentPath: '/employee/call-reports',
        user: req.user,
        reports,
        stats,
        students,
        clients
      });
    } catch (error) {
      logger.error('Employee call reports error:', error);
      res.status(500).render('website/error', {
        layout: 'layouts/employee',
        title: 'Error - AROX ERP',
        code: 500,
        message: 'Failed to load call reports.',
        user: req.user
      });
    }
  },

  /**
   * GET /employee/contacts
   * Client and student contacts only (phone, email, WhatsApp, other) with Click-to-call / WhatsApp
   */
  async contacts(req, res) {
    try {
      const db = getDb();
      const { type = 'all', search = '' } = req.query;
      const scope = getEmployeeReferralScope(db, req.user);

      let contacts = [];

      // Query Referred Students Contacts ONLY
      if (type === 'all' || type === 'student') {
        let stuSql = `
          SELECT 
            s.id,
            (s.first_name || ' ' || s.last_name) as name,
            s.email,
            s.phone,
            COALESCE(s.phone, '') as whatsapp,
            'student' as contact_type,
            COALESCE(s.college, 'Referred Student') as affiliation,
            COALESCE(s.referral_code, 'Referred') as details
          FROM students s
          WHERE ${scope.whereClause}
        `;
        const stuParams = { ...scope.params };
        if (search) {
          stuSql += ' AND (s.first_name LIKE @search OR s.last_name LIKE @search OR s.phone LIKE @search OR s.email LIKE @search)';
          stuParams.search = `%${search}%`;
        }
        const stuRows = db.prepare(stuSql).all(stuParams);
        contacts.push(...stuRows);
      }

      // Query Clients Contacts
      if (type === 'all' || type === 'client') {
        let cliSql = `
          SELECT 
            c.id,
            c.contact_person as name,
            c.email,
            c.phone,
            COALESCE(c.phone, '') as whatsapp,
            'client' as contact_type,
            c.company_name as affiliation,
            (c.industry || ' • ' || c.location) as details
          FROM clients c
          WHERE c.deleted_at IS NULL
        `;
        const cliParams = [];
        if (!scope.isAdmin) {
          cliSql += ' AND (c.assigned_to = ? OR c.assigned_to IS NULL)';
          cliParams.push(req.user.id);
        }
        if (search) {
          cliSql += ' AND (c.contact_person LIKE ? OR c.company_name LIKE ? OR c.phone LIKE ? OR c.email LIKE ?)';
          const term = `%${search}%`;
          cliParams.push(term, term, term, term);
        }
        const cliRows = db.prepare(cliSql).all(...cliParams);
        contacts.push(...cliRows);
      }

      // Sort alphabetically
      contacts.sort((a, b) => (a.name || '').localeCompare(b.name || ''));

      res.render('employee/contacts', {
        layout: 'layouts/employee',
        title: 'Contacts Directory - Employee Portal',
        pageTitle: 'Contacts Directory',
        currentPath: '/employee/contacts',
        user: req.user,
        contacts,
        filters: { type, search }
      });
    } catch (error) {
      logger.error('Employee contacts error:', error);
      res.status(500).render('website/error', {
        layout: 'layouts/employee',
        title: 'Error - AROX ERP',
        code: 500,
        message: 'Failed to load contacts directory.',
        user: req.user
      });
    }
  },

  /**
   * GET /employee/reviews
   * Employee reviews and ratings view
   */
  async reviews(req, res) {
    try {
      const Review = require('../models/Review');
      const reviews = Review.findAll();
      const myReviews = Review.findAll({ user_id: req.user.id });

      res.render('employee/reviews', {
        layout: 'layouts/employee',
        title: 'Reviews & Rating - Employee Portal',
        pageTitle: 'Reviews & Feedback',
        currentPath: '/employee/reviews',
        user: req.user,
        reviews,
        myReviews
      });
    } catch (error) {
      logger.error('Employee reviews error:', error);
      res.status(500).render('website/error', {
        layout: 'layouts/employee',
        title: 'Error - AROX ERP',
        code: 500,
        message: 'Failed to load reviews.',
        user: req.user
      });
    }
  },

  /**
   * GET /employee/settings -> Redirect cleanly to unified Profile & Account Security page
   */
  async settings(req, res) {
    return res.redirect('/employee/profile');
  },
  // ============================================
  // EMPLOYEE WORK PROOFS (.pdf, .pptx, .xlsx, .docx up to 10MB)
  // ============================================

  async listProofs(req, res) {
    try {
      const proofs = EmployeeProof.getByEmployee(req.user.id, {
        category: req.query.category,
        status: req.query.status
      });
      res.json({ success: true, data: proofs });
    } catch (error) {
      logger.error('List employee proofs error:', error);
      res.status(500).json({ success: false, message: 'Failed to load uploaded proofs.' });
    }
  },

  async uploadProof(req, res) {
    try {
      if (!req.file) {
        return res.status(400).json({
          success: false,
          message: 'Please attach a valid proof document (.pdf, .pptx, .xlsx, or .docx up to 10MB).'
        });
      }

      const category = (req.body.category || 'Daily Work Report').trim();
      const title = (req.body.title || req.file.originalname).trim();
      const remarks = req.body.remarks ? String(req.body.remarks).trim() : null;
      const taskId = req.body.task_id ? parseInt(req.body.task_id, 10) : null;
      const ext = path.extname(req.file.originalname || '').toLowerCase().replace('.', '');

      if (taskId) {
        const task = EmployeeTask.findById(taskId);
        if (!task || (task.assigned_to !== req.user.id && !['admin', 'super_admin'].includes((req.user.role || '').toLowerCase()))) {
          try { fs.unlinkSync(req.file.path); } catch (e) {}
          return res.status(403).json({ success: false, message: 'You can only attach proof to your own tasks.' });
        }
      }

      const created = EmployeeProof.create({
        employee_id: req.user.id,
        task_id: taskId || null,
        category,
        title,
        remarks,
        file_name: req.file.filename,
        original_name: req.file.originalname,
        file_path: `/uploads/proofs/${req.file.filename}`,
        file_ext: ext,
        file_size: req.file.size || 0
      });
      flushDbToDisk();

      const syncService = require('../services/syncService');
      const empName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || req.user.email;
      syncService.broadcast('proof:uploaded', {
        proofId: created.id,
        employeeId: req.user.id,
        category,
        title,
        message: `${empName} uploaded work proof "${title}" (${ext.toUpperCase()}).`
      });

      const Notification = require('../models/Notification');
      Notification.notifyAdmins({
        actorUserId: req.user.id,
        actorName: empName,
        eventType: 'proof:uploaded',
        title: 'Work Proof Submitted',
        message: `${empName} uploaded work proof "${title}" (${ext.toUpperCase()}).`,
        targetUrl: '/admin/tasks'
      });

      res.status(201).json({
        success: true,
        message: 'Work proof uploaded successfully!',
        data: created
      });
    } catch (error) {
      logger.error('Upload proof error:', error);
      res.status(500).json({ success: false, message: 'Failed to upload work proof: ' + error.message });
    }
  },

  async deleteProof(req, res) {
    try {
      const id = parseInt(req.params.id, 10);
      const existing = EmployeeProof.findById(id);
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Proof not found.' });
      }
      const isAdmin = ['admin', 'super_admin'].includes((req.user.role || '').toLowerCase());
      if (existing.employee_id !== req.user.id && !isAdmin) {
        return res.status(403).json({ success: false, message: 'You can only delete your own work proofs.' });
      }
      if (!isAdmin && existing.status === 'approved') {
        return res.status(403).json({ success: false, message: 'Approved proofs cannot be deleted by employee.' });
      }

      EmployeeProof.deleteById(id);
      flushDbToDisk();
      if (existing.file_name) {
        const diskPath = path.join(__dirname, '..', 'public', 'uploads', 'proofs', existing.file_name);
        try { if (fs.existsSync(diskPath)) fs.unlinkSync(diskPath); } catch (e) {}
      }

      res.json({ success: true, message: 'Proof removed successfully.' });
    } catch (error) {
      logger.error('Delete proof error:', error);
      res.status(500).json({ success: false, message: 'Failed to remove proof.' });
    }
  }
};

module.exports = employeeController;
