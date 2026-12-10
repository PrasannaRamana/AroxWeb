const User = require('../../models/User');
const logger = require('../../utils/logger');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { getDb, flushDbToDisk } = require('../../config/database');
const { normalizeNamePair, formatDisplayName } = require('../../utils/helpers');
const authController = require('../authController');
const { logAudit } = require('../../services/auditService');

exports.index = (req, res) => {
  try {
    const users = User.findAll();
    res.render('admin/users/index', {
      layout: 'layouts/admin',
      title: 'Staff & Users | AROX ERP',
      pageTitle: 'Staff & Users',
      currentPath: '/admin/users',
      user: req.user,
      users
    });
  } catch (error) {
    logger.error('Users Index Error:', error);
    res.status(500).render('website/error', { 
      layout: 'layouts/admin',
      code: 500,
      message: 'Failed to load users.',
      user: req.user || { first_name: 'Admin', last_name: '', role: 'admin' }
    });
  }
};

exports.create = async (req, res) => {
  try {
    const { first_name, last_name, email, role, phone } = req.body;
    if (!first_name || !String(first_name).trim() || !email || !String(email).trim()) {
      return res.status(400).json({ error: 'First name and email are required.' });
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const requestedRole = String(role || 'staff').trim().toLowerCase();
    if (requestedRole === 'admin' || requestedRole === 'super_admin') {
      return res.status(403).json({ error: 'Granting Administrator access through the Admin panel is disabled.' });
    }
    const parsedName = normalizeNamePair(first_name, last_name);
    
    if (User.findByEmail(cleanEmail)) {
      return res.status(400).json({ error: 'Email already exists' });
    }

    // Default registered admin or employee password is the same as the email
    // Note: User.create hashes raw password internally; do not pre-hash here
    const defaultPassword = req.body.password || cleanEmail;

    const newId = await User.create({
      first_name: parsedName.first_name,
      last_name: parsedName.last_name,
      email: cleanEmail,
      password: defaultPassword,
      role: requestedRole,
      phone: phone || null,
      password_changed: req.body.password ? 1 : 0
    });

    flushDbToDisk();
    logger.info(`New staff created: ${cleanEmail}`);

    const createdId = newId.id || newId;
    const empDispName = formatDisplayName(parsedName.first_name, parsedName.last_name, cleanEmail);
    const createdRole = String(role || 'staff').toLowerCase();
    if (['employee', 'trainer', 'staff'].includes(createdRole)) {
      try {
        const Notification = require('../../models/Notification');
        Notification.notifyAdmins({
          actorUserId: req.user ? req.user.id : null,
          actorName: req.user ? formatDisplayName(req.user.first_name, req.user.last_name, 'Admin') : empDispName,
          eventType: 'employee:created',
          title: 'New Employee Account Created',
          message: `${empDispName} (${cleanEmail}) was added as an Employee account.`,
          targetUrl: '/admin/employees'
        });
      } catch (_) {}
      try {
        const syncService = require('../../services/syncService');
        syncService.broadcast('employee:created', {
          userId: createdId,
          employeeName: empDispName,
          email: cleanEmail,
          referralCode: newId.referral_code || null,
          message: `New employee ${empDispName} added.`
        });
      } catch (_) {}
    }

    res.json({ 
      success: true, 
      message: 'User created successfully',
      id: createdId,
      referral_code: newId.referral_code || null,
      tempPassword: defaultPassword
    });
  } catch (error) {
    logger.error('User Create Error:', error);
    res.status(500).json({ error: 'Failed to create user' });
  }
};

exports.updateStatus = (req, res) => {
  try {
    const { id } = req.params;
    const { is_active } = req.body;
    
    // Prevent deactivating self
    if (parseInt(id) === req.user.id) {
      return res.status(400).json({ error: 'Cannot change your own status' });
    }

    const db = getDb();
    db.prepare('UPDATE users SET status = @status WHERE id = @id').run({
      status: is_active ? 'active' : 'inactive',
      id
    });

    res.json({ success: true, message: 'Status updated' });
  } catch (error) {
    logger.error('User Status Update Error:', error);
    res.status(500).json({ error: 'Failed to update user status' });
  }
};

exports.employeesIndex = (req, res) => {
  try {
    const db = getDb();
    const missingCodeEmps = db.prepare(`
      SELECT u.id, u.first_name, u.last_name, u.email
      FROM users u
      WHERE u.role_id = 4 AND (u.referral_code IS NULL OR TRIM(u.referral_code) = '') AND u.deleted_at IS NULL
    `).all();
    for (const emp of missingCodeEmps) {
      User.ensureEmployeeReferralCode(emp.id, emp.first_name, emp.last_name, emp.email);
    }

    const employees = db.prepare(`
      SELECT u.*, r.name as role_name,
        (SELECT COUNT(*) FROM students s WHERE (s.referred_by = u.id OR (u.referral_code IS NOT NULL AND UPPER(s.referral_code) = UPPER(u.referral_code))) AND s.deleted_at IS NULL) AS referred_students_count
      FROM users u 
      JOIN roles r ON u.role_id = r.id 
      WHERE u.role_id = 4 AND u.deleted_at IS NULL
      ORDER BY u.created_at DESC
    `).all();

    res.render('admin/employees/index', {
      layout: 'layouts/admin',
      title: 'Employees Directory | AROX ERP',
      pageTitle: 'Employee Management',
      currentPath: '/admin/employees',
      user: req.user,
      employees
    });
  } catch (error) {
    logger.error('Employees Index Error:', error);
    res.status(500).render('website/error', {
      layout: 'layouts/admin',
      code: 500,
      message: 'Failed to load employees.',
      user: req.user
    });
  }
};

exports.update = async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const { first_name, last_name, email, phone, role, designation, department, status } = req.body;
    const db = getDb();

    const existing = db.prepare(`
      SELECT u.*, r.name as role_name
      FROM users u
      LEFT JOIN roles r ON u.role_id = r.id
      WHERE u.id = ? AND u.deleted_at IS NULL
    `).get(id);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'User account not found.' });
    }

    let role_id = null;
    if (role !== undefined && String(role).trim() !== '') {
      const reqRole = String(role).trim().toLowerCase();
      if (['admin', 'super_admin'].includes(reqRole) && Number(existing.role_id) !== 1 && Number(existing.role_id) !== 2) {
        return res.status(403).json({ success: false, error: 'Providing Administrator access for employees is disabled.' });
      }
      if (Number(existing.role_id) === 1 && reqRole !== 'super_admin') {
        return res.status(403).json({ success: false, error: 'Main Admin account role cannot be modified.' });
      }
      if (!['admin', 'super_admin'].includes(reqRole)) {
        const r = db.prepare('SELECT id FROM roles WHERE LOWER(name) = ?').get(reqRole);
        if (r) role_id = r.id;
      }
    }

    const parsedName = first_name !== undefined ? normalizeNamePair(first_name, last_name) : null;
    const cleanEmail = email !== undefined && String(email).trim() ? String(email).trim().toLowerCase() : null;

    if (cleanEmail && cleanEmail !== String(existing.email || '').toLowerCase()) {
      const dupUser = db.prepare('SELECT id FROM users WHERE LOWER(TRIM(email)) = ? AND id != ? AND deleted_at IS NULL').get(cleanEmail, id);
      if (dupUser) {
        return res.status(409).json({ success: false, error: 'Another account already uses this email address.' });
      }
    }

    const customRefCode = req.body.referral_code !== undefined ? String(req.body.referral_code).trim().toUpperCase() : '';
    if (customRefCode) {
      const refUserConflict = db.prepare('SELECT id FROM users WHERE UPPER(TRIM(referral_code)) = ? AND id != ? AND deleted_at IS NULL').get(customRefCode, id);
      const refRowConflict = db.prepare('SELECT id, employee_id FROM referrals WHERE UPPER(TRIM(code)) = ? AND (employee_id IS NOT NULL AND employee_id != ?)').get(customRefCode, id);
      if (refUserConflict || refRowConflict) {
        return res.status(409).json({ success: false, error: `Referral code "${customRefCode}" is already assigned to another employee.` });
      }
    }

    db.prepare(`
      UPDATE users SET
        first_name = COALESCE(?, first_name),
        last_name = CASE WHEN ? IS NOT NULL THEN ? ELSE COALESCE(?, last_name) END,
        email = COALESCE(?, email),
        phone = COALESCE(?, phone),
        role_id = COALESCE(?, role_id),
        designation = COALESCE(?, designation),
        department = COALESCE(?, department),
        status = COALESCE(?, status),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      parsedName ? parsedName.first_name : null,
      parsedName ? parsedName.first_name : null,
      parsedName ? parsedName.last_name : null,
      last_name !== undefined ? String(last_name).trim() : null,
      cleanEmail,
      phone !== undefined ? phone : null,
      role_id || null,
      designation !== undefined ? designation : null,
      department !== undefined ? department : null,
      status || null,
      id
    );

    const effectiveRoleId = role_id || existing.role_id;
    let effectiveRefCode = existing.referral_code || null;
    if (Number(effectiveRoleId) === 4) {
      effectiveRefCode = User.ensureEmployeeReferralCode(
        id,
        parsedName ? parsedName.first_name : existing.first_name,
        parsedName ? parsedName.last_name : existing.last_name,
        cleanEmail || existing.email,
        customRefCode || null
      );
    }

    flushDbToDisk();
    res.json({
      success: true,
      referral_code: effectiveRefCode,
      message: 'Employee updated successfully.'
    });
  } catch (error) {
    logger.error('User Update Error:', error);
    res.status(500).json({ error: 'Failed to update user: ' + error.message });
  }
};

/**
 * POST /admin/users/:id/reset-password
 * POST /api/admin/users/:id/reset-password
 * Generates a new temporary password or sets a new Admin-provided password (never exposes existing password).
 */
exports.resetPassword = async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const target = User.findById(id);
    if (!target) {
      return res.status(404).json({ success: false, message: 'User account not found.' });
    }

    const rawProvided = req.body && req.body.new_password !== undefined ? String(req.body.new_password) : '';
    const providedPassword = rawProvided.trim() === '' ? '' : rawProvided;
    if (rawProvided !== '' && (!providedPassword || providedPassword.length < 6)) {
      return res.status(400).json({ success: false, message: 'New password must be at least 6 non-space characters long.' });
    }

    const isAutoTemp = !providedPassword;
    const tempPass = providedPassword || `Arox#${crypto.randomBytes(4).toString('hex')}`;
    await authController.applyPasswordUpdate(target.id, tempPass, { clearResetToken: true });

    logAudit(req, {
      action: 'RESET_USER_PASSWORD',
      module: 'users',
      entityType: 'user',
      entityId: target.id,
      newValues: { mode: isAutoTemp ? 'temporary_generated' : 'admin_manual_reset', targetEmail: target.email }
    });

    const Notification = require('../../models/Notification');
    try {
      const roleLower = String(target.role_name || '').toLowerCase();
      const targetUrl = roleLower === 'student'
        ? '/student/settings#security'
        : (['employee', 'trainer', 'staff'].includes(roleLower) ? '/employee/settings' : '/admin/profile#security');
      Notification.createTargeted({
        recipientUserId: target.id,
        recipientRole: roleLower || 'employee',
        actorUserId: req.user.id,
        actorName: formatDisplayName(req.user.first_name, req.user.last_name, 'Admin'),
        eventType: 'security:password_reset',
        title: 'Password Reset by Administrator',
        message: 'An administrator has reset your account password. Please sign in with the newly assigned password.',
        targetUrl
      });
    } catch (_) {}

    res.json({
      success: true,
      mode: isAutoTemp ? 'temporary' : 'manual',
      temporaryPassword: isAutoTemp ? tempPass : undefined,
      message: isAutoTemp
        ? 'Temporary password generated and active sessions invalidated.'
        : 'User password reset successfully and active sessions invalidated.'
    });
  } catch (error) {
    logger.error('Admin resetPassword error:', error);
    res.status(500).json({ success: false, message: 'Failed to reset user password.' });
  }
};

exports.delete = (req, res) => {
  try {
    const { id } = req.params;
    const db = getDb();
    const { permanentlyDeleteUser } = require('../../services/accountDeletionService');

    const result = permanentlyDeleteUser(db, id, {
      actorUserId: req.user ? req.user.id : null
    });
    if (!result.found) {
      return res.status(404).json({ error: 'User account not found' });
    }

    logAudit(req, {
      action: 'DELETE_USER',
      module: 'users',
      entityType: 'user',
      entityId: id,
      oldValues: {
        id: result.user.id,
        email: result.user.email,
        role: result.user.role_name
      }
    });

    res.json({
      success: true,
      message: 'Account permanently deleted from the database.'
    });
  } catch (error) {
    logger.error('User Delete Error:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Failed to delete user' });
  }
};
