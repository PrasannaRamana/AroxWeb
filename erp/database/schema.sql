-- ============================================
-- AROX ERP Database Schema
-- PostgreSQL-compatible (running on SQLite)
-- ============================================

-- Roles & Permissions
CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS permissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  module TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id INTEGER NOT NULL,
  permission_id INTEGER NOT NULL,
  PRIMARY KEY (role_id, permission_id),
  FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
  FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
);

-- Users (authentication)
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role_id INTEGER NOT NULL DEFAULT 3,
  first_name TEXT,
  last_name TEXT,
  phone TEXT,
  referral_code TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive','suspended','pending')),
  email_verified INTEGER DEFAULT 0,
  verification_token TEXT,
  reset_token TEXT,
  reset_token_expires DATETIME,
  last_login DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (role_id) REFERENCES roles(id)
);

-- Students
CREATE TABLE IF NOT EXISTS students (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER UNIQUE,
  student_id TEXT NOT NULL UNIQUE,
  photo TEXT,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  gender TEXT CHECK(gender IN ('male','female','other')),
  dob DATE,
  address TEXT,
  city TEXT,
  state TEXT,
  pincode TEXT,
  -- College info
  college TEXT,
  university TEXT,
  degree TEXT,
  department TEXT,
  year_of_study TEXT,
  graduation_year TEXT,
  roll_number TEXT,
  referred_by INTEGER,
  referral_code TEXT,
  -- Status
  status TEXT DEFAULT 'active' CHECK(status IN ('active','inactive','completed','dropped')),
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

-- Courses
CREATE TABLE IF NOT EXISTS courses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  short_description TEXT,
  description TEXT,
  category TEXT NOT NULL DEFAULT 'training',
  image TEXT,
  duration TEXT NOT NULL,
  duration_weeks INTEGER DEFAULT 0,
  price REAL NOT NULL DEFAULT 0,
  discounted_price REAL,
  mode TEXT DEFAULT 'online' CHECK(mode IN ('online','offline','hybrid')),
  level TEXT DEFAULT 'beginner' CHECK(level IN ('beginner','intermediate','advanced')),
  has_certificate INTEGER DEFAULT 1,
  certificate_type TEXT DEFAULT 'completion',
  rating REAL DEFAULT 4.5,
  total_reviews INTEGER DEFAULT 0,
  total_enrolled INTEGER DEFAULT 0,
  max_students INTEGER DEFAULT 50,
  curriculum TEXT, -- JSON string
  skills TEXT, -- JSON string (array of skill names)
  projects TEXT, -- JSON string (array of project objects)
  prerequisites TEXT,
  faqs TEXT, -- JSON string
  trainer_name TEXT,
  trainer_title TEXT,
  trainer_bio TEXT,
  trainer_photo TEXT,
  class_timing TEXT,
  prev_class_timing TEXT,
  class_timing_changed_at DATETIME,
  schedule_days TEXT DEFAULT 'Mon-Sat',
  class_available INTEGER DEFAULT 1,
  trainer_available_today INTEGER DEFAULT 1,
  trainer_status_note TEXT,
  classroom_location TEXT,
  status TEXT DEFAULT 'active',
  archived_at DATETIME,
  is_active INTEGER DEFAULT 1,
  is_featured INTEGER DEFAULT 0,
  sort_order INTEGER DEFAULT 0,
  start_date DATE,
  end_date DATE,
  batch_name TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Internships (linked to courses)
CREATE TABLE IF NOT EXISTS internships (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  company TEXT DEFAULT 'AROX Tech',
  description TEXT,
  image TEXT,
  domain TEXT,
  duration TEXT NOT NULL,
  stipend TEXT,
  mode TEXT DEFAULT 'online' CHECK(mode IN ('online','offline','hybrid')),
  has_certificate INTEGER DEFAULT 1,
  has_letter INTEGER DEFAULT 1,
  rating REAL DEFAULT 4.5,
  total_enrolled INTEGER DEFAULT 0,
  is_active INTEGER DEFAULT 1,
  is_featured INTEGER DEFAULT 0,
  sort_order INTEGER DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
);

-- Registrations (enrollment)
CREATE TABLE IF NOT EXISTS registrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  registration_id TEXT NOT NULL UNIQUE,
  student_id INTEGER NOT NULL,
  course_id INTEGER NOT NULL,
  internship_id INTEGER,
  program_type TEXT DEFAULT 'training',
  duration_track_id INTEGER,
  duration_days INTEGER,
  duration_unit TEXT DEFAULT 'days',
  duration_mode TEXT DEFAULT 'calendar_days',
  requested_schedule_days TEXT,
  confirmed_schedule_days TEXT,
  batch_id INTEGER,
  batch_name TEXT,
  assignment_confirmed INTEGER DEFAULT 0,
  assignment_confirmed_at DATETIME,
  trainer_id INTEGER,
  trainer_name TEXT,
  class_timing TEXT,
  prev_class_timing TEXT,
  class_timing_changed_at DATETIME,
  classroom_location TEXT,
  start_date DATE,
  end_date DATE,
  completed_at DATETIME,
  mode TEXT,
  status TEXT DEFAULT 'pending' CHECK(status IN ('pending','confirmed','active','completed','cancelled','dropped')),
  payment_plan TEXT DEFAULT 'full' CHECK(payment_plan IN ('full','advance')),
  total_amount REAL NOT NULL DEFAULT 0,
  paid_amount REAL NOT NULL DEFAULT 0,
  balance_amount REAL NOT NULL DEFAULT 0,
  coupon_code TEXT,
  referral_code TEXT,
  referred_by INTEGER,
  discount_amount REAL DEFAULT 0,
  gst_amount REAL DEFAULT 0,
  offer_letter_generated INTEGER DEFAULT 0,
  offer_letter_path TEXT,
  notes TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  FOREIGN KEY (course_id) REFERENCES courses(id),
  FOREIGN KEY (internship_id) REFERENCES internships(id)
);

