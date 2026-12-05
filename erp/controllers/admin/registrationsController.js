const { getDb } = require('../../config/database');
const logger = require('../../utils/logger');

exports.internshipsIndex = (req, res) => {
  try {
    const db = getDb();

    const internships = db.prepare(`
      SELECT 
        r.*,
        LOWER(COALESCE(NULLIF(TRIM(r.program_type), ''), CASE WHEN r.internship_id IS NOT NULL THEN 'internship' ELSE COALESCE(c.category, 'training') END)) as program_type,
        s.student_id as student_code,
        s.first_name, s.last_name, s.email, s.phone, s.college, s.department, s.degree, s.year_of_study,
        c.title as course_title, c.batch_name as course_batch, c.duration as course_duration, c.price as course_price,
        c.mode as course_mode, c.category as course_category, c.schedule_days as course_schedule_days,
        b.id as resolved_batch_id, b.name as assigned_batch_name, b.batch_code as assigned_batch_code,
        b.schedule_days as batch_schedule_days, b.class_timing as batch_class_timing,
        b.trainer_name as batch_trainer_name, b.mode as batch_mode, b.status as batch_status, b.fee as batch_fee,
        COALESCE((
          SELECT p.payment_method
          FROM payments p
          WHERE p.registration_id = r.id AND p.deleted_at IS NULL
          ORDER BY p.id DESC LIMIT 1
        ), 'upi') as latest_payment_method
      FROM registrations r
      JOIN students s ON r.student_id = s.id
      JOIN courses c ON r.course_id = c.id
      LEFT JOIN batches b ON r.batch_id = b.id AND b.deleted_at IS NULL
      WHERE r.deleted_at IS NULL AND s.deleted_at IS NULL
      ORDER BY r.created_at DESC, r.id DESC
    `).all() || [];

    const batches = db.prepare(`
      SELECT b.*,
             c.title AS course_title,
             COALESCE(NULLIF(TRIM(b.program_type), ''), c.category, 'training') AS program_type,
             dt.label AS track_label,
             COALESCE(rc.cnt, 0) AS student_count
      FROM batches b
      JOIN courses c ON b.course_id = c.id
      LEFT JOIN duration_tracks dt ON b.duration_track_id = dt.id
      LEFT JOIN (
        SELECT batch_id, COUNT(*) AS cnt
        FROM registrations
        WHERE deleted_at IS NULL AND COALESCE(LOWER(status), '') NOT IN ('cancelled', 'dropped') AND batch_id IS NOT NULL
        GROUP BY batch_id
      ) rc ON rc.batch_id = b.id
      WHERE b.deleted_at IS NULL AND c.deleted_at IS NULL
      ORDER BY b.created_at DESC, b.id DESC
    `).all() || [];

    const courses = db.prepare(`
      SELECT id, title, COALESCE(category, 'training') AS category, duration, mode, batch_name, price, schedule_days, class_timing
      FROM courses
      WHERE deleted_at IS NULL
      ORDER BY CASE WHEN COALESCE(is_active, 1) = 1 THEN 0 ELSE 1 END ASC, title ASC
    `).all() || [];

    const staffUsers = db.prepare(`
      SELECT u.id, u.first_name, u.last_name, u.email, COALESCE(r.name, 'employee') as role_name
      FROM users u
      LEFT JOIN roles r ON u.role_id = r.id
      WHERE u.deleted_at IS NULL AND u.status = 'active'
        AND (u.role_id IN (1, 2, 4) OR LOWER(COALESCE(r.name, '')) IN ('super_admin', 'admin', 'employee', 'trainer', 'staff'))
      ORDER BY u.first_name ASC
    `).all() || [];

    res.render('admin/internships/index', {
      layout: 'layouts/admin',
      title: 'Enrollments & Batches | AROX ERP',
      pageTitle: 'Enrollments',
      currentPath: req.path === '/enrollments' ? '/admin/enrollments' : (req.path === '/registrations' ? '/admin/registrations' : '/admin/internships'),
      initialTypeFilter: String(req.query.type || req.query.program_type || 'all').toLowerCase(),
      initialTab: String(req.query.tab || '').toLowerCase() === 'batches' ? 'batches' : 'courses',
      user: req.user,
      internships,
      batches,
      courses,
      staffUsers
    });
  } catch (error) {
    logger.error('Admin Internships Index Error:', error);
    res.status(500).render('website/error', { 
      layout: 'layouts/admin', 
      code: 500,
      message: 'Failed to load enrollments.',
      user: req.user || { first_name: 'Admin', last_name: '', role: 'admin' }
    });
  }
};

exports.index = (req, res) => {
  try {
    const db = getDb();
    
    const registrations = db.prepare(`
      SELECT 
        r.id, r.registration_id, r.status, r.created_at,
        s.id as student_id, s.first_name, s.last_name, s.email,
        c.title as course_title, c.category as course_type
      FROM registrations r
      JOIN students s ON r.student_id = s.id
      JOIN courses c ON r.course_id = c.id
      ORDER BY r.created_at DESC
    `).all() || [];

    res.render('admin/registrations/index', {
      layout: 'layouts/admin',
      title: 'Registrations | AROX ERP',
      pageTitle: 'Registrations',
      user: req.user,
      registrations
    });
  } catch (error) {
    logger.error('Registrations Index Error:', error);
    res.status(500).render('website/error', { 
      layout: 'layouts/admin', 
      code: 500,
      message: 'Failed to load registrations.',
      user: req.user || { first_name: 'Admin', last_name: '', role: 'admin' }
    });
  }
};

