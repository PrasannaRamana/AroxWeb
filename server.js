require('dotenv').config();

const express = require('express');
const fs = require('fs');
const path = require('path');
const os = require('os');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const expressLayouts = require('express-ejs-layouts');

const appConfig = require('./erp/config/app');
const { initDb, closeDb, getDb } = require('./erp/config/database');
const errorHandler = require('./erp/middleware/errorHandler');
const logger = require('./erp/utils/logger');
const settingsService = require('./erp/services/settingsService');

const app = express();
const PORT = process.env.PORT || appConfig.port || 3000;

app.set('trust proxy', 1);

// ----- EJS View Engine (for ERP Portals) -----
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'erp', 'views'));
app.use(expressLayouts);
app.set('layout', false);
app.set('layout extractScripts', true);
app.set('layout extractStyles', true);
app.set('view cache', process.env.NODE_ENV === 'production');

// ----- Core Middleware -----
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false
}));
app.use(compression());
app.use(cors({ origin: true, credentials: true }));
if (process.env.NODE_ENV !== 'production' || !process.env.VERCEL) {
  app.use(morgan('dev'));
}
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());

// Prevent well-known 404s
app.get('/.well-known/*', (req, res) => res.status(204).end());

// ----- Static Assets (Served instantly with no DB dependency) -----
const staticOptions = {
  maxAge: process.env.NODE_ENV === 'production' ? '1d' : '10m',
  etag: true,
  lastModified: true
};

// Enforce login before serving any Syllabus PDF directly
const { verifyAndGetUser, extractContextualToken } = require('./erp/middleware/auth');
function requireSyllabusAuth(req, res, next) {
  try {
    const cookies = req.cookies || {};
    const candidates = [
      extractContextualToken(req),
      cookies.student_token,
      cookies.employee_token,
      cookies.admin_token,
      cookies.token,
      cookies.arox_token
    ].filter(Boolean);
    for (const tok of candidates) {
      const user = verifyAndGetUser(tok);
      if (user) {
        req.user = user;
        return next();
      }
    }
  } catch (e) {}
  const accept = String(req.headers.accept || '');
  if (req.xhr || accept.includes('application/json')) {
    return res.status(401).json({ success: false, message: 'Please log in to download the syllabus.', loginUrl: '/login.html' });
  }
  const ref = req.get('Referer') || '/training.html';
  let returnTo = '/training.html';
  try {
    const u = new URL(ref, 'http://localhost');
    if (u.pathname && u.pathname.charAt(0) === '/') returnTo = u.pathname + u.search;
  } catch (e) {
    if (typeof ref === 'string' && ref.charAt(0) === '/') returnTo = ref;
  }
  return res.redirect(`/login.html?reason=syllabus&returnTo=${encodeURIComponent(returnTo)}`);
}

// Marketing Website Assets
app.use(['/syllabus', '/public/syllabus'], requireSyllabusAuth);
app.use('/css', express.static(path.join(__dirname, 'css'), staticOptions));
app.use('/js', express.static(path.join(__dirname, 'js'), staticOptions));
app.use('/assets', express.static(path.join(__dirname, 'assets'), staticOptions));
app.use('/images', express.static(path.join(__dirname, 'images'), staticOptions));
app.use('/public', express.static(path.join(__dirname, 'public'), staticOptions));
app.use('/syllabus', express.static(path.join(__dirname, 'public', 'syllabus'), staticOptions));
app.use('/service-video', express.static(path.join(__dirname, 'service-video'), staticOptions));

// ERP & Generator Static Assets
app.use('/erp-assets', express.static(path.join(__dirname, 'erp', 'public'), staticOptions));
app.use('/uploads', express.static(path.join(__dirname, 'erp', 'public', 'uploads'), staticOptions));
app.use('/uploads', express.static(path.join(__dirname, 'erp', 'uploads'), staticOptions));
app.use('/uploads', express.static(path.join(os.tmpdir(), 'uploads'), staticOptions));
app.use('/cert', express.static(path.join(__dirname, 'erp', 'cert'), staticOptions));
app.use('/attendance', express.static(path.join(__dirname, 'erp', 'attendance'), staticOptions));
app.use('/offerletter', express.static(path.join(__dirname, 'erp', 'offerletter'), staticOptions));
app.use('/project', express.static(path.join(__dirname, 'erp', 'project'), staticOptions));

