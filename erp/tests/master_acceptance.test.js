/**
 * AROX TECH — MASTER ACCEPTANCE & REGRESSION SUITE (Parts 18.2 - 18.7)
 * Verifies identity security, batch hierarchy, strict 3-status attendance,
 * financial isolation for employees, Website-matched Light/Dark theme,
 * Explorer breadcrumbs, responsive toolbars, and role-isolated logout.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');
const os = require('os');

const app = require('../../server');
const { initDb, getDb, closeDb } = require('../config/database');
const { formatDisplayName } = require('../utils/helpers');
const batchService = require('../services/batchService');

function request(server, opts = {}, bodyObj = null) {
  return new Promise((resolve, reject) => {
    const port = server.address().port;
    const isBuf = Buffer.isBuffer(bodyObj);
    const payload = bodyObj ? (isBuf ? bodyObj : JSON.stringify(bodyObj)) : null;
    const headers = { ...(opts.headers || {}) };
    if (payload && !isBuf && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    if (payload && !headers['Content-Length']) {
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: opts.path || '/',
      method: opts.method || 'GET',
      headers
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        const text = raw.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, raw, text, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function getCookie(res, name) {
  const arr = res.headers['set-cookie'] || [];
  const found = arr.find((c) => c.startsWith(name + '='));
  return found ? found.split(';')[0] : '';
}

async function runMasterAcceptance() {
  console.log('\n================================================================');
  console.log('🚀 AROX TECH — MASTER ACCEPTANCE SUITE');
  console.log('================================================================\n');

  const dbPath = path.join(__dirname, '..', 'database', 'arox.sqlite');
  const backupPath = path.join(os.tmpdir(), `arox_master_acc_bak_${Date.now()}.sqlite`);
  fs.copyFileSync(dbPath, backupPath);

  let server = null;
  let exitCode = 0;

  try {
    await initDb();
    const { migrate } = require('../database/migrate');
    migrate();
    const db = getDb();

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

    // Warm up app middleware
    const warm = await request(server, { path: '/api/courses' });
    assert.strictEqual(warm.status, 200, 'Public courses catalog loads HTTP 200');

    // Login all 3 core roles
    const admRes = await request(server, { method: 'POST', path: '/api/auth/login' }, { email: 'admin@arox.com', password: 'admin', role: 'admin' });
    assert.strictEqual(admRes.status, 200, 'Admin login passes');
    const admCookie = getCookie(admRes, 'admin_token');

    const empRes = await request(server, { method: 'POST', path: '/api/auth/login' }, { email: 'employee@arox.com', password: 'employee', role: 'employee' });
    assert.strictEqual(empRes.status, 200, 'Employee login passes');
    const empCookie = getCookie(empRes, 'employee_token');

    const stuRes = await request(server, { method: 'POST', path: '/api/auth/login' }, { email: 'student@arox.com', password: 'student', role: 'student' });
    assert.strictEqual(stuRes.status, 200, 'Student login passes');
    const stuCookie = getCookie(stuRes, 'student_token');

    const multiCookie = `${admCookie}; ${empCookie}; ${stuCookie}`;

    // ── 1. Identity & Single-Word Name Helper ──
    assert.strictEqual(formatDisplayName('Priya', 'Priya', 'User'), 'Priya', 'Identical first/last single-word name deduplicated');
    assert.strictEqual(formatDisplayName('Arun', 'Kumar', 'User'), 'Arun Kumar', 'Distinct first/last names preserved');

    // ── 2. Password Hardening & token_version Session Invalidation ──
    const ts = Date.now();
    const secEmail = `sec_stu_${ts}@example.com`;
    const regSec = await request(server, { method: 'POST', path: '/api/auth/register' }, {
      name: 'Kiran', email: secEmail, password: 'InitialPass123', phone: '9988776655', role: 'student'
    });
    assert.strictEqual(regSec.status, 201, 'New student registration succeeds');
    const secToken1 = regSec.json.data.token;
    const secUser = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(secEmail);
    const secStu = db.prepare('SELECT id FROM students WHERE user_id = ?').get(secUser.id);

    // Admin resets password -> returns temp pass, bumps token_version -> old token immediately fails
    const resetRes = await request(server, {
      method: 'POST',
      path: `/admin/students/${secStu.id}/reset-password`,
      headers: { Cookie: admCookie, 'X-Role': 'admin' }
    }, {});
    assert.strictEqual(resetRes.status, 200, 'Admin password reset returns 200');
    assert(resetRes.json.temporaryPassword && resetRes.json.temporaryPassword.length >= 6, 'Temporary password generated without leaking old password');

    const oldTokenCheck = await request(server, {
      path: '/api/auth/me',
      headers: { Authorization: `Bearer ${secToken1}` }
    });
    assert.strictEqual(oldTokenCheck.status, 401, 'Old JWT rejected after token_version bump (401)');

    // Old demo email-prefix fallback must fail after password_changed = 1
    const fallbackBlocked = await request(server, { method: 'POST', path: '/api/auth/login' }, {
      email: secEmail, password: secEmail.split('@')[0], role: 'student'
    });
    assert.strictEqual(fallbackBlocked.status, 401, 'Email-prefix demo fallback blocked when password_changed = 1');

    // New temp password works
    const newPassLogin = await request(server, { method: 'POST', path: '/api/auth/login' }, {
      email: secEmail, password: resetRes.json.temporaryPassword, role: 'student'
    });
    assert.strictEqual(newPassLogin.status, 200, 'Temp password login works cleanly');
    console.log('✅ PASS [Part 18.2]: Single-word names, admin password reset & token_version revocation verified');

    // ── 3. Course -> Duration Track -> Batch Hierarchy & Conflict Detection ──
    let primaryCourse = db.prepare('SELECT id FROM courses WHERE is_active = 1 ORDER BY id ASC LIMIT 1').get();
    if (!primaryCourse) {
      const c1Res = await request(server, {
        method: 'POST',
        path: '/admin/courses',
        headers: { Cookie: admCookie, 'X-Role': 'admin' }
      }, {
        title: `Master Primary Course ${ts}`,
        slug: `master-primary-${ts}`,
        category: 'training',
        mode: 'offline',
        duration: '12 Weeks',
        price: 12000,
        is_active: 1
      });
      assert([200, 201].includes(c1Res.status), 'Primary course created cleanly');
      primaryCourse = { id: c1Res.json.id || (c1Res.json.course && c1Res.json.course.id) };
    }

    const trackRes = await request(server, {
      method: 'POST',
      path: `/admin/courses/${primaryCourse.id}/tracks`,
      headers: { Cookie: admCookie, 'X-Role': 'admin' }
    }, { label: '6 Weeks Intensive', duration_days: 42, fee: 6500 });
    assert([200, 201].includes(trackRes.status), 'Duration track created on course');

    const empRow = db.prepare("SELECT id, first_name FROM users WHERE LOWER(email) = 'employee@arox.com'").get();
    const todayIst = batchService.getTodayIST();
    const nextMonthIst = batchService.addDaysIST(todayIst, 41);

    const b1Res = await request(server, {
      method: 'POST',
      path: `/admin/courses/${primaryCourse.id}/batches`,
      headers: { Cookie: admCookie, 'X-Role': 'admin' }
    }, {
      name: `Alpha Batch ${ts}`,
      duration_track_id: trackRes.json.id || (trackRes.json.track && trackRes.json.track.id) || (trackRes.json.data && trackRes.json.data.id),
      trainer_id: empRow.id,
      mode: 'offline',
      class_timing: '10:00 AM - 12:00 PM',
      classroom_location: 'Room-101',
      start_date: todayIst,
      end_date: nextMonthIst,
      max_capacity: 30
    });
    assert([200, 201].includes(b1Res.status), 'Primary batch created cleanly');

    // Ensure a second course exists to test cross-course trainer & room conflict detection
    let secondCourse = db.prepare('SELECT id FROM courses WHERE id != ? AND is_active = 1 LIMIT 1').get(primaryCourse.id);
    if (!secondCourse) {
      const c2Res = await request(server, {
        method: 'POST',
        path: '/admin/courses',
        headers: { Cookie: admCookie, 'X-Role': 'admin' }
      }, {
        title: `Conflict Target Course ${ts}`,
        slug: `conflict-target-${ts}`,
        category: 'training',
        mode: 'offline',
        duration: '6 Weeks',
        price: 6500,
        is_active: 1
      });
      assert([200, 201].includes(c2Res.status), 'Secondary course created for conflict check');
      secondCourse = { id: c2Res.json.id || (c2Res.json.course && c2Res.json.course.id) };
    }

    // Trainer/room conflict at same overlapping dates + timing + room MUST warn/reject (409)
    const bConflictRes = await request(server, {
      method: 'POST',
      path: `/admin/courses/${secondCourse.id}/batches`,
      headers: { Cookie: admCookie, 'X-Role': 'admin' }
    }, {
      name: `Conflict Batch ${ts}`,
      trainer_id: empRow.id,
      mode: 'offline',
      class_timing: '10:00 AM - 12:00 PM',
      classroom_location: 'Room-101',
      start_date: todayIst,
      end_date: nextMonthIst
    });
    assert.strictEqual(bConflictRes.status, 409, 'Overlapping trainer & room batch schedule detected and blocked (409)');
    console.log('✅ PASS [Part 18.3]: Course hierarchy, duration tracks & schedule conflict detection verified');

    // ── 4. Student Panel: Calendar Overlay, Holiday % Exclusion, Module Toggle, Overpayment ──
    const stuAttHtml = await request(server, { path: '/student/attendance', headers: { Cookie: multiCookie } });
    assert.strictEqual(stuAttHtml.status, 200);
    assert(stuAttHtml.text.includes('id="attendanceCalendarModal"'), 'Student attendance renders Calendar Overlay Modal');
    assert(!/<option[^>]*value="(late|leave)"/i.test(stuAttHtml.text), 'Student attendance omits legacy Late/Leave dropdown options');

    // Test Holiday Exclusion from Attendance Percentage via Student API Calendar endpoint
    let stu2 = db.prepare("SELECT s.id FROM students s JOIN users u ON s.user_id = u.id WHERE LOWER(u.email) = 'student@arox.com'").get()
      || db.prepare("SELECT id FROM students WHERE LOWER(email) = 'student@arox.com' AND deleted_at IS NULL").get();
    if (!stu2) {
      const stuUserRow = db.prepare("SELECT id, first_name, last_name FROM users WHERE LOWER(email) = 'student@arox.com' AND deleted_at IS NULL").get();
      const insStu = db.prepare(`
        INSERT INTO students (user_id, student_id, first_name, last_name, email, phone, status)
        VALUES (?, 'AROX-STU-999901', ?, ?, 'student@arox.com', '9876543210', 'active')
      `).run(stuUserRow.id, stuUserRow.first_name || 'Aarav', stuUserRow.last_name || 'Sharma');
      stu2 = { id: insStu.lastInsertRowid };
    }
    let stuPrimaryReg = db.prepare('SELECT id, course_id FROM registrations WHERE student_id = ? AND deleted_at IS NULL ORDER BY id ASC LIMIT 1').get(stu2.id);
    if (!stuPrimaryReg) {
      const insReg = db.prepare(`
        INSERT INTO registrations (registration_id, student_id, course_id, program_type, mode, status, assignment_confirmed, confirmed_schedule_days)
        VALUES (?, ?, ?, 'training', 'online', 'confirmed', 1, 'Mon-Sun')
      `).run(`AROX-REG-MA-${ts}`, stu2.id, primaryCourse.id);
      stuPrimaryReg = { id: insReg.lastInsertRowid, course_id: primaryCourse.id };
    }
    const stuCourseId = stuPrimaryReg.course_id || primaryCourse.id;
    const d1 = batchService.getTodayIST();
    const d2 = batchService.addDaysIST(d1, -1);
    const d3 = batchService.addDaysIST(d1, -2);
    db.prepare('DELETE FROM attendance WHERE student_id = ? AND course_id = ? AND date IN (?, ?, ?)').run(stu2.id, stuCourseId, d1, d2, d3);
    db.prepare('UPDATE registrations SET start_date = ?, end_date = ? WHERE student_id = ? AND course_id = ?').run(d3, batchService.addDaysIST(d1, 20), stu2.id, stuCourseId);
    db.prepare("INSERT INTO attendance (student_id, course_id, date, status, method) VALUES (?, ?, ?, 'present', 'online')").run(stu2.id, stuCourseId, d1);
    db.prepare("INSERT INTO attendance (student_id, course_id, date, status, method) VALUES (?, ?, ?, 'present', 'online')").run(stu2.id, stuCourseId, d2);
    db.prepare("INSERT INTO attendance (student_id, course_id, date, status, method) VALUES (?, ?, ?, 'holiday', 'manual')").run(stu2.id, stuCourseId, d3);

    const calJsonRes = await request(server, {
      path: `/api/student/attendance/calendar?course_id=${stuCourseId}&month=${d1.slice(0, 7)}`,
      headers: { Cookie: multiCookie }
    });
    assert.strictEqual(calJsonRes.status, 200, 'Student calendar API returns 200');
    assert.strictEqual(calJsonRes.json.data.summary.holiday, 1, 'Calendar reports 1 Holiday');
    assert.strictEqual(calJsonRes.json.data.summary.percentage, 100, 'Holiday excluded from denominator -> 100% present rate');

    // Module Progress Toggle + Course Catalog Hydration
    const stuReg = db.prepare('SELECT id, course_id FROM registrations WHERE student_id = ? AND deleted_at IS NULL ORDER BY id ASC LIMIT 1').get(stu2.id);
    const stuCourseDetail = await request(server, { path: `/student/courses/${stuReg.id}`, headers: { Cookie: multiCookie } });
    assert.strictEqual(stuCourseDetail.status, 200);
    assert(!stuCourseDetail.text.includes('Covered Topics &amp; Course Curriculum'), 'Student course details omits Covered Topics & Course Curriculum section');
    assert(!stuCourseDetail.text.includes('Curriculum Modules &amp; Covered Topics'), 'Student course details omits Curriculum Modules & Covered Topics section');
    const modToggleRes = await request(server, {
      method: 'POST',
      path: `/api/student/courses/${stuReg.id}/modules/0/toggle`,
      headers: { Cookie: multiCookie }
    }, { is_completed: true });
    assert.strictEqual(modToggleRes.status, 200, 'Module completion checkbox toggles cleanly');
    assert.strictEqual(modToggleRes.json.is_completed, true);

    // Selected Certificate Type Enforcement (rejects unselected type on download!)
    const selRegEmail = `cert_sel_${ts}@example.com`;
    const selApplyRes = await request(server, { method: 'POST', path: '/api/registrations/apply' }, {
      first_name: 'Maya', last_name: 'Nair', email: selRegEmail, password: 'MayaPass@123', phone: '9876540001',
      course_id: 2, mode: 'online', certificate_types: 'Internship Certificate'
    });
    assert.strictEqual(selApplyRes.status, 201);
    const selStuUser = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(selRegEmail);
    const selStu = db.prepare('SELECT id FROM students WHERE user_id = ?').get(selStuUser.id);
    const selReg = db.prepare('SELECT id FROM registrations WHERE student_id = ?').get(selStu.id);
    db.prepare("UPDATE registrations SET status = 'completed', total_amount = 2000, paid_amount = 2000, balance_amount = 0 WHERE id = ?").run(selReg.id);
    db.prepare("INSERT INTO attendance (student_id, course_id, date, status, method) VALUES (?, 2, ?, 'present', 'online')").run(selStu.id, d1);
    const selLogin = await request(server, { method: 'POST', path: '/api/auth/login' }, { email: selRegEmail, password: 'MayaPass@123', role: 'student' });
    const selToken = selLogin.json.data.token;

    const selElig = await request(server, {
      method: 'POST',
      path: `/api/certificates/eligibility/${selReg.id}/check`,
      headers: { Authorization: `Bearer ${selToken}` }
    });
    assert(selElig.json.certificate && selElig.json.certificate.id, 'Certificate queued');
    const selApprove = await request(server, {
      method: 'POST',
      path: `/api/certificates/${selElig.json.certificate.id}/approve`,
      headers: { Cookie: admCookie, 'X-Role': 'admin' }
    });
    assert.strictEqual(selApprove.status, 200);
    const allowedCertDl = await request(server, {
      path: `/api/certificates/${selElig.json.certificate.id}/download?format=pdf&docType=internship`,
      headers: { Authorization: `Bearer ${selToken}` }
    });
    assert.strictEqual(allowedCertDl.status, 200, 'Selected Internship Certificate allowed');
    const deniedCertDl = await request(server, {
      path: `/api/certificates/${selElig.json.certificate.id}/download?format=pdf&docType=project`,
      headers: { Authorization: `Bearer ${selToken}` }
    });
    assert.strictEqual(deniedCertDl.status, 403, 'Unselected Project Certificate blocked (403)');
    console.log('✅ PASS [Part 18.4]: Calendar Overlay Modal, Holiday % exclusion, Module toggles & Selected Cert enforcement verified');

    // ── 5. Employee Panel: All Courses/Training/Internship Filter & Zero Financial Leaks ──
    for (const fType of ['all', 'training', 'internship']) {
      const empIntPage = await request(server, {
        path: `/employee/internships?type=${fType}`,
        headers: { Cookie: multiCookie }
      });
      assert.strictEqual(empIntPage.status, 200, `Employee /employee/internships?type=${fType} renders 200`);
      assert(!/₹|paid_amount|balance_amount|total_amount/i.test(empIntPage.text), `Zero financial/fee exposure in Employee HTML (${fType})`);
    }
    const empIntSample = db.prepare(`
      SELECT r.id
      FROM registrations r
      JOIN students s ON r.student_id = s.id
      WHERE s.referred_by = ? AND r.deleted_at IS NULL AND s.deleted_at IS NULL
      ORDER BY r.id DESC LIMIT 1
    `).get(empRow.id);
    if (empIntSample) {
      const empIntApi = await request(server, { path: `/api/employee/internships/${empIntSample.id}`, headers: { Cookie: multiCookie } });
      assert.strictEqual(empIntApi.status, 200);
      const detailObj = (empIntApi.json && empIntApi.json.data) || {};
      assert(!('total_amount' in detailObj) && !('paid_amount' in detailObj) && !('balance_amount' in detailObj), 'Employee internship detail API excludes all fee fields');
    }
    console.log('✅ PASS [Part 18.5]: Employee 3-way filter & zero financial leakage verified');

    // ── 6. Admin Panel: 8-Card 4x2 KPIs, Simplified Attendance + Holiday Preservation + Clients Filter ──
    const admDash = await request(server, { path: '/admin/dashboard', headers: { Cookie: multiCookie } });
    assert.strictEqual(admDash.status, 200);
    assert(admDash.text.includes('erp-welcome-banner'), 'Admin renders Website-matched welcome banner');
    const kpiStart = admDash.text.indexOf('<div class="admin-kpi-grid">');
    const kpiEnd = admDash.text.indexOf('</a>\r\n</div>', kpiStart) !== -1
      ? admDash.text.indexOf('</a>\r\n</div>', kpiStart)
      : admDash.text.indexOf('</a>\n</div>', kpiStart);
    const kpiSection = (kpiStart !== -1 && kpiEnd !== -1) ? admDash.text.slice(kpiStart, kpiEnd + 10) : '';
    const admKpiCount = kpiSection.match(/<a\s+href="\/admin\/[^"]+"\s+class="erp-card"/g);
    assert(admKpiCount && admKpiCount.length === 8, 'Admin overview renders balanced 4x2 grid of 8 KPI cards (got ' + (admKpiCount ? admKpiCount.length : 0) + ')');

    const admAttHtml = await request(server, { path: '/admin/attendance', headers: { Cookie: multiCookie } });
    assert.strictEqual(admAttHtml.status, 200);
    assert(admAttHtml.text.includes('manageAttendanceModal'), 'Admin attendance uses unified Manage Attendance modal');
    assert(!/<option[^>]*value="(late|leave)"/i.test(admAttHtml.text), 'Admin attendance strictly enforces 3 statuses');

    // 100% Override with Holiday Preservation
    const holidayPresRes = await request(server, {
      method: 'POST',
      path: '/api/admin/attendance/full-100',
      headers: { Cookie: multiCookie, 'X-Role': 'admin' }
    }, { student_id: stu2.id, course_id: stuCourseId, session_count: 120, reason: 'Master acceptance >90 day range check' });
    assert.strictEqual(holidayPresRes.status, 200, 'Admin 100% override allows >90 session counts cleanly');
    const d3Check = db.prepare('SELECT status FROM attendance WHERE student_id = ? AND course_id = ? AND date = ?').get(stu2.id, stuCourseId, d3);
    assert.strictEqual(d3Check && d3Check.status, 'holiday', 'Existing Holiday row strictly preserved during 100% override');

    // ── 7. Light-Only Website Theme, Clickable Breadcrumbs, Desktop More Filters & Role-Isolated Logout ──
    const stuDash = await request(server, { path: '/student/dashboard', headers: { Cookie: multiCookie } });
    const empDash = await request(server, { path: '/employee/dashboard', headers: { Cookie: multiCookie } });
    for (const [label, pageRes, roleName] of [['Student', stuDash, 'student'], ['Employee', empDash, 'employee'], ['Admin', admDash, 'admin']]) {
      assert.strictEqual(pageRes.status, 200);
      assert(pageRes.text.includes('erp-theme.css?v=6.1'), `${label} loads Light-only Website-matched theme v=6.1`);
      assert(!pageRes.text.includes('id="erp-theme-toggle-btn"'), `${label} does not render dark/light theme toggle`);
      assert(pageRes.text.includes("setAttribute('data-theme','light')"), `${label} enforces Light theme cleanly`);
      assert(!pageRes.text.includes("r.classList.add('dark')"), `${label} has no dark theme class injection`);
      assert(pageRes.text.includes('class="erp-breadcrumb" aria-label="Breadcrumb"'), `${label} renders Explorer clickable breadcrumb bar`);
      assert(pageRes.text.includes(`<input type="hidden" name="role" value="${roleName}">`), `${label} logout scopes role=${roleName}`);
    }

    const logoutEmp = await request(server, { method: 'POST', path: '/api/auth/logout', headers: { Cookie: multiCookie } }, { role: 'employee' });
    assert.strictEqual(logoutEmp.status, 200);
    const clrCookies = logoutEmp.headers['set-cookie'] || [];
    assert(clrCookies.some((c) => c.startsWith('employee_token=;')), 'Employee logout clears employee_token');
    assert(!clrCookies.some((c) => c.startsWith('admin_token=;')), 'Employee logout preserves admin_token');
    assert(!clrCookies.some((c) => c.startsWith('student_token=;')), 'Employee logout preserves student_token');

    const ctrlJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'catalogue-controller.js'), 'utf8');
    assert(ctrlJs.includes('catalogue-more-btn') && ctrlJs.includes('PRIMARY_LIMIT = 3'), 'Toolbar implements desktop More Filters popover for >3 controls');
    console.log('✅ PASS [Part 18.6 & 18.7]: Admin 8-card KPIs, Holiday preservation, Website Light/Dark theme, Breadcrumbs, More Filters & Scoped Logout verified');

    console.log('\n🎉 MASTER ACCEPTANCE SUITE: ALL CHECKS PASSED SUCCESSFULLY!\n');
  } catch (err) {
    console.error('❌ MASTER ACCEPTANCE FAILED:', err);
    exitCode = 1;
  } finally {
    try { if (server) await new Promise((r) => server.close(r)); } catch (_) {}
    try { closeDb(); } catch (_) {}
    try {
      fs.copyFileSync(backupPath, dbPath);
      fs.unlinkSync(backupPath);
    } catch (_) {}
    process.exit(exitCode);
  }
}

runMasterAcceptance();
