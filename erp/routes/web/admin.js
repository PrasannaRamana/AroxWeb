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

// Helper: load deduplicated students list for generators (1 entry per permanent student_id)
function loadStudentsList() {
  try {
    const { getDb } = require('../../config/database');
    const db = getDb();
    return db.prepare(`
      SELECT 
        s.id, s.student_id, s.first_name, s.last_name, s.email, s.college, s.department,
        (SELECT COALESCE(NULLIF(TRIM(r2.batch_name), ''), b2.name, c2.batch_name)
         FROM registrations r2
         LEFT JOIN batches b2 ON r2.batch_id = b2.id
         LEFT JOIN courses c2 ON r2.course_id = c2.id
         WHERE r2.student_id = s.id AND r2.deleted_at IS NULL AND COALESCE(LOWER(r2.status), '') != 'cancelled'
         ORDER BY r2.id DESC LIMIT 1) as batch_name,
        (SELECT r2.status FROM registrations r2
         WHERE r2.student_id = s.id AND r2.deleted_at IS NULL AND COALESCE(LOWER(r2.status), '') != 'cancelled'
         ORDER BY r2.id DESC LIMIT 1) as reg_status,
        (SELECT c2.title FROM registrations r2 JOIN courses c2 ON r2.course_id = c2.id
         WHERE r2.student_id = s.id AND r2.deleted_at IS NULL AND COALESCE(LOWER(r2.status), '') != 'cancelled'
         ORDER BY r2.id DESC LIMIT 1) as course_title,
        (SELECT COALESCE(r2.start_date, c2.start_date) FROM registrations r2 LEFT JOIN courses c2 ON r2.course_id = c2.id
         WHERE r2.student_id = s.id AND r2.deleted_at IS NULL AND COALESCE(LOWER(r2.status), '') != 'cancelled'
         ORDER BY r2.id DESC LIMIT 1) as start_date,
        (SELECT COALESCE(r2.end_date, c2.end_date) FROM registrations r2 LEFT JOIN courses c2 ON r2.course_id = c2.id
         WHERE r2.student_id = s.id AND r2.deleted_at IS NULL AND COALESCE(LOWER(r2.status), '') != 'cancelled'
         ORDER BY r2.id DESC LIMIT 1) as end_date
      FROM students s
      WHERE s.deleted_at IS NULL
      GROUP BY s.id
      ORDER BY s.first_name ASC, s.id ASC
    `).all();
  } catch (e) {
    console.error('loadStudentsList error:', e);
    return [];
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
router.get(['/enrollments', '/internships', '/registrations'], registrationsController.internshipsIndex);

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

// --- Registrations (Legacy view & details) ---
router.get('/registrations/:id', registrationsController.show);
router.post('/registrations/:id/assign-batch', coursesController.assignRegistrationBatch);
router.put('/registrations/:id/status', registrationsController.updateStatus);
router.post('/registrations/:id/status', registrationsController.updateStatus);
router.put('/registrations/:id', registrationController.update);
router.post('/registrations/:id', registrationController.update);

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

  res.render('admin/generators/certificate', {
    layout: 'layouts/admin',
    pageTitle: 'Certificate Generator & Approvals',
    currentPath: '/admin/generators/certificate',
    user: req.user,
    students: loadStudentsList(),
    certificateQueue,
    eligibleCandidates
  });
});

// Offer Letter Generator
router.get(['/generators/offer-letter', '/generators/offerletter'], (req, res) => {
  res.render('admin/generators/offerletter', {
    layout: 'layouts/admin',
    pageTitle: 'Offer Letter Generator',
    currentPath: '/admin/generators/offer-letter',
    user: req.user,
    students: loadStudentsList()
  });
});

// Attendance Generator
router.get('/generators/attendance', (req, res) => {
  res.render('admin/generators/attendance', {
    layout: 'layouts/admin',
    pageTitle: 'Attendance Generator',
    currentPath: '/admin/generators/attendance',
    user: req.user,
    students: loadStudentsList()
  });
});

// Project Generator
router.get('/generators/project', (req, res) => {
  res.render('admin/generators/project', {
    layout: 'layouts/admin',
    pageTitle: 'Project Generator',
    currentPath: '/admin/generators/project',
    user: req.user,
    students: loadStudentsList()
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
router.put('/tasks/:id/status', roleGuard('admin', 'super_admin'), employeeController.updateTaskStatus);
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
