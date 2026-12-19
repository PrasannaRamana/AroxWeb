# AROX Tech — Website & Integrated ERP Platform

Unified **Node.js + Express + EJS + SQLite (`sql.js`)** platform serving the AROX Tech marketing website alongside the **Admin**, **Employee**, and **Student** ERP portals, REST APIs, real-time triangular synchronization, and credential/document generators.

---

## Architecture Overview

The application runs as a single unified Express server (`app.js` → `server.js`). Static marketing pages and assets are served immediately without waiting for database initialization, while ERP portals (`/admin`, `/employee`, `/student`), APIs (`/api/*`), and certificate verification (`/verify-certificate`) pass through a lazy database initialization & migration guard (`ensureDatabase()`).

```mermaid
flowchart TB
    Client["Browser / Mobile Clients<br/>(Website, Admin, Employee, Student)"]

    subgraph Express["Unified Express Server (app.js -> server.js)"]
        Static["Static Website & Protected Assets<br/>/*.html, /css, /js, /assets, /images, /service-video<br/>/syllabus (Auth-Gated), /cert, /attendance, /offerletter, /project"]
        DbGuard["Lazy DB Guard (ensureDatabase)<br/>on /api, /admin, /employee, /student, /verify-certificate"]
        Auth["Contextual JWT & RBAC Middleware<br/>(admin_token, employee_token, student_token, Bearer)"]
        WebPortals["EJS Portal Routes (erp/routes/web/)<br/>/admin/*, /employee/*, /student/*"]
        ApiRoutes["REST API Routes (erp/routes/api/)<br/>auth, courses, registrations, payments, certificates,<br/>student, admin, employee, referrals, reviews, call-reports, notifications"]
        Sync["Triangular Sync Service (syncService.js)<br/>SSE (/api/sync/events) + Polling (/api/sync/status)"]
        Reconciler["Background Reconciler (reconcilerScheduler.js)<br/>5-min IST Attendance & Enrollment Cycle"]
    end

    subgraph Data["Persistence & Services"]
        SQLite[("SQLite via sql.js (WASM)<br/>erp/database/arox.sqlite")]
        Uploads["File Storage (storageService.js)<br/>erp/public/uploads/ (or tmp on serverless)"]
        Docs["PDF & QR Services<br/>pdfService.js, certificateService.js, qrGenerator.js"]
        Catalog["Website Catalog Sync<br/>websiteCatalog.js <-> js/courses-detail-data.js"]
    end

    Client --> Static
    Client --> DbGuard
    DbGuard --> Auth
    Auth --> WebPortals
    Auth --> ApiRoutes
    Client <-->|"SSE / Polling"| Sync
    ApiRoutes --> Sync
    WebPortals --> Sync
    Reconciler --> SQLite
    ApiRoutes --> SQLite
    WebPortals --> SQLite
    ApiRoutes --> Uploads
    ApiRoutes --> Docs
    ApiRoutes --> Catalog
```

---

## Tech Stack

- **Runtime & Framework**: Node.js (`>=18.0.0`), Express (`^4.21.0`)
- **Templating**: EJS (`^3.1.10`) + `express-ejs-layouts` (for ERP portals and certificate verification)
- **Database**: SQLite via `sql.js` (`^1.11.0`, WebAssembly `sql-wasm.wasm`) with automatic disk persistence (`erp/database/arox.sqlite`) and `os.tmpdir()` fallback on serverless (`VERCEL`)
- **Authentication & Security**: `jsonwebtoken`, `bcryptjs`, `cookie-parser`, `helmet`, `cors`, `compression`, `express-rate-limit`, `express-validator`
- **Documents, Uploads & Email**: `pdfkit`, `qrcode`, `multer`, `nodemailer`

---

## Project Structure

