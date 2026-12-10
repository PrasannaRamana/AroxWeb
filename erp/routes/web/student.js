const express = require('express');
const router = express.Router();
const { authenticate } = require('../../middleware/auth');
const roleGuard = require('../../middleware/roleGuard');

// Controllers
const dashboardController = require('../../controllers/student/dashboardController');
const coursesController = require('../../controllers/student/coursesController');
const paymentsController = require('../../controllers/student/paymentsController');
const profileController = require('../../controllers/student/profileController');
const attendanceController = require('../../controllers/student/attendanceController');
const reviewsController = require('../../controllers/student/reviewsController');

// Secure all student routes
router.use(authenticate);
router.use(roleGuard('student', 'admin', 'super_admin'));

function sanitizeReturnTo(raw) {
  const s = String(raw || '').trim();
  if (s && s.startsWith('/') && !s.startsWith('//')) return s;
  return '/student/dashboard';
}

// First-login Onboarding (Personal & College Information)
router.get('/onboarding', (req, res) => {
  const { getDb } = require('../../config/database');
  const db = getDb();
  const returnTo = sanitizeReturnTo(req.query.returnTo);
  if (req.user.role !== 'student') {
    return res.redirect(returnTo);
  }
  const student = db.prepare('SELECT * FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
  if (student && Number(student.profile_completed || 0) === 1) {
    return res.redirect(returnTo);
  }
  return res.render('student/onboarding', {
    layout: false,
    title: 'Complete Your Profile | AROX Student Portal',
    user: req.user,
    student: student || null,
    returnTo
  });
});

// Enforce onboarding completion on browser navigation before entering dashboard/pages
router.use((req, res, next) => {
  if (req.user && req.user.role === 'student' && !req.headers.authorization) {
    try {
      const { getDb } = require('../../config/database');
      const db = getDb();
      const student = db.prepare('SELECT id, profile_completed FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
      if (student && Number(student.profile_completed || 0) !== 1) {
        const targetBack = (req.originalUrl && req.originalUrl.startsWith('/student/') && !req.originalUrl.startsWith('/student/onboarding'))
          ? `?returnTo=${encodeURIComponent(req.originalUrl)}`
          : '';
        return res.redirect(`/student/onboarding${targetBack}`);
      }
    } catch (_) {}
  }
  next();
});

// 0. Overview Dashboard
router.get('/', (req, res) => res.redirect('/student/dashboard'));
router.get('/dashboard', dashboardController.index);

// 1. My Course
router.get('/courses', coursesController.index);
router.get('/courses/:id', coursesController.show);

// 2. Payment (Read-only for students)
router.get('/payments', paymentsController.index);

// 3. Attendance
router.get('/attendance', attendanceController.index);

// 4. Reviews & Rating
router.get('/reviews', reviewsController.index);

// 5. Settings & Profile
router.get('/settings', profileController.index);
router.get('/profile', (req, res) => res.redirect('/student/settings'));

// Documents & Certificates (redirect to courses where certs are accessed)
router.get('/documents', (req, res) => res.redirect('/student/courses'));
router.get(['/certificates', '/certificate'], (req, res) => res.redirect('/student/courses'));

module.exports = router;