-- Payments
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payment_id TEXT NOT NULL UNIQUE,
  registration_id INTEGER NOT NULL,
  student_id INTEGER NOT NULL,
  amount REAL NOT NULL,
  gst_amount REAL DEFAULT 0,
  total_amount REAL NOT NULL,
  payment_method TEXT CHECK(payment_method IN ('upi','card','netbanking','cash','cheque','other')),
  payment_type TEXT DEFAULT 'full' CHECK(payment_type IN ('full','advance','balance','refund')),
  transaction_id TEXT,
  status TEXT DEFAULT 'pending' CHECK(status IN ('pending','processing','completed','failed','refunded')),
  invoice_number TEXT,
  invoice_path TEXT,
  receipt_path TEXT,
  notes TEXT,
  paid_at DATETIME,
  parent_transaction_id INTEGER,
  entry_type TEXT DEFAULT 'payment',
  reversed_payment_id INTEGER,
  allocation_group_id TEXT,
  reason TEXT,
  created_by INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (registration_id) REFERENCES registrations(id) ON DELETE CASCADE,
  FOREIGN KEY (student_id) REFERENCES students(id)
);

-- Attendance
CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL,
  course_id INTEGER NOT NULL,
  date DATE NOT NULL,
  status TEXT DEFAULT 'present' CHECK(status IN ('present','absent','holiday')),
  check_in_time TEXT,
  check_out_time TEXT,
  method TEXT DEFAULT 'manual' CHECK(method IN ('manual','qr','online','offline','gps')),
  remarks TEXT,
  marked_by INTEGER,
  updated_by_admin INTEGER DEFAULT 0,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  FOREIGN KEY (course_id) REFERENCES courses(id),
  FOREIGN KEY (marked_by) REFERENCES users(id),
  UNIQUE(student_id, course_id, date)
);

-- Assignments
CREATE TABLE IF NOT EXISTS assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  instructions TEXT,
  due_date DATETIME,
  max_marks INTEGER DEFAULT 100,
  attachment_path TEXT,
  is_active INTEGER DEFAULT 1,
  created_by INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS assignment_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assignment_id INTEGER NOT NULL,
  student_id INTEGER NOT NULL,
  submission_path TEXT,
  submission_text TEXT,
  marks INTEGER,
  feedback TEXT,
  status TEXT DEFAULT 'submitted' CHECK(status IN ('submitted','reviewed','graded','resubmit')),
  submitted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  graded_at DATETIME,
  graded_by INTEGER,
  FOREIGN KEY (assignment_id) REFERENCES assignments(id) ON DELETE CASCADE,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  FOREIGN KEY (graded_by) REFERENCES users(id),
  UNIQUE(assignment_id, student_id)
);

