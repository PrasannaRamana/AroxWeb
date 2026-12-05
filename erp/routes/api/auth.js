const express = require('express');
const router = express.Router();
const authController = require('../../controllers/authController');
const { authenticate } = require('../../middleware/auth');
const { loginRules, validate } = require('../../middleware/validation');
const { loginLimiter } = require('../../middleware/rateLimiter');

// POST /api/auth/login (with rate limiting)
router.post('/login', loginLimiter, loginRules, validate, authController.login);

// POST /api/auth/register
router.post('/register', authController.register);

// POST /api/auth/forgot-password
router.post('/forgot-password', authController.forgotPassword);

// POST /api/auth/reset-password
router.post('/reset-password', authController.resetPassword);

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  const scopeRole = String((req.body && req.body.role) || (req.query && req.query.role) || '').toLowerCase();
  if (scopeRole === 'admin' || scopeRole === 'super_admin') {
    res.clearCookie('admin_token', { path: '/' });
  } else if (['employee', 'trainer', 'staff'].includes(scopeRole)) {
    res.clearCookie('employee_token', { path: '/' });
  } else if (scopeRole === 'student') {
    res.clearCookie('student_token', { path: '/' });
  } else {
    res.clearCookie('token', { path: '/' });
    res.clearCookie('admin_token', { path: '/' });
    res.clearCookie('employee_token', { path: '/' });
    res.clearCookie('student_token', { path: '/' });
  }
  // If generic token cookie belongs to the logged-out role, clear it too so website session matches
  if (scopeRole && req.cookies && req.cookies.token) {
    try {
      const jwt = require('jsonwebtoken');
      const authConfig = require('../../config/auth');
      const decoded = jwt.verify(req.cookies.token, authConfig.secret);
      const tokenRole = String((decoded && decoded.role) || '').toLowerCase();
      const matchesAdmin = ['admin', 'super_admin'].includes(scopeRole) && ['admin', 'super_admin'].includes(tokenRole);
      const matchesEmp = ['employee', 'trainer', 'staff'].includes(scopeRole) && ['employee', 'trainer', 'staff'].includes(tokenRole);
      const matchesStu = scopeRole === 'student' && tokenRole === 'student';
      if (matchesAdmin || matchesEmp || matchesStu) {
        res.clearCookie('token', { path: '/' });
      }
    } catch (_) {
      res.clearCookie('token', { path: '/' });
    }
  }
  // If form submission (not AJAX), redirect cleanly without dropping other role sessions
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (ct.includes('application/x-www-form-urlencoded')) {
    return res.redirect(scopeRole ? `/login.html?logged_out=${encodeURIComponent(scopeRole)}` : '/');
  }
  res.json({ success: true, message: 'Logged out successfully.', loggedOutRole: scopeRole || 'all' });
});

// GET /api/auth/me (protected)
router.get('/me', authenticate, authController.me);

// POST /api/auth/change-password (protected - works for all panels)
router.post('/change-password', authenticate, authController.changePassword);

module.exports = router;