exports.show = (req, res) => {
  try {
    const { id } = req.params;
    const db = getDb();
    
    const reg = db.prepare(`
      SELECT 
        r.*,
        s.college AS college_name, s.degree, s.phone AS whatsapp_no,
        s.first_name, s.last_name, s.email, s.year_of_study, s.department,
        c.title as course_title, c.price as fee, c.duration as duration,
        LOWER(COALESCE(NULLIF(TRIM(r.program_type), ''), CASE WHEN r.internship_id IS NOT NULL THEN 'internship' ELSE COALESCE(c.category, 'training') END)) as course_type,
        COALESCE(NULLIF(TRIM(r.batch_name), ''), b.name, c.batch_name) as batch_name,
        COALESCE(r.start_date, b.start_date, c.start_date) as start_date,
        COALESCE(r.end_date, b.end_date, c.end_date) as end_date,
        b.name as assigned_batch_name, b.schedule_days as batch_schedule_days,
        b.class_timing as batch_class_timing, b.classroom_location as batch_location,
        b.trainer_id as batch_trainer_id, b.trainer_name as batch_trainer_name
      FROM registrations r
      JOIN students s ON r.student_id = s.id
      JOIN courses c ON r.course_id = c.id
      LEFT JOIN batches b ON r.batch_id = b.id AND b.deleted_at IS NULL
      WHERE r.id = ?
    `).get(id);

    if (!reg) {
      return res.status(404).render('website/error', { 
        layout: 'layouts/admin', 
        code: 404, 
        message: 'Registration not found',
        user: req.user || { first_name: 'Admin', last_name: '', role: 'admin' }
      });
    }

    const payments = db.prepare('SELECT * FROM payments WHERE registration_id = ? AND deleted_at IS NULL ORDER BY created_at DESC').all(id) || [];
    const courses = db.prepare(`
      SELECT id, title, COALESCE(category, 'training') AS category, duration
      FROM courses
      WHERE deleted_at IS NULL
      ORDER BY CASE WHEN COALESCE(is_active, 1) = 1 THEN 0 ELSE 1 END ASC, title ASC
    `).all() || [];
    const staffUsers = db.prepare(`
      SELECT u.id, u.first_name, u.last_name, u.email
      FROM users u
      LEFT JOIN roles r ON u.role_id = r.id
      WHERE u.deleted_at IS NULL AND u.status = 'active'
        AND (u.role_id IN (1, 2, 4) OR LOWER(COALESCE(r.name, '')) IN ('super_admin', 'admin', 'employee', 'trainer', 'staff'))
      ORDER BY u.first_name ASC
    `).all() || [];

    res.render('admin/registrations/show', {
      layout: 'layouts/admin',
      title: `Registration ${reg.registration_id} | AROX ERP`,
      pageTitle: 'Registration Details',
      currentPath: '/admin/enrollments',
      user: req.user,
      reg,
      payments,
      courses,
      staffUsers
    });
  } catch (error) {
    logger.error('Registration Show Error:', error);
    res.status(500).render('website/error', { 
      layout: 'layouts/admin', 
      code: 500, 
      message: 'Failed to load details',
      user: req.user || { first_name: 'Admin', last_name: '', role: 'admin' }
    });
  }
};

exports.updateStatus = (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    
    if (!status) {
      return res.status(400).json({ error: 'Status is required.' });
    }
    
    const db = getDb();
    const reg = db.prepare('SELECT id, student_id, registration_id, status FROM registrations WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!reg) return res.status(404).json({ error: 'Registration not found.' });
    db.prepare(`
      UPDATE registrations
      SET status = @status,
          completed_at = CASE WHEN LOWER(@status) = 'completed' THEN COALESCE(completed_at, CURRENT_TIMESTAMP) ELSE completed_at END,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = @id
    `).run({ status, id });
    try { require('../../config/database').flushDbToDisk(); } catch (_) {}

    if (String(status).toLowerCase() === 'completed') {
      try {
        require('../../services/certificateService').evaluateAndRequestApproval(reg.id, req.user ? req.user.id : null);
      } catch (_) {}
    }

    if (reg && reg.student_id) {
      const Notification = require('../../models/Notification');
      const syncService = require('../../services/syncService');
      Notification.notifyStudentByDbId(reg.student_id, {
        actorUserId: req.user ? req.user.id : null,
        actorName: 'Admin',
        eventType: 'registration:updated',
        title: 'Enrollment Status Updated',
        message: `Your enrollment #${reg.registration_id} status was updated to ${String(status).toUpperCase()}.`,
        targetUrl: '/student/courses'
      });
      syncService.broadcast('registration:updated', {
        id: reg.id,
        registrationId: reg.registration_id,
        studentId: reg.student_id,
        status
      });
    }

    res.json({ success: true, message: 'Status updated successfully' });
  } catch (error) {
    logger.error('Registration Update Error:', error);
    res.status(500).json({ error: 'Failed to update status' });
  }
};
