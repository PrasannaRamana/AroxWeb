const express = require('express');
const router = express.Router();
const { authenticate } = require('../../middleware/auth');
const roleGuard = require('../../middleware/roleGuard');
const upload = require('../../middleware/upload');
const { getDb } = require('../../config/database');

// Controllers
const dashboardController = require('../../controllers/admin/dashboardController');
const usersController = require('../../controllers/admin/usersController');
const studentsController = require('../../controllers/admin/studentsController');
const coursesController = require('../../controllers/admin/coursesController');
const registrationsController = require('../../controllers/admin/registrationsController');
const registrationController = require('../../controllers/registrationController');
const paymentsController = require('../../controllers/admin/paymentsController');
const adminAttendanceController = require('../../controllers/admin/attendanceController');
const crmController = require('../../controllers/admin/crmController');
const referralsController = require('../../controllers/admin/referralsController');
const reviewsController = require('../../controllers/admin/reviewsController');
const employeeController = require('../../controllers/employeeController');

// Apply auth and roleGuard to all admin routes
router.use(authenticate);
router.use(roleGuard('admin', 'super_admin'));

// Helper: extract 4-digit enrolling year cleanly from dates/codes
function extractEnrollingYear(...candidates) {
  for (const val of candidates) {
    if (!val) continue;
    const match = String(val).match(/\b(20\d{2})\b/);
    if (match) return match[1];
  }
  return String(new Date().getFullYear());
}

// Helper: load deduplicated existing students with their active enrolled courses for generators
function loadStudentsList() {
  try {
    const db = getDb();
    const students = db.prepare(`
      SELECT s.id, s.student_id, s.first_name, s.last_name, s.email, s.phone,
             s.college, s.department, s.year_of_study, s.city, s.state, s.address, s.created_at
      FROM students s
      WHERE s.deleted_at IS NULL
      ORDER BY s.first_name ASC, s.last_name ASC, s.id ASC
    `).all();

    const regs = db.prepare(`
      SELECT r.id AS registration_id, r.registration_id AS registration_code,
             r.student_id, r.course_id,
             c.title AS course_title,
             COALESCE(NULLIF(LOWER(TRIM(r.program_type)), ''), c.category, 'training') AS program_type,
             r.duration_days,
             c.duration AS course_duration,
             COALESCE(NULLIF(TRIM(r.batch_name), ''), b.name, c.batch_name) AS batch_name,
             COALESCE(r.start_date, b.start_date, c.start_date) AS start_date,
             COALESCE(r.end_date, b.end_date, c.end_date) AS end_date,
             COALESCE(r.mode, b.mode, c.mode, 'online') AS mode,
             COALESCE(NULLIF(TRIM(r.trainer_name), ''), b.trainer_name, c.trainer_name) AS trainer_name,
             r.requirements AS requirements,
             COALESCE(r.total_amount, 0) AS total_amount,
             COALESCE(r.paid_amount, 0) AS paid_amount,
             COALESCE(r.balance_amount, 0) AS balance_amount,
             COALESCE((
               SELECT SUM(p.total_amount)
               FROM payments p
               WHERE p.registration_id = r.id
                 AND p.status IN ('completed', 'verified')
                 AND p.deleted_at IS NULL
             ), 0) AS verified_paid,
             r.status AS reg_status,
             r.created_at AS enrolled_at
      FROM registrations r
      JOIN courses c ON r.course_id = c.id
      LEFT JOIN batches b ON r.batch_id = b.id
      WHERE r.deleted_at IS NULL AND COALESCE(LOWER(r.status), '') != 'cancelled'
      ORDER BY r.id DESC
    `).all();

    const regsByStudent = new Map();
    for (const r of regs) {
      if (!regsByStudent.has(r.student_id)) regsByStudent.set(r.student_id, []);
      regsByStudent.get(r.student_id).push(r);
    }

    return students.map(s => {
      const studentRegs = (regsByStudent.get(s.id) || []).map(r => {
        const totalAmt = Number(r.total_amount || 0);
        const rawPaidAmt = Number(r.paid_amount || 0);
        const verifiedPaidAmt = Number(r.verified_paid || 0);
        const effPaidAmt = Math.max(rawPaidAmt, verifiedPaidAmt);
        const balAmt = Math.max(0, Number(r.balance_amount !== undefined && r.balance_amount !== null ? r.balance_amount : (totalAmt - effPaidAmt)));
        const payCleared = totalAmt > 0 && balAmt <= 0 && effPaidAmt >= totalAmt;
        return {
          ...r,
          total_amount: totalAmt,
          paid_amount: effPaidAmt,
          balance_amount: balAmt,
          payment_cleared: payCleared,
          enrolling_year: extractEnrollingYear(r.start_date, r.enrolled_at, s.created_at, s.student_id)
        };
      });
      const primary = studentRegs[0] || null;
      return {
        ...s,
        batch_name: primary ? primary.batch_name : null,
        reg_status: primary ? primary.reg_status : null,
        course_title: primary ? primary.course_title : null,
        start_date: primary ? primary.start_date : null,
        end_date: primary ? primary.end_date : null,
        requirements: primary ? (primary.requirements || '') : '',
        enrolling_year: primary ? primary.enrolling_year : extractEnrollingYear(s.created_at, s.student_id),
        enrollments: studentRegs
      };
    });
  } catch (e) {
    console.error('loadStudentsList error:', e);
    return [];
  }
}

