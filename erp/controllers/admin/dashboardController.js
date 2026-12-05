const { getDb } = require('../../config/database');
const logger = require('../../utils/logger');
const { Lead, Client, FollowUp, EmployeeTask } = require('../../models');

exports.overview = (req, res) => {
  let stats = {
    students: 0,
    employees: 0,
    clients: 0,
    payments: 0,
    paymentCount: 0,
    internships: 0,
    referrals: 0,
    referralsUsed: 0,
    reviews: 0,
    reviewsAvg: '5.0',
    courses: 0,
    registrations: 0,
    pendingRegistrations: 0,
    revenue: 0,
    pendingRevenue: 0
  };
  let pipelineStats = { totalDeals: 0, totalPipelineValue: 0, wonValue: 0, conversionRate: 0 };
  let clientStats = { total: 0, prospect: 0, contacted: 0, partner: 0 };
  let followUpStats = { total: 0, today: 0, overdue: 0, completed: 0 };
  let taskStats = { total: 0, pending: 0, completed: 0 };
  let recentRegistrations = [];
  let upcomingBatches = [];
  let analytics = {
    monthlyLabels: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    monthlyEnrollments: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    monthlyRevenue: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    categoryBreakdown: {
      internship: 0,
      training: 0
    },
    coursesBreakdown: [],
    paymentStatusBreakdown: {
      completed: 0,
      pending: 0,
      failed: 0
    },
    verificationRate: 100
  };

  try {
    const db = getDb();
    
    // Live KPIs: students, employees, clients, payments, internships, referrals, reviews
    const studentsRow = db.prepare('SELECT COUNT(*) as count FROM students WHERE deleted_at IS NULL').get();
    stats.students = studentsRow ? parseInt(studentsRow.count, 10) || 0 : 0;

    const empRow = db.prepare('SELECT COUNT(*) as count FROM users WHERE role_id = 4 AND deleted_at IS NULL').get();
    stats.employees = empRow ? parseInt(empRow.count, 10) || 0 : 0;

    const clientRow = db.prepare('SELECT COUNT(*) as count FROM clients WHERE deleted_at IS NULL').get();
    stats.clients = clientRow ? parseInt(clientRow.count, 10) || 0 : 0;

    const payRow = db.prepare("SELECT COALESCE(SUM(total_amount), 0) as total, COUNT(*) as count FROM payments WHERE status IN ('completed', 'verified') AND deleted_at IS NULL").get();
    stats.payments = payRow ? parseFloat(payRow.total) || 0 : 0;
    stats.paymentCount = payRow ? parseInt(payRow.count, 10) || 0 : 0;
    stats.revenue = stats.payments;

    const regRow = db.prepare('SELECT COUNT(*) as count FROM registrations WHERE deleted_at IS NULL').get();
    stats.internships = regRow ? parseInt(regRow.count, 10) || 0 : 0;
    stats.registrations = stats.internships;

    const refRow = db.prepare('SELECT COUNT(*) as count, COALESCE(SUM(times_used), 0) as used FROM referrals').get();
    stats.referrals = refRow ? parseInt(refRow.count, 10) || 0 : 0;
    stats.referralsUsed = refRow ? parseInt(refRow.used, 10) || 0 : 0;

    const revRow = db.prepare('SELECT COUNT(*) as count, COALESCE(AVG(rating), 0) as avg FROM reviews').get();
    stats.reviews = revRow ? parseInt(revRow.count, 10) || 0 : 0;
    stats.reviewsAvg = revRow && revRow.avg ? parseFloat(revRow.avg).toFixed(1) : '5.0';
    
    const coursesRow = db.prepare('SELECT COUNT(*) as count FROM courses WHERE is_active = 1 AND deleted_at IS NULL').get();
    stats.courses = coursesRow ? parseInt(coursesRow.count, 10) || 0 : 0;
    
    const pendingRegRow = db.prepare("SELECT COUNT(*) as count FROM registrations WHERE status = 'pending' AND deleted_at IS NULL").get();
    stats.pendingRegistrations = pendingRegRow ? parseInt(pendingRegRow.count, 10) || 0 : 0;

    const pendingRevRow = db.prepare("SELECT COALESCE(SUM(total_amount), 0) as total FROM payments WHERE status = 'pending' AND deleted_at IS NULL").get();
    stats.pendingRevenue = pendingRevRow && pendingRevRow.total ? parseFloat(pendingRevRow.total) || 0 : 0;

    // Student growth: current month vs previous month (Optimized SQLite strftime)
    try {
      const now = new Date();
      const currentMonthStr = String(now.getMonth() + 1).padStart(2, '0');
      const currentYearStr = String(now.getFullYear());
      const prevDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const prevMonthStr = String(prevDate.getMonth() + 1).padStart(2, '0');
      const prevYearStr = String(prevDate.getFullYear());

      const currentMonthRow = db.prepare(
        `SELECT COUNT(*) as count FROM students WHERE strftime('%m', created_at) = ? AND strftime('%Y', created_at) = ? AND deleted_at IS NULL`
      ).get(currentMonthStr, currentYearStr);
      const currentMonthCount = currentMonthRow ? parseInt(currentMonthRow.count, 10) || 0 : 0;

      const prevMonthRow = db.prepare(
        `SELECT COUNT(*) as count FROM students WHERE strftime('%m', created_at) = ? AND strftime('%Y', created_at) = ? AND deleted_at IS NULL`
      ).get(prevMonthStr, prevYearStr);
      const prevMonthCount = prevMonthRow ? parseInt(prevMonthRow.count, 10) || 0 : 0;

      if (prevMonthCount > 0) {
        stats.studentGrowth = Math.round(((currentMonthCount - prevMonthCount) / prevMonthCount) * 100);
      } else if (currentMonthCount > 0) {
        stats.studentGrowth = 100;
      } else {
        stats.studentGrowth = 0;
      }
      stats.currentMonthStudents = currentMonthCount;
    } catch (e) {
      stats.studentGrowth = 0;
      stats.currentMonthStudents = 0;
    }

    recentRegistrations = db.prepare(`
      SELECT 
        r.id, r.registration_id, r.status, r.created_at,
        s.first_name, s.last_name, s.email,
        c.title as course_title
      FROM registrations r
      JOIN students s ON r.student_id = s.id
      JOIN courses c ON r.course_id = c.id
      WHERE r.deleted_at IS NULL AND s.deleted_at IS NULL
      ORDER BY r.created_at DESC
      LIMIT 5
    `).all() || [];

    // Upcoming batches
    upcomingBatches = db.prepare(`
      SELECT title, batch_name, start_date, total_enrolled, max_students 
      FROM courses 
      WHERE is_active = 1 AND deleted_at IS NULL
      ORDER BY start_date ASC
      LIMIT 4
    `).all() || [];

    // 1. Category Distribution from registrations
    try {
      const catRows = db.prepare(`
        SELECT c.category, COUNT(r.id) as count
        FROM courses c
        LEFT JOIN registrations r ON r.course_id = c.id AND r.deleted_at IS NULL
        WHERE c.deleted_at IS NULL
        GROUP BY c.category
      `).all() || [];
      catRows.forEach(row => {
        const cat = (row.category || 'training').toLowerCase();
        if (analytics.categoryBreakdown[cat] !== undefined) {
          analytics.categoryBreakdown[cat] += parseInt(row.count, 10) || 0;
        } else {
          analytics.categoryBreakdown[cat] = parseInt(row.count, 10) || 0;
        }
      });
    } catch (e) {
      logger.warn('Category breakdown error:', e.message);
    }

    // 2. Course breakdown
    try {
      analytics.coursesBreakdown = db.prepare(`
        SELECT c.title, c.category, COUNT(r.id) as enrolled, COALESCE(c.price, 0) as price
        FROM courses c
        LEFT JOIN registrations r ON r.course_id = c.id AND r.deleted_at IS NULL
        WHERE c.deleted_at IS NULL
        GROUP BY c.id, c.title, c.category, c.price
        ORDER BY enrolled DESC
        LIMIT 6
      `).all() || [];
    } catch (e) {
      logger.warn('Courses breakdown error:', e.message);
    }

    // 3. Payment Status Breakdown
    try {
      const payRows = db.prepare(`
        SELECT status, COUNT(*) as count, SUM(amount) as total
        FROM payments
        WHERE deleted_at IS NULL
        GROUP BY status
      `).all() || [];
      payRows.forEach(p => {
        const stKey = p.status === 'verified' ? 'completed' : p.status;
        if (analytics.paymentStatusBreakdown[stKey] !== undefined) {
          analytics.paymentStatusBreakdown[stKey] += parseInt(p.count, 10) || 0;
        }
      });
    } catch (e) {
      logger.warn('Payment status breakdown error:', e.message);
    }

    const totalPays = (analytics.paymentStatusBreakdown.completed || 0) + (analytics.paymentStatusBreakdown.pending || 0);
    if (totalPays > 0) {
      analytics.verificationRate = Math.round(((analytics.paymentStatusBreakdown.completed || 0) / totalPays) * 100);
    }

    // 4. Monthly trends from registrations and payments
    try {
      const monthEnrollRows = db.prepare(`
        SELECT 
          CAST(strftime('%m', created_at) AS INTEGER) as month_num,
          COUNT(*) as count
        FROM registrations
        WHERE created_at IS NOT NULL AND deleted_at IS NULL
        GROUP BY CAST(strftime('%m', created_at) AS INTEGER)
      `).all() || [];
      monthEnrollRows.forEach(r => {
        const mIndex = parseInt(r.month_num, 10) - 1;
        if (mIndex >= 0 && mIndex < 12) {
          analytics.monthlyEnrollments[mIndex] = parseInt(r.count, 10) || 0;
        }
      });
    } catch (e) {
      logger.warn('Month enroll parse error:', e.message);
    }

    try {
      const monthPayRows = db.prepare(`
        SELECT 
          CAST(strftime('%m', created_at) AS INTEGER) as month_num,
          SUM(amount) as total
        FROM payments
        WHERE status IN ('completed', 'verified') AND created_at IS NOT NULL AND deleted_at IS NULL
        GROUP BY CAST(strftime('%m', created_at) AS INTEGER)
      `).all() || [];
      monthPayRows.forEach(r => {
        const mIndex = parseInt(r.month_num, 10) - 1;
        if (mIndex >= 0 && mIndex < 12) {
          analytics.monthlyRevenue[mIndex] = parseFloat(r.total) || 0;
        }
      });
    } catch (e) {
      logger.warn('Month pay parse error:', e.message);
    }

    // Ensure current month baseline is reflected if events were recorded
    const currentMonthIndex = new Date().getMonth();
    const sumEnrollments = analytics.monthlyEnrollments.reduce((a, b) => a + b, 0);
    if (sumEnrollments === 0 && stats.registrations > 0) {
      analytics.monthlyEnrollments[currentMonthIndex] = stats.registrations;
    }
    const sumRevenue = analytics.monthlyRevenue.reduce((a, b) => a + b, 0);
    if (sumRevenue === 0 && stats.revenue > 0) {
      analytics.monthlyRevenue[currentMonthIndex] = stats.revenue;
    }

    // CRM Pipeline & Employee Stats
    try {
      pipelineStats = Lead.getPipelineStats();
      clientStats = Client.getStats();
      followUpStats = FollowUp.getStats();
      taskStats = EmployeeTask.getStats();
    } catch (crmErr) {
      logger.warn('CRM stats fetch note:', crmErr.message);
    }

  } catch (error) {
    logger.warn('Dashboard Overview Error (falling back to structured data):', error.message);
  }

  res.render('admin/dashboard/index', {
    layout: 'layouts/admin',
    title: 'Admin Dashboard | AROX ERP',
    pageTitle: 'Overview',
    user: req.user || { first_name: 'Admin', last_name: '', role: 'admin' },
    stats,
    pipelineStats,
    clientStats,
    followUpStats,
    taskStats,
    analytics,
    recentRegistrations,
    upcomingBatches
  });
};
