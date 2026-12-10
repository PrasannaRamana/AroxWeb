const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
require('dotenv').config();

const express = require('express');
const morgan = require('morgan');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const expressLayouts = require('express-ejs-layouts');

const appConfig = require('./config/app');
const { initDb, closeDb } = require('./config/database');
const errorHandler = require('./middleware/errorHandler');
const logger = require('./utils/logger');

const app = express();
app.set('trust proxy', 1);

// ----- View Engine -----
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(expressLayouts);
app.set('layout', false);
app.set('layout extractScripts', true);
app.set('layout extractStyles', true);
app.set('view cache', true);

// ----- Core Middleware -----
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false
}));
app.use(compression());
app.use(cors({ origin: true, credentials: true }));
app.use(morgan('dev'));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());

// ----- Static Files (ERP Assets & Generators) with Live Refresh -----
const staticOptions = {
  maxAge: process.env.NODE_ENV === 'production' ? '1d' : '10m',
  etag: true,
  lastModified: true
};

app.use('/erp-assets', express.static(path.join(__dirname, 'public'), staticOptions));
const { verifyAndGetUser, extractContextualToken } = require('./middleware/auth');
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

const rootSyllabusDir = path.join(__dirname, '..', 'public', 'syllabus');
app.use(['/syllabus', '/public/syllabus'], requireSyllabusAuth, express.static(rootSyllabusDir, staticOptions));
app.use('/public', express.static(path.join(__dirname, 'public'), staticOptions));
app.use('/uploads', express.static(path.join(__dirname, 'public', 'uploads'), staticOptions));
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), staticOptions));
app.use('/uploads', express.static(path.join(require('os').tmpdir(), 'uploads'), staticOptions));
app.use('/assets', express.static(path.join(__dirname, 'public', 'assets'), staticOptions));
app.use('/assets', express.static(path.join(__dirname, 'assets'), staticOptions));
app.use('/assets', express.static(path.join(__dirname, '..', 'assets'), staticOptions));
app.use('/assets', express.static(path.join(__dirname, '..', 'public', 'assets'), staticOptions));
app.use('/css', express.static(path.join(__dirname, 'public', 'css'), staticOptions));
app.use('/js', express.static(path.join(__dirname, 'public', 'js'), staticOptions));
app.use('/images', express.static(path.join(__dirname, 'public', 'images'), staticOptions));
app.use('/images', express.static(path.join(__dirname, 'public', 'assets'), staticOptions));
app.use('/images', express.static(path.join(__dirname, '..', 'images'), staticOptions));
app.use(express.static(path.join(__dirname, 'public'), { redirect: false, ...staticOptions }));
app.use(express.static(path.join(__dirname, '..'), { redirect: false, ...staticOptions }));

// Well-known and devtools handler to prevent 404 console errors
app.get('/.well-known/*', (req, res) => res.status(204).end());

// Generator static folders (robust multi-path resolution)
const serveGeneratorFolder = (routePrefix, folderName) => {
  const candidatePaths = [
    path.join(__dirname, '..', folderName),
    path.join(__dirname, folderName),
    path.join(__dirname, '..', 'arox-' + folderName),
    path.join(__dirname, 'public', folderName)
  ];
  candidatePaths.forEach(p => {
    app.use(routePrefix, express.static(p));
  });
};

serveGeneratorFolder('/cert', 'cert');
serveGeneratorFolder('/attendance', 'attendance');
serveGeneratorFolder('/offerletter', 'offerletter');
serveGeneratorFolder('/project', 'project');

// Only serve specific static folders (assets, css, js, uploads) - website root html is completely removed


// ----- Make org config available to all views -----
const settingsService = require('./services/settingsService');
app.use((req, res, next) => {
  res.locals.erpIcon = require('./utils/erpIcons').getIcon;
  res.locals.formatDisplayName = require('./utils/helpers').formatDisplayName;
  try {
    res.locals.org = settingsService.getOrgSettings();
    res.locals.paymentConfig = settingsService.getPaymentSettings();
  } catch (e) {
    res.locals.org = appConfig.org;
  }
  res.locals.currentPath = req.path;
  res.locals.year = new Date().getFullYear();
  next();
});