-- Projects
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  requirements TEXT,
  due_date DATETIME,
  max_marks INTEGER DEFAULT 100,
  is_active INTEGER DEFAULT 1,
  created_by INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS project_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  student_id INTEGER NOT NULL,
  title TEXT,
  description TEXT,
  file_path TEXT,
  github_link TEXT,
  demo_link TEXT,
  marks INTEGER,
  feedback TEXT,
  status TEXT DEFAULT 'submitted' CHECK(status IN ('submitted','under_review','approved','rejected','resubmit')),
  submitted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  reviewed_at DATETIME,
  reviewed_by INTEGER,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  FOREIGN KEY (reviewed_by) REFERENCES users(id),
  UNIQUE(project_id, student_id)
);

-- Templates
CREATE TABLE IF NOT EXISTS templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('certificate','offer_letter','invoice','receipt')),
  content TEXT, -- HTML template content
  variables TEXT, -- JSON string of available variables
  is_default INTEGER DEFAULT 0,
  is_active INTEGER DEFAULT 1,
  created_by INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (created_by) REFERENCES users(id)
);

-- Certificates
CREATE TABLE IF NOT EXISTS certificates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  certificate_id TEXT NOT NULL UNIQUE,
  student_id INTEGER NOT NULL,
  course_id INTEGER NOT NULL,
  registration_id INTEGER,
  type TEXT DEFAULT 'completion' CHECK(type IN ('offer_letter','completion','internship','attendance','project','excellence')),
  template_id INTEGER,
  title TEXT,
  issue_date DATE DEFAULT CURRENT_DATE,
  expiry_date DATE,
  qr_code TEXT,
  file_path TEXT,
  verification_url TEXT,
  status TEXT DEFAULT 'generated' CHECK(status IN ('draft','generated','issued','revoked')),
  generated_by INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  FOREIGN KEY (course_id) REFERENCES courses(id),
  FOREIGN KEY (registration_id) REFERENCES registrations(id),
  FOREIGN KEY (template_id) REFERENCES templates(id),
  FOREIGN KEY (generated_by) REFERENCES users(id)
);

-- Notifications
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  type TEXT NOT NULL CHECK(type IN ('email','sms','push','whatsapp','system')),
  channel TEXT DEFAULT 'system',
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  data TEXT, -- JSON
  is_read INTEGER DEFAULT 0,
  sent_at DATETIME,
  read_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Activity Logs
CREATE TABLE IF NOT EXISTS activity_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  action TEXT NOT NULL,
  module TEXT,
  entity_type TEXT,
  entity_id INTEGER,
  description TEXT,
  ip_address TEXT,
  user_agent TEXT,
  metadata TEXT, -- JSON
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

-- Coupons
CREATE TABLE IF NOT EXISTS coupons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  description TEXT,
  discount_type TEXT DEFAULT 'percentage' CHECK(discount_type IN ('percentage','fixed')),
  discount_value REAL NOT NULL,
  min_amount REAL DEFAULT 0,
  max_discount REAL,
  usage_limit INTEGER DEFAULT 1,
  used_count INTEGER DEFAULT 0,
  valid_from DATE,
  valid_until DATE,
  is_active INTEGER DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Contact Messages
CREATE TABLE IF NOT EXISTS contact_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT DEFAULT 'new' CHECK(status IN ('new','read','replied','archived')),
  replied_at DATETIME,
  replied_by INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (replied_by) REFERENCES users(id)
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role_id);
CREATE INDEX IF NOT EXISTS idx_students_user_id ON students(user_id);
CREATE INDEX IF NOT EXISTS idx_students_student_id ON students(student_id);
CREATE INDEX IF NOT EXISTS idx_courses_slug ON courses(slug);
CREATE INDEX IF NOT EXISTS idx_courses_category ON courses(category);
CREATE INDEX IF NOT EXISTS idx_internships_slug ON internships(slug);
CREATE INDEX IF NOT EXISTS idx_registrations_student ON registrations(student_id);
CREATE INDEX IF NOT EXISTS idx_registrations_course ON registrations(course_id);
CREATE INDEX IF NOT EXISTS idx_payments_registration ON payments(registration_id);
CREATE INDEX IF NOT EXISTS idx_payments_student ON payments(student_id);
CREATE INDEX IF NOT EXISTS idx_attendance_student_date ON attendance(student_id, date);
CREATE INDEX IF NOT EXISTS idx_certificates_student ON certificates(student_id);
CREATE INDEX IF NOT EXISTS idx_certificates_certificate_id ON certificates(certificate_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id);
CREATE INDEX IF NOT EXISTS idx_activity_logs_user ON activity_logs(user_id);