// ==========================================
// Marketing Website Public HTML Pages
// ==========================================
app.get(['/', '/index.html'], (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get(['/about', '/about.html'], (req, res) => res.sendFile(path.join(__dirname, 'about.html')));
app.get(['/services', '/services.html'], (req, res) => res.sendFile(path.join(__dirname, 'services.html')));
app.get(['/courses', '/courses.html', '/training', '/training.html'], (req, res) => res.sendFile(path.join(__dirname, 'training.html')));
app.get(['/contact', '/contact.html'], (req, res) => res.sendFile(path.join(__dirname, 'contact.html')));
app.get(['/apply', '/apply.html'], (req, res) => res.sendFile(path.join(__dirname, 'apply.html')));
app.get(['/detail', '/detail.html', '/course/:slug', '/training/:slug', '/internship/:slug'], (req, res) => res.sendFile(path.join(__dirname, 'detail.html')));
app.get(['/internships', '/internships.html'], (req, res) => res.redirect('/training.html?tab=internship'));
app.get('/footer.html', (req, res) => res.sendFile(path.join(__dirname, 'footer.html')));

// Auth & Navigation Pages
app.get(['/login', '/login.html'], (req, res) => res.sendFile(path.join(__dirname, 'login.html')));
app.get('/reset-password', (req, res) => {
  const t = req.query.token || req.query.reset_token || '';
  res.redirect(t ? `/login.html?reset_token=${encodeURIComponent(t)}` : '/login.html');
});
app.get(['/signup', '/signup.html', '/register'], (req, res) => res.redirect('/login.html#register'));
app.get('/portal', (req, res) => res.redirect('/login'));

app.get('/logout', (req, res) => {
  const role = String(req.query.role || '').toLowerCase();
  if (role === 'admin' || role === 'super_admin') {
    res.clearCookie('admin_token', { path: '/' });
  } else if (['employee', 'trainer', 'staff'].includes(role)) {
    res.clearCookie('employee_token', { path: '/' });
  } else if (role === 'student') {
    res.clearCookie('student_token', { path: '/' });
  } else {
    res.clearCookie('token', { path: '/' });
    res.clearCookie('admin_token', { path: '/' });
    res.clearCookie('employee_token', { path: '/' });
    res.clearCookie('student_token', { path: '/' });
  }
  res.redirect('/login');
});

app.get(['/verify-certificate', '/verify-certificate/:certId', '/verify', '/verify.html', '/certificate-verify'], async (req, res) => {
  const certId = req.params.certId || req.query.id || '';
  if (!certId) {
    return res.render('website/verify-certificate', { layout: false, queryCertId: '', result: null, lookupError: null });
  }
  try {
    await ensureDatabase();
    const Certificate = require('./erp/models/Certificate');
    const certificateService = require('./erp/services/certificateService');
    const cert = Certificate.findByCertificateId(certId);
    if (!cert) {
      return res.render('website/verify-certificate', { layout: false, queryCertId: certId, result: null, lookupError: `Invalid Certificate ID or Certificate Not Found: "${certId}".` });
    }
    return res.render('website/verify-certificate', {
      layout: false,
      queryCertId: certId,
      result: certificateService.buildVerificationPublicPayload(cert),
      lookupError: null
    });
  } catch (err) {
    return res.render('website/verify-certificate', { layout: false, queryCertId: certId, result: null, lookupError: 'Unable to verify certificate right now.' });
  }
});

// ==========================================
// Database Initialization Guard for ERP & APIs
// ==========================================
let isDbReady = false;
let dbInitPromise = null;

async function ensureDatabase() {
  if (isDbReady) return;
  if (!dbInitPromise) {
    dbInitPromise = (async () => {
      try {
        await initDb();
        try {
          const { migrate } = require('./erp/database/migrate');
          migrate();
        } catch (mErr) {
          logger.warn('Migration notice:', mErr.message);
        }
        isDbReady = true;
      } catch (dbErr) {
        dbInitPromise = null;
        logger.error('Database initialization failed:', dbErr);
        throw dbErr;
      }
    })();
  }
  return dbInitPromise;
}

// Database middleware applied ONLY to ERP APIs and portal routes
app.use(['/api', '/admin', '/employee', '/student'], async (req, res, next) => {
  try {
    await ensureDatabase();
    next();
  } catch (err) {
    logger.error('Database connection error on ' + req.path + ':', err);
    res.status(500).json({
      error: 'Database service unavailable',
      message: err.message || 'SQLite initialization failed'
    });
  }
});

// Organization settings & view locals for ERP Views
app.use(['/admin', '/employee', '/student'], (req, res, next) => {
  res.locals.erpIcon = require('./erp/utils/erpIcons').getIcon;
  res.locals.formatDisplayName = require('./erp/utils/helpers').formatDisplayName;
  try {
    res.locals.org = settingsService.getOrgSettings();
    res.locals.paymentConfig = settingsService.getPaymentSettings();
  } catch (e) {
    res.locals.org = appConfig.org;
  }
  res.locals.currentPath = (req.originalUrl || req.path || '').split('?')[0];
  res.locals.year = new Date().getFullYear();
  next();
});

// ==========================================
// ERP API Routes
// ==========================================
app.use('/api/auth', require('./erp/routes/api/auth'));
app.use('/api/courses', require('./erp/routes/api/courses'));
app.use('/api/registrations', require('./erp/routes/api/registrations'));
app.use('/api/payments', require('./erp/routes/api/payments'));
app.use('/api/student', require('./erp/routes/api/student'));
app.use('/api/admin', require('./erp/routes/api/admin'));
app.use('/api/employee', require('./erp/routes/api/employee'));
app.use('/api/sync', require('./erp/routes/api/sync'));
app.use('/api/notifications', require('./erp/routes/api/notifications'));
app.use('/api/referrals', require('./erp/routes/api/referrals'));
app.use('/api/reviews', require('./erp/routes/api/reviews'));
app.use('/api/call-reports', require('./erp/routes/api/callReports'));

// Generator API for students list & attendance (Admin only)
const { authenticate: apiAuthenticate } = require('./erp/middleware/auth');
const apiRoleGuard = require('./erp/middleware/roleGuard');
app.get('/api/students', apiAuthenticate, apiRoleGuard('admin', 'super_admin'), (req, res) => {
  try {
    const db = getDb();
    const students = db.prepare(`
      SELECT 
        s.id as db_id,
        s.student_id as id,
        s.first_name,
        s.last_name,
        s.department,
        s.college as collegeName,
        s.year_of_study as year,
        s.status as student_status,
        (
          SELECT c2.title
          FROM registrations r2
          JOIN courses c2 ON r2.course_id = c2.id
          WHERE r2.student_id = s.id AND r2.deleted_at IS NULL
          ORDER BY r2.created_at DESC, r2.id DESC
          LIMIT 1
        ) as internship,
        (
          SELECT COALESCE(b2.trainer_name, c2.trainer_name)
          FROM registrations r2
          JOIN courses c2 ON r2.course_id = c2.id
          LEFT JOIN batches b2 ON r2.batch_id = b2.id
          WHERE r2.student_id = s.id AND r2.deleted_at IS NULL
          ORDER BY r2.created_at DESC, r2.id DESC
          LIMIT 1
        ) as trainerName
      FROM students s
      WHERE s.deleted_at IS NULL
      ORDER BY s.first_name ASC, s.last_name ASC
    `).all();

    const attendances = db.prepare(`
      SELECT student_id, date, status 
      FROM attendance
    `).all();

    const attendanceMap = {};
    attendances.forEach(a => {
      if (!attendanceMap[a.student_id]) {
        attendanceMap[a.student_id] = [];
      }
      attendanceMap[a.student_id].push({
        date: a.date,
        status: (a.status || 'present').toUpperCase()
      });
    });

    const formatDisplayName = require('./erp/utils/helpers').formatDisplayName;
    const formatted = students.map(s => ({
      db_id: s.db_id,
      id: s.id,
      name: formatDisplayName(s.first_name, s.last_name, 'Student'),
      department: s.department || 'N/A',
      collegeName: s.collegeName || 'N/A',
      year: s.year || 'Final Year',
      internship: s.internship || 'Internship Candidate',
      trainerName: s.trainerName || 'Arox Mentor',
      status: (s.student_status || 'active').toUpperCase(),
      attendances: attendanceMap[s.db_id] || []
    }));

    res.json(formatted);
  } catch (error) {
    logger.error('API /api/students error:', error);
    res.status(500).json({ error: 'Failed to fetch students' });
  }
});

// Certificate Eligibility, Approval & Download API
app.use('/api/certificates', require('./erp/routes/api/certificates'));

// ==========================================
// ERP Web Portal Routes
// ==========================================
app.use('/admin', require('./erp/routes/web/admin'));
app.use('/employee', require('./erp/routes/web/employee'));
app.use('/student', require('./erp/routes/web/student'));

// 404 Handler
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Endpoint not found' });
  }
  if (req.path.startsWith('/admin') || req.path.startsWith('/employee') || req.path.startsWith('/student')) {
    const err = new Error("The page you're looking for doesn't exist or has been moved.");
    err.statusCode = 404;
    return next(err);
  }
  res.status(404).sendFile(path.join(__dirname, 'index.html'));
});