```text
├── app.js                         # cPanel / Phusion Passenger entry point (exports ./server)
├── server.js                      # Unified Express app, routes, static mounts, DB guard & startup
├── package.json                   # Dependencies & npm scripts (start, dev, migrate, seed)
├── .env.example                   # Environment configuration template
├── *.html                         # Public pages (index, about, services, training, apply, detail, contact, login, footer)
├── css/, js/, assets/, images/    # Public website styles, client scripts, and media
├── service-video/                 # Service showcase videos
├── public/                        # Public assets, logos, hero graphics, and auth-gated syllabus/*.pdf
└── erp/
    ├── server.js                  # Standalone ERP Express entry point (legacy/ERP-only mode)
    ├── config/
    │   ├── app.js                 # Port, environment, org defaults, upload limits
    │   ├── auth.js                # JWT secret, expiry, bcrypt rounds
    │   └── database.js            # sql.js WASM loader, statement wrapper & debounced/flush disk writes
    ├── controllers/               # Auth, course, registration, payment, employee, admin/* & student/* controllers
    ├── data/
    │   └── websiteCatalog.js      # Parses js/courses-detail-data.js & maps slug aliases into ERP
    ├── database/
    │   ├── arox.sqlite            # Persisted SQLite database file
    │   ├── sql-wasm.wasm          # sql.js WebAssembly binary
    │   ├── schema.sql             # Base relational schema
    │   ├── migrations.js          # Non-destructive triangular sync & schema migrations
    │   ├── migrate.js             # CLI & startup migration runner (--seed support)
    │   ├── seed.sql               # Default roles, permissions, demo users & sample courses
    │   └── seed_triangular.js     # Triangular sync seed helper
    ├── middleware/
    │   ├── auth.js                # Contextual multi-panel JWT verification & token_version checks
    │   ├── roleGuard.js           # RBAC route guard (super_admin, admin, employee/trainer/staff, student)
    │   ├── rateLimiter.js         # loginLimiter & attendanceLimiter
    │   ├── upload.js              # Multer storage for photos, receipts, proofs, tasks, documents, etc.
    │   ├── validation.js          # express-validator rules & error formatter
    │   └── errorHandler.js        # Global Express & Multer error handler
    ├── models/                    # Data access models (User, Student, Course, Internship, Registration,
    │                              # Payment, Certificate, Client, Lead, FollowUp, EmployeeTask,
    │                              # EmployeeTarget, EmployeeProof, Referral, Review, CallReport, Notification)
    ├── public/
    │   ├── css/erp-theme.css      # ERP light/dark theme tokens & layout styles
    │   ├── js/                    # erp-shell.js, sync-client.js, doc-preview.js, excel-export.js, etc.
    │   └── uploads/               # Persistent uploads (photos, receipts, proofs, certificates, documents, etc.)
    ├── routes/
    │   ├── web/                   # EJS portal routes: admin.js, employee.js, student.js, auth.js
    │   └── api/                   # REST & SSE routes: admin, auth, callReports, certificates, courses,
    │                              # employee, notifications, payments, referrals, registrations, reviews, student, sync
    │   
    ├── services/
    │   ├── syncService.js         # Real-time SSE broadcaster & 150-event polling history
    │   ├── reconcilerScheduler.js # 5-min periodic IST absent & enrollment completion reconciler
    │   ├── attendanceWindowService.js # IST attendance time-window & missed-session reconciliation
    │   ├── batchService.js        # Course -> Track -> Batch lifecycle & enrollment completion alerts
    │   ├── certificateService.js  # Eligibility evaluation, approval workflow, PDF + QR generation
    │   ├── pdfService.js          # Offer letter & document PDF generation
    │   ├── paymentService.js      # Payment processing helpers
    │   ├── settingsService.js     # Org, CRM, generator & payment settings
    │   ├── auditService.js        # Structured audit trail (audit_logs)
    │   ├── storageService.js      # Local vs serverless upload path resolution
    │   ├── accountDeletionService.js # Cascading account & uploaded file cleanup
    │   └── emailService.js        # Nodemailer SMTP integration (console fallback when unconfigured)
    ├── utils/                     # erpIcons.js, helpers.js, qrGenerator.js, docPreview.js, logger.js
    ├── views/                     # EJS layouts (admin, employee, student), partials & portal views
    ├── attendance/, cert/,        # Standalone interactive credential & document generator apps
    │   offerletter/, project/     # mounted at /attendance, /cert, /offerletter, /project
    └── tests/                     # Integration & acceptance verification suites
```

---

## Core Architectural Subsystems

