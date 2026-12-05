const { getDb } = require('../../config/database');
const logger = require('../../utils/logger');

exports.index = (req, res) => {
  try {
    const db = getDb();
    
    const payments = db.prepare(`
      SELECT 
        p.*,
        r.registration_id,
        c.title as course_title,
        c.category as course_category,
        s.first_name, s.last_name, s.email, s.student_id as student_code
      FROM payments p
      JOIN registrations r ON p.registration_id = r.id
      LEFT JOIN courses c ON r.course_id = c.id
      JOIN students s ON r.student_id = s.id
      WHERE p.deleted_at IS NULL
      ORDER BY p.created_at DESC, p.id DESC
    `).all() || [];

    const activeEnrollments = db.prepare(`
      SELECT r.id AS registration_id_db, r.registration_id, r.student_id, r.total_amount, r.paid_amount, r.balance_amount, r.status,
             s.student_id AS student_code, s.first_name, s.last_name, s.email,
             c.title AS course_title, c.category AS course_category
      FROM registrations r
      JOIN students s ON r.student_id = s.id
      JOIN courses c ON r.course_id = c.id
      WHERE r.deleted_at IS NULL AND s.deleted_at IS NULL AND LOWER(COALESCE(r.status, '')) != 'cancelled'
      ORDER BY s.first_name ASC, r.id DESC
    `).all() || [];

    res.render('admin/payments/index', {
      layout: 'layouts/admin',
      title: 'Payments | AROX ERP',
      pageTitle: 'Payments',
      user: req.user,
      payments,
      activeEnrollments
    });
  } catch (error) {
    logger.error('Payments Index Error:', error);
    res.status(500).render('website/error', { 
      layout: 'layouts/admin', 
      code: 500,
      message: 'Failed to load payments.',
      user: req.user || { first_name: 'Admin', last_name: '', role: 'admin' }
    });
  }
};