// Global Error Handler
app.use(errorHandler);

// ==========================================
// Server Startup (Local & Self-Hosted)
// ==========================================
function getLanAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        addresses.push(iface.address);
      }
    }
  }
  return addresses;
}

function startListening(port, maxAttempts = 10) {
  return new Promise((resolve, reject) => {
    const srv = app.listen(port, '0.0.0.0', () => {
      const lanIps = getLanAddresses();
      const networkUrl = lanIps.length > 0 ? `http://${lanIps[0]}:${port}` : `http://0.0.0.0:${port}`;
      console.log(`
  ╔══════════════════════════════════════════════════════════╗
  ║                                                          ║
  ║     🚀  AROX Unified Website & ERP Server Running        ║
  ║                                                          ║
  ║     Port:      ${port}                                      ║
  ║     Website:   http://localhost:${port}                      ║
  ║     Admin:     http://localhost:${port}/admin                ║
  ║     Employee:  http://localhost:${port}/employee             ║
  ║     Student:   http://localhost:${port}/student              ║
  ║     Network:   ${networkUrl}                      ║
  ║                                                          ║
  ║     cPanel & Self-Hosted Ready | Integrated Platform     ║
  ║                                                          ║
  ╚══════════════════════════════════════════════════════════╝
      `);
      resolve(srv);
    });

    srv.on('error', (err) => {
      const nextPort = parseInt(port, 10) + 1;
      if (err.code === 'EADDRINUSE' && maxAttempts > 0) {
        logger.warn(`Port ${port} in use, trying ${nextPort}...`);
        startListening(nextPort, maxAttempts - 1).then(resolve).catch(reject);
      } else {
        reject(err);
      }
    });
  });
}