### 1. Multi-Panel Contextual Authentication & RBAC
- **Simultaneous Multi-Panel Sessions**: `erp/middleware/auth.js` (`extractContextualToken`) selects the JWT cookie based on the target path, `Referer`, or `X-Role` header (`admin_token`, `employee_token`, `student_token`, and general `token`), while honoring explicit `Authorization: Bearer <token>` headers and `?token=` query parameters. This allows Admin, Employee, and Student portals to remain logged in simultaneously within the same browser.
- **Role-Isolated Logout**: `GET /logout?role=<role>` clears only the targeted role cookie (or all auth cookies when no role is specified).
- **Session Invalidation**: Every JWT carries a `tv` (`token_version`) claim checked against the `users` table; password changes or admin resets increment `token_version` and immediately revoke prior tokens.
- **Role Hierarchy**: `roleGuard` enforces access across `super_admin`, `admin`, `employee` / `trainer` / `staff`, and `student`.
- **Onboarding & Syllabus Gates**:
  - Student web navigation enforces `/student/onboarding` until `students.profile_completed = 1`.
  - Direct downloads under `/syllabus` and `/public/syllabus` are protected by `requireSyllabusAuth`, redirecting unauthenticated browser requests to `/login.html`.

### 2. Real-Time Triangular Sync (Admin ↔ Employee ↔ Student)
- **Transport**: `erp/services/syncService.js` maintains active Server-Sent Events (`GET /api/sync/events` with 25-second keepalive pings) alongside an in-memory 150-event ring buffer for HTTP polling fallback (`GET /api/sync/status?since=<timestamp>`).
- **Client Integration**: `erp/public/js/sync-client.js` subscribes ERP portals to live domain events (enrollments, payments, attendance, tasks, proofs, certificates, batch updates) and triggers UI refreshes.

### 3. Course → Track → Batch Hierarchy & Catalog Sync
- `erp/data/websiteCatalog.js` loads `js/courses-detail-data.js` in a sandboxed `vm` context and maps legacy/marketing slug aliases (`SLUG_ALIASES`) so public course pages, `/apply.html`, and ERP `courses`, `duration_tracks`, `batches`, and `class_schedule_overrides` stay synchronized.
- Admin course and enrollment operations are unified under `/admin/enrollments` (`/admin/courses` and `/admin/registrations` redirect there).

### 4. Background Reconciliation & Attendance Windows
- `erp/services/reconcilerScheduler.js` starts on server boot (`server.js`) with a 5-minute `setInterval().unref()` loop.
- Each cycle runs IST attendance window checks (`attendanceWindowService.js`) to mark expired unrecorded sessions as absent and triggers `batchService.reconcileExpiredEnrollmentsAndNotifyAdmins()` to flag completed/due enrollments for admin review.

### 5. Document Generators & Certificate Verification
- **Public Verification**: `/verify-certificate/:certId` (and `/verify`) renders `erp/views/website/verify-certificate.ejs` using `Certificate.findByCertificateId` and `certificateService.buildVerificationPublicPayload`.
- **Server-Side PDFs**: `pdfService.js` and `certificateService.js` generate offer letters and QR-embedded certificates using `pdfkit` and `qrcode`.
- **Admin Generators**: `/admin/generators/{certificate,offer-letter,attendance,project}` wrap the generator workflows and fetch live student/attendance data via `/api/students` and `/api/certificates`.

---

## Route Map

| Surface | Base / Paths | Notes |
| --- | --- | --- |
| **Marketing Website** | `/`, `/about`, `/services`, `/training`, `/courses`, `/contact`, `/apply`, `/detail`, `/course/:slug`, `/training/:slug`, `/internship/:slug` | Serves root `*.html` files (`/internships` redirects to `/training.html?tab=internship`) |
| **Auth & Public Verify** | `/login`, `/signup`, `/register`, `/reset-password`, `/logout`, `/portal`, `/verify-certificate`, `/verify` | Login/registration UI and public certificate verification |
| **ERP Portals (EJS)** | `/admin/*`, `/employee/*`, `/student/*` | Role-guarded server-rendered portals with layout extraction |
| **ERP APIs (JSON/SSE)** | `/api/auth`, `/api/courses`, `/api/registrations`, `/api/payments`, `/api/certificates`, `/api/student`, `/api/admin`, `/api/employee`, `/api/students`, `/api/notifications`, `/api/referrals`, `/api/reviews`, `/api/call-reports`, `/api/sync` | Protected by `ensureDatabase()`, JWT auth, and `roleGuard` where required |
| **Static & Generators** | `/css`, `/js`, `/assets`, `/images`, `/public`, `/service-video`, `/syllabus` (auth), `/erp-assets`, `/uploads`, `/cert`, `/attendance`, `/offerletter`, `/project` | Served via `express.static` with `etag` and cache headers |

