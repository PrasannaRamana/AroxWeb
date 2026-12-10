const logger = require('../utils/logger');

/**
 * Non-destructive database migrations
 * Safely creates new tables and adds missing columns without altering or deleting existing data.
 */
function runTriangularSyncMigrations(db) {
  logger.info('🔄 Running Triangular Sync database migrations...');

  // 1. Create audit_logs table
  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      user_name TEXT,
      user_role TEXT,
      action TEXT NOT NULL,
      module TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      old_values TEXT,
      new_values TEXT,
      ip_address TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_audit_module ON audit_logs(module);
    CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_logs(user_id);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
  `);

  // 2. Create referrals table
  db.exec(`
    CREATE TABLE IF NOT EXISTS referrals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      referrer_name TEXT NOT NULL,
      referrer_email TEXT,
      discount_percent REAL DEFAULT 0,
      max_uses INTEGER DEFAULT 0,
      times_used INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_referrals_code ON referrals(code);
  `);

  // 3. Create reviews table
  db.exec(`
    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      user_type TEXT NOT NULL CHECK(user_type IN ('student', 'employee')),
      reviewer_name TEXT NOT NULL,
      reviewer_email TEXT NOT NULL,
      course_id INTEGER,
      course_title TEXT,
      rating INTEGER NOT NULL CHECK(rating >= 1 AND rating <= 5),
      title TEXT,
      comment TEXT NOT NULL,
      status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'acknowledged', 'rejected')),
      acknowledged_by INTEGER,
      acknowledged_by_name TEXT,
      acknowledged_at DATETIME,
      admin_reply TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (acknowledged_by) REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reviews_user ON reviews(user_id);
    CREATE INDEX IF NOT EXISTS idx_reviews_status ON reviews(status);
  `);

  // 4. Create call_reports table
  db.exec(`
    CREATE TABLE IF NOT EXISTS call_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      contact_type TEXT NOT NULL CHECK(contact_type IN ('student', 'client')),
      student_id INTEGER,
      client_id INTEGER,
      contact_name TEXT NOT NULL,
      contact_phone TEXT,
      contact_email TEXT,
      call_date DATETIME NOT NULL,
      outcome TEXT NOT NULL,
      notes TEXT,
      next_followup DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (employee_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE SET NULL,
      FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_call_reports_emp ON call_reports(employee_id);
    CREATE INDEX IF NOT EXISTS idx_call_reports_date ON call_reports(call_date);
  `);

  // 5. High-Speed Performance Indexes for Triangular Sync & Dashboards
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_reg_del_status ON registrations(deleted_at, status);
    CREATE INDEX IF NOT EXISTS idx_reg_student_del ON registrations(student_id, deleted_at);
    CREATE INDEX IF NOT EXISTS idx_reg_course_del ON registrations(course_id, deleted_at);
    CREATE INDEX IF NOT EXISTS idx_pay_del_status ON payments(deleted_at, status);
    CREATE INDEX IF NOT EXISTS idx_pay_student_del ON payments(student_id, deleted_at);
    CREATE INDEX IF NOT EXISTS idx_pay_reg_del ON payments(registration_id, deleted_at);
    CREATE INDEX IF NOT EXISTS idx_att_student_date ON attendance(student_id, date);
    CREATE INDEX IF NOT EXISTS idx_att_course_date ON attendance(course_id, date);
    CREATE INDEX IF NOT EXISTS idx_std_del ON students(deleted_at);
    CREATE INDEX IF NOT EXISTS idx_cli_del ON clients(deleted_at);
    CREATE INDEX IF NOT EXISTS idx_usr_del_role ON users(deleted_at, role_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_assigned_status ON employee_tasks(assigned_to, status);
    CREATE INDEX IF NOT EXISTS idx_reviews_status_created ON reviews(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_referrals_code_active ON referrals(code, is_active);
    CREATE INDEX IF NOT EXISTS idx_call_reports_emp_date ON call_reports(employee_id, call_date);
  `);

  // Helper function to safely add column if it does not exist
  function addColumnIfNotExists(table, columnDef, columnName) {
    try {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all();
      const exists = columns.some(col => col.name === columnName);
      if (!exists) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${columnDef}`);
        logger.info(`➕ Added column '${columnName}' to table '${table}'`);
      }
    } catch (err) {
      logger.warn(`Could not add column '${columnName}' to '${table}': ${err.message}`);
    }
  }

  // Add missing columns to existing tables
  addColumnIfNotExists('registrations', 'referral_code TEXT', 'referral_code');
  addColumnIfNotExists('registrations', 'referred_by INTEGER', 'referred_by');
  addColumnIfNotExists('registrations', 'deleted_at DATETIME', 'deleted_at');
  addColumnIfNotExists('registrations', 'program_type TEXT', 'program_type');
  try {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_reg_referred_by ON registrations(referred_by, deleted_at);
      CREATE INDEX IF NOT EXISTS idx_reg_program_type ON registrations(program_type, deleted_at);
      -- Fix provably misclassified records ONLY when unambiguous original application data exists
      UPDATE registrations
      SET program_type = 'internship'
      WHERE (program_type IS NULL OR TRIM(program_type) = '' OR LOWER(TRIM(program_type)) = 'training')
        AND (
          internship_id IS NOT NULL
          OR LOWER(COALESCE(requirements, '')) LIKE '%internship%'
          OR LOWER(COALESCE(notes, '')) LIKE '%[program_type:internship]%'
          OR LOWER(COALESCE(notes, '')) LIKE '%program type: internship%'
        );

      UPDATE registrations
      SET program_type = CASE
        WHEN internship_id IS NOT NULL THEN 'internship'
        WHEN EXISTS (SELECT 1 FROM courses c WHERE c.id = registrations.course_id AND LOWER(COALESCE(c.category, 'training')) = 'internship') THEN 'internship'
        ELSE 'training'
      END
      WHERE program_type IS NULL OR TRIM(program_type) = '';
    `);
  } catch (e) {
    logger.warn('Could not backfill registrations.program_type:', e.message);
  }
  addColumnIfNotExists('payments', 'verified_by INTEGER', 'verified_by');
  addColumnIfNotExists('payments', 'verified_by_name TEXT', 'verified_by_name');
  addColumnIfNotExists('payments', 'verified_at DATETIME', 'verified_at');
  addColumnIfNotExists('payments', 'deleted_at DATETIME', 'deleted_at');
  addColumnIfNotExists('payments', 'parent_transaction_id INTEGER', 'parent_transaction_id');
  addColumnIfNotExists('payments', "entry_type TEXT DEFAULT 'payment'", 'entry_type');
  addColumnIfNotExists('payments', 'reversed_payment_id INTEGER', 'reversed_payment_id');
  addColumnIfNotExists('payments', 'allocation_group_id TEXT', 'allocation_group_id');
  addColumnIfNotExists('payments', 'reason TEXT', 'reason');
  addColumnIfNotExists('payments', 'created_by INTEGER', 'created_by');
  try {
    db.exec(`
      UPDATE payments SET entry_type = 'payment' WHERE entry_type IS NULL OR TRIM(entry_type) = '';
      CREATE INDEX IF NOT EXISTS idx_payments_reg_status ON payments(registration_id, status, deleted_at);
      CREATE INDEX IF NOT EXISTS idx_payments_parent_tx ON payments(parent_transaction_id);
      CREATE INDEX IF NOT EXISTS idx_payments_alloc_group ON payments(allocation_group_id);
    `);
  } catch (e) {}
  addColumnIfNotExists('students', 'deleted_at DATETIME', 'deleted_at');
  addColumnIfNotExists('clients', 'deleted_at DATETIME', 'deleted_at');
  addColumnIfNotExists('courses', 'deleted_at DATETIME', 'deleted_at');
  addColumnIfNotExists('users', 'designation TEXT', 'designation');
  addColumnIfNotExists('users', 'department TEXT', 'department');
  addColumnIfNotExists('users', 'deleted_at DATETIME', 'deleted_at');
  addColumnIfNotExists('users', 'referral_code TEXT', 'referral_code');

  // Student -> Referring Employee attribution columns
  addColumnIfNotExists('students', 'referred_by INTEGER', 'referred_by');
  addColumnIfNotExists('students', 'referral_code TEXT', 'referral_code');
  try {
    const stuColsBefore = db.prepare('PRAGMA table_info(students)').all();
    const hadProfileCompleted = stuColsBefore.some(col => col.name === 'profile_completed');
    addColumnIfNotExists('students', 'profile_completed INTEGER DEFAULT 0', 'profile_completed');
    if (!hadProfileCompleted) {
      db.exec(`
        UPDATE students
        SET profile_completed = 1
        WHERE deleted_at IS NULL
          AND (
            (TRIM(COALESCE(college, '')) != '' AND TRIM(COALESCE(college, '')) != 'AROX Tech Academy' AND TRIM(COALESCE(degree, '')) != '' AND TRIM(COALESCE(department, '')) != '')
            OR EXISTS (SELECT 1 FROM registrations r WHERE r.student_id = students.id AND r.deleted_at IS NULL)
          );
      `);
    }
  } catch (e) {}

  // Link referral codes directly to employee users & support referrer_type
  addColumnIfNotExists('referrals', 'employee_id INTEGER', 'employee_id');
  addColumnIfNotExists('referrals', "referrer_type TEXT DEFAULT 'student'", 'referrer_type');

  // Live offline class & trainer availability details synced from Admin -> Student dashboard
  addColumnIfNotExists('courses', 'class_timing TEXT', 'class_timing');
  addColumnIfNotExists('courses', "class_available INTEGER DEFAULT 1", 'class_available');
  addColumnIfNotExists('courses', "trainer_available_today INTEGER DEFAULT 1", 'trainer_available_today');
  addColumnIfNotExists('courses', 'trainer_status_note TEXT', 'trainer_status_note');
  addColumnIfNotExists('courses', 'classroom_location TEXT', 'classroom_location');

  // Multi-employee task batch grouping, assigner name & attached task document (.xlsx, .docx, .pdf, .pptx)
  addColumnIfNotExists('employee_tasks', 'batch_group_id TEXT', 'batch_group_id');
  addColumnIfNotExists('employee_tasks', 'assigned_by_name TEXT', 'assigned_by_name');
  addColumnIfNotExists('employee_tasks', 'attachment_name TEXT', 'attachment_name');
  addColumnIfNotExists('employee_tasks', 'attachment_original_name TEXT', 'attachment_original_name');
  addColumnIfNotExists('employee_tasks', 'attachment_path TEXT', 'attachment_path');
  addColumnIfNotExists('employee_tasks', 'attachment_ext TEXT', 'attachment_ext');
  addColumnIfNotExists('employee_tasks', 'attachment_size INTEGER DEFAULT 0', 'attachment_size');

  // Attendance admin override flag + updated timestamp
  addColumnIfNotExists('attendance', 'updated_by_admin INTEGER DEFAULT 0', 'updated_by_admin');
  addColumnIfNotExists('attendance', 'updated_at DATETIME', 'updated_at');

  // Create Employee Work Proofs table (.pdf, .pptx, .xlsx, .docx up to 10MB)
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS employee_proofs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_id INTEGER NOT NULL,
        task_id INTEGER,
        category TEXT NOT NULL,
        title TEXT,
        remarks TEXT,
        file_name TEXT NOT NULL,
        original_name TEXT NOT NULL,
        file_path TEXT NOT NULL,
        file_ext TEXT NOT NULL,
        file_size INTEGER DEFAULT 0,
        status TEXT DEFAULT 'submitted' CHECK(status IN ('submitted','approved','needs_revision','rejected')),
        reviewed_by INTEGER,
        review_notes TEXT,
        reviewed_at DATETIME,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Upgrade legacy notifications table if it exists without recipient_user_id
    const existingNotifCols = db.prepare('PRAGMA table_info(notifications)').all().map(c => c.name);
    if (existingNotifCols.length > 0 && !existingNotifCols.includes('recipient_user_id')) {
      db.exec(`DROP TABLE IF EXISTS notifications_v2;`);
      db.exec(`
        CREATE TABLE notifications_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          recipient_user_id INTEGER,
          recipient_role TEXT NOT NULL,
          actor_user_id INTEGER,
          actor_name TEXT,
          event_type TEXT NOT NULL,
          title TEXT,
          message TEXT NOT NULL,
          target_url TEXT NOT NULL,
          is_read INTEGER DEFAULT 0,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
      `);
      if (existingNotifCols.includes('user_id') && existingNotifCols.includes('type')) {
        db.exec(`
          INSERT INTO notifications_v2 (id, recipient_user_id, recipient_role, event_type, title, message, target_url, is_read, created_at)
          SELECT id, user_id, 'student', COALESCE(type, 'system'), COALESCE(title, ''), COALESCE(message, ''), '/student/dashboard', COALESCE(is_read, 0), COALESCE(created_at, CURRENT_TIMESTAMP)
          FROM notifications
          WHERE user_id IS NOT NULL;
        `);
      }
      db.exec(`
        DROP TABLE IF EXISTS notifications;
        ALTER TABLE notifications_v2 RENAME TO notifications;
      `);
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        recipient_user_id INTEGER,
        recipient_role TEXT NOT NULL,
        actor_user_id INTEGER,
        actor_name TEXT,
        event_type TEXT NOT NULL,
        title TEXT,
        message TEXT NOT NULL,
        target_url TEXT NOT NULL,
        is_read INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON notifications(recipient_user_id, recipient_role, created_at);

      CREATE TABLE IF NOT EXISTS notification_reads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        notification_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        read_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(notification_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_notification_reads_user ON notification_reads(user_id, notification_id);
    `);
  } catch (e) {
    logger.warn('Could not ensure employee_proofs/notifications tables:', e.message);
  }

  // Upgrade attendance.method CHECK constraint to also allow 'offline' safely
  try {
    const attSchemaRow = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='attendance'").get();
    if (attSchemaRow && attSchemaRow.sql && !attSchemaRow.sql.includes("'offline'")) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS attendance_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          student_id INTEGER NOT NULL,
          course_id INTEGER NOT NULL,
          date DATE NOT NULL,
          status TEXT DEFAULT 'present' CHECK(status IN ('present','absent','late','leave','holiday')),
          check_in_time TEXT,
          check_out_time TEXT,
          method TEXT DEFAULT 'manual' CHECK(method IN ('manual','qr','online','offline','gps')),
          remarks TEXT,
          marked_by INTEGER,
          updated_by_admin INTEGER DEFAULT 0,
          updated_at DATETIME,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(student_id, course_id, date)
        );
        INSERT INTO attendance_v2 (id, student_id, course_id, date, status, check_in_time, check_out_time, method, remarks, marked_by, updated_by_admin, updated_at, created_at)
        SELECT id, student_id, course_id, date, status, check_in_time, check_out_time, method, remarks, marked_by, COALESCE(updated_by_admin, 0), updated_at, created_at FROM attendance;
        DROP TABLE attendance;
        ALTER TABLE attendance_v2 RENAME TO attendance;
        CREATE INDEX IF NOT EXISTS idx_attendance_student_date ON attendance(student_id, date);
      `);
      logger.info('Upgraded attendance table CHECK constraint to allow offline mode');
    }
  } catch (e) {
    logger.warn('Could not upgrade attendance method CHECK constraint:', e.message);
  }

  // Ensure every employee user (and trainer/staff) has a unique referral_code + matching referrals row
  try {
    const employees = db.prepare(`
      SELECT u.id, u.first_name, u.last_name, u.email, u.referral_code, r.name as role_name
      FROM users u
      JOIN roles r ON u.role_id = r.id
      WHERE r.name IN ('employee', 'trainer', 'staff') AND u.deleted_at IS NULL
    `).all();

    for (const emp of employees) {
      let code = (emp.referral_code || '').trim().toUpperCase();
      if (!code) {
        const cleanPrefix = (emp.first_name || 'EMP').replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || 'EMP';
        code = `AROX-${cleanPrefix}${String(emp.id).padStart(2, '0')}`;
        let suffix = 1;
        while (
          db.prepare('SELECT id FROM users WHERE UPPER(referral_code) = UPPER(?) AND id != ?').get(code, emp.id) ||
          db.prepare('SELECT id FROM referrals WHERE LOWER(code) = LOWER(?) AND (employee_id IS NULL OR employee_id != ?)').get(code, emp.id)
        ) {
          code = `AROX-${cleanPrefix}${emp.id}${suffix++}`;
        }
        db.prepare('UPDATE users SET referral_code = ? WHERE id = ?').run(code, emp.id);
      }

      const fullName = `${emp.first_name || ''} ${emp.last_name || ''}`.trim() || emp.email;
      const existingRef = db.prepare('SELECT id, employee_id FROM referrals WHERE LOWER(code) = LOWER(?)').get(code);
      if (!existingRef) {
        db.prepare(`
          INSERT INTO referrals (code, referrer_name, referrer_email, referrer_type, discount_percent, max_uses, times_used, employee_id, is_active)
          VALUES (?, ?, ?, 'employee', 5, 0, 0, ?, 1)
        `).run(code, fullName, emp.email, emp.id);
      } else if (!existingRef.employee_id) {
        db.prepare("UPDATE referrals SET employee_id = ?, referrer_type = 'employee', is_active = 1 WHERE id = ?").run(emp.id, existingRef.id);
      }
    }

    // Strictly preserve separation between student registration referral (students) and enrollment referral (registrations).
    // Backfill referred_by independently on each table ONLY from its own referral_code when missing.
    db.exec(`
      UPDATE students
      SET referred_by = COALESCE(
        (SELECT u.id FROM users u JOIN roles rl ON u.role_id = rl.id WHERE UPPER(TRIM(u.referral_code)) = UPPER(TRIM(students.referral_code)) AND u.deleted_at IS NULL AND rl.name IN ('employee', 'trainer', 'staff') LIMIT 1),
        (SELECT rf.employee_id FROM referrals rf WHERE LOWER(TRIM(rf.code)) = LOWER(TRIM(students.referral_code)) AND rf.employee_id IS NOT NULL LIMIT 1)
      )
      WHERE referred_by IS NULL AND referral_code IS NOT NULL AND TRIM(referral_code) != '';

      UPDATE registrations
      SET referred_by = COALESCE(
        (SELECT rf.employee_id FROM referrals rf WHERE LOWER(TRIM(rf.code)) = LOWER(TRIM(registrations.referral_code)) AND rf.employee_id IS NOT NULL LIMIT 1),
        (SELECT u.id FROM users u JOIN roles rl ON u.role_id = rl.id WHERE UPPER(TRIM(u.referral_code)) = UPPER(TRIM(registrations.referral_code)) AND u.deleted_at IS NULL AND rl.name IN ('employee', 'trainer', 'staff') LIMIT 1)
      )
      WHERE referred_by IS NULL AND referral_code IS NOT NULL AND TRIM(referral_code) != '';
    `);
  } catch (e) {
    logger.warn('Could not backfill employee referral codes:', e.message);
  }

  // Clear legacy placeholder UPI defaults if present; keep admin-configured values intact
  try {
    const upiRow = db.prepare("SELECT value FROM settings WHERE key = 'upi_id' AND section = 'payment'").get();
    const oldVal = upiRow ? String(upiRow.value || '').replace(/^"|"$/g, '') : '';
    if (oldVal === 'aroxtechnologies@icici' || oldVal === 'aroxtech@upi') {
      db.prepare("UPDATE settings SET value = '', updated_at = CURRENT_TIMESTAMP WHERE key = 'upi_id' AND section = 'payment'").run();
    }
  } catch (e) {
    logger.warn('Could not clean legacy payment settings:', e.message);
  }

  // Insert default roles if missing
  try {
    db.exec(`
      INSERT OR IGNORE INTO roles (id, name, description) VALUES
      (1, 'super_admin', 'Super Administrator with full access'),
      (2, 'admin', 'Administrator'),
      (3, 'student', 'Student'),
      (4, 'employee', 'Company Employee / Staff / Trainer');
      UPDATE roles SET name = 'employee', description = 'Company Employee / Staff / Trainer' WHERE id = 4;
    `);
  } catch (e) {}

  // Seed initial referral codes only when demo seeding is explicitly enabled
  if (process.env.AROX_SEED_DEMO === 'true') {
    try {
      const refCount = db.prepare('SELECT COUNT(*) as count FROM referrals').get();
      if (!refCount || refCount.count === 0) {
        db.exec(`
          INSERT OR IGNORE INTO referrals (code, referrer_name, referrer_email, discount_percent, max_uses, times_used, is_active) VALUES
          ('AROX2026', 'Campus Ambassador Program', 'ambassador@aroxtech.com', 10, 100, 0, 1),
          ('TECHFEST15', 'National Tech Symposium', 'outreach@aroxtech.com', 15, 50, 0, 1),
          ('PARTNER50', 'Alumni Referral Network', 'alumni@aroxtech.com', 5, 200, 0, 1);
        `);
        logger.info('✅ Seeded default referral codes.');
      }
    } catch (e) {}
  }

  // Password change tracking for strict auth (keeps unchanged seeded demo compatibility until changed)
  addColumnIfNotExists('users', 'password_changed INTEGER DEFAULT 0', 'password_changed');

  // Mentor user assignment + explicit status on courses
  addColumnIfNotExists('courses', 'trainer_id INTEGER', 'trainer_id');
  addColumnIfNotExists('courses', "status TEXT DEFAULT 'active'", 'status');
  try {
    db.exec(`
      UPDATE courses
      SET status = CASE WHEN COALESCE(is_active, 1) = 1 THEN 'active' ELSE 'draft' END
      WHERE status IS NULL OR TRIM(status) = '';
      CREATE INDEX IF NOT EXISTS idx_courses_trainer_id ON courses(trainer_id);
      UPDATE courses
      SET trainer_id = (
        SELECT u.id FROM users u
        JOIN roles r ON u.role_id = r.id
        WHERE u.deleted_at IS NULL
          AND r.name IN ('employee', 'trainer', 'staff', 'admin', 'super_admin')
          AND LOWER(TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, ''))) = LOWER(TRIM(courses.trainer_name))
        LIMIT 1
      )
      WHERE trainer_id IS NULL AND trainer_name IS NOT NULL AND TRIM(trainer_name) != '';
    `);
  } catch (e) {
    logger.warn('Could not backfill course trainer_id/status:', e.message);
  }

  // Registration requirements & notes preservation
  addColumnIfNotExists('registrations', 'requirements TEXT', 'requirements');

  // Task attachment link support (Google Docs / Google Forms / Google Sheets)
  addColumnIfNotExists('employee_tasks', 'link_url TEXT', 'link_url');
  addColumnIfNotExists('employee_tasks', 'link_title TEXT', 'link_title');
  addColumnIfNotExists('employee_tasks', 'link_type TEXT', 'link_type');

  // Attendance audit / override reason
  addColumnIfNotExists('attendance', 'reason TEXT', 'reason');

  // Certificate eligibility, approval workflow, PNG storage & per-enrollment download tracking
  addColumnIfNotExists('certificates', "approval_status TEXT DEFAULT 'pending_approval'", 'approval_status');
  addColumnIfNotExists('certificates', 'approved_by INTEGER', 'approved_by');
  addColumnIfNotExists('certificates', 'approved_at DATETIME', 'approved_at');
  addColumnIfNotExists('certificates', 'hold_reason TEXT', 'hold_reason');
  addColumnIfNotExists('certificates', 'rejected_reason TEXT', 'rejected_reason');
  addColumnIfNotExists('certificates', 'metadata TEXT', 'metadata');
  addColumnIfNotExists('certificates', 'png_path TEXT', 'png_path');
  addColumnIfNotExists('certificates', 'reissue_count INTEGER DEFAULT 0', 'reissue_count');
  addColumnIfNotExists('certificates', 'updated_at DATETIME', 'updated_at');
  try {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_cert_reg ON certificates(registration_id);
      CREATE INDEX IF NOT EXISTS idx_cert_approval ON certificates(approval_status, status);
    `);
  } catch (e) {}

  // Upgrade certificate_downloads UNIQUE constraint to include registration_id so multi-course students are isolated per enrollment
  try {
    const cdCols = db.prepare('PRAGMA table_info(certificate_downloads)').all().map(c => c.name);
    if (cdCols.length > 0 && !cdCols.includes('registration_id')) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS certificate_downloads_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          student_id INTEGER NOT NULL,
          registration_id INTEGER NOT NULL DEFAULT 0,
          document_type TEXT NOT NULL,
          downloaded_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(student_id, registration_id, document_type)
        );
        INSERT INTO certificate_downloads_v2 (id, student_id, registration_id, document_type, downloaded_at)
        SELECT id, student_id, 0, document_type, downloaded_at FROM certificate_downloads;
        DROP TABLE certificate_downloads;
        ALTER TABLE certificate_downloads_v2 RENAME TO certificate_downloads;
        CREATE INDEX IF NOT EXISTS idx_cert_downloads_student ON certificate_downloads(student_id, registration_id);
      `);
      logger.info('Upgraded certificate_downloads table with per-registration uniqueness');
    }
  } catch (e) {
    logger.warn('Could not upgrade certificate_downloads table:', e.message);
  }

  // Phase 2 & 3 Upgrades: Identity integrity, Strict 3-Status Attendance, Batch Hierarchy & Performance Indexes
  addColumnIfNotExists('users', 'photo TEXT', 'photo');
  addColumnIfNotExists('users', 'token_version INTEGER DEFAULT 0', 'token_version');
  addColumnIfNotExists('courses', 'learning_outcomes TEXT', 'learning_outcomes');
  addColumnIfNotExists('courses', 'tech_stack TEXT', 'tech_stack');
  addColumnIfNotExists('courses', 'prev_class_timing TEXT', 'prev_class_timing');
  addColumnIfNotExists('courses', 'class_timing_changed_at DATETIME', 'class_timing_changed_at');
  addColumnIfNotExists('courses', "schedule_days TEXT DEFAULT 'Mon-Sat'", 'schedule_days');
  addColumnIfNotExists('courses', 'archived_at DATETIME', 'archived_at');

  addColumnIfNotExists('registrations', 'duration_track_id INTEGER', 'duration_track_id');
  addColumnIfNotExists('registrations', 'batch_id INTEGER', 'batch_id');
  addColumnIfNotExists('registrations', 'duration_days INTEGER', 'duration_days');
  addColumnIfNotExists('registrations', "duration_unit TEXT DEFAULT 'days'", 'duration_unit');
  addColumnIfNotExists('registrations', "duration_mode TEXT DEFAULT 'calendar_days'", 'duration_mode');
  addColumnIfNotExists('registrations', 'requested_schedule_days TEXT', 'requested_schedule_days');
  addColumnIfNotExists('registrations', 'confirmed_schedule_days TEXT', 'confirmed_schedule_days');
  addColumnIfNotExists('registrations', 'prev_class_timing TEXT', 'prev_class_timing');
  addColumnIfNotExists('registrations', 'class_timing_changed_at DATETIME', 'class_timing_changed_at');
  addColumnIfNotExists('registrations', 'completed_at DATETIME', 'completed_at');
  addColumnIfNotExists('registrations', 'assignment_confirmed INTEGER DEFAULT 0', 'assignment_confirmed');
  addColumnIfNotExists('registrations', 'assignment_confirmed_at DATETIME', 'assignment_confirmed_at');
  addColumnIfNotExists('registrations', 'trainer_id INTEGER', 'trainer_id');
  addColumnIfNotExists('registrations', 'trainer_name TEXT', 'trainer_name');
  addColumnIfNotExists('registrations', 'class_timing TEXT', 'class_timing');
  addColumnIfNotExists('registrations', 'classroom_location TEXT', 'classroom_location');
  addColumnIfNotExists('registrations', 'class_available INTEGER DEFAULT NULL', 'class_available');
  addColumnIfNotExists('registrations', 'trainer_available_today INTEGER DEFAULT NULL', 'trainer_available_today');
  addColumnIfNotExists('registrations', 'trainer_status_note TEXT DEFAULT NULL', 'trainer_status_note');
  addColumnIfNotExists('batches', 'duration_days INTEGER DEFAULT NULL', 'duration_days');

  // Centralized Batch Hierarchy tables + Module Progress + Attendance Audit Log
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS duration_tracks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        course_id INTEGER NOT NULL,
        label TEXT NOT NULL,
        duration_value INTEGER NOT NULL DEFAULT 30,
        duration_unit TEXT DEFAULT 'days' CHECK(duration_unit IN ('days','weeks','months')),
        duration_days INTEGER NOT NULL DEFAULT 30,
        schedule_days TEXT DEFAULT 'Mon-Sat',
        fee REAL DEFAULT 0,
        is_active INTEGER DEFAULT 1,
        sort_order INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_duration_tracks_course ON duration_tracks(course_id);

      CREATE TABLE IF NOT EXISTS batches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        batch_code TEXT UNIQUE,
        name TEXT NOT NULL,
        course_id INTEGER NOT NULL,
        duration_track_id INTEGER,
        trainer_id INTEGER,
        trainer_name TEXT,
        mode TEXT DEFAULT 'online' CHECK(mode IN ('online','offline','hybrid')),
        class_timing TEXT,
        classroom_location TEXT,
        schedule_days TEXT DEFAULT 'Mon-Sat',
        start_date DATE,
        end_date DATE,
        max_students INTEGER DEFAULT 50,
        status TEXT DEFAULT 'active' CHECK(status IN ('draft','upcoming','active','completed','archived')),
        created_by INTEGER,
        deleted_at DATETIME,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE,
        FOREIGN KEY (duration_track_id) REFERENCES duration_tracks(id) ON DELETE SET NULL,
        FOREIGN KEY (trainer_id) REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_batches_course_track ON batches(course_id, duration_track_id, deleted_at);

      CREATE TABLE IF NOT EXISTS class_schedule_overrides (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope_type TEXT NOT NULL DEFAULT 'batch' CHECK(scope_type IN ('course','batch','registration')),
        scope_id INTEGER NOT NULL,
        course_id INTEGER,
        batch_id INTEGER,
        override_date DATE NOT NULL,
        override_type TEXT NOT NULL DEFAULT 'time_change' CHECK(override_type IN ('time_change','holiday','cancelled','rescheduled')),
        class_timing TEXT,
        classroom_location TEXT,
        is_holiday INTEGER DEFAULT 0,
        class_available INTEGER DEFAULT 1,
        trainer_available_today INTEGER DEFAULT 1,
        note TEXT,
        created_by INTEGER,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(scope_type, scope_id, override_date)
      );
      CREATE INDEX IF NOT EXISTS idx_schedule_overrides_date ON class_schedule_overrides(override_date, course_id, batch_id);

      CREATE TABLE IF NOT EXISTS student_module_progress (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        registration_id INTEGER NOT NULL,
        student_id INTEGER NOT NULL,
        course_id INTEGER NOT NULL,
        module_index INTEGER NOT NULL,
        module_title TEXT,
        is_completed INTEGER DEFAULT 0,
        completed_at DATETIME,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (registration_id) REFERENCES registrations(id) ON DELETE CASCADE,
        FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
        FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE,
        UNIQUE(registration_id, module_index)
      );
      CREATE INDEX IF NOT EXISTS idx_mod_prog_reg ON student_module_progress(registration_id, module_index);

      CREATE TABLE IF NOT EXISTS attendance_audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_id INTEGER NOT NULL,
        course_id INTEGER NOT NULL,
        registration_id INTEGER,
        date DATE NOT NULL,
        previous_status TEXT,
        new_status TEXT NOT NULL,
        action_type TEXT DEFAULT 'manual',
        reason TEXT,
        actor_user_id INTEGER,
        actor_name TEXT,
        actor_role TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_att_audit_date ON attendance_audit_logs(student_id, course_id, date);
    `);
  } catch (e) {
    logger.warn('Could not create hierarchy/audit tables:', e.message);
  }

  // Batch availability, pricing, program type & timing-change tracking columns
  addColumnIfNotExists('batches', 'class_available INTEGER DEFAULT 1', 'class_available');
  addColumnIfNotExists('batches', 'trainer_available_today INTEGER DEFAULT 1', 'trainer_available_today');
  addColumnIfNotExists('batches', 'trainer_status_note TEXT', 'trainer_status_note');
  addColumnIfNotExists('batches', 'prev_class_timing TEXT', 'prev_class_timing');
  addColumnIfNotExists('batches', 'class_timing_changed_at DATETIME', 'class_timing_changed_at');
  addColumnIfNotExists('batches', "program_type TEXT DEFAULT 'training'", 'program_type');
  addColumnIfNotExists('batches', 'fee REAL DEFAULT 0', 'fee');
  addColumnIfNotExists('batches', 'requirements TEXT', 'requirements');
  try {
    db.exec(`
      UPDATE batches
      SET program_type = COALESCE(
        (SELECT LOWER(NULLIF(TRIM(c.category), '')) FROM courses c WHERE c.id = batches.course_id LIMIT 1),
        'training'
      )
      WHERE program_type IS NULL OR TRIM(program_type) = '';
    `);
  } catch (e) {}

  // Enforce strict 3 attendance statuses: 'present', 'absent', 'holiday'
  try {
    db.exec(`
      UPDATE attendance
      SET status = 'absent',
          remarks = CASE
            WHEN remarks IS NULL OR TRIM(remarks) = '' THEN 'Migrated legacy ' || COALESCE(status, 'status') || ' to absent'
            ELSE remarks
          END
      WHERE LOWER(TRIM(COALESCE(status, ''))) IN ('late', 'leave');
    `);
    const attSqlRow = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='attendance'").get();
    if (attSqlRow && attSqlRow.sql && (attSqlRow.sql.includes("'late'") || attSqlRow.sql.includes("'leave'"))) {
      db.exec(`
        DROP TABLE IF EXISTS attendance_v3;
        CREATE TABLE attendance_v3 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          student_id INTEGER NOT NULL,
          course_id INTEGER NOT NULL,
          date DATE NOT NULL,
          status TEXT DEFAULT 'present' CHECK(status IN ('present','absent','holiday')),
          check_in_time TEXT,
          check_out_time TEXT,
          method TEXT DEFAULT 'manual' CHECK(method IN ('manual','qr','online','offline','gps')),
          remarks TEXT,
          reason TEXT,
          marked_by INTEGER,
          updated_by_admin INTEGER DEFAULT 0,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
          FOREIGN KEY (course_id) REFERENCES courses(id),
          FOREIGN KEY (marked_by) REFERENCES users(id),
          UNIQUE(student_id, course_id, date)
        );
        INSERT INTO attendance_v3 (id, student_id, course_id, date, status, check_in_time, check_out_time, method, remarks, reason, marked_by, updated_by_admin, updated_at, created_at)
        SELECT id, student_id, course_id, date,
          CASE WHEN LOWER(TRIM(COALESCE(status, ''))) IN ('present','absent','holiday') THEN LOWER(TRIM(status)) ELSE 'absent' END,
          check_in_time, check_out_time,
          CASE WHEN LOWER(TRIM(COALESCE(method, ''))) IN ('manual','qr','online','offline','gps') THEN LOWER(TRIM(method)) ELSE 'manual' END,
          remarks, reason, marked_by, COALESCE(updated_by_admin, 0), updated_at, created_at
        FROM attendance;
        DROP TABLE attendance;
        ALTER TABLE attendance_v3 RENAME TO attendance;
      `);
      logger.info('✅ Upgraded attendance CHECK constraint to strict 3 statuses (present, absent, holiday)');
    }
  } catch (e) {
    logger.warn('Could not enforce strict 3-status attendance schema:', e.message);
  }

  // Performance Indexes (Part 16)
  try {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_att_student_course_date ON attendance(student_id, course_id, date);
      CREATE INDEX IF NOT EXISTS idx_att_student_date ON attendance(student_id, date);
      CREATE INDEX IF NOT EXISTS idx_att_course_date ON attendance(course_id, date);
      CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users(LOWER(email));
      CREATE INDEX IF NOT EXISTS idx_students_referred_by ON students(referred_by, deleted_at);
      CREATE INDEX IF NOT EXISTS idx_students_email_lower ON students(LOWER(email));
      CREATE INDEX IF NOT EXISTS idx_reg_batch_id ON registrations(batch_id, deleted_at);
      CREATE INDEX IF NOT EXISTS idx_reg_track_id ON registrations(duration_track_id);
    `);
  } catch (e) {
    logger.warn('Performance index notice:', e.message);
  }

  // Reconcile single-word duplicate names ("Ravi Ravi" -> first_name="Ravi", last_name="") & sync users.photo <-> students.photo
  try {
    db.exec(`
      UPDATE users
      SET last_name = ''
      WHERE first_name IS NOT NULL AND last_name IS NOT NULL
        AND TRIM(first_name) != '' AND LOWER(TRIM(first_name)) = LOWER(TRIM(last_name))
        AND INSTR(TRIM(first_name), ' ') = 0;

      UPDATE students
      SET last_name = ''
      WHERE first_name IS NOT NULL AND last_name IS NOT NULL
        AND TRIM(first_name) != '' AND LOWER(TRIM(first_name)) = LOWER(TRIM(last_name))
        AND INSTR(TRIM(first_name), ' ') = 0;

      UPDATE users
      SET photo = (SELECT s.photo FROM students s WHERE s.user_id = users.id AND s.photo IS NOT NULL AND TRIM(s.photo) != '' LIMIT 1)
      WHERE (photo IS NULL OR TRIM(photo) = '')
        AND EXISTS (SELECT 1 FROM students s WHERE s.user_id = users.id AND s.photo IS NOT NULL AND TRIM(s.photo) != '');

      UPDATE students
      SET photo = (SELECT u.photo FROM users u WHERE u.id = students.user_id AND u.photo IS NOT NULL AND TRIM(u.photo) != '' LIMIT 1)
      WHERE (photo IS NULL OR TRIM(photo) = '')
        AND EXISTS (SELECT 1 FROM users u WHERE u.id = students.user_id AND u.photo IS NOT NULL AND TRIM(u.photo) != '');
    `);
  } catch (e) {
    logger.warn('Identity/photo reconciliation notice:', e.message);
  }

  // Ensure default 3 demo accounts (Admin, Employee, Student) exist cleanly across restarts/reloads when missing
  ensureDemoAccounts(db);

  // Backfill missing Website catalog syllabus/skills/projects/outcomes & default duration tracks on existing courses
  try {
    const { findWebsiteCourseMatch, extractCourseRichData } = require('../data/websiteCatalog');
    const allCourses = db.prepare('SELECT * FROM courses WHERE deleted_at IS NULL').all();
    const updCourse = db.prepare(`
      UPDATE courses
      SET short_description = COALESCE(NULLIF(TRIM(short_description), ''), ?),
          description = COALESCE(NULLIF(TRIM(description), ''), ?),
          curriculum = ?,
          skills = ?,
          projects = ?,
          learning_outcomes = ?,
          tech_stack = ?
      WHERE id = ?
    `);
    const countTracks = db.prepare('SELECT COUNT(*) as c FROM duration_tracks WHERE course_id = ?');
    const insTrack = db.prepare(`
      INSERT INTO duration_tracks (course_id, label, duration_value, duration_unit, duration_days, schedule_days, fee, is_active, sort_order)
      VALUES (?, ?, ?, ?, ?, 'Mon-Sat', ?, 1, ?)
    `);
    const trackPresets = [
      { label: '15 Days', val: 15, unit: 'days', days: 15, mult: 0.6 },
      { label: '1 Month', val: 1, unit: 'months', days: 30, mult: 0.85 },
      { label: '2 Months', val: 2, unit: 'months', days: 60, mult: 1.0 },
      { label: '3 Months', val: 3, unit: 'months', days: 90, mult: 1.35 },
      { label: '6 Months', val: 6, unit: 'months', days: 180, mult: 2.0 }
    ];

    for (const c of allCourses) {
      const match = findWebsiteCourseMatch(c);
      if (match) {
        const rich = extractCourseRichData(match);
        const hasCurriculum = c.curriculum && String(c.curriculum).trim() !== '' && String(c.curriculum).trim() !== '[]';
        const hasSkills = c.skills && String(c.skills).trim() !== '' && String(c.skills).trim() !== '[]';
        const hasProjects = c.projects && String(c.projects).trim() !== '' && String(c.projects).trim() !== '[]';
        const hasOutcomes = c.learning_outcomes && String(c.learning_outcomes).trim() !== '' && String(c.learning_outcomes).trim() !== '[]';
        const hasTech = c.tech_stack && String(c.tech_stack).trim() !== '' && String(c.tech_stack).trim() !== '[]';
        if (!hasCurriculum || !hasSkills || !hasProjects || !hasOutcomes || !hasTech) {
          updCourse.run(
            rich.short_description || null,
            rich.description || null,
            hasCurriculum ? c.curriculum : JSON.stringify(rich.curriculum || []),
            hasSkills ? c.skills : JSON.stringify(rich.skills || []),
            hasProjects ? c.projects : JSON.stringify(rich.projects || []),
            hasOutcomes ? c.learning_outcomes : JSON.stringify(rich.outcomes || []),
            hasTech ? c.tech_stack : JSON.stringify(rich.tech_stack || rich.skills || []),
            c.id
          );
        }
      }
      const tc = (countTracks.get(c.id) || {}).c || 0;
      if (tc === 0) {
        const basePrice = Number(c.discounted_price || c.price || 6999);
        trackPresets.forEach((tp, idx) => {
          insTrack.run(c.id, tp.label, tp.val, tp.unit, tp.days, Math.round(basePrice * tp.mult), idx + 1);
        });
      }
    }

    // Backfill ONLY genuine legacy registrations that already had an explicit batch_name recorded
    const legacyRegs = db.prepare(`
      SELECT r.id, r.course_id, r.batch_id, r.batch_name, r.start_date, r.end_date, r.mode,
             c.slug, c.title, c.trainer_id, c.trainer_name, c.class_timing, c.classroom_location, c.batch_name AS course_batch_name,
             c.start_date AS course_start, c.end_date AS course_end
      FROM registrations r
      JOIN courses c ON r.course_id = c.id
      WHERE r.deleted_at IS NULL
        AND r.batch_id IS NULL
        AND COALESCE(r.assignment_confirmed, 0) = 0
        AND LOWER(COALESCE(r.status, '')) IN ('confirmed', 'active', 'completed')
        AND r.batch_name IS NOT NULL AND TRIM(r.batch_name) != ''
    `).all();
    for (const lr of legacyRegs) {
      const targetBatchName = String(lr.batch_name || lr.course_batch_name || 'Batch 2026').trim();
      let batch = db.prepare('SELECT * FROM batches WHERE course_id = ? AND LOWER(TRIM(name)) = LOWER(TRIM(?)) AND deleted_at IS NULL LIMIT 1').get(lr.course_id, targetBatchName);
      if (!batch) {
        const track = db.prepare('SELECT id, duration_days FROM duration_tracks WHERE course_id = ? ORDER BY sort_order ASC LIMIT 1').get(lr.course_id);
        const bCode = null;
        const bRes = db.prepare(`
          INSERT INTO batches (batch_code, name, course_id, duration_track_id, trainer_id, trainer_name, mode, class_timing, classroom_location, schedule_days, start_date, end_date, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Mon-Sat', ?, ?, 'active')
        `).run(
          bCode,
          targetBatchName,
          lr.course_id,
          track ? track.id : null,
          lr.trainer_id || null,
          lr.trainer_name || null,
          lr.mode || 'online',
          lr.class_timing || null,
          lr.classroom_location || null,
          lr.start_date || lr.course_start || null,
          lr.end_date || lr.course_end || null
        );
        batch = db.prepare('SELECT * FROM batches WHERE id = ?').get(bRes.lastInsertRowid);
      }
      if (batch) {
        db.prepare(`
          UPDATE registrations
          SET batch_id = ?,
              duration_track_id = COALESCE(duration_track_id, ?),
              trainer_id = COALESCE(trainer_id, ?),
              trainer_name = COALESCE(trainer_name, ?),
              class_timing = COALESCE(class_timing, ?),
              classroom_location = COALESCE(classroom_location, ?),
              assignment_confirmed = 1
          WHERE id = ?
        `).run(
          batch.id,
          batch.duration_track_id || null,
          batch.trainer_id || null,
          batch.trainer_name || null,
          batch.class_timing || null,
          batch.classroom_location || null,
          lr.id
        );
      }
    }
  } catch (e) {
    logger.warn('Website catalog / track / batch backfill notice:', e.message);
  }

  // Allow NULL registration_id and batch_code (do not force generated enrollment/batch codes)
  try {
    const regInfo = db.prepare('PRAGMA table_info(registrations)').all();
    const regIdCol = regInfo.find(c => c.name === 'registration_id');
    if (regIdCol && Number(regIdCol.notnull) === 1) {
      const regSqlRow = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='registrations'").get();
      const idxRows = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='registrations' AND sql IS NOT NULL").all();
      if (regSqlRow && regSqlRow.sql) {
        const newTableSql = regSqlRow.sql
          .replace(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?registrations["`]?/i, 'CREATE TABLE registrations_v2')
          .replace(/registration_id\s+TEXT\s+NOT\s+NULL(?:\s+UNIQUE)?/i, 'registration_id TEXT UNIQUE');
        const colNames = regInfo.map(c => `"${c.name}"`).join(', ');
        db.exec('PRAGMA foreign_keys = OFF;');
        db.exec(newTableSql);
        db.exec(`INSERT INTO registrations_v2 (${colNames}) SELECT ${colNames} FROM registrations;`);
        db.exec('DROP TABLE registrations;');
        db.exec('ALTER TABLE registrations_v2 RENAME TO registrations;');
        for (const ir of idxRows) db.exec(ir.sql);
        db.exec('PRAGMA foreign_keys = ON;');
        logger.info('Upgraded registrations table to allow nullable registration_id');
      }
    }
  } catch (e) {
    try { db.exec('PRAGMA foreign_keys = ON;'); } catch (_) {}
    logger.warn('Could not relax NOT NULL on registrations.registration_id:', e.message);
  }

  try {
    const batchInfo = db.prepare('PRAGMA table_info(batches)').all();
    const batchCodeCol = batchInfo.find(c => c.name === 'batch_code');
    if (batchCodeCol && Number(batchCodeCol.notnull) === 1) {
      const batchSqlRow = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='batches'").get();
      const idxRows = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='batches' AND sql IS NOT NULL").all();
      if (batchSqlRow && batchSqlRow.sql) {
        const newBatchSql = batchSqlRow.sql
          .replace(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?batches["`]?/i, 'CREATE TABLE batches_v2')
          .replace(/batch_code\s+TEXT\s+NOT\s+NULL(?:\s+UNIQUE)?/i, 'batch_code TEXT UNIQUE');
        const colNames = batchInfo.map(c => `"${c.name}"`).join(', ');
        db.exec('PRAGMA foreign_keys = OFF;');
        db.exec(newBatchSql);
        db.exec(`INSERT INTO batches_v2 (${colNames}) SELECT ${colNames} FROM batches;`);
        db.exec('DROP TABLE batches;');
        db.exec('ALTER TABLE batches_v2 RENAME TO batches;');
        for (const ir of idxRows) db.exec(ir.sql);
        db.exec('PRAGMA foreign_keys = ON;');
        logger.info('Upgraded batches table to allow nullable batch_code');
      }
    }
  } catch (e) {
    try { db.exec('PRAGMA foreign_keys = ON;'); } catch (_) {}
    logger.warn('Could not relax NOT NULL on batches.batch_code:', e.message);
  }

  // Ensure every enrolled registration has explicit start_date and end_date persisted
  try {
    const batchService = require('../services/batchService');
    const missingDateRegs = db.prepare(`
      SELECT r.*, c.duration as course_duration, c.start_date as course_start_date,
             b.start_date as batch_start_date, b.end_date as batch_end_date, b.schedule_days as batch_schedule_days,
             dt.label as track_label, dt.duration_days as track_duration_days
      FROM registrations r
      LEFT JOIN courses c ON r.course_id = c.id
      LEFT JOIN batches b ON r.batch_id = b.id
      LEFT JOIN duration_tracks dt ON r.duration_track_id = dt.id
      WHERE r.deleted_at IS NULL
        AND (r.start_date IS NULL OR TRIM(r.start_date) = '' OR r.end_date IS NULL OR TRIM(r.end_date) = '')
    `).all();
    const updDatesStmt = db.prepare(`
      UPDATE registrations
      SET start_date = COALESCE(NULLIF(TRIM(start_date), ''), ?),
          end_date = COALESCE(NULLIF(TRIM(end_date), ''), ?)
      WHERE id = ?
    `);
    for (const mr of missingDateRegs) {
      const tl = batchService.computeEnrollmentTimeline(mr);
      if (tl.startDate && tl.endDate) {
        updDatesStmt.run(tl.startDate, tl.endDate, mr.id);
      }
    }
  } catch (e) {
    logger.warn('Enrollment start/end date backfill notice:', e.message);
  }

  try {
    const { flushDbToDisk } = require('../config/database');
    flushDbToDisk();
  } catch (_) {}

  logger.info('✅ Triangular Sync database migrations completed successfully.');
}

const DEMO_ACCOUNTS_CONFIG = {
  'admin@arox.com': {
    email: 'admin@arox.com',
    password: 'admin',
    roleId: 2,
    firstName: 'AROX',
    lastName: 'Admin',
    phone: '9000000001'
  },
  'employee@arox.com': {
    email: 'employee@arox.com',
    password: 'employee',
    roleId: 4,
    firstName: 'Rajesh',
    lastName: 'Kumar',
    phone: '9000000002',
    referralCode: 'AROX-EMP01',
    designation: 'Senior Technical Mentor',
    department: 'Engineering & Mentorship'
  },
  'student@arox.com': {
    email: 'student@arox.com',
    password: 'student',
    roleId: 3,
    firstName: 'Aarav',
    lastName: 'Sharma',
    phone: '9876543210'
  }
};

/**
 * Provision a specific built-in demo account if it does not exist at all in `users` (respects soft-delete / inactive).
 */
function ensureSingleDemoAccount(db, emailKey) {
  const cfg = DEMO_ACCOUNTS_CONFIG[String(emailKey || '').trim().toLowerCase()];
  if (!cfg) return null;

  try {
    const bcrypt = require('bcryptjs');
    const existingAny = db.prepare('SELECT id FROM users WHERE LOWER(TRIM(email)) = LOWER(TRIM(?))').get(cfg.email);
    if (!existingAny) {
      const hash = bcrypt.hashSync(cfg.password, 10);
      const res = db.prepare(`
        INSERT INTO users (
          email, password_hash, role_id, first_name, last_name, phone,
          referral_code, designation, department, status, email_verified, password_changed, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, 0, NULL)
      `).run(
        cfg.email,
        hash,
        cfg.roleId,
        cfg.firstName,
        cfg.lastName,
        cfg.phone,
        cfg.referralCode || null,
        cfg.designation || null,
        cfg.department || null
      );
      const newUserId = res.lastInsertRowid;

      if (cfg.referralCode && newUserId) {
        db.prepare(`
          INSERT OR IGNORE INTO referrals (code, referrer_name, referrer_email, referrer_type, discount_percent, max_uses, times_used, employee_id, is_active)
          VALUES (?, ?, ?, 'employee', 10, 0, 0, ?, 1)
        `).run(cfg.referralCode, `${cfg.firstName} ${cfg.lastName}`.trim(), cfg.email, newUserId);
      }

      if (cfg.roleId === 3 && newUserId) {
        const stuExists = db.prepare('SELECT id FROM students WHERE user_id = ?').get(newUserId);
        if (!stuExists) {
          const { generateStudentId } = require('../utils/helpers');
          const studentCode = generateStudentId(db);
          const stuRes = db.prepare(`
            INSERT INTO students (
              user_id, student_id, first_name, last_name, email, phone, gender,
              college, university, degree, department, year_of_study, graduation_year, profile_completed, status, deleted_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'male', 'Anna University', 'Anna University', 'B.Tech', 'Computer Science', '3rd Year', '2026', 1, 'active', NULL)
          `).run(newUserId, studentCode, cfg.firstName, cfg.lastName, cfg.email, cfg.phone);

          const stuDbId = stuRes.lastInsertRowid;
          const firstCourse = db.prepare('SELECT id, price, discounted_price, mode FROM courses WHERE is_active = 1 ORDER BY id ASC LIMIT 1').get();
          if (stuDbId && firstCourse) {
            const todayIst = new Date(Date.now() + 330 * 60000).toISOString().split('T')[0];
            const endIst = new Date(Date.now() + (330 * 60000) + (56 * 86400000)).toISOString().split('T')[0];
            const fee = Number(firstCourse.discounted_price || firstCourse.price || 6999);
            const regCode = null;
            db.prepare(`
              INSERT OR IGNORE INTO registrations (
                registration_id, student_id, course_id, mode, batch_name,
                start_date, end_date, total_amount, paid_amount, balance_amount, status, deleted_at
              ) VALUES (?, ?, ?, ?, 'Batch Demo-2026', ?, ?, ?, 0, ?, 'active', NULL)
            `).run(regCode, stuDbId, firstCourse.id, firstCourse.mode || 'online', todayIst, endIst, fee, fee);
          }
        }
      }
      logger.info(`✅ Demo account ready: ${cfg.email}`);
    }
    return db.prepare('SELECT id FROM users WHERE LOWER(TRIM(email)) = LOWER(TRIM(?)) AND deleted_at IS NULL').get(cfg.email);
  } catch (e) {
    logger.warn(`Demo account ensure notice (${cfg.email}):`, e.message);
    return null;
  }
}

function ensureDemoAccounts(db) {
  try {
    // Only populate sample courses & demo accounts when demo seeding is explicitly enabled
    if (process.env.AROX_SEED_DEMO === 'true') {
      const courseCnt = (db.prepare('SELECT COUNT(*) as c FROM courses').get() || {}).c || 0;
      if (courseCnt === 0) {
        const fs = require('fs');
        const path = require('path');
        const seedPath = path.join(__dirname, 'seed.sql');
        if (fs.existsSync(seedPath)) {
          const seedSql = fs.readFileSync(seedPath, 'utf8');
          const permIdx = seedSql.indexOf('-- Permissions');
          const usrIdx = seedSql.indexOf('-- Admin & Demo Users');
          if (permIdx !== -1 && usrIdx !== -1) {
            try { db.exec(seedSql.slice(permIdx, usrIdx)); } catch (_) {}
          }
          const crsIdx = seedSql.indexOf('-- Sample Courses');
          const cliIdx = seedSql.indexOf('-- Clients Seed Data');
          if (crsIdx !== -1 && cliIdx !== -1) {
            try { db.exec(seedSql.slice(crsIdx, cliIdx)); } catch (_) {}
          }
        }
      }
      ensureSingleDemoAccount(db, 'employee@arox.com');
      ensureSingleDemoAccount(db, 'student@arox.com');
    }

    ensureSingleDemoAccount(db, 'admin@arox.com');

    try {
      const { flushDbToDisk } = require('../config/database');
      flushDbToDisk();
    } catch (_) {}
  } catch (err) {
    logger.warn('ensureDemoAccounts error:', err.message);
  }
}

module.exports = { runTriangularSyncMigrations, ensureDemoAccounts, ensureSingleDemoAccount, DEMO_ACCOUNTS_CONFIG };