function ensureUploadDirs() {
  const uploadRoot = path.join(__dirname, 'erp', 'public', 'uploads');
  ['photos', 'receipts', 'proofs', 'certificates', 'documents'].forEach((sub) => {
    try {
      fs.mkdirSync(path.join(uploadRoot, sub), { recursive: true });
    } catch (_) {}
  });
}

let runningServer = null;
const IS_PASSENGER = !!(typeof PhusionPassenger !== 'undefined' || process.env.PASSENGER_APP_ENV || process.env.PASSENGER_BASE_URI || process.env.IN_PASSENGER);
const IS_APP_ENTRY = !!(require.main && path.resolve(require.main.filename) === path.join(__dirname, 'app.js'));

if ((require.main === module || IS_APP_ENTRY || IS_PASSENGER) && !process.env.VERCEL) {
  (async () => {
    try {
      ensureUploadDirs();
      await ensureDatabase();
      if (IS_PASSENGER) {
        runningServer = app.listen(PORT, () => {
          logger.info(`AROX Unified Server running under Phusion Passenger (PORT=${PORT})`);
        });
      } else {
        runningServer = await startListening(PORT);
      }
      try {
        const { startBackgroundReconciler } = require('./erp/services/reconcilerScheduler');
        startBackgroundReconciler(5 * 60 * 1000);
      } catch (_) {}
    } catch (err) {
      logger.error('Failed to start server:', err);
      if (!IS_PASSENGER) process.exit(1);
    }
  })();
}

// Graceful shutdown
process.on('SIGINT', () => {
  try { require('./erp/services/reconcilerScheduler').stopBackgroundReconciler(); } catch (_) {}
  if (runningServer) runningServer.close();
  closeDb();
  process.exit(0);
});

process.on('SIGTERM', () => {
  try { require('./erp/services/reconcilerScheduler').stopBackgroundReconciler(); } catch (_) {}
  if (runningServer) runningServer.close();
  closeDb();
  process.exit(0);
});

module.exports = app;
