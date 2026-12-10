const { getDb, flushDbToDisk } = require('../../config/database');
const logger = require('../../utils/logger');
const { computeYearOfStudy } = require('../../utils/helpers');

exports.index = (req, res) => {
  try {
    const db = getDb();
    
    // Get student details
    const student = db.prepare('SELECT * FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
    let computedYearOfStudy = '';
    if (student && student.degree && student.graduation_year) {
      computedYearOfStudy = computeYearOfStudy(student.degree, student.graduation_year);
      const curYrNorm = String(student.year_of_study || '').trim().toLowerCase();
      if (computedYearOfStudy && curYrNorm !== 'working professional' && String(student.year_of_study || '').trim() !== computedYearOfStudy) {
        student.year_of_study = computedYearOfStudy;
        try {
          db.prepare('UPDATE students SET year_of_study = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(computedYearOfStudy, student.id);
          flushDbToDisk();
        } catch (_) {}
      }
    }
    
    res.render('student/profile', {
      layout: 'layouts/student',
      title: 'Profile Settings | AROX ERP',
      pageTitle: 'Profile Settings',
      currentPath: '/student/settings',
      user: req.user,
      student: student || null,
      computedYearOfStudy
    });
  } catch (error) {
    logger.error('Student Profile Load Error:', error);
    res.status(500).render('website/error', {
      layout: 'layouts/student',
      title: 'Error - Student Portal',
      code: 500,
      message: 'Something went wrong loading your profile. Please try again later.',
      user: req.user || { first_name: 'Student', last_name: '', role: 'student' }
    });
  }
};
