/**
 * Comprehensive Verification Suite:
 * Admin Courses Page Removal, Enrollment Multi-Filters & Sorting,
 * Courses / Batches Toggle, Multi-Student Batch Creation (>= 2),
 * Uniform Shared Attribute Sync & Edit Propagation, Single-Batch Lock & Removal.
 */
const http = require('http');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { initDb, getDb } = require('../config/database');
const { migrate } = require('../database/migrate');

function request(server, { method = 'GET', path: reqPath, headers = {} }, body = null) {
  return new Promise((resolve, reject) => {
    const port = server.address().port;
    const isBuffer = Buffer.isBuffer(body);
    const payload = body == null ? null : (isBuffer || typeof body === 'string' ? body : JSON.stringify(body));

    const reqHeaders = { ...headers };
    if (payload && !isBuffer && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    if (payload) reqHeaders['Content-Length'] = Buffer.byteLength(payload);

    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers: reqHeaders }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        const ct = res.headers['content-type'] || '';
        let json = null;
        if (ct.includes('application/json')) {
          try { json = JSON.parse(raw.toString('utf8')); } catch (_) {}
        }
        resolve({ status: res.statusCode, headers: res.headers, text: raw.toString('utf8'), json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function buildMultipart(fields) {
  const boundary = '----AroxBatchBoundary' + Date.now() + Math.floor(Math.random() * 1000);
  const parts = [];
  for (const [k, v] of Object.entries(fields || {})) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    body: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`
  };
}

async function runTests() {
  console.log('\n================================================================');
  console.log('🧪 AROX ERP: ADMIN ENROLLMENTS & SHARED BATCH WORKFLOW SUITE');
  console.log('================================================================\n');

  const dbPath = path.join(__dirname, '../database/arox.sqlite');
  const backupPath = path.join(os.tmpdir(), `arox_batch_bak_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.sqlite`);
  const hadOriginalDb = fs.existsSync(dbPath);
  if (hadOriginalDb) fs.copyFileSync(dbPath, backupPath);

  await initDb();
  migrate();
  const db = getDb();
  const app = require('../server');
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  console.log(`📡 Test server listening on 127.0.0.1:${server.address().port}`);

  try {
    const ts = Date.now();
    const adminLogin = await request(server, { method: 'POST', path: '/api/auth/login' }, {
      email: 'admin@arox.com', password: 'admin', role: 'admin'
    });
    assert.strictEqual(adminLogin.status, 200, 'Admin login succeeds');
    const adminToken = adminLogin.json.data.token;
    const admHeaders = { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' };

    // 1. Verify Admin Courses removal & redirect
    const redirectRes = await request(server, { path: '/admin/courses', headers: admHeaders });
    assert.strictEqual(redirectRes.status, 302, 'GET /admin/courses redirects cleanly');
    assert.strictEqual(redirectRes.headers.location, '/admin/enrollments', 'Redirects to /admin/enrollments');

    const admDash = await request(server, { path: '/admin/dashboard', headers: admHeaders });
    assert.strictEqual(admDash.status, 200);
    assert(!admDash.text.includes('href="/admin/courses"'), 'Admin dashboard & layout omit /admin/courses nav links');
    console.log('✅ CHECK 1 PASS: Admin Courses page removed cleanly from nav & dashboard');

    // Create 2 courses and 2 trainers
    const c1Res = await request(server, { method: 'POST', path: '/admin/courses', headers: admHeaders }, {
      title: `Full Stack Engineering ${ts}`, category: 'training', mode: 'online', duration: '3 Months', price: 8000, is_active: 1
    });
    const c2Res = await request(server, { method: 'POST', path: '/admin/courses', headers: admHeaders }, {
      title: `AI Agent Cohort ${ts}`, category: 'internship', mode: 'offline', duration: '45 Days', price: 6000, is_active: 1
    });
    assert.strictEqual(c1Res.status, 200);
    assert.strictEqual(c2Res.status, 200);
    const c1Id = c1Res.json.id;
    const c2Id = c2Res.json.id;

    const trainer1 = await request(server, { method: 'POST', path: '/api/auth/register' }, {
      name: 'Trainer Alpha', email: `trainer1.${ts}@arox.com`, phone: '9800001001', password: 'Password@123', role: 'employee'
    });
    const trainer2 = await request(server, { method: 'POST', path: '/api/auth/register' }, {
      name: 'Trainer Beta', email: `trainer2.${ts}@arox.com`, phone: '9800001002', password: 'Password@123', role: 'employee'
    });
    assert.strictEqual(trainer1.status, 201);
    assert.strictEqual(trainer2.status, 201);
    const t1Id = trainer1.json.data.user.id;
    const t2Id = trainer2.json.data.user.id;

    // Enroll 3 distinct students
    const enrollStudent = async (idx, courseTitle, progType, mode, schedule) => {
      const mp = buildMultipart({
        first_name: `Student${idx}`,
        last_name: 'BatchTest',
        email: `stu${idx}.${ts}@example.com`,
        phone: `980000200${idx}`,
        course: courseTitle,
        program_type: progType,
        learning_mode: mode,
        course_duration: idx === 2 ? '45 Days' : '30 Days',
        class_schedule: schedule,
        course_start_date: '2026-12-10'
      });
      const r = await request(server, { method: 'POST', path: '/api/registrations/apply', headers: { 'Content-Type': mp.contentType } }, mp.body);
      assert.strictEqual(r.status, 201, `Student ${idx} enrolled`);
      return r.json.data;
    };

    const s1 = await enrollStudent(1, `Full Stack Engineering ${ts}`, 'training', 'online', 'Mon-Fri');
    const s2 = await enrollStudent(2, `AI Agent Cohort ${ts}`, 'internship', 'offline', 'Mon-Sat');
    const s3 = await enrollStudent(3, `Full Stack Engineering ${ts}`, 'training', 'hybrid', 'Sat-Sun');

    // 2. Check Enrollments Page Filters, Toggle Button, Unassigned "-" & Empty Batches CTA
    const initEnrollPage = await request(server, { path: '/admin/enrollments', headers: admHeaders });
    assert.strictEqual(initEnrollPage.status, 200);
    assert(initEnrollPage.text.includes('id="enrollmentsSectionToggle"'), 'Courses/Batches toggle exists below erp-grid-4');
    ['program_type', 'category', 'course', 'duration', 'duration_days', 'schedule', 'batch_status', 'status', 'has_referral', 'sort'].forEach(f => {
      assert(initEnrollPage.text.includes(`data-filter="${f}"`), `Filter dropdown present: ${f}`);
    });
    assert(initEnrollPage.text.includes('+ Create Batch'), 'Create Batch button in catalogue-toolbar');
    assert(initEnrollPage.text.includes('Batch: -'), 'Unassigned card renders Batch: - instead of course default or dummy text');
    console.log('✅ CHECK 2 PASS: Toggle button, all filters/sorts, Create Batch toolbar CTA & unassigned "-" verified');

    // 3. Enforce >= 2 student selection minimum for batch creation
    const singleFail = await request(server, {
      method: 'POST',
      path: '/admin/batches/assign-bulk',
      headers: admHeaders
    }, {
      registration_ids: [s1.id],
      create_batch: {
        name: 'TooSmallBatch',
        course_id: c1Id,
        program_type: 'training',
        fee: 5000,
        mode: 'online',
        schedule_days: 'Mon-Fri',
        trainer_id: t1Id,
        status: 'active'
      }
    });
    assert.strictEqual(singleFail.status, 400, 'Creating batch with < 2 students rejected (400)');
    console.log('✅ CHECK 3 PASS: Single-student batch creation rejected cleanly');

    // 4. Create Shared Batch from s1 & s2 -> uniform Course, Program Type, Schedule, Mode, Trainer, Fee, Status
    const createBatchRes = await request(server, {
      method: 'POST',
      path: '/admin/batches/assign-bulk',
      headers: admHeaders
    }, {
      registration_ids: [s1.id, s2.id],
      create_batch: {
        name: `Shared Cohort Dec ${ts}`,
        course_id: c2Id,
        program_type: 'internship',
        fee: 7500,
        mode: 'offline',
        schedule_days: 'Mon-Fri',
        class_timing: '10:00 AM - 12:00 PM',
        classroom_location: 'Lab 204',
        trainer_id: t1Id,
        status: 'active'
      }
    });
    assert.strictEqual(createBatchRes.status, 200, `Shared batch created: ${JSON.stringify(createBatchRes.json)}`);
    const batch1Id = createBatchRes.json.batch.id;

    for (const regId of [s1.id, s2.id]) {
      const rRow = db.prepare('SELECT * FROM registrations WHERE id = ?').get(regId);
      assert.strictEqual(Number(rRow.batch_id), Number(batch1Id), 'Registration linked to batch1');
      assert.strictEqual(rRow.batch_name, `Shared Cohort Dec ${ts}`, 'Batch name synced');
      assert.strictEqual(Number(rRow.course_id), Number(c2Id), 'Shared course_id synced');
      assert.strictEqual(rRow.program_type, 'internship', 'Shared program_type synced');
      assert.strictEqual(rRow.mode, 'offline', 'Shared class mode synced');
      assert.strictEqual(rRow.confirmed_schedule_days, 'Mon-Fri', 'Shared schedule synced');
      assert.strictEqual(Number(rRow.trainer_id), Number(t1Id), 'Shared trainer synced');
      assert.strictEqual(Number(rRow.total_amount), 7500, 'Shared fee synced');
      assert.strictEqual(Number(rRow.balance_amount), 7500, 'Balance recalculated cleanly');
      assert.strictEqual(rRow.status, 'active', 'Shared status synced');
    }
    const postCreatePage = await request(server, { path: '/admin/enrollments?tab=batches', headers: admHeaders });
    assert(postCreatePage.text.includes(`Shared Cohort Dec ${ts}`), 'Batch renders on Batches tab & Courses cards');
    assert(postCreatePage.text.includes('₹7,500'), 'Batch fee shown in Batches list');
    assert(postCreatePage.text.includes('Trainer Alpha'), 'Trainer name shown in Batches list');

    // Inspect clicked batch students via GET /admin/batches/:batchId/students
    const batchDetailsRes = await request(server, { path: `/admin/batches/${batch1Id}/students`, headers: admHeaders });
    assert.strictEqual(batchDetailsRes.status, 200);
    assert.strictEqual(batchDetailsRes.json.data.students.length, 2, 'Clicked batch displays both enrolled students');
    assert(batchDetailsRes.json.data.eligibleEnrollments.some(e => e.id === s3.id), 'Unassigned s3 listed as eligible');
    console.log('✅ CHECK 4 PASS: Batch creation syncs all shared details & lists batch students cleanly');

    // 5. Enforce single-batch lock until student is removed from current batch
    const conflictAssignRes = await request(server, {
      method: 'POST',
      path: '/admin/batches/assign-bulk',
      headers: admHeaders
    }, {
      registration_ids: [s1.id, s3.id],
      create_batch: {
        name: `Duplicate Batch Attempt ${ts}`,
        course_id: c1Id,
        program_type: 'training',
        fee: 4000,
        mode: 'online',
        schedule_days: 'Sat-Sun',
        trainer_id: t2Id,
        status: 'active'
      }
    });
    assert.strictEqual(conflictAssignRes.status, 409, 'Student already in a batch blocked from assigning to another batch (409)');
    assert.strictEqual(conflictAssignRes.json.code, 'ALREADY_IN_BATCH');
    console.log('✅ CHECK 5 PASS: Single-batch assignment lock enforced (409 Conflict)');

    // 6. Edit Batch Details -> propagates automatically to ALL students inside batch (including fee, course, program, mode, schedule, trainer, status)
    const editBatchRes = await request(server, {
      method: 'PUT',
      path: `/admin/batches/${batch1Id}`,
      headers: admHeaders
    }, {
      name: `Updated Cohort ${ts}`,
      course_id: c1Id,
      program_type: 'training',
      fee: 9500,
      mode: 'hybrid',
      schedule_days: 'Sat-Sun',
      class_timing: '02:00 PM - 04:00 PM',
      trainer_id: t2Id,
      status: 'completed',
      force: true
    });
    assert.strictEqual(editBatchRes.status, 200, `Batch update succeeded: ${JSON.stringify(editBatchRes.json)}`);

    for (const regId of [s1.id, s2.id]) {
      const rRow = db.prepare('SELECT * FROM registrations WHERE id = ?').get(regId);
      assert.strictEqual(rRow.batch_name, `Updated Cohort ${ts}`, 'Batch name propagated on edit');
      assert.strictEqual(Number(rRow.course_id), Number(c1Id), 'Course propagated on edit');
      assert.strictEqual(rRow.program_type, 'training', 'Program type propagated on edit');
      assert.strictEqual(Number(rRow.total_amount), 9500, 'Fee propagated on edit');
      assert.strictEqual(rRow.mode, 'hybrid', 'Mode propagated on edit');
      assert.strictEqual(rRow.confirmed_schedule_days, 'Sat-Sun', 'Schedule propagated on edit');
      assert.strictEqual(rRow.class_timing, '02:00 PM - 04:00 PM', 'Timing propagated on edit');
      assert.strictEqual(Number(rRow.trainer_id), Number(t2Id), 'Trainer propagated on edit');
      assert.strictEqual(rRow.status, 'completed', 'Status propagated on edit');
    }
    console.log('✅ CHECK 6 PASS: Batch edit reflects across all enrolled students in batch');

    // 7. Remove student s1 from batch1 -> clears batch on s1 -> s1 can now join Batch 2 with s3!
    const removeRes = await request(server, {
      method: 'DELETE',
      path: `/admin/batches/${batch1Id}/students/${s1.id}`,
      headers: admHeaders
    });
    assert.strictEqual(removeRes.status, 200, 'Removing student from batch succeeded');
    const s1AfterRemove = db.prepare('SELECT batch_id, batch_name, assignment_confirmed FROM registrations WHERE id = ?').get(s1.id);
    assert.strictEqual(s1AfterRemove.batch_id, null, 'Removed student batch_id cleared to NULL');
    assert.strictEqual(s1AfterRemove.batch_name, null, 'Removed student batch_name cleared to NULL');

    const reassignRes = await request(server, {
      method: 'POST',
      path: '/admin/batches/assign-bulk',
      headers: admHeaders
    }, {
      registration_ids: [s1.id, s3.id],
      create_batch: {
        name: `Batch Two ${ts}`,
        course_id: c1Id,
        program_type: 'training',
        fee: 6500,
        mode: 'online',
        schedule_days: 'Mon-Sat',
        trainer_id: t1Id,
        status: 'active'
      }
    });
    assert.strictEqual(reassignRes.status, 200, 'After removal, student cleanly joins new Batch Two with another student');
    console.log('✅ CHECK 7 PASS: Removing student unlocks reassignment cleanly');

    console.log('\n🎉 ALL ADMIN ENROLLMENTS & SHARED BATCH WORKFLOW CHECKS PASSED!\n');
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (hadOriginalDb && fs.existsSync(backupPath)) {
      fs.copyFileSync(backupPath, dbPath);
      fs.unlinkSync(backupPath);
    } else if (!hadOriginalDb && fs.existsSync(dbPath)) {
      fs.unlinkSync(dbPath);
    }
  }
}

runTests().catch(err => {
  console.error('\n❌ BATCH WORKFLOW TEST FAILED:', err);
  process.exit(1);
});