---

## Database & Migrations

- **Engine**: In-memory SQLite (`sql.js` + `erp/database/sql-wasm.wasm`) hydrated from and persisted to `erp/database/arox.sqlite` via `saveDbToDisk()` (debounced 100ms on writes, plus explicit `flushDbToDisk()` on critical mutations and `SIGINT`/`SIGTERM`).
- **Schema & Migrations**:
  - `erp/database/schema.sql` defines core tables (`roles`, `permissions`, `role_permissions`, `users`, `students`, `courses`, `internships`, `registrations`, `payments`, `attendance`, `assignments`, `assignment_submissions`, `projects`, `project_submissions`, `templates`, `certificates`, `notifications`, `activity_logs`, `coupons`, `contact_messages`, `certificate_downloads`, `clients`, `leads`, `follow_ups`, `employee_tasks`, `employee_targets`, `employee_proofs`).
  - `erp/database/migrations.js` runs non-destructive upgrades automatically at startup (`audit_logs`, `referrals`, `reviews`, `call_reports`, `notification_reads`, `duration_tracks`, `batches`, `class_schedule_overrides`, `student_module_progress`, `attendance_audit_logs`, and table/column evolutions).

---

## Local Development & Verification

```bash
npm install
npm run migrate   # Apply schema & non-destructive migrations
npm run seed      # Optional: seed initial roles, demo accounts & sample courses
npm run dev       # Auto-reloading server via node --watch server.js (http://localhost:3000)
npm start         # Production entry point (node app.js)
```

> **Port Handling**: If `PORT` (default `3000`) is busy locally, `server.js` automatically increments and retries up to 10 times, printing both `localhost` and LAN IPv4 URLs.

### Automated Verification Suites

Integration and acceptance suites live in `erp/tests/` and can be run directly with Node.js:

```bash
node erp/tests/master_acceptance.test.js
node erp/tests/erp_v2_updates.test.js
node erp/tests/admin_enrollments_batches.test.js
node erp/tests/employee_students_internships_workflow.test.js
node erp/tests/simultaneous_multipanel_access.test.js
node erp/tests/triangular_sync_acceptance.test.js
node erp/tests/triangular_sync_operations_and_performance.test.js
```

---

## cPanel Deployment Guide (Setup Node.js App)

1. **Upload Project Files**:
   - Upload the workspace contents to your cPanel application directory (e.g. `/home/<username>/aroxtech`) **excluding `node_modules/`**.
   - Ensure `erp/database/arox.sqlite`, `erp/database/sql-wasm.wasm`, and `erp/public/uploads/` have read/write permissions for your cPanel user.
2. **Create Node.js Application in cPanel**:
   - Open **Software → Setup Node.js App → Create Application**.
   - **Node.js version**: `18.x` or `20.x` (`>=18.0.0`).
   - **Application mode**: `Production`.
   - **Application root**: path where you uploaded the project (e.g. `aroxtech`).
   - **Application URL**: your domain (e.g. `aroxtech.com` or subdomain).
   - **Application startup file**: `app.js` (or `server.js`).
3. **Configure Environment Variables** (in cPanel Node.js App UI or `.env`):
   - `NODE_ENV=production`
   - `JWT_SECRET=<your-strong-random-secret>`
   - `UPLOAD_DIR=./erp/public/uploads`
   - Optional SMTP settings (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`) and `ORG_*` fields from `.env.example`.
4. **Install & Start**:
   - Click **Run NPM Install** in cPanel.
   - Click **Start App** (or **Restart**).
   - Open your domain to access the website (`/`), login (`/login`), and ERP portals (`/admin`, `/employee`, `/student`).
