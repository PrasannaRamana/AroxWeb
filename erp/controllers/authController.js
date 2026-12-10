const jwt = require('jsonwebtoken');
const authConfig = require('../config/auth');
const User = require('../models/User');
const Student = require('../models/Student');
const Notification = require('../models/Notification');
const logger = require('../utils/logger');
const { splitFullName, normalizeNamePair, formatDisplayName } = require('../utils/helpers');

const SEEDED_DEMO_PASSWORDS = {
  'admin@aroxtech.com': ['admin', 'admin123', 'Admin@123'],
  'admin@arox.com': ['admin', 'admin123', 'Admin@123'],
  'employee@arox.com': ['employee', 'employee123', 'Employee@123'],
  'student@arox.com': ['student', 'student123', 'Student@123']
};

function isDemoFallbackAllowed(user, candidatePassword) {
  if (!user || !user.email || !candidatePassword) return false;
  if (Number(user.password_changed || 0) === 1) return false;
  const emailLower = String(user.email).trim().toLowerCase();
  const allowed = SEEDED_DEMO_PASSWORDS[emailLower];
  return Array.isArray(allowed) && allowed.includes(String(candidatePassword));
}

function getCookieOpts() {
  return {
    httpOnly: true,
    secure: false, // Allow both localhost and cross-system LAN HTTP access
    sameSite: 'lax',
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000 // 7 days
  };
}

function signUserToken(user, roleName, overrideTokenVersion = null) {
  const tv = overrideTokenVersion !== null ? Number(overrideTokenVersion) : Number(user.token_version || 0);
  return jwt.sign(
    { id: user.id, email: user.email, role: roleName, tv },
    authConfig.secret,
    { expiresIn: authConfig.expiresIn }
  );
}