-- Certificate downloads logging for single-download constraint
CREATE TABLE IF NOT EXISTS certificate_downloads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL,
  document_type TEXT NOT NULL,
  downloaded_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(student_id, document_type)
);
CREATE INDEX IF NOT EXISTS idx_cert_downloads_student ON certificate_downloads(student_id);

-- ============================================
-- EMPLOYEE & CRM MODULE TABLES
-- ============================================

-- Clients (Companies, Colleges, Institutions, Organizations)
CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_code TEXT UNIQUE,
  company_name TEXT NOT NULL,
  contact_person TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  industry TEXT DEFAULT 'IT & Software',
  location TEXT DEFAULT 'Chennai',
  company_size TEXT DEFAULT '11-50',
  website TEXT,
  requirements TEXT,
  status TEXT DEFAULT 'prospect' CHECK(status IN ('prospect','contacted','partner','closed')),
  assigned_to INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL
);

-- Leads (Sales / Corporate Training / College Tie-up deals)
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id TEXT NOT NULL UNIQUE,
  client_id INTEGER,
  title TEXT NOT NULL,
  contact_name TEXT NOT NULL,
  company_name TEXT,
  email TEXT,
  phone TEXT,
  source TEXT DEFAULT 'inbound' CHECK(source IN ('website','linkedin','cold_outreach','referral','event','inbound','other')),
  stage TEXT DEFAULT 'new' CHECK(stage IN ('new','contacted','discussion','proposal','won','lost')),
  priority TEXT DEFAULT 'medium' CHECK(priority IN ('high','medium','low')),
  deal_value REAL DEFAULT 0,
  expected_close_date DATE,
  assigned_to INTEGER,
  notes TEXT,
  next_followup_date DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE SET NULL,
  FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL
);

-- Follow-ups (Calls, Meetings, Demos, Visits)
CREATE TABLE IF NOT EXISTS follow_ups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id INTEGER,
  client_id INTEGER,
  employee_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  type TEXT DEFAULT 'phone_call' CHECK(type IN ('phone_call','video_meeting','in_person','email','demo')),
  scheduled_at DATETIME NOT NULL,
  status TEXT DEFAULT 'scheduled' CHECK(status IN ('scheduled','completed','cancelled','rescheduled')),
  notes TEXT,
  outcome TEXT CHECK(outcome IN ('interested','callback_requested','proposal_requested','not_interested','converted',NULL)),
  completed_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE,
  FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE SET NULL,
  FOREIGN KEY (employee_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Employee Tasks
CREATE TABLE IF NOT EXISTS employee_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT,
  assigned_to INTEGER NOT NULL,
  assigned_by INTEGER,
  batch_group_id TEXT,
  assigned_by_name TEXT,
  lead_id INTEGER,
  priority TEXT DEFAULT 'medium' CHECK(priority IN ('high','medium','low')),
  status TEXT DEFAULT 'todo' CHECK(status IN ('todo','in_progress','review','completed')),
  category TEXT DEFAULT 'client_outreach' CHECK(category IN ('client_outreach','lead_qualification','follow_up','meeting','documentation','other')),
  due_date DATE,
  completed_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (assigned_by) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE SET NULL
);

-- Employee Performance Targets & KPIs
CREATE TABLE IF NOT EXISTS employee_targets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL,
  month INTEGER NOT NULL,
  year INTEGER NOT NULL,
  leads_target INTEGER DEFAULT 30,
  revenue_target REAL DEFAULT 200000,
  followups_target INTEGER DEFAULT 80,
  rating REAL DEFAULT 4.5,
  manager_feedback TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (employee_id) REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE(employee_id, month, year)
);

CREATE INDEX IF NOT EXISTS idx_clients_status ON clients(status);
CREATE INDEX IF NOT EXISTS idx_clients_assigned ON clients(assigned_to);
CREATE INDEX IF NOT EXISTS idx_leads_stage ON leads(stage);
CREATE INDEX IF NOT EXISTS idx_leads_assigned ON leads(assigned_to);
CREATE INDEX IF NOT EXISTS idx_followups_employee ON follow_ups(employee_id);
CREATE INDEX IF NOT EXISTS idx_followups_scheduled ON follow_ups(scheduled_at);
CREATE INDEX IF NOT EXISTS idx_employee_tasks_assigned ON employee_tasks(assigned_to);

-- Employee Work Proofs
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
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (employee_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (task_id) REFERENCES employee_tasks(id) ON DELETE SET NULL,
  FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_employee_proofs_emp ON employee_proofs(employee_id);