// ----- Routes -----
// API routes
app.use('/api/auth', require('./routes/api/auth'));
app.use('/api/courses', require('./routes/api/courses'));
app.use('/api/registrations', require('./routes/api/registrations'));
app.use('/api/payments', require('./routes/api/payments'));
app.use('/api/student', require('./routes/api/student'));
app.use('/api/admin', require('./routes/api/admin'));
app.use('/api/employee', require('./routes/api/employee'));
app.use('/api/sync', require('./routes/api/sync'));
app.use('/api/notifications', require('./routes/api/notifications'));
app.use('/api/referrals', require('./routes/api/referrals'));
app.use('/api/reviews', require('./routes/api/reviews'));
app.use('/api/call-reports', require('./routes/api/callReports'));

// Standalone Generators API (Admin only)
const { authenticate: apiAuthenticate } = require('./middleware/auth');
const apiRoleGuard = require('./middleware/roleGuard');
app.get('/api/students', apiAuthenticate, apiRoleGuard('admin', 'super_admin'), (req, res) => {
  try {
    const { getDb } = require('./config/database');
    const { formatDisplayName } = require('./utils/helpers');
    const db = getDb();
    
    // Query deduplicated active students joined with latest active enrollment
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

    // Query attendances for all students
    const attendances = db.prepare(`
      SELECT student_id, date, status 
      FROM attendance
    `).all();

    // Map attendances by student database ID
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

    // Format the result array
    const formatted = students.map(s => ({
      db_id: s.db_id,
      id: s.id,
      name: formatDisplayName(s.first_name, s.last_name, 'Student'),
      department: s.department || 'N/A',
      collegeName: s.collegeName || 'N/A',
      year: s.year || 'N/A',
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
app.use('/api/certificates', require('./routes/api/certificates'));

// Web (page) routes
app.use('/admin', require('./routes/web/admin'));
app.use('/employee', require('./routes/web/employee'));
app.use('/student', require('./routes/web/student'));
app.use('/', require('./routes/web/auth'));

// ----- 404 Handler -----
app.use((req, res, next) => {
  const err = new Error('Page not found');
  err.statusCode = 404;
  next(err);
});

// ----- Error Handling -----
app.use(errorHandler);

// ----- Start Server (async for sql.js init) -----
const PORT = appConfig.port || 3000;
let runningServer = null;

const os = require('os');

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
    const server = app.listen(port, '0.0.0.0', () => {
      const lanIps = getLanAddresses();
      const networkUrl = lanIps.length > 0 ? `http://${lanIps[0]}:${port}` : `http://0.0.0.0:${port}`;
      logger.info(`
  ╔══════════════════════════════════════════════════════════╗
  ║                                                          ║
  ║     🚀  AROX ERP Server Running (Cross-System Ready)     ║
  ║                                                          ║
  ║     Port:      ${port}                                      ║
  ║     Local:     http://localhost:${port}                      ║
  ║     Network:   ${networkUrl}                      ║
  ║                                                          ║
  ║     All 3 panels (Admin, Employee, Student) can be       ║
  ║     accessed simultaneously on 1 machine or across LAN!  ║
  ║                                                          ║
  ╚══════════════════════════════════════════════════════════╝
      `);
      resolve(server);
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE' && maxAttempts > 0) {
        logger.warn(`⚠️ Port ${port} is currently in use. Trying port ${port + 1}...`);
        startListening(port + 1, maxAttempts - 1).then(resolve).catch(reject);
      } else {
        reject(err);
      }
    });
  });
}

async function startServer() {
  try {
    // Initialize sql.js (async WASM loading)
    await initDb();
    logger.info('✅ Database initialized.');

    // Run migrations
    const { migrate } = require('./database/migrate');
    migrate();

    // Start listening with automatic port fallback
    runningServer = await startListening(PORT);

    // Periodic IST attendance absent reconciler & enrollment completion review checker (non-blocking .unref())
    try {
      const { startBackgroundReconciler } = require('./services/reconcilerScheduler');
      startBackgroundReconciler(5 * 60 * 1000);
    } catch (_) {}
  } catch (err) {
    logger.error('Failed to start server:', err);
    process.exit(1);
  }
}

if (require.main === module) {
  startServer();
}

// Graceful shutdown
process.on('SIGINT', () => {
  logger.info('Shutting down gracefully...');
  try { require('./services/reconcilerScheduler').stopBackgroundReconciler(); } catch (_) {}
  if (runningServer) runningServer.close();
  closeDb();
  process.exit(0);
});

process.on('SIGTERM', () => {
  try { require('./services/reconcilerScheduler').stopBackgroundReconciler(); } catch (_) {}
  if (runningServer) runningServer.close();
  closeDb();
  process.exit(0);
});

module.exports = app;