// Helper: compute next sequential certificate serial and today's IST date
function getGeneratorMeta() {
  const todayIST = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
  try {
    const db = getDb();
    const rows = db.prepare('SELECT certificate_id FROM certificates').all();
    let maxParsedSerial = 0;
    for (const row of rows) {
      const code = String(row.certificate_id || '').trim();
      const shortMatch = code.match(/^(?:AT\/INT\/|ATX-PC-|AT\/)20\d{2}[\/-](\d{1,5})$/i);
      if (shortMatch) {
        const val = parseInt(shortMatch[1], 10);
        if (!Number.isNaN(val) && val > maxParsedSerial) maxParsedSerial = val;
      }
    }
    const nextNum = Math.max(maxParsedSerial, rows.length) + 1;
    const nextCertSerial = String(nextNum).padStart(4, '0');
    return { nextCertSerial, nextCertNumber: nextNum, todayIST };
  } catch (e) {
    return { nextCertSerial: '0001', nextCertNumber: 1, todayIST };
  }
}

// --- Dashboard & Reports ---
router.get('/dashboard', dashboardController.overview);
router.get('/reports', crmController.reports);

// --- Students (Submenu) ---
router.get('/students', studentsController.index);
router.get('/students/:id', studentsController.show);
router.post('/students', studentsController.create);
router.post('/students/:id/reset-password', studentsController.resetPassword);
router.put('/students/:id', studentsController.update);
router.post('/students/:id', studentsController.update);
router.delete('/students/:id', studentsController.delete);
router.get(['/enrollments', '/internships'], registrationsController.internshipsIndex);

// --- Referrals ---
router.get('/referrals', referralsController.index);

// --- Reviews ---
router.get('/reviews', reviewsController.index);

// --- Courses page removed from Admin panel -> redirect to unified Enrollments & Batches hub ---
router.get('/courses', (req, res) => res.redirect('/admin/enrollments'));
router.get('/courses/new', (req, res) => res.redirect('/admin/enrollments'));
router.get('/courses/:id/edit', (req, res) => res.redirect('/admin/enrollments'));
router.get('/courses/:id/hierarchy', coursesController.listCourseHierarchy);
router.post('/courses', coursesController.create);
router.put('/courses/:id', coursesController.update);
router.put('/courses/:id/curriculum', coursesController.updateCurriculum);
router.post('/courses/:id/tracks', coursesController.createTrack);
router.delete('/courses/tracks/:trackId', coursesController.deleteTrack);
router.post('/courses/:id/batches', coursesController.createBatch);
router.get('/batches/:batchId/students', coursesController.listBatchStudents);
router.post('/batches/:batchId/students', coursesController.addStudentsToBatch);
router.put('/batches/:batchId/students/:registrationId/fee', coursesController.updateBatchStudentFee);
router.post('/batches/:batchId/students/:registrationId/fee', coursesController.updateBatchStudentFee);
router.delete('/batches/:batchId/students/:registrationId', coursesController.removeStudentFromBatch);
router.post('/batches/:batchId/remove-student/:registrationId', coursesController.removeStudentFromBatch);
router.put('/batches/:batchId', coursesController.updateBatch);
router.put('/batches/:batchId/today-class', coursesController.updateBatchTodayClass);
router.post('/batches/:batchId/today-class', coursesController.updateBatchTodayClass);
router.post('/batches/assign-bulk', coursesController.assignBulkBatch);
router.delete('/batches/:batchId', coursesController.deleteBatch);
router.get('/schedule-overrides', coursesController.listScheduleOverrides);
router.post('/schedule-overrides', coursesController.upsertScheduleOverride);
router.delete('/schedule-overrides/:id', coursesController.deleteScheduleOverride);
router.put('/courses/:id/status', coursesController.updateStatus);
router.post('/courses/:id/archive', coursesController.archive);
router.put('/courses/:id/today-class', coursesController.updateTodayClass);
router.post('/courses/:id/today-class', coursesController.updateTodayClass);
router.delete('/courses/:id', coursesController.delete);

