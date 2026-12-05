# AROX Tech — Website & Integrated ERP Platform

Unified Node.js + Express + EJS + SQLite (`sql.js`) platform serving the AROX Tech marketing website and the Admin, Employee, and Student ERP portals.

## Project Structure

```
├── app.js                  # cPanel / Phusion Passenger entry point
├── server.js               # Unified Express app, routes & static mounts
├── package.json            # Backend dependencies & scripts
├── .env.example            # Production environment template
├── *.html                  # Public website pages (index, about, services, training, apply, detail, contact, login, footer)
├── css/, js/, assets/      # Public website stylesheets, scripts, and media
├── images/, service-video/ # Additional marketing media
├── public/                 # Referenced logos, hero graphics, and syllabus PDFs
└── erp/
    ├── config/             # App, auth, and SQLite database loader
    ├── controllers/        # Admin, Employee, Student, Auth, Payment, Registration controllers
    ├── data/               # Website-to-ERP course catalog sync
    ├── database/           # arox.sqlite, sql-wasm.wasm, schema & safe migrations
    ├── middleware/         # JWT auth, RBAC role guards, upload & validation
    ├── models/             # Data access models
    ├── public/             # ERP assets (CSS, JS, logos, persistent uploads/)
    ├── routes/             # Web & REST API route definitions
    ├── services/           # Batch, certificate, PDF, sync, email & audit services
    ├── utils/              # Icons, helpers, QR & document utilities
    ├── views/              # EJS layouts & portal templates
    ├── attendance/, cert/, offerletter/, project/  # Credential/document generators
    └── tests/              # Automated verification suites
```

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

## Local Development

```bash
npm install
npm run dev      # Auto-reloading development server on http://localhost:3000
npm start        # Standard production start
```