async function applyPasswordUpdate(userId, newPassword, options = {}) {
  const bcrypt = require('bcryptjs');
  const { getDb, flushDbToDisk } = require('../config/database');
  const db = getDb();
  const newHash = await bcrypt.hash(String(newPassword), authConfig.bcryptRounds || 10);
  const current = db.prepare('SELECT id, email, role_id, COALESCE(token_version, 0) as tv FROM users WHERE id = ?').get(userId);
  const nextTv = Number((current && current.tv) || 0) + 1;

  db.prepare(`
    UPDATE users
    SET password_hash = ?,
        password_changed = 1,
        token_version = ?,
        reset_token = NULL,
        reset_token_expires = NULL,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(newHash, nextTv, userId);

  flushDbToDisk();
  return { nextTv, newHash };
}

const authController = {
  /**
   * POST /api/auth/login
   */
  async login(req, res) {
    try {
      const email = (req.body.email || '').trim().toLowerCase();
      const password = req.body.password;

      if (!email || !password) {
        return res.status(400).json({
          success: false,
          message: 'Email and password are required.'
        });
      }

      // Database-backed authentication (auto-provision only Admin or explicit demo mode)
      let user = User.findByEmail(email);
      if (!user) {
        const { ensureSingleDemoAccount, DEMO_ACCOUNTS_CONFIG } = require('../database/migrations');
        const demoCfg = DEMO_ACCOUNTS_CONFIG[email];
        if (demoCfg && password === demoCfg.password && (email === 'admin@arox.com' || process.env.AROX_SEED_DEMO === 'true')) {
          const { getDb } = require('../config/database');
          ensureSingleDemoAccount(getDb(), email);
          user = User.findByEmail(email);
        }
      }
      logger.info(`[LOGIN ATTEMPT] email="${email}", userFound=${!!user}`);

      if (!user) {
        return res.status(401).json({
          success: false,
          message: 'Invalid email or password.'
        });
      }

      // 1. Strict bcrypt hash verification first
      let isValid = false;
      if (user.password_hash) {
        isValid = await User.verifyPassword(password, user.password_hash);
      }

      // 2. Demo password compatibility strictly limited to unchanged seeded demo accounts
      if (!isValid && isDemoFallbackAllowed(user, password)) {
        isValid = true;
      }

      if (!isValid) {
        return res.status(401).json({
          success: false,
          message: 'Invalid email or password.'
        });
      }

      if (user.status && user.status !== 'active') {
        return res.status(403).json({
          success: false,
          message: 'Your account is inactive. Please contact support.'
        });
      }

      // Generate JWT with token_version (tv) for immediate invalidation on password change/reset
      const roleName = user.role_name || (user.role_id === 1 ? 'super_admin' : (user.role_id === 2 ? 'admin' : (user.role_id === 4 ? 'trainer' : 'student')));
      const token = signUserToken(user, roleName);

      try {
        User.updateLastLogin(user.id);
      } catch (e) {}

      const cookieOpts = getCookieOpts();

      // Set role/panel-specific cookies strictly aligned with database role
      const requestedRole = (req.body.role || '').toLowerCase();
      const isUserAdmin = ['admin', 'super_admin'].includes(roleName);
      const isUserEmp = ['employee', 'trainer', 'staff'].includes(roleName);
      if (isUserAdmin) {
        res.cookie('admin_token', token, cookieOpts);
      }
      if (isUserEmp || (isUserAdmin && requestedRole === 'employee')) {
        res.cookie('employee_token', token, cookieOpts);
      }
      if (roleName === 'student' || (requestedRole === 'student' && !isUserAdmin && !isUserEmp)) {
        res.cookie('student_token', token, cookieOpts);
      }
      // Keep general token cookie synced for generic API clients & website bar
      res.cookie('token', token, cookieOpts);

      // Get student info if student role
      let student = null;
      if (roleName === 'student') {
        try {
          student = Student.findByUserId(user.id);
        } catch (e) {}
      }

      const requiresOnboarding = Boolean(
        roleName === 'student' &&
        !isUserAdmin &&
        !isUserEmp &&
        (!student || Number(student.profile_completed || 0) !== 1)
      );

      let redirectUrl = '/student/dashboard';
      if (isUserAdmin && requestedRole !== 'employee') {
        redirectUrl = '/admin/dashboard';
      } else if (isUserEmp || (isUserAdmin && requestedRole === 'employee')) {
        redirectUrl = '/employee/dashboard';
      } else if (roleName === 'student') {
        redirectUrl = requiresOnboarding ? '/student/onboarding' : '/student/dashboard';
      }

      const fullName = formatDisplayName(user.first_name, user.last_name, user.email ? user.email.split('@')[0] : 'AROX User');
      const photo = user.photo || (student && student.photo) || null;

      res.json({
        success: true,
        message: 'Login successful!',
        redirectUrl,
        requiresOnboarding,
        data: {
          token,
          user: {
            id: user.id,
            email: user.email,
            role: roleName,
            first_name: user.first_name,
            last_name: user.last_name || '',
            name: fullName,
            photo,
            referral_code: user.referral_code || null,
            requiresOnboarding,
            profile_completed: student ? Number(student.profile_completed || 0) : 1,
            student
          }
        }
      });
    } catch (error) {
      logger.error('Login error:', error);
      res.status(500).json({ success: false, message: 'Internal server error.' });
    }
  },

  /**
   * POST /api/auth/register
   * (Creates account and authenticates user)
   */
  async register(req, res) {
    try {
      const email = (req.body.email || '').trim().toLowerCase();
      const rawName = (req.body.name || req.body.full_name || '').trim();
      const phone = (req.body.phone || '').trim();
      const roleStr = (req.body.role || 'student').toLowerCase();
      if (roleStr === 'admin') {
        return res.status(403).json({
          success: false,
          message: 'Admin account registration is disabled. Please register as a Student or Employee.'
        });
      }
      // Default registered employee password is the same as the email
      let password = req.body.password;
      if (!password || password.trim() === '') {
        password = email;
      }

      if (!email || !password) {
        return res.status(400).json({
          success: false,
          message: 'Email and password are required.'
        });
      }

      if (password.length < 6 && password !== email) {
        return res.status(400).json({
          success: false,
          message: 'Password must be at least 6 characters long.'
        });
      }

      const existing = User.findByEmail(email);
      if (existing) {
        return res.status(409).json({
          success: false,
          message: 'An account with this email already exists.'
        });
      }
      if (roleStr !== 'employee' && !['employee', 'trainer', 'staff'].includes(roleStr) && Student.findByEmail(email)) {
        return res.status(409).json({
          success: false,
          message: 'A student account with this email already exists.'
        });
      }

      const parsedName = String(req.body.first_name || '').trim()
        ? normalizeNamePair(req.body.first_name, req.body.last_name)
        : splitFullName(rawName, 'User', '');
      const first_name = parsedName.first_name || 'User';
      const last_name = parsedName.last_name || '';

      const roleId = ['employee', 'trainer', 'staff'].includes(roleStr) ? 4 : 3;
      const roleName = roleId === 4 ? 'employee' : 'student';
      const { getDb } = require('../config/database');
      const db = getDb();

      // Validate referral code before creating account (if provided on student signup)
      const rawRefCode = (req.body.referral_code || '').trim().toUpperCase();
      let referredBy = null;
      let normalizedRefCode = null;
      let validRefRowId = null;
      if (roleId === 3 && rawRefCode) {
        const empUser = db.prepare(`
          SELECT u.id, u.referral_code
          FROM users u
          LEFT JOIN roles rl ON u.role_id = rl.id
          WHERE UPPER(TRIM(u.referral_code)) = UPPER(?)
            AND u.deleted_at IS NULL
            AND (u.role_id = 4 OR LOWER(COALESCE(rl.name, '')) IN ('employee', 'trainer', 'staff'))
        `).get(rawRefCode);
        const refRow = db.prepare('SELECT id, code, employee_id, max_uses, times_used FROM referrals WHERE LOWER(TRIM(code)) = LOWER(?) AND is_active = 1').get(rawRefCode);
        if (!empUser && !refRow) {
          return res.status(400).json({
            success: false,
            message: `Invalid or inactive referral code "${rawRefCode}". Please check the code or leave it blank.`
          });
        }
        if (refRow && refRow.max_uses > 0 && refRow.times_used >= refRow.max_uses) {
          return res.status(400).json({
            success: false,
            message: `Referral code "${rawRefCode}" has reached its maximum usage limit.`
          });
        }
        if (empUser) {
          referredBy = empUser.id;
          normalizedRefCode = (empUser.referral_code || rawRefCode).trim().toUpperCase();
        } else if (refRow) {
          referredBy = refRow.employee_id || null;
          normalizedRefCode = refRow.code.trim().toUpperCase();
        }
        if (refRow) {
          validRefRowId = refRow.id;
        }
      }

      const user = await User.create({
        email,
        password,
        roleId,
        first_name,
        last_name,
        phone,
        status: 'active',
        password_changed: password !== email ? 1 : 0
      });

      // Create student profile record if registering as student (optionally attributed via employee referral code)
      let student = null;
      if (roleId === 3) {
        const { generateStudentId } = require('../utils/helpers');
        const student_id = generateStudentId(db);
        if (validRefRowId) {
          try { db.prepare('UPDATE referrals SET times_used = COALESCE(times_used, 0) + 1 WHERE id = ?').run(validRefRowId); } catch (e) {}
        }
        const hasPersonalAndCollege = Boolean(
          req.body.college && String(req.body.college).trim() &&
          req.body.university && String(req.body.university).trim() &&
          req.body.degree && String(req.body.degree).trim() &&
          req.body.department && String(req.body.department).trim() &&
          req.body.gender && String(req.body.gender).trim()
        );
        try {
          student = Student.create({
            user_id: user.id,
            student_id,
            photo: null,
            first_name,
            last_name,
            email,
            phone: phone || 'N/A',
            gender: req.body.gender ? String(req.body.gender).toLowerCase() : null,
            dob: null,
            address: '',
            city: '',
            state: '',
            pincode: '',
            college: req.body.college || '',
            university: req.body.university || '',
            degree: req.body.degree || '',
            department: req.body.department || '',
            year_of_study: req.body.year_of_study || '',
            graduation_year: req.body.graduation_year || '',
            roll_number: '',
            referred_by: referredBy,
            referral_code: normalizedRefCode,
            profile_completed: hasPersonalAndCollege ? 1 : 0
          });
          if (referredBy) {
            try {
              Notification.createTargeted({
                recipientUserId: referredBy,
                recipientRole: 'employee',
                actorUserId: user.id,
                actorName: `${first_name} ${last_name}`.trim() || email,
                eventType: 'referral:registered',
                title: 'New Referred Student Registered',
                message: `${`${first_name} ${last_name}`.trim() || email} registered using your referral code (${normalizedRefCode || rawRefCode}).`,
                targetUrl: '/employee/students'
              });
            } catch (nErr) {}
          }
          try {
            const syncService = require('../services/syncService');
            syncService.broadcast('student:created', {
              studentId: student.student_id,
              studentName: `${first_name} ${last_name}`.trim() || email,
              referralCode: normalizedRefCode || null,
              referredBy: referredBy || null,
              message: `${`${first_name} ${last_name}`.trim() || email} created a student account${normalizedRefCode ? ` (Referral: ${normalizedRefCode})` : ''}.`
            });
            if (referredBy && normalizedRefCode) {
              syncService.broadcast('referral:used', {
                code: normalizedRefCode,
                referredBy,
                studentName: `${first_name} ${last_name}`.trim() || email,
                message: `Referral code ${normalizedRefCode} used by ${`${first_name} ${last_name}`.trim() || email}.`
              });
            }
          } catch (sSyncErr) {}
        } catch (sErr) {
          logger.warn('Student profile auto-creation warning:', sErr.message);
        }
        try {
          const stuDispName = formatDisplayName(first_name, last_name, email);
          Notification.notifyAdmins({
            actorUserId: user.id,
            actorName: stuDispName,
            eventType: 'student:created',
            title: 'New Student Account Registered',
            message: `${stuDispName} (${email}) registered a new Student account${normalizedRefCode ? ` (Referral: ${normalizedRefCode})` : ''}.`,
            targetUrl: '/admin/students'
          });
        } catch (nAdmErr) {}
      } else if (roleId === 4) {
        const empDispName = formatDisplayName(first_name, last_name, email);
        try {
          Notification.notifyAdmins({
            actorUserId: user.id,
            actorName: empDispName,
            eventType: 'employee:created',
            title: 'New Employee Account Registered',
            message: `${empDispName} (${email}) registered a new Employee account.`,
            targetUrl: '/admin/employees'
          });
        } catch (nAdmErr) {}
        try {
          const syncService = require('../services/syncService');
          syncService.broadcast('employee:created', {
            userId: user.id,
            employeeName: empDispName,
            email,
            referralCode: user.referral_code || null,
            message: `${empDispName} created an employee account.`
          });
        } catch (sSyncErr) {}
      }

      const skipAutoLogin = Boolean(req.body.skipAutoLogin || req.body.fromLoginUi || req.body.requiresLogin);
      const token = skipAutoLogin ? null : signUserToken(user, roleName, 0);

      if (!skipAutoLogin && token) {
        const cookieOpts = getCookieOpts();
        res.cookie('token', token, cookieOpts);
        if (roleName === 'employee') {
          res.cookie('employee_token', token, cookieOpts);
        } else {
          res.cookie('student_token', token, cookieOpts);
        }
      }

      try { require('../config/database').flushDbToDisk(); } catch (_) {}

      let redirectUrl = skipAutoLogin ? '/login' : '/student/dashboard';
      if (!skipAutoLogin) {
        if (roleId === 1 || roleId === 2 || ['admin', 'super_admin'].includes(roleName)) {
          redirectUrl = '/admin/dashboard';
        } else if (roleId === 4 || ['employee', 'trainer', 'staff'].includes(roleName)) {
          redirectUrl = '/employee/dashboard';
        } else if (roleName === 'student' && (!student || Number(student.profile_completed || 0) !== 1)) {
          redirectUrl = '/student/onboarding';
        }
      }

      res.status(201).json({
        success: true,
        message: skipAutoLogin
          ? 'Account created successfully! Please log in with your email and password.'
          : 'Account created successfully!',
        requiresLogin: skipAutoLogin,
        redirectUrl,
        data: {
          ...(token ? { token } : {}),
          user: {
            id: user.id,
            email: user.email,
            role: roleName,
            first_name,
            last_name,
            name: formatDisplayName(first_name, last_name, email),
            referral_code: user.referral_code || null,
            profile_completed: student ? Number(student.profile_completed || 0) : 1,
            student
          }
        }
      });
    } catch (error) {
      logger.error('Register error:', error);
      res.status(500).json({ success: false, message: 'Internal server error.' });
    }
  },

  /**
   * POST /api/auth/forgot-password
   */
  async forgotPassword(req, res) {
    try {
      const rawEmail = String((req.body && req.body.email) || '').trim().toLowerCase();

      if (!rawEmail) {
        return res.status(400).json({
          success: false,
          message: 'Email is required.'
        });
      }

      const user = User.findByEmail(rawEmail);

      // Always return success (don't reveal if email exists)
      if (!user) {
        return res.json({
          success: true,
          message: 'If an account exists with that email, a password reset request has been sent to Admin.'
        });
      }

      // Generate reset token
      const crypto = require('crypto');
      const resetToken = crypto.randomBytes(32).toString('hex');
      const expires = new Date(Date.now() + 3600000).toString ? new Date(Date.now() + 3600000).toISOString() : '';

      User.setResetToken(user.id, resetToken, expires);

      try {
        const { getDb } = require('../config/database');
        const db = getDb();
        const studentRow = db.prepare(
          'SELECT id, student_id, first_name, last_name FROM students WHERE (user_id = ? OR LOWER(TRIM(email)) = LOWER(TRIM(?))) AND deleted_at IS NULL LIMIT 1'
        ).get(user.id, rawEmail);

        const displayName = formatDisplayName(
          studentRow ? studentRow.first_name : user.first_name,
          studentRow ? studentRow.last_name : user.last_name,
          rawEmail
        );
        const targetUrl = studentRow ? `/admin/students/${studentRow.id}` : '/admin/employees';
        const msgText = studentRow
          ? `Student ${displayName} (${studentRow.student_id || rawEmail}) requested a password reset. Open profile to change password.`
          : `User ${displayName} (${rawEmail}) requested a password reset. Open directory to update password.`;

        Notification.notifyAdmins({
          actorUserId: user.id,
          actorName: displayName,
          eventType: 'security:forgot_password',
          title: 'Password Reset Request',
          message: msgText,
          targetUrl
        });
      } catch (notifErr) {
        logger.error('Failed to notify admins of forgot-password request:', notifErr);
      }

      logger.info(`🔑 Password reset request sent to Admin for ${rawEmail}`);

      res.json({
        success: true,
        message: 'If an account exists with that email, a password reset request has been sent to Admin.'
      });
    } catch (error) {
      logger.error('Forgot password error:', error);
      res.status(500).json({ success: false, message: 'Internal server error.' });
    }
  },

  /**
   * POST /api/auth/reset-password
   */
  async resetPassword(req, res) {
    try {
      const resetToken = String(req.body.token || req.body.reset_token || '').trim();
      const newPassword = String(req.body.new_password || req.body.password || '');
      if (!resetToken || !newPassword) {
        return res.status(400).json({ success: false, message: 'Reset token and new password are required.' });
      }
      if (!String(newPassword).trim() || newPassword.length < 6) {
        return res.status(400).json({ success: false, message: 'New password must be at least 6 characters long.' });
      }

      const user = User.findByResetToken(resetToken);
      if (!user) {
        return res.status(400).json({ success: false, message: 'Invalid or expired password reset token.' });
      }

      await applyPasswordUpdate(user.id, newPassword, { clearResetToken: true });
      res.json({ success: true, message: 'Password has been reset successfully. You can now sign in with your new password.' });
    } catch (error) {
      logger.error('Reset password error:', error);
      res.status(500).json({ success: false, message: 'Failed to reset password.' });
    }
  },

  /**
   * POST /api/auth/logout
   */
  logout(req, res) {
    res.clearCookie('token', { path: '/' });
    res.json({ success: true, message: 'Logged out successfully.' });
  },

  /**
   * GET /api/auth/me
   */
  async me(req, res) {
    try {
      const user = User.findById(req.user.id);
      if (!user) {
        return res.status(404).json({ success: false, message: 'User not found.' });
      }

      let student = null;
      if (user.role_name === 'student') {
        student = Student.findByUserId(user.id);
      }

      const studentDisplay = student ? formatDisplayName(student.first_name, student.last_name, '') : '';
      const fullName = formatDisplayName(user.first_name, user.last_name, studentDisplay || (user.email ? user.email.split('@')[0] : 'AROX User'));
      const roleLower = (user.role_name || 'student').toLowerCase();
      const requiresOnboarding = Boolean(
        roleLower === 'student' &&
        (!student || Number(student.profile_completed || 0) !== 1)
      );
      let dashboardUrl = requiresOnboarding ? '/student/onboarding' : '/student/dashboard';
      let displayRole = 'Student';
      if (['admin', 'super_admin'].includes(roleLower)) {
        dashboardUrl = '/admin/dashboard';
        displayRole = 'Admin';
      } else if (['employee', 'trainer', 'staff'].includes(roleLower)) {
        dashboardUrl = '/employee/dashboard';
        displayRole = roleLower === 'trainer' ? 'Trainer' : 'Employee';
      }

      res.json({
        success: true,
        data: {
          id: user.id,
          email: user.email,
          first_name: user.first_name || '',
          last_name: user.last_name || '',
          name: fullName,
          photo: user.photo || (student && student.photo) || null,
          role: user.role_name,
          referral_code: user.referral_code || null,
          displayRole,
          dashboardUrl,
          requiresOnboarding,
          profile_completed: student ? Number(student.profile_completed || 0) : 1,
          student
        }
      });
    } catch (error) {
      logger.error('Me error:', error);
      res.status(500).json({ success: false, message: 'Internal server error.' });
    }
  },

  /**
   * POST /api/auth/change-password
   */
  async changePassword(req, res) {
    try {
      const { current_password, new_password } = req.body;
      if (!current_password || !new_password) {
        return res.status(400).json({ success: false, message: 'Current password and new password are required.' });
      }
      if (!String(new_password).trim() || String(new_password).length < 6) {
        return res.status(400).json({ success: false, message: 'New password must be at least 6 characters long.' });
      }

      const user = User.findById(req.user.id);
      if (!user) {
        return res.status(404).json({ success: false, message: 'User not found.' });
      }

      let isMatch = false;
      if (user.password_hash) {
        isMatch = await User.verifyPassword(current_password, user.password_hash);
      }
      if (!isMatch && isDemoFallbackAllowed(user, current_password)) {
        isMatch = true;
      }
      if (!isMatch) {
        return res.status(400).json({ success: false, message: 'Incorrect current password.' });
      }

      const { nextTv } = await applyPasswordUpdate(user.id, new_password);
      const roleName = user.role_name || (user.role_id === 1 ? 'super_admin' : (user.role_id === 2 ? 'admin' : (user.role_id === 4 ? 'employee' : 'student')));
      const refreshedToken = signUserToken(user, roleName, nextTv);
      const cookieOpts = getCookieOpts();

      if (['admin', 'super_admin'].includes(roleName)) {
        res.cookie('admin_token', refreshedToken, cookieOpts);
      } else if (['employee', 'trainer', 'staff'].includes(roleName)) {
        res.cookie('employee_token', refreshedToken, cookieOpts);
      } else if (roleName === 'student') {
        res.cookie('student_token', refreshedToken, cookieOpts);
      }
      if (req.cookies && req.cookies.token) {
        try {
          const decodedGen = jwt.verify(req.cookies.token, authConfig.secret);
          if (decodedGen && Number(decodedGen.id) === Number(user.id)) {
            res.cookie('token', refreshedToken, cookieOpts);
          }
        } catch (_) {}
      }

      res.json({
        success: true,
        message: 'Password changed successfully!',
        data: { token: refreshedToken, userId: user.id, role: roleName }
      });
    } catch (error) {
      logger.error('changePassword error:', error);
      res.status(500).json({ success: false, message: 'Failed to update password.' });
    }
  }
};

authController.applyPasswordUpdate = applyPasswordUpdate;
authController.isDemoFallbackAllowed = isDemoFallbackAllowed;
authController.signUserToken = signUserToken;
authController.getCookieOpts = getCookieOpts;

module.exports = authController;