// --- Registration Details page removed -> redirect to unified Enrollments hub ---
router.get('/registrations', (req, res) => res.redirect('/admin/enrollments'));
router.get('/registrations/:id', (req, res) => res.redirect('/admin/enrollments'));
router.post('/registrations/:id/assign-batch', coursesController.assignRegistrationBatch);
router.put('/registrations/:id/status', registrationsController.updateStatus);
router.post('/registrations/:id/status', registrationsController.updateStatus);
router.put('/registrations/:id', registrationController.update);
router.post('/registrations/:id', registrationController.update);
router.delete(['/registrations/:id', '/enrollments/:id'], registrationController.delete);

// --- Payments ---
router.get('/payments', paymentsController.index);

// --- Live Attendance Management ---
router.get('/attendance', adminAttendanceController.renderPage);
router.post('/attendance/full-100', adminAttendanceController.markFull100);

// ============================================================
// GENERATORS - Individual Pages
// ============================================================

// Certificate Generator & Approval Queue
router.get('/generators/certificate', (req, res) => {
  const Certificate = require('../../models/Certificate');
  const certificateService = require('../../services/certificateService');
  const db = getDb();
  let certificateQueue = [];
  let eligibleCandidates = [];
  try {
    certificateQueue = Certificate.listAll() || [];
    const existingRegIds = new Set(certificateQueue.map(c => c.registration_id).filter(Boolean));
    const regs = db.prepare(`
      SELECT r.id
      FROM registrations r
      JOIN students s ON r.student_id = s.id
      LEFT JOIN batches b ON r.batch_id = b.id
      WHERE r.deleted_at IS NULL AND s.deleted_at IS NULL
        AND (
          LOWER(COALESCE(r.status, '')) = 'completed'
          OR (COALESCE(r.end_date, b.end_date) IS NOT NULL AND DATE(COALESCE(r.end_date, b.end_date)) <= DATE('now') AND LOWER(COALESCE(r.status, '')) IN ('confirmed', 'active'))
        )
      ORDER BY r.id DESC
      LIMIT 60
    `).all() || [];
    regs.forEach(r => {
      if (!existingRegIds.has(r.id)) {
        const ev = certificateService.evaluateRegistrationEligibility(r.id);
        if (ev.eligible && ev.registration) {
          eligibleCandidates.push(ev);
        }
      }
    });
  } catch (_) {}

  const genMeta = getGeneratorMeta();
  res.render('admin/generators/certificate', {
    layout: 'layouts/admin',
    pageTitle: 'Certificate Generator & Approvals',
    currentPath: '/admin/generators/certificate',
    user: req.user,
    students: loadStudentsList(),
    nextCertSerial: genMeta.nextCertSerial,
    todayIST: genMeta.todayIST,
    certificateQueue,
    eligibleCandidates
  });
});

// Offer Letter Generator
router.get(['/generators/offer-letter', '/generators/offerletter'], (req, res) => {
  const genMeta = getGeneratorMeta();
  res.render('admin/generators/offerletter', {
    layout: 'layouts/admin',
    pageTitle: 'Offer Letter Generator',
    currentPath: '/admin/generators/offer-letter',
    user: req.user,
    students: loadStudentsList(),
    nextCertSerial: genMeta.nextCertSerial,
    todayIST: genMeta.todayIST
  });
});

