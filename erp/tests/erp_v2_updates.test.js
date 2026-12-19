/**
 * Integration Verification Suite for All 9 Arox ERP Updates & RBAC Privilege Boundaries
 * Tests live Express server + SQLite migrations without leaving stray test artifacts.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { initDb, getDb } = require('../config/database');
const { migrate } = require('../database/migrate');
const Notification = require('../models/Notification');

function request(server, { method = 'GET', path: reqPath, headers = {} }, body = null) {
  return new Promise((resolve, reject) => {
    const port = server.address().port;
    const isBuffer = Buffer.isBuffer(body);
    const payload = body == null ? null : (isBuffer || typeof body === 'string' ? body : JSON.stringify(body));

    const reqHeaders = { ...headers };
    if (payload && !isBuffer && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    if (payload) {
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: reqHeaders
    }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        const ct = res.headers['content-type'] || '';
        let json = null;
        if (ct.includes('application/json')) {
          try { json = JSON.parse(raw.toString('utf8')); } catch (e) {}
        }
        resolve({ status: res.statusCode, headers: res.headers, raw, text: raw.toString('utf8'), json });
      });
    });

    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function buildMultipart(fields, fileField) {
  const boundary = '----AroxTestBoundary' + Date.now();
  const parts = [];
  for (const [k, v] of Object.entries(fields || {})) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  if (fileField) {
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${fileField.name}"; filename="${fileField.filename}"\r\nContent-Type: ${fileField.contentType}\r\n\r\n`
    ));
    parts.push(fileField.content);
    parts.push(Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    body: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`
  };
}

function buildStoredZip(filesMap) {
  // Pure-Node uncompressed ZIP builder for synthetic .xlsx / .docx / .pptx integration tests
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const [name, content] of Object.entries(filesMap)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const crc = crc32(dataBuf);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(0, 8); // store
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(dataBuf.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(0, 10);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(dataBuf.length, 20);
    cdh.writeUInt32LE(dataBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);

    localParts.push(lfh, nameBuf, dataBuf);
    cdParts.push(cdh, nameBuf);
    offset += 30 + nameBuf.length + dataBuf.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const entryCount = Object.keys(filesMap).length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entryCount, 8);
  eocd.writeUInt16LE(entryCount, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

async function runSuite() {
  console.log('\n============================================================');
  console.log('🧪 AROX ERP V2 REQUIREMENTS & RBAC VERIFICATION SUITE');
  console.log('============================================================\n');

  await initDb();
  migrate();
  const db = getDb();

  // Require main app after DB initialization
  const app = require('../server');
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  console.log(`📡 Test server running on 127.0.0.1:${server.address().port}`);

  const createdUserIds = [];
  const createdStudentIds = [];
  const createdRegIds = [];
  const createdTaskIds = [];
  const createdProofIds = [];
  const createdAttIds = [];
  const createdRefCodes = [];
  const createdReviewIds = [];
  const createdCertIds = [];
  const createdPaymentIds = [];
  const maxNotifIdBefore = (db.prepare('SELECT MAX(id) AS m FROM notifications').get() || {}).m || 0;
  let originalCourse1 = db.prepare('SELECT * FROM courses WHERE id = 1').get();

  try {
    // Login seeded Admin (prefer admin@aroxtech.com if active, fallback to active admin@arox.com)
    let adminLogin = await request(server, { method: 'POST', path: '/api/auth/login' }, {
      email: 'admin@aroxtech.com', password: 'admin', role: 'admin'
    });
    if (!adminLogin.json || !adminLogin.json.data || !adminLogin.json.data.token) {
      adminLogin = await request(server, { method: 'POST', path: '/api/auth/login' }, {
        email: 'admin@arox.com', password: 'admin', role: 'admin'
      });
    }
    const adminToken = adminLogin.json.data.token;
    assert(adminToken, 'Admin login token retrieved');

    let empLogin = await request(server, { method: 'POST', path: '/api/auth/login' }, {
      email: 'employee@arox.com', password: 'employee', role: 'employee'
    });
    if (!empLogin.json || !empLogin.json.data || !empLogin.json.data.token) {
      const tempEmpEmail = `suite.emp.${Date.now()}@arox.com`;
      const createTmpEmp = await request(server, {
        method: 'POST',
        path: '/admin/users',
        headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
      }, { first_name: 'Suite', last_name: 'Employee', email: tempEmpEmail, role: 'employee', status: 'active' });
      const createdEmpRow = db.prepare('SELECT id FROM users WHERE UPPER(email) = UPPER(?)').get(tempEmpEmail);
      if (createdEmpRow && createdEmpRow.id) createdUserIds.push(createdEmpRow.id);
      empLogin = await request(server, { method: 'POST', path: '/api/auth/login' }, {
        email: tempEmpEmail, password: tempEmpEmail, role: 'employee'
      });
    }
    const empToken = empLogin.json.data.token;
    const empUserId = empLogin.json.data.user.id;
    assert(empToken, 'Employee login token retrieved');

    let stuLogin = await request(server, { method: 'POST', path: '/api/auth/login' }, {
      email: 'student@arox.com', password: 'student', role: 'student'
    });
    const hasActiveStu = stuLogin.json && stuLogin.json.data && stuLogin.json.data.user &&
      db.prepare('SELECT id FROM students WHERE user_id = ? AND deleted_at IS NULL').get(stuLogin.json.data.user.id);
    if (!hasActiveStu) {
      const tmpStuEmail = `suite.stu.${Date.now()}@example.com`;
      const tmpStuPass = 'SuiteStu#2026';
      const regRes = await request(server, { method: 'POST', path: '/api/registrations/apply' }, {
        first_name: 'Suite',
        last_name: 'Student',
        email: tmpStuEmail,
        password: tmpStuPass,
        phone: '9876543210',
        course_id: 1,
        mode: 'offline'
      });
      if (regRes.json && regRes.json.data && regRes.json.data.id) {
        createdRegIds.push(regRes.json.data.id);
      }
      const sRow = db.prepare('SELECT id, user_id FROM students WHERE UPPER(email) = UPPER(?)').get(tmpStuEmail);
      if (sRow) {
        createdStudentIds.push(sRow.id);
        if (sRow.user_id) createdUserIds.push(sRow.user_id);
      }
      stuLogin = await request(server, { method: 'POST', path: '/api/auth/login' }, {
        email: tmpStuEmail, password: tmpStuPass, role: 'student'
      });
    }
    const stuToken = stuLogin.json.data.token;
    assert(stuToken, 'Active student login token retrieved');

    // ---------------------------------------------------------
    // CHECK 1 & 8: Sidebar Hover/Pin/Thin-Scrollbar, Duotone Icons & Mobile Bottom Nav
    // ---------------------------------------------------------
    const [cssRes, shellJsRes] = await Promise.all([
      request(server, { path: '/erp-assets/css/erp-theme.css' }),
      request(server, { path: '/erp-assets/js/erp-shell.js' })
    ]);
    assert.strictEqual(cssRes.status, 200, 'erp-theme.css served');
    assert.strictEqual(shellJsRes.status, 200, 'erp-shell.js served');
    assert(cssRes.text.includes('.erp-sidebar:hover') && cssRes.text.includes('.erp-sidebar.sidebar-pinned'), 'CSS has hover-open and click-pin sidebar rules');
    assert(cssRes.text.includes('.force-collapse') && shellJsRes.text.includes('force-collapse'), 'Sidebar immediate-hide on unpin implemented in CSS and JS');
    assert(cssRes.text.includes('scrollbar-width: none') && !cssRes.text.includes('scrollbar-width: thin'), 'CSS hides sidebar scrollbar across all states in all 3 ERP panels');
    assert(/\.erp-mobile-toggle\s*\{\s*display:\s*none\s*!important;/.test(cssRes.text), 'CSS enforces hidden hamburger toggle on mobile');
    assert(cssRes.text.includes('.erp-mobile-nav-brand') && cssRes.text.includes('.erp-profile-wrapper'), 'CSS has mobile topbar brand and profile styles');

    const [adminDash, empDash, stuDash] = await Promise.all([
      request(server, { path: '/admin/dashboard', headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' } }),
      request(server, { path: '/employee/dashboard', headers: { Authorization: `Bearer ${empToken}`, 'X-Role': 'employee' } }),
      request(server, { path: '/student/dashboard', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' } })
    ]);

    for (const [label, page] of [['Admin', adminDash], ['Employee', empDash], ['Student', stuDash]]) {
      assert.strictEqual(page.status, 200, `${label} dashboard loads HTTP 200`);
      assert(!page.text.includes('erp-mobile-toggle'), `${label} topbar has NO mobile hamburger button`);
      assert(page.text.includes('erp-bottom-nav') && page.text.includes('nav-pill-box'), `${label} renders app-style mobile bottom navigation`);
      assert(page.text.includes('erp-duotone-icon') && page.text.includes('sidebar-layers'), `${label} renders unified duotone sidebar icons`);
      assert(page.text.includes('erp-notif-trigger') && page.text.includes('erp-notif-dropdown'), `${label} renders live notifications dropdown trigger`);
      assert(page.text.includes('erp-mobile-nav-brand'), `${label} topbar has mobile logo / current page`);
      assert(page.text.includes('erp-profile-wrapper') && !page.text.includes('erp-profile hidden md:flex'), `${label} topbar profile icon is unhidden on mobile`);
      assert(page.text.includes('/erp-assets/js/erp-shell.js'), `${label} includes unified erp-shell.js`);
    }

    let stuOwnedReg = db.prepare('SELECT r.id FROM registrations r JOIN students s ON r.student_id = s.id WHERE s.user_id = ? AND r.deleted_at IS NULL ORDER BY r.id ASC LIMIT 1').get(stuLogin.json.data.user.id);
    if (!stuOwnedReg) {
      let firstCrs = db.prepare('SELECT id FROM courses WHERE is_active = 1 ORDER BY id ASC LIMIT 1').get();
      if (!firstCrs) {
        const cIns = await request(server, {
          method: 'POST',
          path: '/admin/courses',
          headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
        }, { title: `V2 Base Course ${Date.now()}`, slug: `v2-base-${Date.now()}`, category: 'training', mode: 'online', duration: '12 Weeks', price: 12000, is_active: 1 });
        firstCrs = { id: cIns.json.id };
      }
      const sRowForStu = db.prepare('SELECT id FROM students WHERE user_id = ? AND deleted_at IS NULL').get(stuLogin.json.data.user.id);
      if (firstCrs && firstCrs.id && sRowForStu) {
        const regStr = `AROX-REG-V2-${Date.now()}`;
        const ins = db.prepare(`
          INSERT INTO registrations (registration_id, student_id, course_id, program_type, mode, status, assignment_confirmed, confirmed_schedule_days)
          VALUES (?, ?, ?, 'training', 'online', 'confirmed', 1, 'Mon-Sun')
        `).run(regStr, sRowForStu.id, firstCrs.id);
        createdRegIds.push(regStr);
        stuOwnedReg = { id: ins.lastInsertRowid };
      }
    }
    const stuOwnedCourseUrl = `/student/courses/${stuOwnedReg ? stuOwnedReg.id : 1}`;

    // Check previously non-workable alias routes & generator student API
    const [admCerts, admCoupons, empRep, stuCert, stuCourse1, genStudents] = await Promise.all([
      request(server, { path: '/admin/certificates', headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' } }),
      request(server, { path: '/admin/coupons', headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' } }),
      request(server, { path: '/employee/reports', headers: { Authorization: `Bearer ${empToken}`, 'X-Role': 'employee' } }),
      request(server, { path: '/student/certificate', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' } }),
      request(server, { path: stuOwnedCourseUrl, headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' } }),
      request(server, { path: '/api/students', headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' } })
    ]);
    assert([200, 302].includes(admCerts.status), '/admin/certificates works');
    assert([200, 302].includes(admCoupons.status), '/admin/coupons works');
    assert([200, 302].includes(empRep.status), '/employee/reports works');
    assert([200, 302].includes(stuCert.status), '/student/certificate works');
    assert.strictEqual(stuCourse1.status, 200, `${stuOwnedCourseUrl} works cleanly`);
    assert.strictEqual(genStudents.status, 200);
    assert(Array.isArray(genStudents.json) && genStudents.json.length > 0 && genStudents.json[0].db_id !== undefined, '/api/students exposes db_id for Attendance Generator');
    console.log('✅ CHECK 1 & 8 PASS: Sidebar unpin/thin-scrollbar, duotone icons, live notifications, mobile bottom nav & routes verified across all 3 panels');

    // ---------------------------------------------------------
    // CHECK 2: Configured Merchant UPI ID, Live QR PNG, Bank Details Removed & Proof Dropdown Added
    // ---------------------------------------------------------
    const saveUpiRes = await request(server, {
      method: 'POST',
      path: '/admin/settings',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, { section: 'payment', upi_id: 'arox.merchant@upi', upi_name: 'AROX Tech Pvt. Ltd.' });
    assert.strictEqual(saveUpiRes.status, 200, 'Admin can configure merchant UPI ID in settings');

    const payCfg = await request(server, { path: '/api/payments/config' });
    assert.strictEqual(payCfg.status, 200);
    const activeUpi = payCfg.json && payCfg.json.data && payCfg.json.data.upi_id;
    assert.strictEqual(activeUpi, 'arox.merchant@upi', 'Configured UPI ID returned cleanly');

    const qrRes = await request(server, { path: '/api/payments/qr?amount=2500&note=TestFee' });
    assert.strictEqual(qrRes.status, 200);
    assert(qrRes.headers['content-type'].includes('image/png'), 'QR endpoint returns PNG image');
    assert.deepStrictEqual(qrRes.raw.slice(0, 4), Buffer.from([0x89, 0x50, 0x4E, 0x47]), 'Valid PNG binary signature');

    const stuPayPage = await request(server, { path: '/student/payments', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' } });
    assert.strictEqual(stuPayPage.status, 200);
    assert(!stuPayPage.text.includes('Pay via UPI App') && !stuPayPage.text.includes('Official UPI ID'), 'Student payments removes Pay via UPI App button and Official UPI ID box per latest layout');
    assert(stuPayPage.text.includes('/api/payments/qr'), 'Student payments embeds live QR');
    assert(!stuPayPage.text.includes('aroxtechnologies@icici'), 'Legacy UPI removed from Student payments');
    assert(!stuPayPage.text.includes('000905034821') && !stuPayPage.text.includes('ICIC0000009'), 'Bank transfer details removed from Student payments');
    assert(stuPayPage.text.includes('proofTypeSelect') && stuPayPage.text.includes('dropProofZone'), 'Proof category dropdown & drag-drop upload zone present in Student payments');
    assert(!stuCourse1.text.includes('000905034821') && stuCourse1.text.includes('courseProofTypeSelect') && stuCourse1.text.includes('dropCourseProofZone'), 'Course page removes bank transfer and renders proof dropdown & drop zone');
    console.log('✅ CHECK 2 PASS: Configured UPI ID, deprecated UPI removal, bank transfer removal, proof category dropdown & dynamic QR verified');

    // ---------------------------------------------------------
    // CHECK 3: Daily Attendance (Student Update Today + Admin Full Control + 100% Override)
    // ---------------------------------------------------------
    const studentRow = db.prepare('SELECT id FROM students WHERE user_id = ? AND deleted_at IS NULL').get(stuLogin.json.data.user.id);
    assert(studentRow, 'Seeded student row exists');
    const enroll = db.prepare('SELECT id, course_id, mode, start_date, end_date, confirmed_schedule_days FROM registrations WHERE student_id = ? LIMIT 1').get(studentRow.id);
    assert(enroll, 'Student has a registration');

    // Clear today's attendance row if present from earlier test run, and ensure assignment is confirmed with Daily schedule so test passes any day of week
    db.prepare('DELETE FROM attendance WHERE student_id = ? AND course_id = ? AND date = ?').run(studentRow.id, enroll.course_id, require('../services/attendanceWindowService').getIstNowInfo().todayStr);
    db.prepare("UPDATE registrations SET assignment_confirmed = 1, confirmed_schedule_days = 'Daily' WHERE id = ?").run(enroll.id);

    // Cleanup any leftover test 100% rows from previous interrupted run before taking snapshot
    db.prepare("DELETE FROM attendance WHERE student_id = ? AND remarks LIKE '100% Full Attendance%' AND date < date('now')").run(studentRow.id);
    const stuAttSnapshot = db.prepare('SELECT * FROM attendance WHERE student_id = ?').all(studentRow.id);
    const check3OrigCourse = db.prepare('SELECT class_available, class_timing FROM courses WHERE id = ?').get(enroll.course_id);
    const { getIstNowInfo, formatMinutesTo12Hr } = require('../services/attendanceWindowService');
    const c3Ist = getIstNowInfo();
    const openWinStr = c3Ist.nowMinutes <= 1420 && c3Ist.nowMinutes >= 5
      ? `${formatMinutesTo12Hr(Math.max(1, c3Ist.nowMinutes - 15))} - ${formatMinutesTo12Hr(Math.min(1438, c3Ist.nowMinutes + 30))}`
      : null;
    const c3TomorrowStr = new Date(Date.now() + (330 * 60000) + 86400000).toISOString().split('T')[0];
    db.prepare('UPDATE courses SET class_available = 1, class_timing = ? WHERE id = ?').run(openWinStr, enroll.course_id);
    db.prepare('UPDATE registrations SET start_date = ?, end_date = ? WHERE student_id = ? AND course_id = ?').run(c3Ist.todayStr, c3TomorrowStr, studentRow.id, enroll.course_id);

    const stuInvalidStatus = await request(server, {
      method: 'PUT',
      path: '/api/student/attendance/today',
      headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' }
    }, { course_id: enroll.course_id, status: 'late', method: 'offline' });
    assert.strictEqual(stuInvalidStatus.status, 400, 'Strict 3-status attendance rejects legacy "late" status (400)');

    const stuAttUpdate = await request(server, {
      method: 'PUT',
      path: '/api/student/attendance/today',
      headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' }
    }, { course_id: enroll.course_id, status: 'absent', method: 'offline', remarks: 'Traffic delay today' });
    assert.strictEqual(stuAttUpdate.status, 200, 'Student updates today attendance successfully inside active class window');
    assert.strictEqual(stuAttUpdate.json.data.status, 'absent');
    const expectedEnrollMethod = String(enroll.mode || 'online').toLowerCase() === 'offline' ? 'offline' : (String(enroll.mode || '').toLowerCase() === 'hybrid' ? 'offline' : 'online');
    assert.strictEqual(stuAttUpdate.json.data.method, expectedEnrollMethod);

    // Verify Calendar Overlay Modal Student Attendance UI (Part 1.4 / Part 8)
    const stuTodayPage = await request(server, { path: '/student/attendance', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' } });
    assert.strictEqual(stuTodayPage.status, 200, 'Student attendance page loads HTTP 200');
    assert(stuTodayPage.text.includes('id="attendanceCalendarModal"'), 'Student attendance page renders Calendar Overlay Modal');

    // Verify upcoming window blocks student marking cleanly
    if (c3Ist.nowMinutes <= 1400) {
      const upcomingStr = `${formatMinutesTo12Hr(c3Ist.nowMinutes + 10)} - ${formatMinutesTo12Hr(Math.min(1438, c3Ist.nowMinutes + 40))}`;
      db.prepare('UPDATE courses SET class_timing = ? WHERE id = ?').run(upcomingStr, enroll.course_id);
      const earlyRes = await request(server, {
        method: 'PUT',
        path: '/api/student/attendance/today',
        headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' }
      }, { course_id: enroll.course_id, status: 'present', method: 'online' });
      assert.strictEqual(earlyRes.status, 403, 'Attendance marking outside/before class window is rejected (403)');
      db.prepare('UPDATE courses SET class_timing = ? WHERE id = ?').run(openWinStr, enroll.course_id);
    }

    const adminAttPage = await request(server, { path: '/admin/attendance', headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' } });
    assert.strictEqual(adminAttPage.status, 200, 'Admin attendance page loads');
    assert(!adminAttPage.text.includes('btnOneClickAll100'), 'Blind global btnOneClickAll100 button removed from Admin attendance');
    assert(adminAttPage.text.includes('manageAttendanceModal') && adminAttPage.text.includes('full-100'), 'Admin attendance exposes simplified Manage Attendance modal & targeted 100% endpoint');

    // Blind global 100% override without target/reason MUST fail
    const blind100Res = await request(server, {
      method: 'POST',
      path: '/api/admin/attendance/full-100',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, {});
    assert.strictEqual(blind100Res.status, 400, 'Blind global 100% override without selection is rejected (400)');

    const noReason100Res = await request(server, {
      method: 'POST',
      path: '/api/admin/attendance/full-100',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, { student_id: studentRow.id, course_id: enroll.course_id, session_count: 30 });
    assert.strictEqual(noReason100Res.status, 400, '100% override without audit reason is rejected (400)');

    const futureAttRes = await request(server, {
      method: 'POST',
      path: '/api/admin/attendance',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, { student_id: studentRow.id, course_id: enroll.course_id, date: '2099-01-15', status: 'present', method: 'manual' });
    assert.strictEqual(futureAttRes.status, 400, 'Future date attendance marking rejected (400)');

    const full100Res = await request(server, {
      method: 'POST',
      path: '/api/admin/attendance/full-100',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, { student_id: studentRow.id, course_id: enroll.course_id, session_count: 30, reason: 'Verified lab makeup completion' });
    assert.strictEqual(full100Res.status, 200, 'Admin targeted 100% override with reason succeeds');
    assert.strictEqual(full100Res.json.success, true);

    const istTodayStr = new Date(Date.now() + 330 * 60000).toISOString().split('T')[0];
    const futureCreatedRows = db.prepare('SELECT id FROM attendance WHERE student_id = ? AND date > ?').all(studentRow.id, istTodayStr);
    assert.strictEqual(futureCreatedRows.length, 0, 'Targeted 100% override NEVER creates fake future attendance dates');

    const stuAttAfter100 = await request(server, { path: '/student/attendance', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' } });
    assert.strictEqual(stuAttAfter100.status, 200);
    assert(stuAttAfter100.text.includes('100%') && stuAttAfter100.text.includes('100% VERIFIED'), 'Student attendance portal reflects 100% Admin override');
    assert(!/color:\s*#000000;">\s*0\s*<span/.test(stuAttAfter100.text), 'Total Sessions Present reflects non-zero present count');

    // Track any newly added synthetic attendance IDs and restore original student attendance rows at cleanup
    const stuAttSnapIds = new Set(stuAttSnapshot.map(r => r.id));
    const addedBy100 = db.prepare('SELECT id FROM attendance WHERE student_id = ?').all(studentRow.id).filter(r => !stuAttSnapIds.has(r.id));
    addedBy100.forEach(r => createdAttIds.push(r.id));

    const customDate = '2026-10-15';
    const adminUpsert = await request(server, {
      method: 'POST',
      path: '/api/admin/attendance',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, { student_id: studentRow.id, course_id: enroll.course_id, date: customDate, status: 'holiday', method: 'manual', remarks: 'Official campus holiday' });
    assert.strictEqual(adminUpsert.status, 200);
    const createdAttId = adminUpsert.json.data.id;
    createdAttIds.push(createdAttId);

    const adminPut = await request(server, {
      method: 'PUT',
      path: `/api/admin/attendance/${createdAttId}`,
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, { status: 'present', remarks: 'Attended makeup offline session' });
    assert.strictEqual(adminPut.status, 200);
    assert.strictEqual(adminPut.json.data.status, 'present');
    assert.strictEqual(adminPut.json.data.updated_by_admin, 1);

    const adminDel = await request(server, {
      method: 'DELETE',
      path: `/api/admin/attendance/${createdAttId}`,
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    });
    assert.strictEqual(adminDel.status, 200);

    // Restore original student 1 records cleanly before continuing
    for (const oldRow of stuAttSnapshot) {
      db.prepare('UPDATE attendance SET status = ?, method = ?, remarks = ?, updated_by_admin = ? WHERE id = ?')
        .run(oldRow.status, oldRow.method, oldRow.remarks, oldRow.updated_by_admin || 0, oldRow.id);
    }
    for (const rid of addedBy100) {
      db.prepare('DELETE FROM attendance WHERE id = ?').run(rid.id);
    }
    if (check3OrigCourse) {
      db.prepare('UPDATE courses SET class_available = ?, class_timing = ? WHERE id = ?')
        .run(check3OrigCourse.class_available, check3OrigCourse.class_timing, enroll.course_id);
    }
    db.prepare('UPDATE registrations SET start_date = ?, end_date = ? WHERE id = ?')
      .run(enroll.start_date, enroll.end_date, enroll.id);
    console.log('✅ CHECK 3 PASS: Student daily attendance, window validation, 1-click 100% Admin override & full Admin CRUD verified');

    // ---------------------------------------------------------
    // CHECK 4: Admin Offline Class Schedule Syncs -> Student Dashboard
    // ---------------------------------------------------------
    const offlineUpd = await request(server, {
      method: 'PUT',
      path: `/admin/courses/${enroll.course_id}`,
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, {
      mode: 'offline',
      duration: '14 Weeks Offline',
      class_timing: '09:30 AM - 12:00 PM',
      trainer_name: 'Karthik M',
      classroom_location: 'Campus Lab 3',
      class_available: 1,
      trainer_available_today: 0,
      trainer_status_note: 'Substitute mentor handling lab review'
    });
    assert.strictEqual(offlineUpd.status, 200, 'Admin updates offline class schedule');

    const updatedCourseCheck4 = db.prepare('SELECT duration, class_timing, classroom_location, trainer_name FROM courses WHERE id = ?').get(enroll.course_id);
    assert.strictEqual(updatedCourseCheck4.duration, '14 Weeks Offline', 'Course duration persisted');
    assert.strictEqual(updatedCourseCheck4.class_timing, '09:30 AM - 12:00 PM', 'Course timing persisted');

    const stuDashUpdated = await request(server, { path: '/student/dashboard', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' } });
    assert.strictEqual(stuDashUpdated.status, 200);
    assert(stuDashUpdated.text.includes('Class Today: Available'), 'Student dashboard shows Class Today status');
    assert(!stuDashUpdated.text.includes('stu-course-meta-sub'), 'Student dashboard removes stu-course-meta-sub subline');
    db.prepare('UPDATE registrations SET confirmed_schedule_days = ? WHERE id = ?').run(enroll.confirmed_schedule_days || null, enroll.id);
    console.log('✅ CHECK 4 PASS: Admin offline class updates sync live to Student Dashboard');

    // ---------------------------------------------------------
    // CHECK 5: Employee Unique Referral Code -> Referred Students Only
    // ---------------------------------------------------------
    const ts = Date.now();
    const empARes = await request(server, { method: 'POST', path: '/api/auth/register' }, {
      name: 'Emp Alpha', email: `emp.alpha.${ts}@arox.com`, phone: '9876500001', password: 'password123', role: 'employee'
    });
    assert.strictEqual(empARes.status, 201);
    const empAId = empARes.json.data.user.id;
    const empACode = empARes.json.data.user.referral_code;
    const empAToken = empARes.json.data.token;
    createdUserIds.push(empAId);
    if (empACode) createdRefCodes.push(empACode);
    assert(empACode && empACode.startsWith('AROX-'), `Employee A auto-received unique referral code: ${empACode}`);

    const empBRes = await request(server, { method: 'POST', path: '/api/auth/register' }, {
      name: 'Emp Beta', email: `emp.beta.${ts}@arox.com`, phone: '9876500002', password: 'password123', role: 'employee'
    });
    assert.strictEqual(empBRes.status, 201);
    const empBId = empBRes.json.data.user.id;
    const empBCode = empBRes.json.data.user.referral_code;
    const empBToken = empBRes.json.data.token;
    createdUserIds.push(empBId);
    if (empBCode) createdRefCodes.push(empBCode);
    assert(empBCode && empBCode !== empACode, 'Employee B has distinct referral code');

    const refStuRes = await request(server, { method: 'POST', path: '/api/auth/register' }, {
      name: 'Referred StudentOne',
      email: `ref.stu.${ts}@example.com`,
      phone: '9876500099',
      password: 'password123',
      role: 'student',
      referral_code: empACode
    });
    assert.strictEqual(refStuRes.status, 201);
    createdUserIds.push(refStuRes.json.data.user.id);
    if (refStuRes.json.data.user.student && refStuRes.json.data.user.student.id) {
      createdStudentIds.push(refStuRes.json.data.user.student.id);
    }

    const empADash = await request(server, { path: '/employee/students', headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee' } });
    const empBDash = await request(server, { path: '/employee/students', headers: { Authorization: `Bearer ${empBToken}`, 'X-Role': 'employee' } });
    assert(empADash.text.includes(`ref.stu.${ts}@example.com`), 'Employee A sees student referred with Emp A code');
    assert(!empBDash.text.includes(`ref.stu.${ts}@example.com`), 'Employee B does NOT see student referred by Emp A');
    console.log('✅ CHECK 5 PASS: Employee unique referral codes & strict referred-student dashboard scoping verified');

    // ---------------------------------------------------------
    // CHECK 6: Multi-Employee Task Assignment
    // ---------------------------------------------------------
    const multiTaskRes = await request(server, {
      method: 'POST',
      path: '/api/employee/tasks',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, {
      title: `MultiTask Verification ${ts}`,
      description: 'Assigned to two employees at once',
      priority: 'high',
      category: 'documentation',
      assigned_to_ids: [empAId, empBId]
    });
    assert.strictEqual(multiTaskRes.status, 200);
    assert.strictEqual(multiTaskRes.json.tasks.length, 2, 'Two tasks created for 2 selected employees');
    multiTaskRes.json.tasks.forEach(t => createdTaskIds.push(t.id));

    const [empATasksPage, empBTasksPage] = await Promise.all([
      request(server, { path: '/employee/tasks', headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee' } }),
      request(server, { path: '/employee/tasks', headers: { Authorization: `Bearer ${empBToken}`, 'X-Role': 'employee' } })
    ]);
    assert(empATasksPage.text.includes(`MultiTask Verification ${ts}`), 'Employee A sees multi-assigned task');
    assert(empBTasksPage.text.includes(`MultiTask Verification ${ts}`), 'Employee B sees multi-assigned task');
    console.log('✅ CHECK 6 PASS: Admin multi-employee task assignment verified');

    // ---------------------------------------------------------
    // CHECK 7: Employee Work Proof Upload (Dropdown + PDF/PPTX/XLSX/DOCX <= 10MB)
    // ---------------------------------------------------------
    const validPdf = buildMultipart(
      { category: 'Client Presentation', title: `Deck Proof ${ts}`, task_id: String(createdTaskIds[0]), remarks: 'Done' },
      { name: 'proof', filename: 'deliverable.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-1.4\n%AROX test proof\n%%EOF') }
    );
    const uploadOk = await request(server, {
      method: 'POST',
      path: '/api/employee/proofs',
      headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee', 'Content-Type': validPdf.contentType }
    }, validPdf.body);
    assert.strictEqual(uploadOk.status, 201, 'Valid .pdf work proof uploaded (201)');
    const proofId = uploadOk.json.data.id;
    createdProofIds.push(proofId);

    const invalidExe = buildMultipart(
      { category: 'Daily Work Report', title: 'Bad File' },
      { name: 'proof', filename: 'malware.exe', contentType: 'application/octet-stream', content: Buffer.from('MZ90') }
    );
    const uploadBad = await request(server, {
      method: 'POST',
      path: '/api/employee/proofs',
      headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee', 'Content-Type': invalidExe.contentType }
    }, invalidExe.body);
    assert.strictEqual(uploadBad.status, 400, 'Disallowed .exe extension cleanly rejected with HTTP 400');

    const adminApprove = await request(server, {
      method: 'PUT',
      path: `/api/admin/proofs/${proofId}/review`,
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, { status: 'approved', review_notes: 'Looks great' });
    assert.strictEqual(adminApprove.status, 200);
    assert.strictEqual(adminApprove.json.data.status, 'approved');
    console.log('✅ CHECK 7 PASS: Employee proof upload (.pdf allowed, .exe rejected) & Admin approval verified');

    // ---------------------------------------------------------
    // CHECK 9: Strict Role Privilege Enforcement (RBAC Matrix)
    // ---------------------------------------------------------
    const unauthPay = await request(server, { method: 'POST', path: '/api/payments' }, { registration_id: 'X', amount: 1 });
    assert.strictEqual(unauthPay.status, 401, 'Unauthenticated POST /api/payments rejected with 401');

    const unauthSync = await request(server, { method: 'POST', path: '/api/sync/broadcast' }, { eventType: 'x' });
    assert.strictEqual(unauthSync.status, 401, 'Unauthenticated POST /api/sync/broadcast rejected with 401');

    const empPayMut = await request(server, {
      method: 'PUT', path: '/api/payments/1', headers: { Authorization: `Bearer ${empToken}`, 'X-Role': 'employee' }
    }, { amount: 100 });
    assert.strictEqual(empPayMut.status, 403, 'Employee blocked from mutating payments (Show Only -> 403)');

    const empRegMut = await request(server, {
      method: 'PUT', path: '/api/registrations/1', headers: { Authorization: `Bearer ${empToken}`, 'X-Role': 'employee' }
    }, { total_amount: 100 });
    assert.strictEqual(empRegMut.status, 403, 'Employee blocked from modifying student financial fees (403)');

    const empStudentWeb = await request(server, {
      path: '/student/dashboard', headers: { Authorization: `Bearer ${empToken}` }
    });
    assert([302, 403].includes(empStudentWeb.status), 'Employee blocked from accessing Student portal directly');

    const empAssignOtherTask = await request(server, {
      method: 'POST',
      path: '/api/employee/tasks',
      headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee' }
    }, { title: 'Unauthorized assign', assigned_to: empBId });
    assert.strictEqual(empAssignOtherTask.status, 403, 'Employee cannot assign task to another employee (403)');

    const empDeleteAdminTask = await request(server, {
      method: 'DELETE',
      path: `/api/employee/tasks/${createdTaskIds[0]}`,
      headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee' }
    });
    assert.strictEqual(empDeleteAdminTask.status, 403, 'Employee cannot delete Admin-assigned task (403)');

    const empDelApprovedProof = await request(server, {
      method: 'DELETE',
      path: `/api/employee/proofs/${proofId}`,
      headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee' }
    });
    assert.strictEqual(empDelApprovedProof.status, 403, 'Employee cannot delete Admin-approved proof (403)');

    const empDelOtherProof = await request(server, {
      method: 'DELETE',
      path: `/api/employee/proofs/${proofId}`,
      headers: { Authorization: `Bearer ${empBToken}`, 'X-Role': 'employee' }
    });
    assert.strictEqual(empDelOtherProof.status, 403, 'Employee B cannot delete Employee A proof (403)');

    const stuAdminApi = await request(server, {
      path: '/api/admin/attendance', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' }
    });
    assert.strictEqual(stuAdminApi.status, 403, 'Student blocked from Admin attendance API (403)');

    const [stuFull100, empFull100] = await Promise.all([
      request(server, { method: 'POST', path: '/api/admin/attendance/full-100', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' } }, { student_id: 1 }),
      request(server, { method: 'POST', path: '/api/admin/attendance/full-100', headers: { Authorization: `Bearer ${empToken}`, 'X-Role': 'employee' } }, { student_id: 1 })
    ]);
    assert.strictEqual(stuFull100.status, 403, 'Student blocked from Admin 100% attendance override API (403)');
    assert.strictEqual(empFull100.status, 403, 'Employee blocked from Admin 100% attendance override API (403)');

    const stuEmpApi = await request(server, {
      path: '/api/employee/proofs', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' }
    });
    assert.strictEqual(stuEmpApi.status, 403, 'Student blocked from Employee proof API (403)');
    console.log('✅ CHECK 9 PASS: Complete RBAC & ownership boundary matrix verified');

    // ---------------------------------------------------------
    // CHECK 10: Direct-Registered Referred Student -> Browse Courses CTA (Register Internship removed) + Referral Auto-Inherit & Credential Reuse
    // ---------------------------------------------------------
    const customStuEmail = `direct.ref.${ts}@example.com`;
    const customStuPass = 'KeepMySecret#2026';
    const directRegRes = await request(server, { method: 'POST', path: '/api/auth/register' }, {
      name: 'Direct RefStudent',
      email: customStuEmail,
      phone: '9876500111',
      password: customStuPass,
      role: 'student',
      referral_code: empACode
    });
    assert.strictEqual(directRegRes.status, 201, 'Direct student registration succeeds');
    const directUserId = directRegRes.json.data.user.id;
    const directStuToken = directRegRes.json.data.token;
    createdUserIds.push(directUserId);
    const directStudentRow = db.prepare('SELECT * FROM students WHERE user_id = ?').get(directUserId);
    if (directStudentRow) createdStudentIds.push(directStudentRow.id);

    const [directDash, directCourses] = await Promise.all([
      request(server, { path: '/student/dashboard', headers: { Authorization: `Bearer ${directStuToken}`, 'X-Role': 'student' } }),
      request(server, { path: '/student/courses', headers: { Authorization: `Bearer ${directStuToken}`, 'X-Role': 'student' } })
    ]);
    assert.strictEqual(directDash.status, 200);
    assert.strictEqual(directCourses.status, 200);
    assert(!directDash.text.includes('Register Internship') && !directDash.text.includes('/apply.html?tab=internship'),
      'Register Internship CTA & linked /apply.html?tab=internship removed from Student Dashboard');
    assert(!directCourses.text.includes('Register Internship') && !directCourses.text.includes('/apply.html?tab=internship'),
      'Register Internship CTA & linked /apply.html?tab=internship removed from Student My Courses');
    assert(directDash.text.includes('Browse Courses') && directCourses.text.includes('Browse Courses'),
      'Unenrolled student sees Browse Courses CTA instead');

    // Apply via /api/registrations/apply authenticated WITHOUT passing referral_code -> does NOT auto-inherit & preserves credentials
    const applyMp = buildMultipart({
      first_name: 'Direct',
      last_name: 'RefStudent',
      email: customStuEmail,
      phone: '9876500111',
      gender: 'male',
      college: 'PSG Tech',
      university: 'Anna University',
      degree: 'B.E. / B.Tech',
      department: 'CSE',
      graduation_year: '2026',
      course: 'Full Stack Web Development',
      learning_mode: 'Online Live Mentored',
      course_duration: '3 Months',
      course_start_date: '2026-12-01'
    });
    const applyRes = await request(server, {
      method: 'POST',
      path: '/api/registrations/apply',
      headers: { Authorization: `Bearer ${directStuToken}`, 'Content-Type': applyMp.contentType }
    }, applyMp.body);
    assert.strictEqual(applyRes.status, 201, 'Already-registered student submits internship application cleanly');
    assert.strictEqual(applyRes.json.data.alreadyRegisteredUser, true, 'API flags alreadyRegisteredUser: true');
    assert.strictEqual(applyRes.json.data.credentials, null, 'API does NOT recreate/return bogus default credentials');
    assert.strictEqual(applyRes.json.data.referralCode, null, 'Enrollment without referral_code does NOT auto-inherit student account referral');
    assert.strictEqual(applyRes.json.data.registrationId, null, 'Reg ID is omitted for new course enrollments');
    createdRegIds.push(applyRes.json.data.id);

    const reloginCheck = await request(server, { method: 'POST', path: '/api/auth/login' }, {
      email: customStuEmail, password: customStuPass, role: 'student'
    });
    assert.strictEqual(reloginCheck.status, 200, 'Existing student password remains completely intact after internship apply');
    console.log('✅ CHECK 10 PASS: Register Internship CTA, decoupled referral non-inheritance & credential reuse verified');

    // ---------------------------------------------------------
    // CHECK 11: Admin Employee-Wise Referred Students Overlay Templates (not rendered above toolbar)
    // ---------------------------------------------------------
    const adminRefPage = await request(server, {
      path: '/admin/referrals',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    });
    assert.strictEqual(adminRefPage.status, 200, 'Admin referrals page loads');
    const toolbarIdx = adminRefPage.text.indexOf('class="catalogue-toolbar"');
    const empSectionIdx = adminRefPage.text.indexOf('emp-referral-section');
    assert(toolbarIdx !== -1 && empSectionIdx > toolbarIdx, 'emp-referral-section is NOT shown above catalogue-toolbar on initial load');
    assert(adminRefPage.text.includes('id="emp-referral-templates" hidden'), 'Employee referral sections are stored hidden inside overlay templates');
    const empASectStart = adminRefPage.text.indexOf(`id="emp-${empAId}"`);
    const empBSectStart = adminRefPage.text.indexOf(`id="emp-${empBId}"`);
    assert(empASectStart !== -1 && empBSectStart !== -1, 'Both employees render as separate overlay referral sections');
    const empASectionHtml = adminRefPage.text.slice(empASectStart, adminRefPage.text.indexOf('</section>', empASectStart));
    const empBSectionHtml = adminRefPage.text.slice(empBSectStart, adminRefPage.text.indexOf('</section>', empBSectStart));
    assert(empASectionHtml.includes(empACode) && empASectionHtml.includes(customStuEmail) && empASectionHtml.includes(`ref.stu.${ts}@example.com`),
      'Employee A overlay section lists Emp A referral code and both enrolled and direct referred students');
    assert(empBSectionHtml.includes(empBCode) && !empBSectionHtml.includes(customStuEmail),
      'Employee B overlay section displays Emp B code cleanly isolated from Emp A students');
    console.log('✅ CHECK 11 PASS: Admin employee-wise referred students overlay templates & isolation verified');

    // ---------------------------------------------------------
    // CHECK 12: Admin Task Attachment (.xlsx/.docx/.pptx/.pdf <=10MB) + Employee Download & Preview
    // ---------------------------------------------------------
    const xlsxBuf = buildStoredZip({
      '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>',
      'xl/sharedStrings.xml': '<sst><si><t>Student</t></si><si><t>Status</t></si><si><t>Completed</t></si></sst>',
      'xl/workbook.xml': '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Lead Tracker" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Kavin</t></is></c><c r="B2" t="s"><v>2</v></c></row></sheetData></worksheet>'
    });
    const docxBuf = buildStoredZip({
      'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>AROX SOP Brief</w:t></w:r></w:p><w:p><w:r><w:t>Call shortlisted leads before 4 PM.</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Batch</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Target</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'
    });
    const pptxBuf = buildStoredZip({
      'ppt/slides/slide1.xml': '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Q4 Internship Deck</a:t></a:r></a:p><a:p><a:r><a:t>Target 100 Colleges</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'
    });

    const badTaskMp = buildMultipart(
      { title: 'Invalid Attachment Task', assigned_to_ids: String(empAId) },
      { name: 'attachment', filename: 'script.exe', contentType: 'application/octet-stream', content: Buffer.from('MZ90') }
    );
    const badTaskRes = await request(server, {
      method: 'POST',
      path: '/api/employee/tasks',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin', 'Content-Type': badTaskMp.contentType }
    }, badTaskMp.body);
    assert.strictEqual(badTaskRes.status, 400, 'Disallowed .exe task attachment rejected with 400');

    const xlsxMp = buildMultipart(
      { title: `Excel Report Task ${ts}`, description: 'Review sheet', priority: 'high', assigned_to_ids: String(empAId) },
      { name: 'attachment', filename: 'leads_tracker.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', content: xlsxBuf }
    );
    const xlsxRes = await request(server, {
      method: 'POST',
      path: '/api/employee/tasks',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin', 'Content-Type': xlsxMp.contentType }
    }, xlsxMp.body);
    assert.strictEqual(xlsxRes.status, 200, 'Admin creates task with .xlsx attachment');
    const xlsxTaskId = xlsxRes.json.task.id;
    createdTaskIds.push(xlsxTaskId);
    assert.strictEqual(xlsxRes.json.task.attachment_ext, 'xlsx');

    const docxMp = buildMultipart(
      { title: `Docx SOP Task ${ts}`, assigned_to_ids: `${empAId},${empBId}` },
      { name: 'attachment', filename: 'sop_guide.docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', content: docxBuf }
    );
    const docxRes = await request(server, {
      method: 'POST',
      path: '/api/employee/tasks',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin', 'Content-Type': docxMp.contentType }
    }, docxMp.body);
    assert.strictEqual(docxRes.status, 200, 'Admin assigns multi-employee task with .docx attachment');
    docxRes.json.tasks.forEach(t => createdTaskIds.push(t.id));
    const docxTaskId = docxRes.json.tasks[0].id;

    const pptxMp = buildMultipart(
      { title: `Deck Brief Task ${ts}`, assigned_to_ids: String(empAId) },
      { name: 'attachment', filename: 'campus_deck.pptx', contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', content: pptxBuf }
    );
    const pptxRes = await request(server, {
      method: 'POST',
      path: '/api/employee/tasks',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin', 'Content-Type': pptxMp.contentType }
    }, pptxMp.body);
    assert.strictEqual(pptxRes.status, 200, 'Admin creates task with .pptx attachment');
    const pptxTaskId = pptxRes.json.task.id;
    createdTaskIds.push(pptxTaskId);

    const empTasksHtml = await request(server, {
      path: '/employee/tasks',
      headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee' }
    });
    assert.strictEqual(empTasksHtml.status, 200);
    assert(empTasksHtml.text.includes('leads_tracker.xlsx') && empTasksHtml.text.includes('openTaskAttachmentPreview'),
      'Employee Tasks view displays uploaded task document with View & Download controls');

    const [dlXlsx, pvXlsx, pvDocx, pvPptx, empBForbidden] = await Promise.all([
      request(server, { path: `/api/employee/tasks/${xlsxTaskId}/attachment?download=1`, headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee' } }),
      request(server, { path: `/api/employee/tasks/${xlsxTaskId}/attachment/preview`, headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee' } }),
      request(server, { path: `/api/employee/tasks/${docxTaskId}/attachment/preview`, headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee' } }),
      request(server, { path: `/api/employee/tasks/${pptxTaskId}/attachment/preview`, headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee' } }),
      request(server, { path: `/api/employee/tasks/${xlsxTaskId}/attachment/preview`, headers: { Authorization: `Bearer ${empBToken}`, 'X-Role': 'employee' } })
    ]);

    assert.strictEqual(dlXlsx.status, 200, 'Assigned employee downloads task attachment');
    assert.strictEqual(pvXlsx.status, 200, 'XLSX preview API succeeds');
    assert.strictEqual(pvXlsx.json.preview.type, 'xlsx');
    assert.strictEqual(pvXlsx.json.preview.sheets[0].name, 'Lead Tracker');
    assert.deepStrictEqual(pvXlsx.json.preview.sheets[0].rows[1], ['Kavin', 'Completed']);

    assert.strictEqual(pvDocx.status, 200, 'DOCX preview API succeeds');
    assert.strictEqual(pvDocx.json.preview.type, 'docx');
    assert(JSON.stringify(pvDocx.json.preview.blocks).includes('AROX SOP Brief'), 'DOCX preview parses heading & body');

    assert.strictEqual(pvPptx.status, 200, 'PPTX preview API succeeds');
    assert.strictEqual(pvPptx.json.preview.type, 'pptx');
    assert.strictEqual(pvPptx.json.preview.slides[0].title, 'Q4 Internship Deck');

    assert.strictEqual(empBForbidden.status, 403, 'Unassigned employee blocked from accessing another employee task document (403)');
    console.log('✅ CHECK 12 PASS: Task document upload (.xlsx/.docx/.pptx), download & in-browser preview verified');

    // ---------------------------------------------------------
    // CHECK 13: Welcome Banner Removal, Sync Capsule Removal, Mobile+Desktop Bell & Targeted Notifications
    // ---------------------------------------------------------
    const [freshStuDash, syncJsRes] = await Promise.all([
      request(server, { path: '/student/dashboard', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' } }),
      request(server, { path: '/erp-assets/js/sync-client.js' })
    ]);
    assert.strictEqual(freshStuDash.status, 200);
    assert.strictEqual(syncJsRes.status, 200);

    // 13a. Black welcome/offer-letter banner removed from Student dashboard
    assert(
      !freshStuDash.text.includes('Welcome to AROX Tech,') &&
      !freshStuDash.text.includes('Download Offer Letter') &&
      !directDash.text.includes('Welcome to AROX Tech,'),
      'Black Welcome / Download Offer Letter banner cards removed from Student dashboard'
    );

    // 13b. Sync capsules removed across all 3 panels & notification bell + red dot enabled on desktop & mobile
    for (const [label, page] of [['Admin', adminDash], ['Employee', empDash], ['Student', freshStuDash]]) {
      assert(
        !page.text.includes('admin-sync-capsule') &&
        !page.text.includes('employee-sync-capsule') &&
        !page.text.includes('student-sync-capsule') &&
        !page.text.includes('id="admin-sync-capsule"') &&
        !page.text.includes('class="sync-status-capsule'),
        `${label} panel topbar removes *-sync-capsule`
      );
      assert(
        page.text.includes('erp-notif-wrapper') &&
        !page.text.includes('erp-notif-wrapper hidden md:inline-flex') &&
        page.text.includes('erp-notif-trigger') &&
        page.text.includes('erp-notif-dot') &&
        !page.text.includes('.erp-topbar-right button[title="Notifications"]'),
        `${label} panel enables erp-notif-trigger + erp-notif-dot on both desktop and mobile`
      );
    }
    assert(
      cssRes.text.includes('.erp-notif-dot') &&
      !/@media\s*\(max-width:\s*768px\)[\s\S]*button\[title="Notifications"\]\s*\{[\s\S]*display:\s*none\s*!important/.test(cssRes.text),
      'CSS styles .erp-notif-dot and never hides notification trigger button on mobile'
    );
    assert(
      syncJsRes.text.includes('notification:new') &&
      syncJsRes.text.includes("lowerType.endsWith(':deleted')") &&
      !syncJsRes.text.match(/case\s+'task:created':[\s\S]*showSyncToast\(/),
      'sync-client.js handles notification pings silently, blocks deletes/logins, and avoids alert toast spam'
    );

    // 13c. Delete and Login actions never push alert/bell notifications
    assert.strictEqual(Notification.isBlockedAction('student:deleted'), true, 'Delete action blocked in Notification model');
    assert.strictEqual(Notification.isBlockedAction('task:deleted'), true, 'Task delete blocked in Notification model');
    assert.strictEqual(Notification.isBlockedAction('login'), true, 'Login blocked in Notification model');
    assert.strictEqual(Notification.isBlockedAction('auth:login'), true, 'Auth login blocked in Notification model');
    assert.strictEqual(Notification.isBlockedAction('task:created', { deleted: true }), true, 'Deleted flag blocked');

    const tempDelAttRes = await request(server, {
      method: 'POST',
      path: '/api/admin/attendance',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, { student_id: studentRow.id, course_id: enroll.course_id, date: '2026-11-18', status: 'present', method: 'manual', remarks: 'Temp Delete Row', override_dates: true });
    assert.strictEqual(tempDelAttRes.status, 200, 'Create temporary attendance row for deletion test');
    const tempDelAttId = tempDelAttRes.json.data.id;
    createdAttIds.push(tempDelAttId);

    const notifCountBeforeSuppress = db.prepare('SELECT COUNT(*) AS c FROM notifications').get().c;
    const syncBeforeSuppress = await request(server, { path: '/api/sync/status?since=0' });
    const syncEventsBefore = (syncBeforeSuppress.json && syncBeforeSuppress.json.events) ? syncBeforeSuppress.json.events.length : 0;

    await request(server, { method: 'POST', path: '/api/auth/login' }, {
      email: 'student@arox.com', password: 'student', role: 'student'
    });
    const delTaskRes = await request(server, {
      method: 'DELETE',
      path: `/api/employee/tasks/${pptxTaskId}`,
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    });
    assert([200, 204].includes(delTaskRes.status), 'Task deletion endpoint succeeds cleanly');
    const delAttRes = await request(server, {
      method: 'DELETE',
      path: `/api/admin/attendance/${tempDelAttId}`,
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    });
    assert([200, 204].includes(delAttRes.status), 'Attendance deletion endpoint succeeds cleanly');

    const notifCountAfterSuppress = db.prepare('SELECT COUNT(*) AS c FROM notifications').get().c;
    const syncAfterSuppress = await request(server, { path: '/api/sync/status?since=0' });
    const addedSyncEvents = ((syncAfterSuppress.json && syncAfterSuppress.json.events) || []).slice(syncEventsBefore);
    assert.strictEqual(notifCountAfterSuppress, notifCountBeforeSuppress, 'Login and delete operations produce zero bell notifications');
    assert.strictEqual(
      addedSyncEvents.filter(e => String(e.type || '').includes('delete') || String(e.type || '').includes('login')).length,
      0,
      'Login and delete operations produce zero delete/login sync alert broadcasts'
    );

    // 13d. Role/User-targeted unwatched notifications & click-to-read navigation (/employee/tasks, /admin/tasks, /student/attendance)
    const targetedTaskTitle = `Targeted Task Alpha ${ts}`;
    const targetedTaskRes = await request(server, {
      method: 'POST',
      path: '/api/employee/tasks',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, {
      title: targetedTaskTitle,
      description: 'Targeted notification test',
      priority: 'high',
      category: 'client_outreach',
      assigned_to_ids: [empAId]
    });
    assert.strictEqual(targetedTaskRes.status, 200);
    createdTaskIds.push(targetedTaskRes.json.tasks[0].id);

    const [empANotifs1, empBNotifs1, adminNotifs1, stuNotifs1] = await Promise.all([
      request(server, { path: '/api/notifications', headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee' } }),
      request(server, { path: '/api/notifications', headers: { Authorization: `Bearer ${empBToken}`, 'X-Role': 'employee' } }),
      request(server, { path: '/api/notifications', headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' } }),
      request(server, { path: '/api/notifications', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' } })
    ]);
    assert.strictEqual(empANotifs1.status, 200);
    const alphaTaskNotif = empANotifs1.json.notifications.find(n => (n.message || '').includes(targetedTaskTitle));
    assert(alphaTaskNotif, 'Targeted employee (Emp Alpha) receives task assignment notification');
    assert.strictEqual(alphaTaskNotif.target_url, '/employee/tasks', 'Task notification navigates employee to /employee/tasks');
    assert(
      !empBNotifs1.json.notifications.some(n => (n.message || '').includes(targetedTaskTitle)),
      'Unrelated employee (Emp Beta) does NOT receive Emp Alpha task notification'
    );
    assert(
      !adminNotifs1.json.notifications.some(n => (n.message || '').includes(targetedTaskTitle)),
      'Actor (Admin) does NOT receive self-triggered task assignment notification'
    );
    assert(
      !stuNotifs1.json.notifications.some(n => (n.message || '').includes(targetedTaskTitle)),
      'Student does NOT receive employee task assignment notification'
    );

    // Mark unwatched notification watched on click
    const markReadRes = await request(server, {
      method: 'POST',
      path: `/api/notifications/${alphaTaskNotif.id}/read`,
      headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee' }
    });
    assert.strictEqual(markReadRes.status, 200);
    const empANotifsAfterRead = await request(server, {
      path: '/api/notifications',
      headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee' }
    });
    assert(
      !empANotifsAfterRead.json.notifications.some(n => n.id === alphaTaskNotif.id),
      'Clicked notification is marked watched and excluded from unwatched list'
    );

    // Employee uploads proof -> Admin receives unwatched notification linking to /admin/tasks
    const empProof2 = buildMultipart(
      { category: 'Daily Work Report', title: `Notif Proof ${ts}`, remarks: 'Ready for admin' },
      { name: 'proof', filename: 'report.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-1.4\n%AROX\n%%EOF') }
    );
    const proofNotifRes = await request(server, {
      method: 'POST',
      path: '/api/employee/proofs',
      headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee', 'Content-Type': empProof2.contentType }
    }, empProof2.body);
    assert.strictEqual(proofNotifRes.status, 201);
    createdProofIds.push(proofNotifRes.json.data.id);

    const [adminAfterProof, empBAfterProof, stuAfterProof] = await Promise.all([
      request(server, { path: '/api/notifications', headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' } }),
      request(server, { path: '/api/notifications', headers: { Authorization: `Bearer ${empBToken}`, 'X-Role': 'employee' } }),
      request(server, { path: '/api/notifications', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' } })
    ]);
    const adminProofNotif = adminAfterProof.json.notifications.find(n => (n.message || '').includes(`Notif Proof ${ts}`));
    assert(adminProofNotif, 'Admin receives unwatched notification when employee uploads work proof');
    assert.strictEqual(adminProofNotif.target_url, '/admin/tasks', 'Admin proof notification navigates to /admin/tasks');
    assert(!empBAfterProof.json.notifications.some(n => (n.message || '').includes(`Notif Proof ${ts}`)), 'Other employee isolated from Admin proof alert');
    assert(!stuAfterProof.json.notifications.some(n => (n.message || '').includes(`Notif Proof ${ts}`)), 'Student isolated from Admin proof alert');

    // Admin updates student attendance -> targeted Student receives notification linking to /student/attendance
    if (directStudentRow) {
      const stuAttNotifDate = '2026-11-18';
      const attTargetedRes = await request(server, {
        method: 'POST',
        path: '/api/admin/attendance',
        headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
      }, { student_id: directStudentRow.id, course_id: enroll.course_id, date: stuAttNotifDate, status: 'present', method: 'offline', remarks: `Targeted Attendance ${ts}`, override_dates: true });
      assert.strictEqual(attTargetedRes.status, 200);
      createdAttIds.push(attTargetedRes.json.data.id);

      const [directStuNotifs, otherStuNotifs] = await Promise.all([
        request(server, { path: '/api/notifications', headers: { Authorization: `Bearer ${directStuToken}`, 'X-Role': 'student' } }),
        request(server, { path: '/api/notifications', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' } })
      ]);
      const attNotif = directStuNotifs.json.notifications.find(n => n.event_type === 'attendance:marked' && (n.message || '').includes(stuAttNotifDate));
      assert(attNotif, 'Targeted student receives unwatched attendance update notification');
      assert.strictEqual(attNotif.target_url, '/student/attendance', 'Student attendance notification navigates to /student/attendance');
      assert(
        !otherStuNotifs.json.notifications.some(n => n.id === attNotif.id),
        'Different student does NOT receive another student attendance notification'
      );
    }

    // 13e. Page-scoped sidebar (.erp-nav-item) & top-right bell badges persist until represented page is opened
    const clearEmpTasksBefore = await request(server, {
      method: 'POST',
      path: '/api/notifications/mark-page-read',
      headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee' }
    }, { path: '/employee/tasks' });
    assert.strictEqual(clearEmpTasksBefore.status, 200);
    assert.strictEqual(clearEmpTasksBefore.json.pageCounts['/employee/tasks'] || 0, 0);

    const badgeTaskTitle = `Badge Persistent Task ${ts}`;
    const badgeTaskRes = await request(server, {
      method: 'POST',
      path: '/api/employee/tasks',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, {
      title: badgeTaskTitle,
      description: 'Sidebar & bell badge persistence test',
      priority: 'high',
      category: 'client_outreach',
      assigned_to_ids: [empAId]
    });
    assert.strictEqual(badgeTaskRes.status, 200);
    createdTaskIds.push(badgeTaskRes.json.tasks[0].id);

    const empABadge1 = await request(server, {
      path: '/api/notifications',
      headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee' }
    });
    assert.strictEqual(empABadge1.status, 200);
    assert.strictEqual(empABadge1.json.pageCounts['/employee/tasks'], 1, 'Emp Alpha gets badge count 1 on /employee/tasks nav item');
    assert(empABadge1.json.unreadCount >= 1, 'Emp Alpha top-right bell badge increments');
    const empBBadgeCheck = await request(server, {
      path: '/api/notifications',
      headers: { Authorization: `Bearer ${empBToken}`, 'X-Role': 'employee' }
    });
    assert(
      !empBBadgeCheck.json.notifications.some(n => (n.message || '').includes(badgeTaskTitle)),
      'Emp Beta does NOT receive Emp Alpha badge notification'
    );

    // Visiting another page does NOT clear /employee/tasks badge or unrelated bell count
    const openOtherEmpPage = await request(server, {
      method: 'POST',
      path: '/api/notifications/mark-page-read',
      headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee' }
    }, { path: '/employee/leads' });
    assert.strictEqual(openOtherEmpPage.status, 200);
    assert.strictEqual(openOtherEmpPage.json.pageCounts['/employee/tasks'], 1, '/employee/tasks badge persists while on other pages');
    assert.strictEqual(openOtherEmpPage.json.unreadCount, empABadge1.json.unreadCount, 'Opening unrelated empty page leaves total bell count untouched');

    // Visiting /employee/tasks clears /employee/tasks badge cleanly
    const openEmpTasksPage = await request(server, {
      method: 'POST',
      path: '/api/notifications/mark-page-read',
      headers: { Authorization: `Bearer ${empAToken}`, 'X-Role': 'employee' }
    }, { path: '/employee/tasks' });
    assert.strictEqual(openEmpTasksPage.status, 200);
    assert.strictEqual(openEmpTasksPage.json.pageCounts['/employee/tasks'] || 0, 0, 'Opening /employee/tasks clears nav badge');
    assert.strictEqual(openEmpTasksPage.json.unreadCount, openOtherEmpPage.json.unreadCount - 1, 'Opening /employee/tasks decrements bell badge count by 1');

    // Fee assigning -> targeted Student /student/payments nav badge + bell badge until opened
    const applyRegRow = db.prepare('SELECT id, course_id FROM registrations WHERE id = ?').get(applyRes.json.data.id);
    assert(applyRegRow && applyRegRow.id, 'Applied registration row exists for fee test');
    await request(server, {
      method: 'POST',
      path: '/api/notifications/mark-page-read',
      headers: { Authorization: `Bearer ${directStuToken}`, 'X-Role': 'student' }
    }, { path: '/student/payments' });

    const feeAssignRes = await request(server, {
      method: 'PUT',
      path: `/api/registrations/${applyRegRow.id}`,
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, { total_amount: 15000, paid_amount: 3000, balance_amount: 12000 });
    assert.strictEqual(feeAssignRes.status, 200, 'Admin updates registration fee successfully');

    const [directFeeNotifs, otherStuFeeNotifs] = await Promise.all([
      request(server, { path: '/api/notifications', headers: { Authorization: `Bearer ${directStuToken}`, 'X-Role': 'student' } }),
      request(server, { path: '/api/notifications', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' } })
    ]);
    assert.strictEqual(directFeeNotifs.json.pageCounts['/student/payments'], 1, 'Student receives /student/payments nav badge on fee assignment');
    const feeNotifRow = directFeeNotifs.json.notifications.find(n => n.event_type === 'fee:assigned');
    assert(feeNotifRow && feeNotifRow.target_url === '/student/payments', 'Fee notification targets /student/payments');
    assert(!otherStuFeeNotifs.json.notifications.some(n => n.id === feeNotifRow.id), 'Unrelated student isolated from fee badge');

    const openStuCourses = await request(server, {
      method: 'POST',
      path: '/api/notifications/mark-page-read',
      headers: { Authorization: `Bearer ${directStuToken}`, 'X-Role': 'student' }
    }, { path: '/student/courses' });
    assert.strictEqual(openStuCourses.json.pageCounts['/student/payments'], 1, '/student/payments badge persists when visiting /student/courses');
    const openStuPayments = await request(server, {
      method: 'POST',
      path: '/api/notifications/mark-page-read',
      headers: { Authorization: `Bearer ${directStuToken}`, 'X-Role': 'student' }
    }, { path: '/student/payments' });
    assert.strictEqual(openStuPayments.json.pageCounts['/student/payments'] || 0, 0, 'Opening /student/payments clears payment badge');

    // Review pushing -> Admin /admin/reviews badge on submission + Student /student/reviews badge on reply
    await request(server, {
      method: 'POST',
      path: '/api/notifications/mark-page-read',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, { path: '/admin/reviews' });
    const stuReviewRes = await request(server, {
      method: 'POST',
      path: '/api/reviews',
      headers: { Authorization: `Bearer ${directStuToken}`, 'X-Role': 'student' }
    }, { course_id: applyRegRow.course_id || enroll.course_id || 1, rating: 5, review_text: `Badge Review Submission ${ts}` });
    assert([200, 201].includes(stuReviewRes.status), 'Student submits review cleanly');
    const createdReviewId = (stuReviewRes.json.data && stuReviewRes.json.data.id) || (stuReviewRes.json.review && stuReviewRes.json.review.id);
    if (createdReviewId) createdReviewIds.push(createdReviewId);

    const adminRevNotifs = await request(server, {
      path: '/api/notifications',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    });
    assert((adminRevNotifs.json.pageCounts['/admin/reviews'] || 0) >= 1, 'Admin receives /admin/reviews nav badge when review pushed');

    if (createdReviewId) {
      await request(server, {
        method: 'POST',
        path: '/api/notifications/mark-page-read',
        headers: { Authorization: `Bearer ${directStuToken}`, 'X-Role': 'student' }
      }, { path: '/student/reviews' });

      const adminReplyRes = await request(server, {
        method: 'POST',
        path: `/api/reviews/${createdReviewId}/reply`,
        headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
      }, { reply: `Badge Admin Reply ${ts}` });
      assert.strictEqual(adminReplyRes.status, 200, 'Admin pushes reply to student review');

      const stuRevNotifs = await request(server, {
        path: '/api/notifications',
        headers: { Authorization: `Bearer ${directStuToken}`, 'X-Role': 'student' }
      });
      assert.strictEqual(stuRevNotifs.json.pageCounts['/student/reviews'], 1, 'Student receives /student/reviews badge when Admin pushes review reply');

      const openStuRev = await request(server, {
        method: 'POST',
        path: '/api/notifications/mark-page-read',
        headers: { Authorization: `Bearer ${directStuToken}`, 'X-Role': 'student' }
      }, { path: '/student/reviews' });
      assert.strictEqual(openStuRev.json.pageCounts['/student/reviews'] || 0, 0, 'Opening /student/reviews clears Student review badge');
    }

    const openAdminRev = await request(server, {
      method: 'POST',
      path: '/api/notifications/mark-page-read',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, { path: '/admin/reviews' });
    assert.strictEqual(openAdminRev.json.pageCounts['/admin/reviews'] || 0, 0, 'Opening /admin/reviews clears Admin review badge');

    console.log('✅ CHECK 13 PASS: Welcome banner removal, capsule removal, desktop/mobile bell + persistent page-scoped nav badges verified');

    // ---------------------------------------------------------
    // CHECK 14: Master Prompt End-to-End Integration (Cases 1-6, Security, Mentor Courses,
    // Today Class ON/OFF, Google Links, Certificate Approval + PDF/PNG + Public Verify, Root Server)
    // ---------------------------------------------------------
    const ts14 = Date.now();
    const applyEmail1 = `master_stu_${ts14}@example.com`;
    let allCoursesForTest = db.prepare('SELECT id, title, slug FROM courses WHERE is_active = 1 ORDER BY id ASC').all();
    let createdSecondCourseId = null;
    if (allCoursesForTest.length < 2) {
      const c2CreateRes = await request(server, {
        method: 'POST',
        path: '/admin/courses',
        headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
      }, {
        title: `Multi Enrollment Program ${ts14}`,
        slug: `multi-enroll-${ts14}`,
        category: 'internship',
        mode: 'online',
        duration: '8 Weeks',
        price: 9000,
        is_active: 1
      });
      if (c2CreateRes.json && c2CreateRes.json.id) createdSecondCourseId = c2CreateRes.json.id;
      allCoursesForTest = db.prepare('SELECT id, title, slug FROM courses WHERE is_active = 1 ORDER BY id ASC').all();
    }
    assert(allCoursesForTest.length >= 2, 'At least 2 courses exist for multi-enrollment testing');
    const cTest1 = allCoursesForTest[0];
    const cTest2 = allCoursesForTest[1];

    // 14a: Enrollment Case 1 (New Email) requires user-created password (no auto-set email prefix password)
    const applyCustomPass = 'CustomEnroll#2026';
    const applyMissingPassRes = await request(server, { method: 'POST', path: '/api/registrations/apply' }, {
      first_name: 'Master',
      last_name: 'Student',
      email: applyEmail1,
      phone: '9876501122',
      course_id: cTest1.id,
      college: 'MIT Test Campus',
      department: 'CSE',
      mode: 'offline'
    });
    assert.strictEqual(applyMissingPassRes.status, 400, 'Guest enrollment without password must be rejected (400)');
    assert.strictEqual(applyMissingPassRes.json && applyMissingPassRes.json.code, 'PASSWORD_REQUIRED');

    const applyRes1 = await request(server, { method: 'POST', path: '/api/registrations/apply' }, {
      first_name: 'Master',
      last_name: 'Student',
      email: applyEmail1,
      password: applyCustomPass,
      phone: '9876501122',
      course_id: cTest1.id,
      college: 'MIT Test Campus',
      department: 'CSE',
      mode: 'offline'
    });
    assert.strictEqual(applyRes1.status, 201, 'Guest enrollment with user-created password succeeds (201)');
    assert(!applyRes1.json.data.credentials || !applyRes1.json.data.credentials.password, 'Response must not expose/generate auto-set default password');
    assert.strictEqual(applyRes1.status, 201, 'Case 1 new email apply enrollment returns 201');
    assert(applyRes1.json.data && String(applyRes1.json.data.studentId || '').startsWith('AROX-STU-'), 'New student receives sequential AROX-STU-XXXXXX permanent ID');
    createdRegIds.push(applyRes1.json.data.id);

    const applyStuRow = db.prepare('SELECT id, user_id, student_id FROM students WHERE UPPER(email) = UPPER(?)').get(applyEmail1);
    assert(applyStuRow && applyStuRow.user_id, 'Student profile & linked user created cleanly');
    createdStudentIds.push(applyStuRow.id);
    createdUserIds.push(applyStuRow.user_id);

    // Case 2: Guest trying to apply again with existing email MUST authenticate first (409 LOGIN_REQUIRED_EXISTING_ACCOUNT)
    const applyDupGuestRes = await request(server, { method: 'POST', path: '/api/registrations/apply' }, {
      first_name: 'Master',
      last_name: 'Student',
      email: applyEmail1,
      phone: '9876501122',
      course_id: cTest1.id
    });
    assert.strictEqual(applyDupGuestRes.status, 409, 'Case 2 guest submission with existing email prompts login (409)');
    assert.strictEqual(applyDupGuestRes.json.code, 'LOGIN_REQUIRED_EXISTING_ACCOUNT');

    // Email-prefix auto-password must fail; user-created password must succeed
    const prefixLoginFail = await request(server, { method: 'POST', path: '/api/auth/login' }, {
      email: applyEmail1, password: applyEmail1.split('@')[0], role: 'student'
    });
    assert.strictEqual(prefixLoginFail.status, 401, 'Auto-set email prefix password must NOT log in');

    const applyLogin = await request(server, { method: 'POST', path: '/api/auth/login' }, {
      email: applyEmail1, password: applyCustomPass, role: 'student'
    });
    assert(applyLogin.json && applyLogin.json.data && applyLogin.json.data.token, 'Student signs in with user-created password');
    const applyToken = applyLogin.json.data.token;

    // Case 4: Logged-in student cannot submit another registered account's email
    const case4MismatchRes = await request(server, {
      method: 'POST',
      path: '/api/registrations/apply',
      headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' }
    }, {
      first_name: 'Master',
      last_name: 'Student',
      email: 'admin@arox.com',
      phone: '9876501122',
      course_id: cTest2.id
    });
    assert.strictEqual(case4MismatchRes.status, 409, 'Case 4 other existing account email while logged in blocked cleanly (409)');
    assert.strictEqual(case4MismatchRes.json.code, 'EMAIL_BELONGS_TO_OTHER_ACCOUNT');

    // Case 5: Logged-in student duplicate active/pending enrollment in SAME course is blocked
    const applyDupAuthRes = await request(server, {
      method: 'POST',
      path: '/api/registrations/apply',
      headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' }
    }, {
      first_name: 'Master',
      last_name: 'Student',
      email: applyEmail1,
      phone: '9876501122',
      course_id: cTest1.id
    });
    assert.strictEqual(applyDupAuthRes.status, 409, 'Case 5 active/pending duplicate course enrollment is blocked (409)');
    assert.strictEqual(applyDupAuthRes.json.code, 'ALREADY_ENROLLED');

    // Policy A1: Cancelling prior enrollment permits clean re-enrollment in SAME course while logged in
    const applyRegRow1 = db.prepare('SELECT id FROM registrations WHERE id = ?').get(applyRes1.json.data.id);
    db.prepare("UPDATE registrations SET status = 'cancelled' WHERE id = ?").run(applyRegRow1.id);
    const applyReEnroll = await request(server, {
      method: 'POST',
      path: '/api/registrations/apply',
      headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' }
    }, {
      first_name: 'Master',
      last_name: 'Student',
      email: applyEmail1,
      phone: '9876501122',
      course_id: cTest1.id,
      mode: 'online'
    });
    assert.strictEqual(applyReEnroll.status, 201, 'Policy A1 allows re-enrollment after prior cancelled status');
    createdRegIds.push(applyReEnroll.json.data.id);

    // Case 3: Logged-in student enrolling in DIFFERENT course reuses permanent student_id
    const applyCourse2 = await request(server, {
      method: 'POST',
      path: '/api/registrations/apply',
      headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' }
    }, {
      first_name: 'Master',
      last_name: 'Student',
      email: applyEmail1,
      phone: '9876501122',
      course_id: cTest2.id,
      mode: 'online',
      certificate_types: 'Internship Certificate, Attendance Certificate, Project Certificate'
    });
    assert.strictEqual(applyCourse2.status, 201, 'Case 3 second different course enrollment returns 201');
    assert.strictEqual(applyCourse2.json.data.studentId, applyStuRow.student_id, 'Reuses exact existing permanent student ID');
    createdRegIds.push(applyCourse2.json.data.id);

    // 14b: Student Ownership & Security Boundaries

    // Non-today attendance update/mark blocked (403)
    const pastMarkRes = await request(server, {
      method: 'POST',
      path: '/api/student/attendance/mark',
      headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' }
    }, { course_id: cTest1.id, date: '2024-01-01', status: 'present' });
    assert.strictEqual(pastMarkRes.status, 403, 'Student blocked from marking non-today past date attendance (403)');

    // Review on unenrolled course blocked (403)
    const unEnrolledCourse = allCoursesForTest.find(c => c.id !== cTest1.id && c.id !== cTest2.id);
    if (unEnrolledCourse) {
      const badReviewRes = await request(server, {
        method: 'POST',
        path: '/api/reviews',
        headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' }
      }, { course_id: unEnrolledCourse.id, rating: 5, review_text: 'Fake unauthorized review' });
      assert.strictEqual(badReviewRes.status, 403, 'Student cannot submit review for unenrolled course (403)');
    }

    // Payment submit-proof IDOR on another student's registration blocked (403) & status tampering ignored
    const otherReg = db.prepare('SELECT id FROM registrations WHERE student_id != ? AND deleted_at IS NULL LIMIT 1').get(applyStuRow.id);
    if (otherReg) {
      const { contentType: idorCt, body: idorBody } = buildMultipart({
        registration_id: otherReg.id,
        amount: '1000',
        transaction_id: `IDOR${ts14}`,
        status: 'confirmed'
      }, {
        name: 'receipt',
        filename: 'proof.png',
        contentType: 'image/png',
        content: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
      });
      const idorPayRes = await request(server, {
        method: 'POST',
        path: '/api/payments/submit-proof',
        headers: {
          Authorization: `Bearer ${applyToken}`,
          'X-Role': 'student',
          'Content-Type': idorCt
        }
      }, idorBody);
      assert.strictEqual(idorPayRes.status, 403, 'Student blocked from submitting payment proof on another student registration (403)');
    }

    // Valid proof submission always lands as 'pending', never auto-confirmed
    const activeReg2 = db.prepare('SELECT id FROM registrations WHERE id = ?').get(applyCourse2.json.data.id);
    const { contentType: pCt, body: pBody } = buildMultipart({
      registration_id: activeReg2.id,
      amount: '5000',
      transaction_id: `UTR${ts14}`,
      status: 'confirmed'
    }, {
      name: 'receipt',
      filename: 'receipt.png',
      contentType: 'image/png',
      content: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
    });
    const ownPayRes = await request(server, {
      method: 'POST',
      path: '/api/payments/submit-proof',
      headers: {
        Authorization: `Bearer ${applyToken}`,
        'X-Role': 'student',
        'Content-Type': pCt
      }
    }, pBody);
    assert.strictEqual(ownPayRes.status, 200, 'Student valid payment proof upload succeeds');
    const savedProofRow = db.prepare('SELECT id, status, receipt_path FROM payments WHERE registration_id = ? ORDER BY id DESC LIMIT 1').get(activeReg2.id);
    assert(savedProofRow && savedProofRow.status === 'pending', 'Client status:confirmed injection ignored — proof remains pending until Admin verification');
    createdPaymentIds.push(savedProofRow.id);

    // 14c: Employee panel mentor courses + internship-only /employee/internships + task Google link validation
    const [empInternPage, empTaskPage] = await Promise.all([
      request(server, { path: '/employee/internships', headers: { Authorization: `Bearer ${empToken}`, 'X-Role': 'employee' } }),
      request(server, { path: '/employee/tasks', headers: { Authorization: `Bearer ${empToken}`, 'X-Role': 'employee' } })
    ]);
    assert.strictEqual(empInternPage.status, 200);
    assert.strictEqual(empTaskPage.status, 200);
    assert(!empTaskPage.text.includes('uploadProofModal') && !empTaskPage.text.includes('Upload Work Proof'), 'Employee tasks page removes upload proof modal & upload task buttons');
    assert(!empTaskPage.text.includes('<input type="checkbox"'), 'Employee tasks page removes table checkbox column');
    assert(empTaskPage.text.includes('Document Attachment') && empTaskPage.text.includes('External Link'), 'Employee tasks table places Document Attachment and External Link in individual columns');
    assert(!empTaskPage.text.includes('src="/js/doc-preview.js"') && empTaskPage.text.includes('/erp-assets/js/doc-preview.js'), 'Correct /erp-assets/js/doc-preview.js script path used in employee/tasks.ejs');

    // Task Google link validation
    const badTaskLink = await request(server, {
      method: 'POST',
      path: '/api/employee/tasks',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, {
      title: `Bad Link ${ts14}`,
      assigned_to_ids: [empUserId],
      link_url: 'javascript:alert(1)'
    });
    assert.strictEqual(badTaskLink.status, 400, 'Invalid javascript: link URL rejected on task creation (400)');

    const goodTaskLink = await request(server, {
      method: 'POST',
      path: '/api/employee/tasks',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, {
      title: `Google Sheet Task ${ts14}`,
      assigned_to_ids: [empUserId],
      link_url: 'https://docs.google.com/spreadsheets/d/aroxTestSheet123/edit',
      link_title: 'Syllabus Sheet',
      link_type: 'Google Sheet'
    });
    assert.strictEqual(goodTaskLink.status, 200, 'Valid Google Workspace link accepted on task creation');
    createdTaskIds.push(goodTaskLink.json.tasks[0].id);

    // 14d: Removed Admin Courses page redirects cleanly to Admin Enrollments + Today's Class ON/OFF live sync
    const adminCoursesPage = await request(server, { path: '/admin/courses', headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' } });
    assert.strictEqual(adminCoursesPage.status, 302, 'Removed GET /admin/courses redirects to /admin/enrollments');
    const adminEnrollmentsPage = await request(server, { path: '/admin/enrollments', headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' } });
    assert.strictEqual(adminEnrollmentsPage.status, 200);
    assert(!adminEnrollmentsPage.text.includes('catalogue-reset-btn'), 'Reset button cleanly removed from Admin enrollments');

    const todayClassToggleRes = await request(server, {
      method: 'PUT',
      path: `/admin/courses/${cTest2.id}/today-class`,
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, { is_open_today: false, note: 'Mentor off campus for seminar' });
    assert.strictEqual(todayClassToggleRes.status, 200, 'Admin Today Class ON/OFF endpoint succeeds');
    const cTest2AfterToggle = db.prepare('SELECT class_available FROM courses WHERE id = ?').get(cTest2.id);
    assert.strictEqual(cTest2AfterToggle.class_available, 0, 'Course class_available persisted as 0 (Class OFF)');
    // Restore Today Class ON
    await request(server, {
      method: 'PUT',
      path: `/admin/courses/${cTest2.id}/today-class`,
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, { is_open_today: true, note: '' });

    // 14e: Certificate Visibility & Eligibility -> Auto-Leave on Expired Window -> Admin Pending Queue -> Hold -> Reject -> Approve -> All 3 Cert Types (Internship, Attendance, Project) PDF/PNG -> Public Verify
    const preEligCoursePage = await request(server, {
      path: `/student/courses/${activeReg2.id}`,
      headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' }
    });
    assert.strictEqual(preEligCoursePage.status, 200, 'Student course detail loads before eligibility');
    assert(
      !preEligCoursePage.text.includes('Internship Certificate') &&
      !preEligCoursePage.text.includes('Attendance Certificate') &&
      !preEligCoursePage.text.includes('Project Certificate'),
      'Official certificates are strictly hidden BEFORE completion + full payment + Admin approval'
    );

    // Auto-mark Absent verification on expired class window (strict 3-status attendance)
    const autoLeaveIst = getIstNowInfo();
    if (autoLeaveIst.nowMinutes >= 15) {
      const closedWin = `${formatMinutesTo12Hr(Math.max(1, autoLeaveIst.nowMinutes - 45))} - ${formatMinutesTo12Hr(autoLeaveIst.nowMinutes - 5)}`;
      db.prepare('UPDATE courses SET class_available = 1, class_timing = ? WHERE id = ?').run(closedWin, cTest2.id);
      db.prepare("UPDATE registrations SET assignment_confirmed = 1, confirmed_schedule_days = 'Daily', class_timing = ?, start_date = ?, end_date = ? WHERE id = ?")
        .run(closedWin, autoLeaveIst.todayStr, new Date(Date.now() + (330 * 60000) + 86400000).toISOString().split('T')[0], activeReg2.id);
      const expiredMarkRes = await request(server, {
        method: 'POST',
        path: '/api/student/attendance/mark',
        headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' }
      }, { course_id: cTest2.id, status: 'present', method: 'online' });
      assert.strictEqual(expiredMarkRes.status, 403, 'Expired conducting class window blocks student attendance marking (403)');
      assert.strictEqual(expiredMarkRes.json.autoAbsentMarked, true, 'Expired session triggers automatic Absent recording');
      const autoLeaveRow = db.prepare('SELECT id, status, remarks FROM attendance WHERE student_id = ? AND course_id = ? AND date = ?')
        .get(applyStuRow.id, cTest2.id, autoLeaveIst.todayStr);
      assert(autoLeaveRow && autoLeaveRow.status === 'absent', 'Auto-marked Absent row persisted in SQLite');
      db.prepare('DELETE FROM attendance WHERE id = ?').run(autoLeaveRow.id);
      db.prepare('UPDATE courses SET class_timing = NULL WHERE id = ?').run(cTest2.id);
    }

    const ineligCheck = await request(server, {
      method: 'POST',
      path: `/api/certificates/eligibility/${activeReg2.id}/check`,
      headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' }
    });
    assert.strictEqual(ineligCheck.status, 200);
    assert.strictEqual(ineligCheck.json.eligible, false, 'Incomplete/unverified enrollment is NOT eligible for certificate');

    // Fulfill completion + fee clearance + valid recorded >=75% attendance + active capstone project approval if required
    db.prepare("UPDATE registrations SET status = 'completed', total_amount = 5000, paid_amount = 5000, balance_amount = 0 WHERE id = ?").run(activeReg2.id);
    const attTodayIst = new Date(Date.now() + 330 * 60000).toISOString().split('T')[0];
    const attInsRes = db.prepare("INSERT OR REPLACE INTO attendance (student_id, course_id, date, status, method, remarks, marked_by) VALUES (?, ?, ?, 'present', 'online', 'Final review', ?)").run(applyStuRow.id, cTest2.id, attTodayIst, adminLogin.json.data.user.id);
    if (attInsRes && attInsRes.lastInsertRowid) createdAttIds.push(attInsRes.lastInsertRowid);

    const activeCourseProjects = db.prepare('SELECT id FROM projects WHERE course_id = ? AND is_active = 1').all(cTest2.id);
    for (const proj of activeCourseProjects) {
      const projSubRes = await request(server, {
        method: 'POST',
        path: '/api/student/project/submit',
        headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' }
      }, {
        project_id: proj.id,
        title: `Master Capstone Submission ${ts14}`,
        github_link: 'https://github.com/arox-test/capstone-project',
        description: 'Completed capstone deliverables'
      });
      assert([200, 201].includes(projSubRes.status), 'Student capstone project submission succeeds');
      const subId = (projSubRes.json && projSubRes.json.data && projSubRes.json.data.id)
        || (db.prepare('SELECT id FROM project_submissions WHERE student_id = ? AND project_id = ? ORDER BY id DESC LIMIT 1').get(applyStuRow.id, proj.id) || {}).id;
      assert(subId, 'Project submission ID recorded');
      const projRevRes = await request(server, {
        method: 'POST',
        path: `/api/admin/projects/${subId}/review`,
        headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
      }, { status: 'approved', grade: 'A+', feedback: 'Verified capstone deliverable' });
      assert.strictEqual(projRevRes.status, 200, 'Admin approves capstone project submission');
    }

    const eligCheck = await request(server, {
      method: 'POST',
      path: `/api/certificates/eligibility/${activeReg2.id}/check`,
      headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' }
    });
    assert.strictEqual(eligCheck.status, 200);
    assert.strictEqual(eligCheck.json.eligible, true, 'Completed + fee-cleared + >=75% attended enrollment becomes eligible -> ' + JSON.stringify(eligCheck.json));
    assert(eligCheck.json.certificate && eligCheck.json.certificate.approval_status === 'pending_approval', 'Eligible certificate queues as pending_approval and is NEVER auto-issued');
    const certDbId = eligCheck.json.certificate.id;
    const certPublicCode = eligCheck.json.certificate.certificate_id;
    createdCertIds.push(certDbId);

    // Certificates must STILL remain hidden while pending_approval (before Admin approval)
    const pendingCoursePage = await request(server, {
      path: `/student/courses/${activeReg2.id}`,
      headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' }
    });
    assert(
      !pendingCoursePage.text.includes('Internship Certificate') &&
      !pendingCoursePage.text.includes('Attendance Certificate') &&
      !pendingCoursePage.text.includes('Project Certificate'),
      'Official certificates remain hidden while pending Admin approval'
    );

    // Student cannot download PDF before Admin approval
    const blockedDownloadRes = await request(server, {
      path: `/api/certificates/${certDbId}/download?format=pdf`,
      headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' }
    });
    assert.strictEqual(blockedDownloadRes.status, 403, 'Student cannot download unapproved pending certificate (403)');

    // Admin Hold -> Reject -> Approve lifecycle
    const holdRes = await request(server, {
      method: 'POST',
      path: `/api/certificates/${certDbId}/hold`,
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, { reason: 'Verifying capstone repo' });
    assert.strictEqual(holdRes.status, 200);
    assert.strictEqual(holdRes.json.data.approval_status, 'on_hold');

    const rejectRes = await request(server, {
      method: 'POST',
      path: `/api/certificates/${certDbId}/reject`,
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, { reason: 'Retry approval check' });
    assert.strictEqual(rejectRes.status, 200);
    assert.strictEqual(rejectRes.json.data.approval_status, 'rejected');

    const approveRes = await request(server, {
      method: 'POST',
      path: `/api/certificates/${certDbId}/approve`,
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    });
    assert.strictEqual(approveRes.status, 200);
    assert.strictEqual(approveRes.json.data.approval_status, 'approved');
    assert.strictEqual(approveRes.json.data.status, 'issued');

    // After completion + full payment + Admin approval, Course Detail renders all 3 certificates with PDF + PNG
    const postApprovalCoursePage = await request(server, {
      path: `/student/courses/${activeReg2.id}`,
      headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' }
    });
    assert(postApprovalCoursePage.text.includes('Internship Certificate'), 'Approved course detail renders Internship Certificate');
    assert(postApprovalCoursePage.text.includes('Attendance Certificate'), 'Approved course detail renders Attendance Certificate');
    assert(postApprovalCoursePage.text.includes('Project Certificate'), 'Approved course detail renders Project Certificate');
    assert(postApprovalCoursePage.text.includes('What You Will Learn') && postApprovalCoursePage.text.includes('Portions Covered'), 'Course detail renders Skills & Portions Covered sections');

    // Repeated PDF & PNG downloads succeed permanently across ALL 3 certificate types
    const [pdf1, pdf2, png1, attPdf, attPng, projPdf, projPng] = await Promise.all([
      request(server, { path: `/api/certificates/${certDbId}/download?format=pdf&docType=internship`, headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' } }),
      request(server, { path: `/api/certificates/${certDbId}/download?format=pdf`, headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' } }),
      request(server, { path: `/api/certificates/${certDbId}/download?format=png&docType=internship`, headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' } }),
      request(server, { path: `/api/certificates/${certDbId}/download?format=pdf&docType=attendance`, headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' } }),
      request(server, { path: `/api/certificates/${certDbId}/download?format=png&docType=attendance`, headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' } }),
      request(server, { path: `/api/certificates/${certDbId}/download?format=pdf&docType=project`, headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' } }),
      request(server, { path: `/api/certificates/${certDbId}/download?format=png&docType=project`, headers: { Authorization: `Bearer ${applyToken}`, 'X-Role': 'student' } })
    ]);
    assert.strictEqual(pdf1.status, 200, 'Approved Internship certificate PDF download succeeds');
    assert.strictEqual(pdf2.status, 200, 'Approved certificate PDF repeated download succeeds (no 1-download lockout)');
    assert(pdf1.raw.slice(0, 4).toString() === '%PDF', 'Downloaded Internship PDF starts with %PDF');
    assert.strictEqual(png1.status, 200, 'Approved Internship certificate PNG download succeeds');
    assert.deepStrictEqual(png1.raw.slice(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'Downloaded PNG starts with valid PNG magic bytes');
    assert.strictEqual(attPdf.status, 200);
    assert(attPdf.raw.slice(0, 4).toString() === '%PDF', 'Attendance Certificate PDF starts with %PDF');
    assert.strictEqual(attPng.status, 200);
    assert.deepStrictEqual(attPng.raw.slice(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'Attendance Certificate PNG valid');
    assert.strictEqual(projPdf.status, 200);
    assert(projPdf.raw.slice(0, 4).toString() === '%PDF', 'Project Certificate PDF starts with %PDF');
    assert.strictEqual(projPng.status, 200);
    assert.deepStrictEqual(projPng.raw.slice(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'Project Certificate PNG valid');

    // Public verification endpoint returns verified info WITHOUT PII
    const verifyApiRes = await request(server, { path: `/api/certificates/verify?id=${encodeURIComponent(certPublicCode)}` });
    assert.strictEqual(verifyApiRes.status, 200);
    assert.strictEqual(verifyApiRes.json.valid, true);
    assert(!verifyApiRes.text.includes(applyEmail1), 'Public certificate verification hides student private email');
    const verifyPageRes = await request(server, { path: `/verify-certificate?id=${encodeURIComponent(certPublicCode)}` });
    assert.strictEqual(verifyPageRes.status, 200, 'Public /verify-certificate page renders HTTP 200');
    assert(verifyPageRes.text.includes(certPublicCode), 'Public verification page displays verified certificate ID');

    // 14f: Test Root combined server.js entrypoint mounts website + ERP + verify-certificate
    const rootApp = require('../../server');
    const rootServer = http.createServer(rootApp);
    await new Promise(resolve => rootServer.listen(0, '127.0.0.1', resolve));
    try {
      const [homeRes, docPrevRes, rootVerifyRes] = await Promise.all([
        request(rootServer, { path: '/index.html' }),
        request(rootServer, { path: '/erp-assets/js/doc-preview.js' }),
        request(rootServer, { path: `/verify-certificate?id=${encodeURIComponent(certPublicCode)}` })
      ]);
      assert.strictEqual(homeRes.status, 200, 'Root server serves public website /index.html');
      assert.strictEqual(docPrevRes.status, 200, 'Root server serves /erp-assets/js/doc-preview.js');
      assert.strictEqual(rootVerifyRes.status, 200, 'Root server serves /verify-certificate');
    } finally {
      rootServer.close();
    }

    // 14g: Multi-panel simultaneous session cookies coexist without overriding one another
    const jar = {};
    const collectCookies = (resObj) => {
      const sc = resObj.headers && resObj.headers['set-cookie'];
      if (Array.isArray(sc)) {
        sc.forEach(c => {
          const kv = c.split(';')[0];
          const eq = kv.indexOf('=');
          if (eq > 0) jar[kv.slice(0, eq).trim()] = kv.slice(eq + 1);
        });
      }
    };
    collectCookies(adminLogin);
    collectCookies(empLogin);
    collectCookies(applyLogin);
    const cookieHeader = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
    assert(jar.admin_token || jar.arox_admin_token || adminToken, 'Admin cookie/token recorded');
    const [jarAdm, jarEmp, jarStu] = await Promise.all([
      request(server, { path: '/admin/dashboard', headers: { Cookie: cookieHeader } }),
      request(server, { path: '/employee/dashboard', headers: { Cookie: cookieHeader } }),
      request(server, { path: '/student/dashboard', headers: { Cookie: cookieHeader } })
    ]);
    assert.strictEqual(jarAdm.status, 200, 'Admin panel renders 200 with combined multi-panel cookie jar');
    assert.strictEqual(jarEmp.status, 200, 'Employee panel renders 200 with combined multi-panel cookie jar');
    assert.strictEqual(jarStu.status, 200, 'Student panel renders 200 with combined multi-panel cookie jar');

    console.log('✅ CHECK 14 PASS: Cases 1-6, Security, Employee mentor courses & proofs, Admin controls, Cert PDF/PNG/Verify, Root server & Multi-panel cookies verified');

    // ---------------------------------------------------------
    // CHECK 15: Shared Navigation, Overview Banner + Performance Chart, Browse Courses, Payments Reorder & Profile UI
    // ---------------------------------------------------------
    const [stuCoursesPage, stuPaymentsPage, stuProfilePage] = await Promise.all([
      request(server, { path: '/student/courses', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' } }),
      request(server, { path: '/student/payments', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' } }),
      request(server, { path: '/student/settings', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' } })
    ]);

    // Shared Navigation checks across Student / Employee / Admin (single non-duplicated Visit Website in Header, zero duplicates across header/sidebar/dropdown)
    const countMatches = (str, needle) => (str.match(new RegExp(needle, 'g')) || []).length;
    assert(jarStu.text.includes('Visit Website') && countMatches(jarStu.text, '<span>Visit Website</span>') === 1, 'Student panel shows Visit Website once cleanly in header');
    assert(jarEmp.text.includes('Visit Website') && countMatches(jarEmp.text, '<span>Visit Website</span>') === 1, 'Employee panel shows Visit Website once cleanly in header');
    assert(jarAdm.text.includes('Visit Website') && countMatches(jarAdm.text, '<span>Visit Website</span>') === 1, 'Admin panel shows Visit Website once cleanly in header');
    assert(!jarStu.text.includes('Payments &amp; UPI QR'), 'Student profile dropdown removed duplicate Payments link');

    // Admin Enrollments page omits Courses link from Admin sidebar & POST /admin/courses works without description
    const adminCoursesCheck15Res = await request(server, { path: '/admin/enrollments', headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' } });
    assert.strictEqual(adminCoursesCheck15Res.status, 200);
    assert(!adminCoursesCheck15Res.text.includes('href="/admin/courses"'), 'Admin Courses page link removed from Admin panel navigation');
    const noDescCourseRes = await request(server, {
      method: 'POST',
      path: '/admin/courses',
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, {
      title: `NoDesc Course ${ts}`,
      type: 'training',
      mode: 'online',
      batch_name: 'Batch Optional',
      duration: '4 Weeks',
      fee: 1000,
      max_students: 25,
      status: 'draft'
    });
    assert.strictEqual(noDescCourseRes.status, 200, 'Admin can create a course without supplying a description');
    if (noDescCourseRes.json && noDescCourseRes.json.id) {
      try { db.prepare('DELETE FROM courses WHERE id = ?').run(noDescCourseRes.json.id); } catch (e) {}
    }

    // Student Overview: Welcome banner, merged Courses & Schedule card, Chart.js Performance Tracker
    assert(jarStu.text.includes('stu-welcome-banner') && jarStu.text.includes('Welcome back,'), 'Student Overview renders styled Welcome Banner');
    assert(jarStu.text.includes('My Courses &amp; Classes') && jarStu.text.includes('Your enrolled courses, class details and mentor information'), 'Student Overview renders My Courses & Classes card');
    assert(jarStu.text.includes('Student Performance Tracker') && jarStu.text.includes('studentPerformanceChart'), 'Student Overview renders Performance Tracker and Chart.js canvas');

    // Student My Courses: Browse Courses CTA -> /training.html
    assert.strictEqual(stuCoursesPage.status, 200);
    assert(stuCoursesPage.text.includes('Browse Courses') && stuCoursesPage.text.includes('/training.html'), 'My Courses exposes Browse Courses link to /training.html');

    // Student Payments: QR + Proof Upload BEFORE Payment History
    // Student Payments: QR + Proof Upload BEFORE Payment History + Kanban Default Active + Admin Cash/UPI attribution synced into payments Kanban
    const enrollOrigFin = db.prepare('SELECT total_amount, paid_amount, balance_amount FROM registrations WHERE id = ?').get(enroll.id);
    const adminCashRes = await request(server, {
      method: 'PUT',
      path: `/api/registrations/${enroll.id}`,
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, { total_amount: 12000, paid_amount: Number(enrollOrigFin.paid_amount || 0) + 2500, payment_method: 'cash', notes: 'Cash Receipt Counter #1' });
    assert.strictEqual(adminCashRes.status, 200, 'Admin records Cash fee payment cleanly');

    const stuPayAfterAdmin = await request(server, { path: '/student/payments', headers: { Authorization: `Bearer ${stuToken}`, 'X-Role': 'student' } });
    assert.strictEqual(stuPayAfterAdmin.status, 200);
    assert(stuPayAfterAdmin.text.includes('data-default-view="kanban"') && stuPayAfterAdmin.text.includes('catalogue-kanban-view active'), 'Student payments opens Kanban payment history view by default');
    assert(stuPayAfterAdmin.text.includes('2,500') && stuPayAfterAdmin.text.includes('CASH') && stuPayAfterAdmin.text.includes('Cash Receipt Counter #1'), 'Admin Cash payment immediately renders in Student payment Kanban history with amount, date, course & Cash type');
    const catalogueCtrlRes = await request(server, { path: '/erp-assets/js/catalogue-controller.js' });
    assert.strictEqual(catalogueCtrlRes.status, 200);
    assert(catalogueCtrlRes.text.includes("kanbanView.classList.remove('active')") && catalogueCtrlRes.text.includes("listView.classList.remove('active')"), 'Catalogue controller removes active class cleanly when switching between List and Kanban views');
    // Clean up synthetic test payment & restore enrollment totals
    db.prepare("DELETE FROM payments WHERE registration_id = ? AND notes = 'Cash Receipt Counter #1'").run(enroll.id);
    db.prepare('UPDATE registrations SET total_amount = ?, paid_amount = ?, balance_amount = ? WHERE id = ?')
      .run(enrollOrigFin.total_amount || 0, enrollOrigFin.paid_amount || 0, enrollOrigFin.balance_amount || 0, enroll.id);

    const adminInternPage = await request(server, { path: '/admin/internships', headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' } });
    assert(adminInternPage.status === 200 && adminInternPage.text.includes('bsfPaymentMethod') && adminInternPage.text.includes('value="cash"') && adminInternPage.text.includes('value="upi"') && adminInternPage.text.includes('id="editScheduleSelect"'), 'Admin Enrollments includes Cash/UPI payment selector in fee modal & Edit Batch fields in Edit Enrollment modal');

    assert.strictEqual(stuPaymentsPage.status, 200);
    const qrPos = stuPaymentsPage.text.indexOf('payments-action-grid');
    const histPos = stuPaymentsPage.text.indexOf('Payment Records &amp; Transaction History');
    assert(qrPos !== -1 && histPos !== -1 && qrPos < histPos, 'Student Payments renders QR + Proof upload grid above Payment History');

    // Student Profile & Security Settings
    assert.strictEqual(stuProfilePage.status, 200);
    assert(stuProfilePage.text.includes('stu-profile-layout') && stuProfilePage.text.includes('id="security"'), 'Student Settings/Profile renders balanced layout and security anchor');

    console.log('✅ CHECK 15 PASS: Shared Navigation, Overview Welcome Banner & Performance Chart, My Courses CTA, Payments Order & Profile alignment verified');

    // CHECK 16: Home-Page Light Interface Theme & Button Animations across all 3 ERP Panels
    const adminLayoutSrc = fs.readFileSync(path.join(__dirname, '..', 'views', 'layouts', 'admin.ejs'), 'utf8');
    const empLayoutSrc = fs.readFileSync(path.join(__dirname, '..', 'views', 'layouts', 'employee.ejs'), 'utf8');
    const stuLayoutSrc = fs.readFileSync(path.join(__dirname, '..', 'views', 'layouts', 'student.ejs'), 'utf8');
    for (const [label, lSrc] of [['admin', adminLayoutSrc], ['employee', empLayoutSrc], ['student', stuLayoutSrc]]) {
      assert(lSrc.includes('/erp-assets/css/erp-theme.css?v=7.4'), `${label} layout must load erp-theme.css?v=7.4`);
      assert(lSrc.includes('/erp-assets/js/erp-shell.js?v=11'), `${label} layout must load erp-shell.js?v=11`);
      assert(lSrc.includes('/erp-assets/js/catalogue-controller.js?v=4'), `${label} layout must load catalogue-controller.js?v=4`);
      assert(lSrc.includes('sidebar-logo-large') && !/sidebar-logo-large"[^>]*margin:\s*0 auto/.test(lSrc), `${label} layout left-aligns sidebar logo image`);
      assert(lSrc.includes('<meta name="theme-color" content="#0066FF">'), `${label} layout must set #0066FF theme-color`);
      assert(lSrc.includes("DEFAULT: '#0066FF'"), `${label} layout Tailwind primary color must be #0066FF`);
    }
    const adminMoreGrid = adminLayoutSrc.match(/class="erp-bottom-nav-more-grid">([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/);
    assert(adminMoreGrid, 'Admin layout includes expanded mobile bottom nav grid');
    const adminOrderedHrefs = ['/admin/employees', '/admin/tasks', '/admin/clients', '/admin/reports', '/admin/enrollments', '/admin/generators/certificate', '/admin/generators/project', '/admin/generators/offer-letter', '/admin/generators/attendance', '/admin/referrals', '/admin/reviews'];
    for (let i = 0; i < adminOrderedHrefs.length - 1; i++) {
      assert(adminMoreGrid[1].indexOf(`href="${adminOrderedHrefs[i]}"`) < adminMoreGrid[1].indexOf(`href="${adminOrderedHrefs[i + 1]}"`), `Expanded bottom nav preserves desktop sidebar order: ${adminOrderedHrefs[i]} before ${adminOrderedHrefs[i + 1]}`);
    }

    const themeCssRes = await request(server, { path: '/erp-assets/css/erp-theme.css?v=7.4' });
    assert.strictEqual(themeCssRes.status, 200, 'erp-theme.css?v=7.4 should be served');
    assert(themeCssRes.text.includes('--erp-btn-grad: linear-gradient(135deg, #0066FF'), 'Primary button must use Home cyan-blue gradient');
    assert(themeCssRes.text.includes('.erp-btn-primary::after'), 'Primary button must include Home light-sweep shimmer ::after');
    assert(themeCssRes.text.includes('.btn-primary::after'), 'Standard .btn-primary must include Home light-sweep shimmer ::after');
    assert(themeCssRes.text.includes('rgba(0, 210, 255, 0.10)'), 'Main canvas must include subtle Home sky radial glow');
    assert(themeCssRes.text.includes('backdrop-filter: blur(14px)'), 'Topbar must match Home frosted glass header');
    assert(!themeCssRes.text.includes('.erp-table-hscroll-bar') && themeCssRes.text.includes('.erp-table-scroll-host > table') && themeCssRes.text.includes('.admin-dash-card-head'), 'Theme CSS removes .erp-table-hscroll-bar, keeps task card table horizontal scroll, and styles compact dashboard headers');
    assert(themeCssRes.text.includes('z-index: 10090;') && themeCssRes.text.includes('flex-wrap: nowrap !important;'), 'Theme CSS places More Filters popover above cards/panels and keeps mobile/tablet toolbar single-line');
    assert(themeCssRes.text.includes('.erp-sidebar:hover:not(.force-collapse) .erp-nav-item span:not(.erp-nav-badge)') && themeCssRes.text.includes('justify-content: flex-start'), 'Theme CSS keeps sidebar nav badge flex-centered on hover and left-aligns sidebar logo');
    assert(/\.erp-main\s*\{[\s\S]*?overflow-x:\s*clip;/.test(themeCssRes.text), 'ERP main container must use overflow-x: clip so no extra vertical side scrollbar is triggered');

    const shellJsV11Res = await request(server, { path: '/erp-assets/js/erp-shell.js?v=11' });
    assert.strictEqual(shellJsV11Res.status, 200, 'erp-shell.js?v=11 should be served');
    assert(!shellJsV11Res.text.includes('attachScrollBar') && shellJsV11Res.text.includes('ensureScrollHost'), 'erp-shell.js removes floating hscroll bar while keeping horizontal scroll hosts on tables');
    assert(!shellJsV11Res.text.includes('/api/notifications/mark-page-read') && shellJsV11Res.text.includes('acknowledgeVisitedPageBucket') && shellJsV11Res.text.includes('computeVisiblePageCounts'), 'Notifications clear from list only on click/mark-all while page badges clear on click, mark-all, or page visit');
    assert(shellJsV11Res.text.includes('initErpTenDigitPhoneInputs') && shellJsV11Res.text.includes('isTabletSidebarMode'), 'erp-shell.js enforces 10-digit numeric phone inputs and toggle-only sidebar expansion in tablet view');
    assert(themeCssRes.text.includes('min-width: 769px) and (max-width: 1024px') && themeCssRes.text.includes('.erp-sidebar:hover:not(.sidebar-pinned)'), 'erp-theme.css prevents tablet hover/click expansion so only .sidebar-toggle-btn toggles sidebar');

    const catCtrlV4Res = await request(server, { path: '/erp-assets/js/catalogue-controller.js?v=4' });
    assert.strictEqual(catCtrlV4Res.status, 200, 'catalogue-controller.js?v=4 should be served');
    assert(catCtrlV4Res.text.includes('document.body.appendChild(morePopover)') && catCtrlV4Res.text.includes('getInlineLimit'), 'Catalogue controller portals More Filters overlay onto document.body and adapts inline filters for tablet & mobile');

    const adminDashTpl = fs.readFileSync(path.join(__dirname, '..', 'views', 'admin', 'dashboard', 'index.ejs'), 'utf8');
    assert(!adminDashTpl.includes('course.price'), 'Top Programs card must show only course name, training/internship category, and enrollment count (no price)');

    assert(jarAdm.text.includes('erp-theme.css?v=7.4'), 'Admin dashboard renders with unified v7.4 theme');
    assert(jarAdm.text.includes('admin-dash-card-head') && jarAdm.text.includes('Top Programs') && jarAdm.text.includes('Recent Registrations'), 'Admin dashboard includes compact mobile/tablet titles and inline buttons');
    assert(jarEmp.text.includes('erp-theme.css?v=7.4'), 'Employee dashboard renders with unified v7.4 theme');
    assert(!jarEmp.text.includes('#090D16'), 'Employee dashboard welcome banner must not use old dark #090D16 gradient');
    assert(jarStu.text.includes('erp-theme.css?v=7.4'), 'Student dashboard renders with unified v7.4 theme');
    assert(!jarStu.text.includes('#090D16'), 'Student dashboard welcome banner must not use old dark #090D16 gradient');

    // Company footer section across all website pages & verify page
    const rootDir = path.join(__dirname, '..', '..');
    const footerFiles = [
      'index.html', 'about.html', 'contact.html', 'detail.html',
      'footer.html', 'services.html', 'training.html',
      path.join('erp', 'views', 'website', 'verify-certificate.ejs')
    ];
    for (const relFile of footerFiles) {
      const fSrc = fs.readFileSync(path.join(rootDir, relFile), 'utf8');
      const m = fSrc.match(/<h3 class="footer-col-title">Company<\/h3>[\s\S]*?<ul class="footer-links">([\s\S]*?)<\/ul>/);
      assert(m, `${relFile} must contain Company footer links list`);
      const companyUl = m[1];
      assert(companyUl.includes('href="/verify-certificate">Verify Certificate</a>'), `${relFile} Company footer must include Verify Certificate link`);
      assert(!companyUl.includes('Careers') && !companyUl.includes('Partners'), `${relFile} Company footer must omit Careers and Partners links`);
      assert(
        companyUl.indexOf('Operating Model') < companyUl.indexOf('Verify Certificate') &&
        companyUl.indexOf('Verify Certificate') < companyUl.indexOf('Contact Us'),
        `${relFile} Company footer links must place Verify Certificate after Operating Model and before Contact Us`
      );
      if (relFile !== 'footer.html') {
        assert(/class="nav-link(?:\s+active)?\s+nav-dropdown-trigger"[\s\S]*?<span>Courses<\/span>/.test(fSrc), `${relFile} desktop navbar dropdown trigger must label Courses`);
      }
    }
    const mainJsSrc = fs.readFileSync(path.join(rootDir, 'js', 'main.js'), 'utf8');
    assert(/class="mob-bnav-item\$\{isTraining \? ' active' : ''\}"[\s\S]*?<span>Courses<\/span>/.test(mainJsSrc), 'Mobile bottom nav mob-bnav-item must label Courses');

    const adminAttTpl = fs.readFileSync(path.join(__dirname, '..', 'views', 'admin', 'attendance', 'index.ejs'), 'utf8');
    const adminEnrollTpl = fs.readFileSync(path.join(__dirname, '..', 'views', 'admin', 'internships', 'index.ejs'), 'utf8');
    const adminTasksTpl = fs.readFileSync(path.join(__dirname, '..', 'views', 'admin', 'tasks', 'index.ejs'), 'utf8');
    const empTasksTpl = fs.readFileSync(path.join(__dirname, '..', 'views', 'employee', 'tasks.ejs'), 'utf8');
    assert(!adminAttTpl.includes('Live Synced across') && !adminAttTpl.includes('Mark Batch Holiday'), 'Admin attendance page removes Live Synced badge and Mark Batch Holiday button');
    assert(!adminEnrollTpl.includes('Live Synced across'), 'Admin enrollments page removes Live Synced badge');
    assert(!adminTasksTpl.includes('Employee Work Proofs'), 'Admin tasks page removes Employee Work Proofs & Deliverables card');
    assert(!empTasksTpl.includes('Submitted Work Proofs'), 'Employee tasks page removes Submitted Work Proofs card');
    console.log('✅ CHECK 16 PASS: Home-Page Light Interface Theme, Sky Gradients, Shimmer Button Animations, Company Footer, Courses Navbar & UI cleanups verified');

    // CHECK 17: 10-Digit Phone Inputs, Modal Banner Removal & Syllabus Download Login Gate
    const unauthSyllabusHtml = await request(server, {
      path: '/public/syllabus/advanced-excel.pdf',
      headers: { Accept: 'text/html' }
    });
    assert.strictEqual(unauthSyllabusHtml.status, 302, 'Unauthenticated browser syllabus download must redirect to login');
    assert(
      String(unauthSyllabusHtml.headers.location || '').startsWith('/login.html?reason=syllabus&returnTo='),
      'Unauthenticated syllabus redirect must point to /login.html?reason=syllabus&returnTo=...'
    );

    const unauthSyllabusApi = await request(server, {
      path: '/public/syllabus/advanced-excel.pdf',
      headers: { Accept: 'application/json' }
    });
    assert.strictEqual(unauthSyllabusApi.status, 401, 'Unauthenticated JSON syllabus probe must return 401');
    assert.strictEqual(unauthSyllabusApi.json && unauthSyllabusApi.json.success, false);
    assert.strictEqual(unauthSyllabusApi.json && unauthSyllabusApi.json.loginUrl, '/login.html');

    const authSyllabusRes = await request(server, {
      path: '/public/syllabus/advanced-excel.pdf',
      headers: { Cookie: cookieHeader }
    });
    assert.strictEqual(authSyllabusRes.status, 200, 'Authenticated syllabus PDF download must succeed with 200');
    assert(String(authSyllabusRes.headers['content-type'] || '').includes('pdf'), 'Authenticated syllabus download must serve PDF');

    const rootServerSrc = fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8');
    assert(rootServerSrc.includes("app.use(['/syllabus', '/public/syllabus'], requireSyllabusAuth)"), 'Website server.js must protect syllabus routes with requireSyllabusAuth');

    const enrollHelperSrc = fs.readFileSync(path.join(rootDir, 'js', 'enrollment-form-helper.js'), 'utf8');
    assert(!enrollHelperSrc.includes('We found your profile details on file'), 'Enrollment modal helper must not render modal-streamlined-student-banner');
    assert(enrollHelperSrc.includes('Sign in with your Student Portal password to continue.'), 'Existing Student Account Detected tagline is concise and professional');

    const detailJsSrc = fs.readFileSync(path.join(rootDir, 'js', 'detail.js'), 'utf8');
    const detailHtmlSrc = fs.readFileSync(path.join(rootDir, 'detail.html'), 'utf8');
    const trainingHtmlSrc = fs.readFileSync(path.join(rootDir, 'training.html'), 'utf8');
    const applyHtmlSrc = fs.readFileSync(path.join(rootDir, 'apply.html'), 'utf8');
    const loginHtmlSrc = fs.readFileSync(path.join(rootDir, 'login.html'), 'utf8');
    const loginEjsSrc = fs.readFileSync(path.join(__dirname, '..', 'views', 'website', 'login.ejs'), 'utf8');

    assert(mainJsSrc.includes('initWebsiteTenDigitPhoneInputs') && mainJsSrc.includes('aroxHandleSyllabusDownload'), 'main.js must enforce 10-digit website phone inputs and gated syllabus download prompt');
    assert(mainJsSrc.includes('arox-syllabus-login-style') && mainJsSrc.includes('#161822') && mainJsSrc.includes('isBlackTheme'), 'Login Required syllabus prompt styles dark card colors only in black/dark theme while preserving light card');
    assert(detailJsSrc.includes('aroxHandleSyllabusDownload') && trainingHtmlSrc.includes('aroxHandleSyllabusDownload'), 'Both detail page and training modal syllabus buttons must use aroxHandleSyllabusDownload');

    for (const [fname, src] of [
      ['apply.html', applyHtmlSrc],
      ['detail.html', detailHtmlSrc],
      ['training.html', trainingHtmlSrc],
      ['login.html', loginHtmlSrc],
      ['erp/views/website/login.ejs', loginEjsSrc]
    ]) {
      assert(src.includes('maxlength="10"') && src.includes('inputmode="numeric"') && src.includes('pattern="[0-9]{10}"'), `${fname} phone input(s) must enforce 10 numeric digits`);
    }
    assert(loginHtmlSrc.includes("params.get('reason') === 'syllabus'") && loginEjsSrc.includes("params.get('reason') === 'syllabus'"), 'Login pages must display login prompt notice when redirected from syllabus download');

    const erpPhoneViews = [
      path.join(__dirname, '..', 'views', 'admin', 'clients', 'index.ejs'),
      path.join(__dirname, '..', 'views', 'admin', 'employees', 'index.ejs'),
      path.join(__dirname, '..', 'views', 'admin', 'leads', 'index.ejs'),
      path.join(__dirname, '..', 'views', 'admin', 'profile', 'index.ejs'),
      path.join(__dirname, '..', 'views', 'admin', 'settings', 'index.ejs'),
      path.join(__dirname, '..', 'views', 'admin', 'students', 'index.ejs'),
      path.join(__dirname, '..', 'views', 'admin', 'students', 'show.ejs'),
      path.join(__dirname, '..', 'views', 'admin', 'users', 'index.ejs'),
      path.join(__dirname, '..', 'views', 'employee', 'call-reports.ejs'),
      path.join(__dirname, '..', 'views', 'employee', 'clients.ejs'),
      path.join(__dirname, '..', 'views', 'employee', 'leads.ejs'),
      path.join(__dirname, '..', 'views', 'employee', 'profile.ejs'),
      path.join(__dirname, '..', 'views', 'employee', 'settings.ejs'),
      path.join(__dirname, '..', 'views', 'student', 'onboarding.ejs'),
      path.join(__dirname, '..', 'views', 'student', 'profile.ejs')
    ];
    for (const vp of erpPhoneViews) {
      const vSrc = fs.readFileSync(vp, 'utf8');
      assert(vSrc.includes('maxlength="10"') && vSrc.includes('inputmode="numeric"') && vSrc.includes('pattern="[0-9]{10}"'), `${path.basename(vp)} phone input must enforce 10 numeric digits`);
    }

    const adminEmpsTpl = fs.readFileSync(path.join(__dirname, '..', 'views', 'admin', 'employees', 'index.ejs'), 'utf8');
    const adminStudentsTpl = fs.readFileSync(path.join(__dirname, '..', 'views', 'admin', 'students', 'index.ejs'), 'utf8');
    assert(adminEmpsTpl.includes('flex-wrap: nowrap; justify-content: flex-end;'), 'Staff & Trainer Roster table keeps action buttons on a single line');
    assert(adminTasksTpl.includes('Document Attachment') && adminTasksTpl.includes('External Link'), 'Admin tasks table places Document Attachment and External Link in individual columns');
    assert(adminStudentsTpl.includes('openAdminResetPasswordModal'), 'Admin students directory includes quick Reset Password action');
    assert(applyHtmlSrc.includes('id="applyPasswordGroup"') && detailHtmlSrc.includes('id="modal-password-group"') && trainingHtmlSrc.includes('id="modal-password-group"') && trainingHtmlSrc.includes('id="quick-modal-password-group"'), 'All 4-step enrollment forms render Create Password input immediately below Email for new guest accounts');
    assert(!enrollHelperSrc.includes('Student Portal Login Credentials') && !enrollHelperSrc.includes('Default Password') && !detailJsSrc.includes('Student Portal Login:') && !trainingHtmlSrc.includes('Student Portal Login Credentials') && !applyHtmlSrc.includes('Your Login Credentials'), 'Success cards omit Student Portal Login Credentials and Default Password blocks');

    // Forgot Password -> Admin Notification -> Admin Password Reset -> Student Login with New Password
    const forgotRes = await request(server, { method: 'POST', path: '/api/auth/forgot-password' }, { email: applyEmail1 });
    assert.strictEqual(forgotRes.status, 200);
    assert(String(forgotRes.json && forgotRes.json.message || '').includes('Admin'), 'Forgot password response confirms request sent to Admin');
    const adminForgotNotifs = await request(server, { path: '/api/notifications', headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' } });
    assert.strictEqual(adminForgotNotifs.status, 200);
    const forgotNotif = (adminForgotNotifs.json.notifications || []).find(n => n.event_type === 'security:forgot_password' && (n.message || '').includes(applyStuRow.student_id));
    assert(forgotNotif, 'Admin receives Password Reset Request notification for student');
    assert.strictEqual(forgotNotif.target_url, `/admin/students/${applyStuRow.id}`, 'Forgot password notification links directly to student profile');

    const adminUpdatedPass = 'AdminUpdated#2026';
    const adminChangePassRes = await request(server, {
      method: 'POST',
      path: `/admin/students/${applyStuRow.id}/reset-password`,
      headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' }
    }, { new_password: adminUpdatedPass });
    assert.strictEqual(adminChangePassRes.status, 200, 'Admin changes forgotten student password');

    const stuNewPassLoginRes = await request(server, { method: 'POST', path: '/api/auth/login' }, {
      email: applyEmail1, password: adminUpdatedPass, role: 'student'
    });
    assert.strictEqual(stuNewPassLoginRes.status, 200, 'Student logs in with Admin-changed password');
    console.log('✅ CHECK 17 PASS: 10-Digit Phone Inputs, Modal Banner Removal, Syllabus Gate, New-Account Password Field & Forgot-Password Admin Flow verified');

    console.log('\n🎉 ALL 17 REQUIREMENTS & RBAC CHECKS PASSED SUCCESSFULLY!\n');
  } finally {
    try {
      const CertificateModel = require('../models/Certificate');
      for (const cid of createdCertIds || []) {
        try {
          const cRow = db.prepare('SELECT pdf_path, png_path FROM certificates WHERE id = ?').get(cid);
          if (cRow && cRow.pdf_path) {
            const p = path.join(__dirname, '..', 'public', cRow.pdf_path.replace(/^\/+/, ''));
            if (fs.existsSync(p)) fs.unlinkSync(p);
          }
          if (cRow && cRow.png_path) {
            const p = path.join(__dirname, '..', 'public', cRow.png_path.replace(/^\/+/, ''));
            if (fs.existsSync(p)) fs.unlinkSync(p);
          }
          db.prepare('DELETE FROM certificates WHERE id = ?').run(cid);
        } catch (e) {}
      }
    } catch (e) {}
    for (const pid of createdPaymentIds || []) {
      try {
        const pr = db.prepare('SELECT receipt_path FROM payments WHERE id = ?').get(pid);
        if (pr && pr.receipt_path) {
          const p = path.join(__dirname, '..', 'public', pr.receipt_path.replace(/^\/+/, ''));
          if (fs.existsSync(p)) fs.unlinkSync(p);
        }
        db.prepare('DELETE FROM payments WHERE id = ?').run(pid);
      } catch (e) {}
    }
    try { db.prepare('DELETE FROM notification_reads WHERE notification_id > ?').run(maxNotifIdBefore); } catch (e) {}
    try { db.prepare('DELETE FROM notifications WHERE id > ?').run(maxNotifIdBefore); } catch (e) {}
    // Cleanup synthetic test records and uploaded test files so DB stays pristine
    for (const pid of createdProofIds) {
      const pf = db.prepare('SELECT file_name FROM employee_proofs WHERE id = ?').get(pid);
      if (pf && pf.file_name) {
        const fp = path.join(__dirname, '..', 'public', 'uploads', 'proofs', pf.file_name);
        try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (e) {}
      }
      try { db.prepare('DELETE FROM employee_proofs WHERE id = ?').run(pid); } catch (e) {}
    }
    for (const tid of createdTaskIds) {
      const tf = db.prepare('SELECT attachment_name FROM employee_tasks WHERE id = ?').get(tid);
      if (tf && tf.attachment_name) {
        const fp = path.join(__dirname, '..', 'public', 'uploads', 'tasks', tf.attachment_name);
        try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (e) {}
      }
      try { db.prepare('DELETE FROM employee_tasks WHERE id = ?').run(tid); } catch (e) {}
    }
    for (const rid of createdReviewIds) {
      try { db.prepare('DELETE FROM reviews WHERE id = ?').run(rid); } catch (e) {}
    }
    for (const rid of createdRegIds) {
      try { db.prepare('DELETE FROM registrations WHERE id = ? OR registration_id = ?').run(rid, String(rid)); } catch (e) {}
    }
    for (const sid of createdStudentIds) {
      try { db.prepare('DELETE FROM students WHERE id = ?').run(sid); } catch (e) {}
    }
    for (const aid of createdAttIds) {
      try { db.prepare('DELETE FROM attendance WHERE id = ?').run(aid); } catch (e) {}
    }
    for (const code of createdRefCodes) {
      try { db.prepare('DELETE FROM referrals WHERE UPPER(code) = UPPER(?)').run(code); } catch (e) {}
    }
    for (const uid of createdUserIds) {
      try { db.prepare('DELETE FROM users WHERE id = ?').run(uid); } catch (e) {}
    }
    if (originalCourse1) {
      try {
        db.prepare(`
          UPDATE courses
          SET mode = ?, duration = ?, class_timing = ?, trainer_name = ?, classroom_location = ?,
              class_available = ?, trainer_available_today = ?, trainer_status_note = ?
          WHERE id = 1
        `).run(
          originalCourse1.mode, originalCourse1.duration, originalCourse1.class_timing,
          originalCourse1.trainer_name, originalCourse1.classroom_location,
          originalCourse1.class_available !== undefined ? originalCourse1.class_available : 1,
          originalCourse1.trainer_available_today !== undefined ? originalCourse1.trainer_available_today : 1,
          originalCourse1.trainer_status_note || null
        );
      } catch (e) {}
    }
    server.close();
  }
}

runSuite().then(() => process.exit(0)).catch(err => {
  console.error('❌ TEST FAILURE:', err);
  process.exit(1);
});