// Attendance Generator
router.get('/generators/attendance', (req, res) => {
  const genMeta = getGeneratorMeta();
  res.render('admin/generators/attendance', {
    layout: 'layouts/admin',
    pageTitle: 'Attendance Generator',
    currentPath: '/admin/generators/attendance',
    user: req.user,
    students: loadStudentsList(),
    nextCertSerial: genMeta.nextCertSerial,
    todayIST: genMeta.todayIST
  });
});

// Project Generator
router.get('/generators/project', (req, res) => {
  const genMeta = getGeneratorMeta();
  res.render('admin/generators/project', {
    layout: 'layouts/admin',
    pageTitle: 'Project Generator',
    currentPath: '/admin/generators/project',
    user: req.user,
    students: loadStudentsList(),
    nextCertSerial: genMeta.nextCertSerial,
    todayIST: genMeta.todayIST
  });
});

// Legacy Document Hub redirect
router.get('/document-hub', (req, res) => {
  res.redirect('/admin/generators/certificate');
});
router.get('/certificates', (req, res) => res.redirect('/admin/generators/certificate'));
router.get('/coupons', (req, res) => res.redirect('/admin/settings'));

// ============================================
// EMPLOYEE & CRM (Admin Management)
// ============================================
router.get('/employees', usersController.employeesIndex);
router.post('/employees', roleGuard('admin', 'super_admin'), usersController.create);
router.post('/employees/:id/reset-password', roleGuard('admin', 'super_admin'), usersController.resetPassword);
router.put('/employees/:id', roleGuard('admin', 'super_admin'), usersController.update);
router.post('/employees/:id', roleGuard('admin', 'super_admin'), usersController.update);
router.delete('/employees/:id', roleGuard('admin', 'super_admin'), usersController.delete);
router.get('/staff', (req, res) => res.redirect('/admin/employees'));

router.get('/clients', crmController.clients);
router.post('/clients', roleGuard('admin', 'super_admin'), employeeController.createClient);
router.put('/clients/:id', roleGuard('admin', 'super_admin'), employeeController.updateClient);
router.delete('/clients/:id', roleGuard('admin', 'super_admin'), employeeController.deleteClient);

router.get('/leads', crmController.leads);
router.get(['/follow-ups', '/followups'], crmController.followUps);

router.get('/tasks', crmController.tasks);
router.post('/tasks', roleGuard('admin', 'super_admin'), employeeController.createTask);
router.put('/tasks/:id', roleGuard('admin', 'super_admin'), employeeController.updateTask);
router.delete('/tasks/:id', roleGuard('admin', 'super_admin'), employeeController.deleteTask);
router.get('/performance', crmController.performance);
router.post('/performance/targets', crmController.setTarget);

// ============================================================
// SYSTEM & SETTINGS (Admin Only)
// ============================================================
router.get('/users', roleGuard('admin', 'super_admin'), usersController.index);
router.post('/users', roleGuard('admin', 'super_admin'), usersController.create);
router.post('/users/:id/reset-password', roleGuard('admin', 'super_admin'), usersController.resetPassword);
router.put('/users/:id', roleGuard('admin', 'super_admin'), usersController.update);
router.post('/users/:id', roleGuard('admin', 'super_admin'), usersController.update);
router.put('/users/:id/status', roleGuard('admin', 'super_admin'), usersController.updateStatus);
router.delete('/users/:id', roleGuard('admin', 'super_admin'), usersController.delete);

router.get('/settings', roleGuard('admin', 'super_admin'), crmController.settings);
router.post('/settings/update', roleGuard('admin', 'super_admin'), crmController.updateSettings);
router.put('/settings/update', roleGuard('admin', 'super_admin'), crmController.updateSettings);
router.post('/settings', roleGuard('admin', 'super_admin'), crmController.updateSettings);
router.put('/settings', roleGuard('admin', 'super_admin'), crmController.updateSettings);

router.get('/profile', crmController.profile);
router.post('/profile', upload.single('photo'), crmController.updateProfile);
router.put('/profile', upload.single('photo'), crmController.updateProfile);

module.exports = router;
