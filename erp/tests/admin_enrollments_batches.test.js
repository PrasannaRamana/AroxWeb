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
    assert(!admDash.text.includes('/admin/registrations'), 'Admin dashboard omits links to deleted Registration Details page');

    const regRedirectRes = await request(server, { path: '/admin/registrations/1', headers: admHeaders });
    assert.strictEqual(regRedirectRes.status, 302, 'GET /admin/registrations/:id redirects cleanly');
    assert.strictEqual(regRedirectRes.headers.location, '/admin/enrollments', 'Registration Details redirects to /admin/enrollments');
    console.log('✅ CHECK 1 PASS: Admin Courses & Registration Details pages removed cleanly from nav, routes & dashboard');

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
        password: `StuBatch#${idx}`,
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
        start_date: '2026-12-10',
        end_date: '2027-01-25',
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
        start_date: '2026-12-10',
        end_date: '2027-01-25',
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
        start_date: '2026-12-10',
        end_date: '2027-01-25',
        status: 'active'
      }
    });
    assert.strictEqual(reassignRes.status, 200, 'After removal, student cleanly joins new Batch Two with another student');
    console.log('✅ CHECK 7 PASS: Removing student unlocks reassignment cleanly');

    // 8. Verify UI updates, Reset Password text removal, omitted Reg/Batch IDs, Mixed-Course + Reassign Batch creation
    assert.strictEqual(s1.registrationId, null, 'Reg ID is omitted on new enrollments');
    const s1DbRow = db.prepare('SELECT registration_id FROM registrations WHERE id = ?').get(s1.id);
    assert.strictEqual(s1DbRow.registration_id, null, 'Stored registration_id is NULL');
    const b1DbRow = db.prepare('SELECT batch_code FROM batches WHERE id = ?').get(batch1Id);
    assert.strictEqual(b1DbRow.batch_code, null, 'Stored batch_code is NULL (Batch ID omitted)');

    // Test Create Shared Batch with reassign_existing=true & preserve_student_courses=true across different courses
    const s4 = await enrollStudent(4, `AI Agent Cohort ${ts}`, 'internship', 'offline', 'Mon-Fri');
    const s5 = await enrollStudent(5, `AI Agent Cohort ${ts}`, 'internship', 'online', 'Mon-Fri');
    const mixedBatchRes = await request(server, {
      method: 'POST',
      path: '/admin/batches/assign-bulk',
      headers: admHeaders
    }, {
      registration_ids: [s1.id, s4.id],
      preserve_student_courses: true,
      reassign_existing: true,
      force: true,
      create_batch: {
        name: `Mixed Reassign Cohort ${ts}`,
        course_id: c1Id,
        preserve_student_courses: true,
        program_type: 'training',
        fee: 5500,
        mode: 'hybrid',
        schedule_days: 'Mon-Fri',
        class_timing: '04:00 PM - 06:00 PM',
        trainer_id: t2Id,
        status: 'active'
      }
    });
    assert.strictEqual(mixedBatchRes.status, 200, `Mixed-course & already-batched reassignment succeeds: ${JSON.stringify(mixedBatchRes.json)}`);
    const mixedBatchId = mixedBatchRes.json.batch.id;
    const s1Mixed = db.prepare('SELECT batch_id, course_id FROM registrations WHERE id = ?').get(s1.id);
    const s4Mixed = db.prepare('SELECT batch_id, course_id FROM registrations WHERE id = ?').get(s4.id);
    assert.strictEqual(Number(s1Mixed.batch_id), Number(mixedBatchId), 'Already-batched s1 moved cleanly into mixed batch');
    assert.strictEqual(Number(s4Mixed.batch_id), Number(mixedBatchId), 'Unassigned s4 moved cleanly into mixed batch');
    assert.strictEqual(Number(s1Mixed.course_id), Number(c1Id), 's1 preserves c1Id in mixed-course batch');
    assert.strictEqual(Number(s4Mixed.course_id), Number(s4.courseId), 's4 preserves its enrolled course in mixed-course batch');

    const [enrollHtmlRes, shellJsRes] = await Promise.all([
      request(server, { path: '/admin/enrollments', headers: admHeaders }),
      request(server, { path: '/erp-assets/js/erp-shell.js' })
    ]);
    assert.strictEqual(enrollHtmlRes.status, 200);
    assert(!enrollHtmlRes.text.includes('+ Assign Fee'), '+ Assign Fee link removed');
    assert(!enrollHtmlRes.text.includes('data-lucide="plus"'), 'lucide plus icon removed from Create Batch buttons');
    assert(!enrollHtmlRes.text.includes('data-lucide="layers-plus"'), 'lucide layers-plus icon removed from Create Batch button');
    assert(!enrollHtmlRes.text.includes('id="bdModalSubtitle"'), 'bdModalSubtitle removed from Batch View modal');
    assert(!enrollHtmlRes.text.includes('id="bdEditBatchBtn"'), 'Edit Batch Details button removed from Batch View modal');
    assert(!enrollHtmlRes.text.includes('id="editBatchName"'), 'Batch Name excluded from Edit Enrollment modal');
    assert(!enrollHtmlRes.text.includes('id="editLocation"') && !enrollHtmlRes.text.includes('id="bfLocation"') && !enrollHtmlRes.text.includes('Classroom / Join Link'), 'Classroom / Join Link field removed from enrollment page modals');
    assert(enrollHtmlRes.text.includes('id="editMode"') && enrollHtmlRes.text.includes('id="editScheduleSelect"') && enrollHtmlRes.text.includes('id="editClassAvailable"') && enrollHtmlRes.text.includes('id="bfClassAvailable"'), 'Edit modals mirror Batch fields and include Today\'s Class controls');
    assert(!enrollHtmlRes.text.includes("Today's Class Note") && !enrollHtmlRes.text.includes('Trainer Available Today') && !enrollHtmlRes.text.includes('bfTrainerAvailableToday') && !enrollHtmlRes.text.includes('editTrainerAvailableToday'), 'Today\'s Class Note and Trainer Available Today removed from enrollment modals');
    assert(enrollHtmlRes.text.indexOf('id="bfClassAvailable"') < enrollHtmlRes.text.indexOf('id="bfTrainerId"'), 'Today\'s Class sits above Trainer (TBA) in Batch modal');
    assert(enrollHtmlRes.text.indexOf('id="editClassAvailable"') < enrollHtmlRes.text.indexOf('id="editTrainerId"'), 'Today\'s Class sits above Trainer (TBA) in Edit Enrollment modal');
    assert(enrollHtmlRes.text.includes('id="bfKeepCoursesOption"') && enrollHtmlRes.text.includes('id="bfPickerCourseFilter"'), 'Create Shared Batch supports cross-course filter and mixed-course preservation');
    assert(enrollHtmlRes.text.includes('Courses &amp; Program') && !enrollHtmlRes.text.includes('Timing &amp; Status'), 'Batch View replaces Shared Fee with Courses & Program and removes status from Timing');

    // CHECK 9: Batched enrollments hide Edit button & unbatched enrollments show Edit; Created Batches show Delete even with students; Today's Class updates on Batch & Individual Enrollment
    assert(enrollHtmlRes.text.includes(`onclick="removeStudentFromBatch(${mixedBatchId}, ${s1.id}`), 'Batched enrollment shows Remove Batch action');
    assert(!enrollHtmlRes.text.includes(`onclick="openEditInternshipById('${s1.id}')"`), 'Batched enrollment s1 hides Edit action button');
    assert(!enrollHtmlRes.text.includes(`onclick="openEditInternshipById('${s3.id}')"`), 'Batched enrollment s3 hides Edit action button');
    assert(enrollHtmlRes.text.includes(`onclick="openEditInternshipById('${s5.id}')"`), 'Unbatched enrollment s5 shows Edit action button');
    assert(enrollHtmlRes.text.includes(`onclick="deleteBatch(${mixedBatchId},`), 'Created Batches section renders Delete action even when students are inside');

    // Update Today's Class via Edit Batch & Edit Enrollment
    const batchTodayOffRes = await request(server, {
      method: 'PUT',
      path: `/admin/batches/${mixedBatchId}`,
      headers: admHeaders
    }, {
      name: `Mixed Reassign Cohort ${ts}`,
      class_available: 0,
      trainer_available_today: 0,
      trainer_status_note: 'Batch workshop off today',
      force: true
    });
    assert.strictEqual(batchTodayOffRes.status, 200);
    const bAfterOff = db.prepare('SELECT class_available, trainer_available_today, trainer_status_note FROM batches WHERE id = ?').get(mixedBatchId);
    assert.strictEqual(Number(bAfterOff.class_available), 0);
    assert.strictEqual(Number(bAfterOff.trainer_available_today), 0);
    assert.strictEqual(bAfterOff.trainer_status_note, 'Batch workshop off today');

    const regTodayUpdateRes = await request(server, {
      method: 'PUT',
      path: `/api/registrations/${s5.id}`,
      headers: admHeaders
    }, {
      class_available: 0,
      trainer_available_today: 0,
      trainer_status_note: 'Unbatched student reschedule today'
    });
    assert.strictEqual(regTodayUpdateRes.status, 200);
    const s5AfterToday = db.prepare('SELECT class_available, trainer_available_today, trainer_status_note FROM registrations WHERE id = ?').get(s5.id);
    assert.strictEqual(Number(s5AfterToday.class_available), 0);
    assert.strictEqual(Number(s5AfterToday.trainer_available_today), 0);
    assert.strictEqual(s5AfterToday.trainer_status_note, 'Unbatched student reschedule today');

    // Deleting a non-empty batch unassigns its students cleanly and restores Edit action on Enrollment page
    const delMixedBatchRes = await request(server, {
      method: 'DELETE',
      path: `/admin/batches/${mixedBatchId}`,
      headers: admHeaders
    });
    assert.strictEqual(delMixedBatchRes.status, 200, `Deleting non-empty batch succeeds: ${JSON.stringify(delMixedBatchRes.json)}`);
    assert.strictEqual(Number(delMixedBatchRes.json.unassignedCount), 2, 'Both assigned students unassigned cleanly');
    const s1AfterDelBatch = db.prepare('SELECT batch_id, batch_name FROM registrations WHERE id = ?').get(s1.id);
    assert.strictEqual(s1AfterDelBatch.batch_id, null, 'Deleted batch clears student batch_id');
    const postDeleteHtml = await request(server, { path: '/admin/enrollments', headers: admHeaders });
    assert(postDeleteHtml.text.includes(`onclick="openEditInternshipById('${s1.id}')"`), 'After batch deletion/removal, enrollment becomes editable again');
    console.log('✅ CHECK 9 PASS: Classroom removal, Batches Delete, batched Edit lock/unlock, and Today\'s Class updates verified');

    assert.strictEqual(shellJsRes.status, 200);
    assert(!shellJsRes.text.includes('Existing passwords are never revealed'), 'Reset Password target info text removed');
    assert(!shellJsRes.text.includes('New Password (leave blank to auto-generate temp password)'), 'Reset Password leave-blank label removed');
    console.log('✅ CHECK 8 PASS: Reset modal text, Reg/Batch ID omission, UI updates & mixed/reassigned batch creation verified');

    // CHECK 10: Assigned Mentor Courses shows Start Date & End Date in Employee Dashboard, and excel-export.js serves exact multi-toolbar filtered exporter
    const t1Login = await request(server, { method: 'POST', path: '/api/auth/login' }, {
      email: `trainer1.${ts}@arox.com`, password: 'Password@123', role: 'employee'
    });
    assert.strictEqual(t1Login.status, 200);
    const empDashRes = await request(server, {
      path: '/employee/dashboard',
      headers: { Authorization: `Bearer ${t1Login.json.data.token}`, 'X-Role': 'employee' }
    });
    assert.strictEqual(empDashRes.status, 200);
    assert(empDashRes.text.includes('Assigned Mentor Courses'), 'Assigned Mentor Courses section renders');
    assert(empDashRes.text.includes('Start Date:') && empDashRes.text.includes('2026-12-10'), 'Assigned Mentor Courses renders Start Date');
    assert(empDashRes.text.includes('End Date:') && empDashRes.text.includes('2027-01-25'), 'Assigned Mentor Courses renders End Date');

    const excelJsRes = await request(server, { path: '/erp-assets/js/excel-export.js' });
    assert.strictEqual(excelJsRes.status, 200);
    assert(excelJsRes.text.includes('findTableForToolbar') && excelJsRes.text.includes('isColumnExportable') && excelJsRes.text.includes('isRowVisible'), 'excel-export.js binds each toolbar to its exact corresponding filtered table');
    console.log('✅ CHECK 10 PASS: Assigned Mentor Courses dates & exact Excel exporter verified');

    // CHECK 11: Max Students field beside Total Fee on Create/Edit Batch + 2+ student batch creation rule + stu-course-meta-sub removed from Student Dashboard
    assert(enrollHtmlRes.text.includes('id="bfMaxStudents"') && enrollHtmlRes.text.includes('Max Students *'), 'Max Students field present in batch create/edit modal');
    assert(!enrollHtmlRes.text.includes('Select Students for Batch') && !enrollHtmlRes.text.includes('bfSelectedCountBadge'), 'Select Students for Batch label and counter removed from Create Shared Batch modal');
    assert(enrollHtmlRes.text.indexOf('id="bfFee"') < enrollHtmlRes.text.indexOf('id="bfMaxStudents"'), 'Max Students placed beside Total Fee');

    const tooLowMaxRes = await request(server, {
      method: 'POST',
      path: '/admin/batches/assign-bulk',
      headers: admHeaders
    }, {
      registration_ids: [s1.id, s4.id],
      create_batch: { name: `LowCapBatch ${ts}`, course_id: c1Id, max_students: 1 }
    });
    assert.strictEqual(tooLowMaxRes.status, 400, 'Rejects max_students < 2');

    const capBatchRes = await request(server, {
      method: 'POST',
      path: '/admin/batches/assign-bulk',
      headers: admHeaders
    }, {
      registration_ids: [s1.id, s4.id],
      preserve_student_courses: true,
      force: true,
      create_batch: { name: `CapBatch ${ts}`, course_id: c1Id, fee: 4500, max_students: 25, trainer_id: t1Id }
    });
    assert.strictEqual(capBatchRes.status, 200);
    assert.strictEqual(Number(capBatchRes.json.batch.max_students), 25, 'Created batch persists max_students');

    const editCapRes = await request(server, {
      method: 'PUT',
      path: `/admin/batches/${capBatchRes.json.batch.id}`,
      headers: admHeaders
    }, { name: `CapBatch ${ts}`, max_students: 18, force: true });
    assert.strictEqual(editCapRes.status, 200);
    assert.strictEqual(Number(editCapRes.json.data.max_students), 18, 'Edited batch updates max_students');

    const stuLogin = await request(server, { method: 'POST', path: '/api/auth/login' }, {
      email: `stu1.${ts}@example.com`, password: 'StuBatch#1', role: 'student'
    });
    assert.strictEqual(stuLogin.status, 200);
    const stuDashRes = await request(server, {
      path: '/student/dashboard',
      headers: { Authorization: `Bearer ${stuLogin.json.data.token}`, 'X-Role': 'student' }
    });
    assert.strictEqual(stuDashRes.status, 200);
    assert(!stuDashRes.text.includes('stu-course-meta-sub'), 'stu-course-meta-sub removed cleanly from Student Dashboard');
    console.log('✅ CHECK 11 PASS: Max Students input/updates, >=2 student rule & stu-course-meta-sub removal verified');

    // CHECK 12: Admin Student Profile enrollment cards omit duplicate Batch pill, include Duration, and link to /admin/enrollments
    const s1StuRow = db.prepare('SELECT student_id FROM registrations WHERE id = ?').get(s1.id);
    const adminStuProfileRes = await request(server, { path: `/admin/students/${s1StuRow.student_id}`, headers: admHeaders });
    assert.strictEqual(adminStuProfileRes.status, 200);
    assert(adminStuProfileRes.text.includes('>Duration<'), 'Student Profile enrollment card renders Duration column');
    assert(!adminStuProfileRes.text.includes('<span>Batch:</span>'), 'Student Profile enrollment card removes duplicate Batch pill');
    assert(!adminStuProfileRes.text.includes('/admin/registrations/'), 'Student Profile omits links to deleted Registration Details page');
    console.log('✅ CHECK 12 PASS: Admin Student Profile enrollment card duration & duplicate removal verified');

    // CHECK 13: Unassigned-batch student details appear in Assigned Mentor Courses for assigned employee & Preview button removed
    const assignUnbatchedRes = await request(server, {
      method: 'PUT',
      path: `/api/registrations/${s5.id}`,
      headers: admHeaders
    }, {
      trainer_id: t2Id,
      confirmed_schedule_days: 'Mon-Fri',
      class_timing: '11:00 AM - 01:00 PM',
      start_date: '2026-12-12',
      end_date: '2027-01-12',
      class_available: 1
    });
    assert.strictEqual(assignUnbatchedRes.status, 200);
    const t2Login = await request(server, { method: 'POST', path: '/api/auth/login' }, {
      email: `trainer2.${ts}@arox.com`, password: 'Password@123', role: 'employee'
    });
    assert.strictEqual(t2Login.status, 200);
    const t2DashRes = await request(server, {
      path: '/employee/dashboard',
      headers: { Authorization: `Bearer ${t2Login.json.data.token}`, 'X-Role': 'employee' }
    });
    assert.strictEqual(t2DashRes.status, 200);
    assert(t2DashRes.text.includes('Student5 BatchTest'), 'Unassigned batch student name renders in Assigned Mentor Courses');
    assert(t2DashRes.text.includes('2026-12-12') && t2DashRes.text.includes('2027-01-12'), 'Unassigned batch student dates render in Assigned Mentor Courses');
    assert(!t2DashRes.text.includes('Preview &rarr;') && !empDashRes.text.includes('Preview &rarr;'), 'Preview button removed from bottom right of Assigned Mentor Courses cards');
    console.log('✅ CHECK 13 PASS: Unassigned batch student details shown & Preview button removed');

    // CHECK 14: Admin Attendance matches Enrollments header/KPI layout and puts Download Excel + Manage Attendance inside filters
    const attHtmlRes = await request(server, { path: '/admin/attendance', headers: admHeaders });
    assert.strictEqual(attHtmlRes.status, 200);
    assert(attHtmlRes.text.includes('<div class="erp-h1"') && attHtmlRes.text.includes('Daily Attendance Control Center'), 'Attendance header uses Enrollments .erp-h1 layout');
    assert(attHtmlRes.text.includes('class="erp-grid-4"') && !attHtmlRes.text.includes('grid grid-cols-2 md:grid-cols-4 gap-4'), 'Attendance KPI summary uses Enrollments .erp-grid-4 cards');
    const filterStartIdx = attHtmlRes.text.indexOf('id="attFiltersForm"');
    const filterBlock = attHtmlRes.text.slice(filterStartIdx, attHtmlRes.text.indexOf('</form>', filterStartIdx));
    assert(filterBlock.includes('data-excel-export-slot') && filterBlock.includes('Manage Attendance'), 'Download Excel slot and Manage Attendance sit inside Attendance filters');
    assert(!attHtmlRes.text.includes('id="attBatchId"') && attHtmlRes.text.indexOf('id="attStudentId"') < attHtmlRes.text.indexOf('id="attCourseId"'), 'Individual Daily selects Student then enrolled Course without Filter by Batch');
    assert(attHtmlRes.text.includes('id="attCheckIn"') && attHtmlRes.text.includes('id="bulkSearchFilter"') && attHtmlRes.text.includes('id="bulkBatchFilter"') && attHtmlRes.text.includes('id="bulkCheckIn"'), 'Bulk Batch includes Search, Batch, Date, Status and Check-in Time');
    assert(attHtmlRes.text.includes('id="modal100SearchFilter"') && attHtmlRes.text.includes('id="modal100BatchId"') && attHtmlRes.text.includes('id="modal100CheckIn"'), 'Full 100% tab mirrors Student-Course, Search-Batch & Check-in Time');

    const bulkCheckRes = await request(server, {
      method: 'POST',
      path: '/api/admin/attendance/bulk',
      headers: admHeaders
    }, {
      date: '2026-12-07',
      status: 'present',
      method: 'offline',
      check_in_time: '09:42 AM',
      remarks: 'Verified bulk check-in time',
      override_dates: true,
      entries: [{ student_id: db.prepare('SELECT student_id FROM registrations WHERE id = ?').get(s1.id).student_id, course_id: c1Id }]
    });
    assert.strictEqual(bulkCheckRes.status, 200);
    const savedBulkRow = db.prepare('SELECT check_in_time FROM attendance WHERE student_id = ? AND course_id = ? AND date = ?')
      .get(db.prepare('SELECT student_id FROM registrations WHERE id = ?').get(s1.id).student_id, c1Id, '2026-12-07');
    assert.strictEqual(savedBulkRow.check_in_time, '09:42 AM', 'Bulk attendance stores optional Check-in Time');
    console.log('✅ CHECK 14 PASS: Attendance layout, Manage Attendance tabs & inline filter buttons verified');

    // CHECK 15: Exact created/edited batch details (including course & duration_days) reflect across mixed-duration/course students on create, add & edit
    assert(enrollHtmlRes.text.includes('id="bfDurationDays"'), 'Batch Create/Edit modal renders Duration (Days) input');
    const cUiuxRes = await request(server, { method: 'POST', path: '/admin/courses', headers: admHeaders }, {
      title: `UIUX Design ${ts}`, category: 'internship', mode: 'online', duration: '15 Days', price: 5000, is_active: 1
    });
    assert.strictEqual(cUiuxRes.status, 200);
    const cUiuxId = cUiuxRes.json.id;

    const enrollWithDays = async (idx, title, progType, days) => {
      const mp = buildMultipart({
        first_name: `SyncStu${idx}`,
        last_name: 'BatchReflect',
        email: `syncstu${idx}.${ts}@example.com`,
        password: `SyncStu#${idx}`,
        phone: `980000300${idx}`,
        college: 'PSG Tech',
        degree: 'B.Tech',
        department: 'CSE',
        year_of_study: '3rd Year',
        course_title: title,
        program_type: progType,
        mode: 'online',
        duration_days: String(days),
        schedule_days: 'Mon-Sat'
      });
      const r = await request(server, { method: 'POST', path: '/api/registrations/apply', headers: { 'Content-Type': mp.contentType } }, mp.body);
      assert.strictEqual(r.status, 201);
      return r.json.data.id;
    };

    const st1Id = await enrollWithDays(1, `Full Stack Engineering ${ts}`, 'training', 15);
    const st2Id = await enrollWithDays(2, `Full Stack Engineering ${ts}`, 'training', 30);
    const st3Id = await enrollWithDays(3, `UIUX Design ${ts}`, 'internship', 15);
    const st4Id = await enrollWithDays(4, `UIUX Design ${ts}`, 'internship', 30);

    const reflectCreateRes = await request(server, {
      method: 'POST',
      path: '/admin/batches/assign-bulk',
      headers: admHeaders
    }, {
      registration_ids: [st1Id, st2Id, st3Id],
      preserve_student_courses: false,
      reassign_existing: true,
      force: true,
      create_batch: {
        name: `FSWD 15D Reflect ${ts}`,
        course_id: c1Id,
        program_type: 'training',
        duration_days: 15,
        fee: 7000,
        mode: 'offline',
        schedule_days: 'Mon-Fri',
        class_timing: '09:00 AM - 11:00 AM',
        start_date: '2026-12-15',
        end_date: '2026-12-29',
        trainer_id: t1Id,
        class_available: 0,
        status: 'active'
      }
    });
    assert.strictEqual(reflectCreateRes.status, 200, `Batch creation succeeded: ${JSON.stringify(reflectCreateRes.json)}`);
    const reflectBatchId = reflectCreateRes.json.batch.id;

    // Add st4 (UI/UX 30d) into the existing FSWD 15D batch
    const addSt4Res = await request(server, {
      method: 'POST',
      path: `/admin/batches/${reflectBatchId}/students`,
      headers: admHeaders
    }, { registration_ids: [st4Id], force: true });
    assert.strictEqual(addSt4Res.status, 200, `Adding student into batch succeeded: ${JSON.stringify(addSt4Res.json)}`);

    for (const rid of [st1Id, st2Id, st3Id, st4Id]) {
      const row = db.prepare('SELECT * FROM registrations WHERE id = ?').get(rid);
      assert.strictEqual(Number(row.course_id), Number(c1Id), `Student ${rid} course synced to FSWD`);
      assert.strictEqual(row.program_type, 'training', `Student ${rid} program synced`);
      assert.strictEqual(Number(row.duration_days), 15, `Student ${rid} duration synced to 15 days`);
      assert.strictEqual(row.start_date, '2026-12-15', `Student ${rid} start_date synced`);
      assert.strictEqual(row.end_date, '2026-12-29', `Student ${rid} end_date synced`);
      assert.strictEqual(Number(row.total_amount), 7000, `Student ${rid} fee synced`);
      assert.strictEqual(row.mode, 'offline', `Student ${rid} mode synced`);
      assert.strictEqual(row.confirmed_schedule_days, 'Mon-Fri', `Student ${rid} schedule synced`);
      assert.strictEqual(row.class_timing, '09:00 AM - 11:00 AM', `Student ${rid} timing synced`);
      assert.strictEqual(Number(row.trainer_id), Number(t1Id), `Student ${rid} trainer synced`);
      assert.strictEqual(Number(row.class_available), 0, `Student ${rid} Today's Class synced`);
    }

    // Edit the batch -> verify ALL 4 students reflect edited course, duration, dates, fee & Today's Class
    const reflectEditRes = await request(server, {
      method: 'PUT',
      path: `/admin/batches/${reflectBatchId}`,
      headers: admHeaders
    }, {
      name: `UIUX 20D Edited ${ts}`,
      course_id: cUiuxId,
      program_type: 'internship',
      duration_days: 20,
      fee: 9000,
      mode: 'hybrid',
      schedule_days: 'Sat-Sun',
      class_timing: '03:00 PM - 05:00 PM',
      start_date: '2026-12-20',
      end_date: '2027-01-08',
      trainer_id: t2Id,
      class_available: 1,
      status: 'active',
      force: true
    });
    assert.strictEqual(reflectEditRes.status, 200, `Batch edit succeeded: ${JSON.stringify(reflectEditRes.json)}`);

    for (const rid of [st1Id, st2Id, st3Id, st4Id]) {
      const row = db.prepare('SELECT * FROM registrations WHERE id = ?').get(rid);
      assert.strictEqual(Number(row.course_id), Number(cUiuxId), `Student ${rid} course updated on batch edit`);
      assert.strictEqual(row.program_type, 'internship', `Student ${rid} program updated on batch edit`);
      assert.strictEqual(Number(row.duration_days), 20, `Student ${rid} duration updated to 20 days`);
      assert.strictEqual(row.start_date, '2026-12-20', `Student ${rid} start_date updated`);
      assert.strictEqual(row.end_date, '2027-01-08', `Student ${rid} end_date updated`);
      assert.strictEqual(Number(row.total_amount), 9000, `Student ${rid} fee updated`);
      assert.strictEqual(row.mode, 'hybrid', `Student ${rid} mode updated`);
      assert.strictEqual(Number(row.class_available), 1, `Student ${rid} Today's Class updated`);
    }
    console.log('✅ CHECK 15 PASS: Batch create, add-student & edit details reflect identically across all batch students');

    // CHECK 16: Credentials generators enforce existing-student search picker, enrolled-course-only domain, auto cert ID/serial, editable dates, and enlarged project cert logo
    const [genCertRes, genProjRes, genOfferRes, genAttRes, projTplRes, projCssRes] = await Promise.all([
      request(server, { path: '/admin/generators/certificate', headers: admHeaders }),
      request(server, { path: '/admin/generators/project', headers: admHeaders }),
      request(server, { path: '/admin/generators/offer-letter', headers: admHeaders }),
      request(server, { path: '/admin/generators/attendance', headers: admHeaders }),
      request(server, { path: '/project/index.html' }),
      request(server, { path: '/project/styles.css' })
    ]);
    for (const [label, res] of [
      ['Certificate', genCertRes],
      ['Project', genProjRes],
      ['Offer Letter', genOfferRes],
      ['Attendance', genAttRes]
    ]) {
      assert.strictEqual(res.status, 200, `${label} generator loads HTTP 200`);
      assert(res.text.includes('id="studentSearchInput"'), `${label} has student search bar`);
      assert(res.text.includes('id="selectedStudentId"'), `${label} tracks selected student ID`);
      assert(!res.text.includes('id="studentQuickFill"'), `${label} removed studentQuickFill dropdown`);
      assert(!res.text.includes('Quick Fill from Student') && !res.text.includes('Existing enrolled students only.'), `${label} removed legacy Quick Fill label and helper text`);
      assert(res.text.includes('class="erp-btn erp-btn-primary"') && res.text.includes('Issue &amp; Save to Student Portal'), `${label} provides primary Issue & Save to Student Portal button`);
      assert(res.text.includes('data-students="') && res.text.includes('data-next-serial="'), `${label} embeds student enrollments and next serial metadata`);
    }
    assert(genCertRes.text.includes('id="inputName"') && genCertRes.text.includes('readonly'), 'Certificate locks Student Name to existing students');
    assert(!genCertRes.text.includes('<option value="UI &amp; UX Design">') && !genCertRes.text.includes('<option value="Data Science &amp; AI">') && !genCertRes.text.includes('value="Data Science & AI"'), 'Certificate removes hardcoded generic domain list');
    assert(genCertRes.text.includes('id="inputStartDate"') && genCertRes.text.includes('id="inputEndDate"') && genCertRes.text.includes('id="inputIssueDate"'), 'Certificate renders auto-filled editable start/end/issue date inputs');
    assert(genProjRes.text.includes('id="projectCourseSelect"') && genProjRes.text.includes('id="name-input"') && genProjRes.text.includes('readonly'), 'Project generator locks Student Name & limits to enrolled courses');
    assert(genOfferRes.text.includes('id="offerCourseSelect"') && genOfferRes.text.includes('id="candidateName"') && genOfferRes.text.includes('readonly'), 'Offer letter locks Candidate Name & limits to enrolled courses');
    assert(genAttRes.text.includes('id="inputInternSelect"') && genAttRes.text.includes('id="inputName"') && genAttRes.text.includes('readonly'), 'Attendance generator locks Candidate Name & limits to enrolled courses');

    const studentsB64Match = genCertRes.text.match(/data-students="([^"]+)"/);
    const serialAttrMatch = genCertRes.text.match(/data-next-serial="(\d{4,})"/);
    const todayAttrMatch = genCertRes.text.match(/data-today-ist="(\d{4}-\d{2}-\d{2})"/);
    assert(studentsB64Match && serialAttrMatch && todayAttrMatch, 'Certificate embeds base64 students, 4-digit serial, and IST issue date');
    const embeddedStudents = JSON.parse(Buffer.from(studentsB64Match[1], 'base64').toString('utf8'));
    const embeddedTarget = embeddedStudents.find(x => Number(x.id) === Number(db.prepare('SELECT student_id FROM registrations WHERE id = ?').get(st1Id).student_id));
    assert(embeddedTarget && Array.isArray(embeddedTarget.enrollments) && embeddedTarget.enrollments.length >= 1, 'Embedded generator payload carries student enrollments array');
    assert(embeddedTarget.enrollments[0].enrolling_year === '2026', 'Enrollment carries enrolling_year parsed from enrollment dates');
    assert(embeddedTarget.enrollments[0].course_title && embeddedTarget.enrollments[0].start_date && embeddedTarget.enrollments[0].end_date, 'Enrollment carries course_title, start_date, and end_date');

    assert.strictEqual(projTplRes.status, 200);
    assert.strictEqual(projCssRes.status, 200);
    assert(projTplRes.text.includes('height: 170px;') && projCssRes.text.includes('height: 170px;'), 'Project certificate top-section logo size increased in template and CSS');

    const autoCertId = `AT/INT/${embeddedTarget.enrollments[0].enrolling_year}/${serialAttrMatch[1]}`;
    // 1. Before requirement is mentioned, issuing completion cert returns 400 REQUIREMENT_NOT_MENTIONED
    const missingReqRes = await request(server, {
      method: 'POST',
      path: '/api/certificates',
      headers: admHeaders
    }, {
      student_id: embeddedTarget.id,
      registration_id: embeddedTarget.enrollments[0].registration_id,
      course_id: embeddedTarget.enrollments[0].course_id,
      certType: 'completion',
      certId: autoCertId,
      domain: embeddedTarget.enrollments[0].course_title,
      issueDate: todayAttrMatch[1]
    });
    assert.strictEqual(missingReqRes.status, 400, 'Issuing certificate not mentioned in requirements fails with 400');
    assert.strictEqual(missingReqRes.json.code, 'REQUIREMENT_NOT_MENTIONED', 'Returns structured REQUIREMENT_NOT_MENTIONED code');

    // 2. Offer Letter has NO restriction or requirement/payment verification — Admin can issue anytime!
    const yr = embeddedTarget.enrollments[0].enrolling_year || '2026';
    const offerIssueRes = await request(server, { method: 'POST', path: '/api/certificates', headers: admHeaders }, {
      student_id: embeddedTarget.id,
      registration_id: st1Id,
      course_id: embeddedTarget.enrollments[0].course_id,
      certType: 'offer_letter',
      certId: `AT/${yr}/0902`,
      title: 'Internship Offer Letter',
      issueDate: todayAttrMatch[1],
      metadata: { roleTitle: 'UI/UX Intern', startDate: '2026-12-20', endDate: '2027-01-08' }
    });
    assert.strictEqual(offerIssueRes.status, 200, 'Offer letter issues with no restriction even before requirements or payment');

    console.log('✅ CHECK 16 PASS: Credentials search picker, enrolled-only courses, auto Year+Serial Cert ID, editable dates, enlarged project cert logo, unrequested-cert guard, and unrestricted Offer Letter verified');

    // CHECK 17: Payments header hides Custom QR Active & Payment Settings; Requirements Needed renders across Enrollments & Credentials pages; Unpaid gate enforced
    const payPageRes = await request(server, { path: '/admin/payments', headers: admHeaders });
    assert.strictEqual(payPageRes.status, 200);
    assert(!payPageRes.text.includes('Custom QR Active') && !payPageRes.text.includes('>Payment Settings<') && !payPageRes.text.includes('Payment Settings</a>'), 'Payments header removes Custom QR Active and Payment Settings');
    assert(payPageRes.text.includes('Upload QR Code') && payPageRes.text.includes('Record / Split Payment'), 'Payments header keeps QR upload and Record Payment controls');

    const reqUpdateRes = await request(server, {
      method: 'PUT',
      path: `/api/registrations/${st1Id}`,
      headers: admHeaders
    }, {
      requirements: ['Course Certificate', 'Project Certificate', 'Attendance']
    });
    assert.strictEqual(reqUpdateRes.status, 200, 'Admin can update enrollment Requirements Needed');
    const st1AfterReq = db.prepare('SELECT requirements FROM registrations WHERE id = ?').get(st1Id);
    assert.strictEqual(st1AfterReq.requirements, 'Course Certificate, Project Certificate, Attendance', 'Requirements persisted on registration');

    // With requirement mentioned but fee unpaid (or partially paid), issuing fails with 400 PAYMENT_NOT_FULLY_PAID
    const unpaidIssueRes = await request(server, {
      method: 'POST',
      path: '/api/certificates',
      headers: admHeaders
    }, {
      student_id: embeddedTarget.id,
      registration_id: st1Id,
      course_id: embeddedTarget.enrollments[0].course_id,
      certType: 'completion',
      certId: autoCertId,
      domain: embeddedTarget.enrollments[0].course_title,
      issueDate: todayAttrMatch[1]
    });
    assert.strictEqual(unpaidIssueRes.status, 400, 'Issuing requested certificate while course fee is unpaid returns 400');
    assert(['PAYMENT_NOT_FULLY_PAID', 'PAYMENT_NOT_SET'].includes(unpaidIssueRes.json.code), 'Returns payment incomplete error code');

    const enrollReqRes = await request(server, { path: '/admin/enrollments', headers: admHeaders });
    assert.strictEqual(enrollReqRes.status, 200);
    assert(enrollReqRes.text.includes('id="editRequirementsGroup"'), 'Enrollments Edit modal exposes Requirements Needed checkboxes');
    assert(enrollReqRes.text.includes('Course Certificate') && enrollReqRes.text.includes('Project Certificate') && enrollReqRes.text.includes('Attendance'), 'Enrollments page displays Requirements Needed badges');

    for (const genPath of ['/admin/generators/certificate', '/admin/generators/project', '/admin/generators/offer-letter', '/admin/generators/attendance']) {
      const gRes = await request(server, { path: genPath, headers: admHeaders });
      assert.strictEqual(gRes.status, 200);
      assert(!gRes.text.includes('id="selectedRequirementsBox"') && !gRes.text.includes('>Requirements Needed<'), `${genPath} removes Requirements Needed card from credential details`);
      assert(gRes.text.includes('id="generatorValidationNotice"') && gRes.text.includes('evaluateCredentialGate'), `${genPath} renders live Requirements & Payment validation support`);
      assert(gRes.text.indexOf('id="studentSearchInput"') < gRes.text.indexOf('id="generatorValidationNotice"') && gRes.text.indexOf('id="generatorValidationNotice"') < gRes.text.indexOf('id="erpFormFields"'), `${genPath} places generatorValidationNotice below search bar`);
      const m = gRes.text.match(/data-students="([^"]+)"/);
      assert(m, `${genPath} embeds data-students`);
      const list = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'));
      const matched = list.find(s => Number(s.id) === Number(embeddedTarget.id));
      const matchedEn = matched && matched.enrollments && matched.enrollments.find(e => Number(e.registration_id) === Number(st1Id));
      assert(matchedEn && matchedEn.requirements === 'Course Certificate, Project Certificate, Attendance' && matchedEn.total_amount !== undefined, `${genPath} embeds student enrollment requirements & fee status`);
    }
    console.log('✅ CHECK 17 PASS: Payments header cleanup, Requirements Needed removal on Credentials pages, and payment validation verified across Enrollments and Credentials pages');

    // CHECK 18: When requirements + full payment are cleared, Admin issues Certificate / Project / Attendance freely; Offer Letter already unrestricted; Student accesses without restriction
    const st1BeforePay = db.prepare('SELECT total_amount FROM registrations WHERE id = ?').get(st1Id);
    const fullFee = Math.max(Number(st1BeforePay.total_amount || 0), 5000);
    const payClearRes = await request(server, {
      method: 'PUT',
      path: `/api/registrations/${st1Id}`,
      headers: admHeaders
    }, {
      total_amount: fullFee,
      paid_amount: fullFee,
      balance_amount: 0,
      payment_method: 'upi'
    });
    assert.strictEqual(payClearRes.status, 200, 'Full payment recorded for st1 course');

    // Now issue requested completion, project & attendance certificates cleanly (NO override flag needed!)
    const [issueRes, projIssueRes, attIssueRes] = await Promise.all([
      request(server, { method: 'POST', path: '/api/certificates', headers: admHeaders }, {
        student_id: embeddedTarget.id,
        registration_id: st1Id,
        course_id: embeddedTarget.enrollments[0].course_id,
        certType: 'completion',
        certId: autoCertId,
        domain: embeddedTarget.enrollments[0].course_title,
        issueDate: todayAttrMatch[1]
      }),
      request(server, { method: 'POST', path: '/api/certificates', headers: admHeaders }, {
        student_id: embeddedTarget.id,
        registration_id: st1Id,
        course_id: embeddedTarget.enrollments[0].course_id,
        certType: 'project',
        certId: `ATX-PC-${yr}-0901`,
        title: 'Project Completion Certificate',
        issueDate: todayAttrMatch[1],
        metadata: { projectTitle: 'Smart ERP Capstone', startDate: '15 Dec 2026', endDate: '31 Dec 2026' }
      }),
      request(server, { method: 'POST', path: '/api/certificates', headers: admHeaders }, {
        student_id: embeddedTarget.id,
        registration_id: st1Id,
        course_id: embeddedTarget.enrollments[0].course_id,
        certType: 'attendance',
        certId: `AT/ATT/${yr}/0903`,
        title: 'Attendance Certificate',
        issueDate: todayAttrMatch[1],
        metadata: { month: 'December 2026', days: '20', fill100: true }
      })
    ]);
    assert.strictEqual(issueRes.status, 200, `Completion cert issued when requirement & payment clear: ${JSON.stringify(issueRes.json)}`);
    assert.strictEqual(issueRes.json.certId, autoCertId, 'Issued certificate persisted auto-generated AT/INT/YEAR/SERIAL ID');
    assert.strictEqual(projIssueRes.status, 200, 'Project cert issued from Credentials page');
    assert.strictEqual(attIssueRes.status, 200, 'Attendance cert issued from Credentials page');

    const nextGenRes = await request(server, { path: '/admin/generators/certificate', headers: admHeaders });
    const nextSerialMatch = nextGenRes.text.match(/data-next-serial="(\d{4,})"/);
    assert(nextSerialMatch && parseInt(nextSerialMatch[1], 10) > parseInt(serialAttrMatch[1], 10), 'Next certificate serial increments automatically after issuing a certificate');

    // Verify embedded cert CSS/JS fixes preventing scrolling clipping & PDF export blockage
    const [certCssAsset, certScriptAsset] = await Promise.all([
      request(server, { path: '/cert/css/style.css' }),
      request(server, { path: '/cert/js/script.js' })
    ]);
    assert.strictEqual(certCssAsset.status, 200);
    assert(certCssAsset.text.includes('body.is-embedded .preview-panel') && certCssAsset.text.includes('overflow: hidden !important'), 'Embedded certificate CSS locks viewport without internal scrollbars');
    assert.strictEqual(certScriptAsset.status, 200);
    assert(certScriptAsset.text.includes('externalDataApplied = false') && certScriptAsset.text.includes('forExportOnly: true'), 'Certificate export script removes mid-course issueDate/saveToDatabase blockers');

    // Login as st1 student and view course details page (accessible immediately without restriction)
    const st1StudentRow = db.prepare('SELECT email FROM students WHERE id = ?').get(embeddedTarget.id);
    const st1LoginRes = await request(server, { method: 'POST', path: '/api/auth/login' }, { email: st1StudentRow.email, password: 'SyncStu#1' });
    const st1Token = st1LoginRes.json && st1LoginRes.json.data && st1LoginRes.json.data.token;
    assert(st1Token, 'Student st1 logs in');

    const stuCourseDetailRes = await request(server, {
      path: `/student/courses/${st1Id}`,
      headers: { Authorization: `Bearer ${st1Token}`, 'X-Role': 'student' }
    });
    assert.strictEqual(stuCourseDetailRes.status, 200, 'Student course details page loads HTTP 200');
    const htmlDetail = stuCourseDetailRes.text;
    const heroIdx = htmlDetail.indexOf('<div class="stu-cd-hero">');
    const stripIdx = htmlDetail.indexOf('id="stuIssuedCertStrip"');
    const panel1Idx = htmlDetail.indexOf('id="curriculum"');
    assert(heroIdx > 0 && stripIdx > heroIdx && panel1Idx > stripIdx, 'Issued credential cards sit directly below stu-cd-hero and above summary cards');
    assert(htmlDetail.includes('Project Completion Certificate') && htmlDetail.includes('Offer Letter') && htmlDetail.includes('Attendance Certificate') && htmlDetail.includes('Download PDF') && htmlDetail.includes('openHeroCertModal'), 'All sent credential cards render thumbnail, title, Issued on + ID, Download PDF & View');
    assert(htmlDetail.includes('stu-cd-cert-mini-frame') && htmlDetail.includes('hydrateHeroCertThumb'), 'Left card thumbnail renders exact issued certificate template preview');
    assert(htmlDetail.includes('scaleHeroCertModal') && htmlDetail.includes('overflow:hidden'), 'View modal scales full certificate without scrolling');
    assert(htmlDetail.includes('downloadHeroCertPdf'), 'Download PDF triggers original template export');
    assert(htmlDetail.includes('Verify Public Credential'), 'Issued certificate unlocked cleanly inside Certificate tab without course-status restriction');

    const [dlMainPdf, dlProjPdf, dlOfferPdf, dlAttPdf] = await Promise.all([
      request(server, { path: `/api/certificates/${issueRes.json.data.id}/download?format=pdf&docType=internship`, headers: { Authorization: `Bearer ${st1Token}`, 'X-Role': 'student' } }),
      request(server, { path: `/api/certificates/${projIssueRes.json.data.id}/download?format=pdf&docType=project`, headers: { Authorization: `Bearer ${st1Token}`, 'X-Role': 'student' } }),
      request(server, { path: `/api/certificates/${offerIssueRes.json.data.id}/download?format=pdf&docType=offer_letter`, headers: { Authorization: `Bearer ${st1Token}`, 'X-Role': 'student' } }),
      request(server, { path: `/api/certificates/${attIssueRes.json.data.id}/download?format=pdf&docType=attendance`, headers: { Authorization: `Bearer ${st1Token}`, 'X-Role': 'student' } })
    ]);
    assert.strictEqual(dlMainPdf.status, 200, 'Student can download issued Certificate of Internship PDF');
    assert.strictEqual(dlProjPdf.status, 200, 'Student can download issued Project PDF');
    assert.strictEqual(dlOfferPdf.status, 200, 'Student can download issued Offer Letter PDF');
    assert.strictEqual(dlAttPdf.status, 200, 'Student can download issued Attendance PDF');
    console.log('✅ CHECK 18 PASS: Requirements + Payment validation, unrestricted student access, and embedded PDF/View rendering fixes verified');

    // CHECK 19: Student Payments equal UPI card & removed UPI App button; Admin/Student/Employee profile dropdowns & animated door logout button; merged Employee profile + security
    const empLoginCheck = await request(server, { method: 'POST', path: '/api/auth/login' }, { email: `trainer1.${ts}@arox.com`, password: 'Password@123' });
    const empTokenCheck = empLoginCheck.json && empLoginCheck.json.data && empLoginCheck.json.data.token;
    assert(empTokenCheck, 'Employee trainer logs in');

    const [stuPayRes, admDashCheck, stuDashCheck, empDashCheck, empProfCheck, empSettRedir, themeCssRes, shellAnimJsRes] = await Promise.all([
      request(server, { path: '/student/payments', headers: { Authorization: `Bearer ${st1Token}`, 'X-Role': 'student' } }),
      request(server, { path: '/admin/dashboard', headers: admHeaders }),
      request(server, { path: '/student/dashboard', headers: { Authorization: `Bearer ${st1Token}`, 'X-Role': 'student' } }),
      request(server, { path: '/employee/dashboard', headers: { Authorization: `Bearer ${empTokenCheck}`, 'X-Role': 'employee' } }),
      request(server, { path: '/employee/profile', headers: { Authorization: `Bearer ${empTokenCheck}`, 'X-Role': 'employee' } }),
      request(server, { path: '/employee/settings', headers: { Authorization: `Bearer ${empTokenCheck}`, 'X-Role': 'employee' } }),
      request(server, { path: '/erp-assets/css/erp-theme.css' }),
      request(server, { path: '/erp-assets/js/erp-shell.js' })
    ]);

    assert.strictEqual(stuPayRes.status, 200);
    assert(stuPayRes.text.includes('grid-template-columns: 1fr 1fr; gap: 24px; align-items: stretch;') && stuPayRes.text.includes('width: 240px; height: 240px;'), 'Scan & Pay via UPI matches Submit Payment Proof column width & full length');
    assert(!stuPayRes.text.includes('Pay via UPI App') && !stuPayRes.text.includes('erp-btn erp-btn-sm erp-btn-primary') && !stuPayRes.text.includes('Official UPI ID'), 'Removed erp-btn-sm-primary Pay via UPI App button and Official UPI ID details box');

    assert.strictEqual(admDashCheck.status, 200);
    const admSidebarHtml = admDashCheck.text.slice(admDashCheck.text.indexOf('<aside'), admDashCheck.text.indexOf('</aside>'));
    const admDropHtml = admDashCheck.text.slice(admDashCheck.text.indexOf('<div class="erp-profile-dropdown">'), admDashCheck.text.indexOf('</header>'));
    assert(!admSidebarHtml.includes('/admin/settings') && admDropHtml.includes('/admin/settings'), 'Admin Settings moved from side nav into profile dropdown');
    assert(!admDropHtml.includes('Account Security') && !admDropHtml.includes('erp-dropdown-mobile-only'), 'Admin profile dropdown removes Account Security & desktop hiding');
    assert(admDropHtml.includes('arox-door-btn arox-logout-btn') && admDropHtml.includes('arox-door-stage'), 'Admin profile dropdown renders website animated logout button');
    assert(admSidebarHtml.includes('arox-door-btn arox-logout-btn') && admSidebarHtml.includes('arox-door-stage') && admSidebarHtml.includes('erp-sidebar-logout-form'), 'Admin sidebar footer renders website animated logout button');

    assert.strictEqual(stuDashCheck.status, 200);
    const stuSidebarHtml = stuDashCheck.text.slice(stuDashCheck.text.indexOf('<aside'), stuDashCheck.text.indexOf('</aside>'));
    const stuDropHtml = stuDashCheck.text.slice(stuDashCheck.text.indexOf('<div class="erp-profile-dropdown">'), stuDashCheck.text.indexOf('</header>'));
    assert(!stuDropHtml.includes('Account Security') && !stuDropHtml.includes('erp-dropdown-mobile-only'), 'Student profile dropdown removes Account Security');
    assert(stuDropHtml.includes('arox-door-btn arox-logout-btn') && stuDropHtml.includes('arox-door-stage'), 'Student profile dropdown renders website animated logout button');
    assert(stuSidebarHtml.includes('arox-door-btn arox-logout-btn') && stuSidebarHtml.includes('arox-door-stage') && stuSidebarHtml.includes('erp-sidebar-logout-form'), 'Student sidebar footer renders website animated logout button');

    assert.strictEqual(empDashCheck.status, 200);
    const empSidebarHtml = empDashCheck.text.slice(empDashCheck.text.indexOf('<aside'), empDashCheck.text.indexOf('</aside>'));
    const empDropHtml = empDashCheck.text.slice(empDashCheck.text.indexOf('<div class="erp-profile-dropdown">'), empDashCheck.text.indexOf('</header>'));
    assert(empDropHtml.includes('/employee/profile') && !empDropHtml.includes('/employee/settings'), 'Employee profile dropdown merges Profile & Account Security into single link');
    assert(empDropHtml.includes('arox-door-btn arox-logout-btn') && empDropHtml.includes('arox-door-stage'), 'Employee profile dropdown renders website animated logout button');
    assert(empSidebarHtml.includes('arox-door-btn arox-logout-btn') && empSidebarHtml.includes('arox-door-stage') && empSidebarHtml.includes('erp-sidebar-logout-form'), 'Employee sidebar footer renders website animated logout button');

    assert.strictEqual(themeCssRes.status, 200);
    assert(themeCssRes.text.includes('.erp-sidebar-footer .arox-door-btn') && themeCssRes.text.includes('.erp-sidebar-footer .arox-door-label') && themeCssRes.text.includes('overflow: visible !important;'), 'Theme CSS includes sidebar animated logout collapsed and overflow rules');

    assert.strictEqual(empSettRedir.status, 302, 'GET /employee/settings redirects cleanly to /employee/profile');
    assert.strictEqual(empProfCheck.status, 200);
    assert(empProfCheck.text.includes('id="employeeProfileUpdateForm"') && empProfCheck.text.includes('id="employeePasswordForm"') && empProfCheck.text.includes('Account Security'), 'Employee profile merges profile editor and Account Security form');

    assert(themeCssRes.text.includes('.arox-door-btn') && themeCssRes.text.includes('@keyframes aroxWalkerEnter') && shellAnimJsRes.text.includes('is-animating'), 'ERP theme CSS & shell JS include website 6-frame door logout animation');
    console.log('✅ CHECK 19 PASS: Payments UPI card equality/cleanup, profile dropdowns, merged Employee profile/security & animated website logout button verified');

    // CHECK 20: Student Enrollments list & kanban icon-only actions + Delete Enrollment endpoint & sync
    const enrollIconsPage = await request(server, { path: '/admin/enrollments', headers: admHeaders });
    assert.strictEqual(enrollIconsPage.status, 200);
    const listViewStart = enrollIconsPage.text.indexOf('<div class="catalogue-list-view" data-catalogue="internships">');
    const kanbanViewStart = enrollIconsPage.text.indexOf('<div class="catalogue-kanban-view" data-catalogue="internships"');
    const batchesSecStart = enrollIconsPage.text.indexOf('id="enrollmentsBatchesSection"');
    const stuTableHtml = enrollIconsPage.text.slice(listViewStart, kanbanViewStart);
    const stuKanbanHtml = enrollIconsPage.text.slice(kanbanViewStart, batchesSecStart);
    assert(stuTableHtml.includes('data-lucide="trash-2"') && stuTableHtml.includes('onclick="deleteEnrollment('), 'Student Enrollments table actions include trash-2 delete icon button');
    assert(stuTableHtml.includes('data-lucide="pencil"') && !stuTableHtml.includes('> Remove Batch') && !stuTableHtml.includes('</i> Edit'), 'Student Enrollments table actions use icon-only buttons without text names');
    assert(!stuTableHtml.includes('>Req:<'), 'Student Enrollments table list hides requirement details');
    assert(stuKanbanHtml.includes('Requirements Needed') && stuKanbanHtml.includes('data-lucide="trash-2"') && stuKanbanHtml.includes('onclick="deleteEnrollment(') && stuKanbanHtml.includes('data-lucide="layers"'), 'Student Enrollments kanban card retains Requirements Needed and icon-only actions');

    // CHECK 20b: Admin Student Profile stu-reg-card renders full course/enrollment details + issued certificates
    const adminStuCardRes = await request(server, { path: `/admin/students/${embeddedTarget.id}`, headers: admHeaders });
    assert.strictEqual(adminStuCardRes.status, 200);
    assert(
      adminStuCardRes.text.includes('class="stu-reg-card"')
      && adminStuCardRes.text.includes('Started &ndash; End')
      && adminStuCardRes.text.includes('Assigned Batch')
      && adminStuCardRes.text.includes('Schedule')
      && adminStuCardRes.text.includes('Class Timing')
      && adminStuCardRes.text.includes('Trainer')
      && adminStuCardRes.text.includes('Requirements Needed:')
      && adminStuCardRes.text.includes('Attendance:'),
      'stu-reg-card renders full course and enrollment details'
    );
    assert(
      adminStuCardRes.text.includes('Issued Certificates (4)')
      && adminStuCardRes.text.includes(autoCertId)
      && adminStuCardRes.text.includes(`ATX-PC-${yr}-0901`)
      && adminStuCardRes.text.includes(`AT/${yr}/0902`)
      && adminStuCardRes.text.includes(`AT/ATT/${yr}/0903`)
      && !adminStuCardRes.text.includes('/verify-certificate?id=')
      && !adminStuCardRes.text.includes('/download?format=pdf'),
      'stu-reg-card displays all issued certificates cleanly without PDF or Verify buttons'
    );

    const aroxIconsRes = await request(server, { path: '/erp-assets/js/arox-icons.js' });
    assert.strictEqual(aroxIconsRes.status, 200);
    assert(aroxIconsRes.text.includes("'user-minus'"), 'arox-icons.js registers user-minus SVG icon for Remove from Batch button');

    const unauthDelRes = await request(server, { method: 'DELETE', path: `/api/registrations/${s1.id}`, headers: { Authorization: `Bearer ${st1Token}`, 'X-Role': 'student' } });
    assert.strictEqual(unauthDelRes.status, 403, 'Non-admin cannot delete an enrollment record');

    const delEnrollmentRes = await request(server, { method: 'DELETE', path: `/api/registrations/${s1.id}`, headers: admHeaders });
    assert.strictEqual(delEnrollmentRes.status, 200);
    assert.strictEqual(delEnrollmentRes.json.success, true, 'Admin deletes student enrollment successfully');

    const postDelEnrollPage = await request(server, { path: '/admin/enrollments', headers: admHeaders });
    assert(!postDelEnrollPage.text.includes(`onclick="deleteEnrollment('${s1.id}'`), 'Deleted enrollment removed from Student Enrollments list');

    const stuPostDelCourseRes = await request(server, { path: `/student/courses/${s1.id}`, headers: { Authorization: `Bearer ${st1Token}`, 'X-Role': 'student' } });
    assert(stuPostDelCourseRes.status === 404 || stuPostDelCourseRes.status === 302, 'Deleted enrollment course detail page no longer accessible in Student Portal');

    const doubleDelRes = await request(server, { method: 'DELETE', path: `/api/registrations/${s1.id}`, headers: admHeaders });
    assert.strictEqual(doubleDelRes.status, 404, 'Deleting already removed enrollment returns 404');
    console.log('✅ CHECK 20 PASS: Student Enrollments icon-only actions & Delete Enrollment cleanup/sync verified');

    // CHECK 21: Batch Requirements Needed (Requested Certificates) UI, persistence, & sync to assigned students
    const batchUiRes = await request(server, { path: '/admin/enrollments?tab=batches', headers: admHeaders });
    assert.strictEqual(batchUiRes.status, 200);
    assert(batchUiRes.text.includes('id="bfRequirementsGroup"'), 'Batch form modal renders Requirements Needed checkboxes (#bfRequirementsGroup)');
    assert(batchUiRes.text.includes('name="bfReqItem" value="Course Certificate"')
      && batchUiRes.text.includes('name="bfReqItem" value="Internship Report"')
      && batchUiRes.text.includes('name="bfReqItem" value="Project Certificate"')
      && batchUiRes.text.includes('name="bfReqItem" value="Attendance"')
      && !batchUiRes.text.includes('name="bfReqItem" value="Offer Letter"')
      && !batchUiRes.text.includes('name="editReqItem" value="Offer Letter"'), 'Batch & Enrollment modals render 4 Requirements Needed checkboxes without Offer Letter');

    const directBatchRes = await request(server, {
      method: 'POST',
      path: `/admin/courses/${c1Id}/batches`,
      headers: admHeaders
    }, {
      name: `Direct Req Batch ${ts}`,
      program_type: 'internship',
      mode: 'online',
      requirements: ['Course Certificate', 'Attendance'],
      force: true
    });
    assert.strictEqual(directBatchRes.status, 201, `Direct batch creation with requirements failed: ${JSON.stringify(directBatchRes.json)}`);
    assert.strictEqual(directBatchRes.json.data.requirements, 'Course Certificate, Attendance', 'Direct POST /batches persists normalized requirements');

    const bulkReqBatchRes = await request(server, {
      method: 'POST',
      path: '/admin/batches/assign-bulk',
      headers: admHeaders
    }, {
      registration_ids: [s2.id, s3.id],
      reassign_existing: true,
      force: true,
      create_batch: {
        name: `Req Sync Batch ${ts}`,
        course_id: c1Id,
        program_type: 'internship',
        fee: 8000,
        mode: 'offline',
        schedule_days: 'Mon-Fri',
        trainer_id: t1Id,
        status: 'active',
        requirements: 'Course Certificate, Internship Report'
      }
    });
    assert.strictEqual(bulkReqBatchRes.status, 200, `Shared batch with requirements created: ${JSON.stringify(bulkReqBatchRes.json)}`);
    const reqBatchId = bulkReqBatchRes.json.batch.id;
    assert.strictEqual(bulkReqBatchRes.json.batch.requirements, 'Course Certificate, Internship Report', 'Created batch stores requirements');

    for (const rid of [s2.id, s3.id]) {
      const regRow = db.prepare('SELECT requirements FROM registrations WHERE id = ?').get(rid);
      assert.strictEqual(regRow.requirements, 'Course Certificate, Internship Report', `Batch creation synced requirements to registration ${rid}`);
    }

    const editReqBatchRes = await request(server, {
      method: 'PUT',
      path: `/admin/batches/${reqBatchId}`,
      headers: admHeaders
    }, {
      requirements: 'Project Certificate, Attendance',
      force: true
    });
    assert.strictEqual(editReqBatchRes.status, 200, `Batch edit requirements failed: ${JSON.stringify(editReqBatchRes.json)}`);
    assert.strictEqual(editReqBatchRes.json.data.requirements, 'Project Certificate, Attendance', 'Updated batch persists new requirements');
    for (const rid of [s2.id, s3.id]) {
      const regRow = db.prepare('SELECT requirements FROM registrations WHERE id = ?').get(rid);
      assert.strictEqual(regRow.requirements, 'Project Certificate, Attendance', `Batch edit synced updated requirements to registration ${rid}`);
    }

    // Remove s3 and re-add s3 to reqBatchId -> s3 must inherit batch.requirements automatically
    const remS3Res = await request(server, { method: 'DELETE', path: `/admin/batches/${reqBatchId}/students/${s3.id}`, headers: admHeaders });
    assert.strictEqual(remS3Res.status, 200);
    db.prepare('UPDATE registrations SET requirements = ? WHERE id = ?').run('Course Certificate', s3.id);
    const reAddS3Res = await request(server, {
      method: 'POST',
      path: `/admin/batches/${reqBatchId}/students`,
      headers: admHeaders
    }, {
      registration_ids: [s3.id],
      force: true
    });
    assert.strictEqual(reAddS3Res.status, 200, `Re-adding student to batch failed: ${JSON.stringify(reAddS3Res.json)}`);
    const s3AfterReAdd = db.prepare('SELECT requirements FROM registrations WHERE id = ?').get(s3.id);
    assert.strictEqual(s3AfterReAdd.requirements, 'Project Certificate, Attendance', 'Student added to existing batch inherits batch requirements');

    const postReqBatchPage = await request(server, { path: '/admin/enrollments?tab=batches', headers: admHeaders });
    assert(postReqBatchPage.text.includes('Req: Project Certificate, Attendance'), 'Batches tab renders updated Requirements Needed pill/chip');
    console.log('✅ CHECK 21 PASS: Batch Requirements Needed (Requested Certificates) UI (without Offer Letter checkbox), persistence, edit sync, and add-student inheritance verified');

    // CHECK 22: generatorValidationNotice concise messaging + 3 possibility states + inline add-requirement confirm flow
    const projGenCheck = await request(server, { path: '/admin/generators/project', headers: admHeaders });
    assert.strictEqual(projGenCheck.status, 200);
    assert(projGenCheck.text.includes('Document Not Mentioned in Student Requirements'), 'Short requirement missing title rendered');
    assert(projGenCheck.text.includes('Pending Payment & Not in Required Certificates'), 'Combined pending payment + missing requirement state present');
    assert(projGenCheck.text.includes('Pending Course Fee Due'), 'Pending payment alert present');
    assert(projGenCheck.text.includes('id="genAddReqCheckbox"') && projGenCheck.text.includes('id="genAddReqConfirmBtn"') && projGenCheck.text.includes('confirmAddCourseRequirement'), 'Inline add-requirement checkbox & Confirm button handler rendered in generatorValidationNotice');

    // Set s2 as paid in full (no dues) with only 'Course Certificate' (no Project Certificate)
    const payS2Res = await request(server, { method: 'PUT', path: `/api/registrations/${s2.id}`, headers: admHeaders }, {
      requirements: 'Course Certificate',
      total_amount: 8000,
      paid_amount: 8000,
      balance_amount: 0,
      payment_method: 'upi'
    });
    assert.strictEqual(payS2Res.status, 200);
    const s2Row = db.prepare('SELECT * FROM registrations WHERE id = ?').get(s2.id);

    // Trying to issue Project Certificate before adding it to requirements fails with REQUIREMENT_NOT_MENTIONED
    const s2MissingProjRes = await request(server, { method: 'POST', path: '/api/certificates', headers: admHeaders }, {
      student_id: s2Row.student_id,
      registration_id: s2.id,
      course_id: s2Row.course_id,
      certType: 'project',
      certId: `ATX-PC-2026-8801`,
      title: 'Project Completion Certificate',
      issueDate: todayAttrMatch[1],
      metadata: { projectTitle: 'Capstone API', startDate: '15 Dec 2026', endDate: '31 Dec 2026' }
    });
    assert.strictEqual(s2MissingProjRes.status, 400);
    assert.strictEqual(s2MissingProjRes.json.code, 'REQUIREMENT_NOT_MENTIONED');

    // Simulating Admin checking #genAddReqCheckbox and clicking Confirm -> updates requirements via PUT /api/registrations/:id
    const s2AddProjReqRes = await request(server, { method: 'PUT', path: `/api/registrations/${s2.id}`, headers: admHeaders }, {
      requirements: 'Course Certificate, Project Certificate'
    });
    assert.strictEqual(s2AddProjReqRes.status, 200);

    // Now Project Certificate issues immediately without any error
    const s2IssueProjRes = await request(server, { method: 'POST', path: '/api/certificates', headers: admHeaders }, {
      student_id: s2Row.student_id,
      registration_id: s2.id,
      course_id: s2Row.course_id,
      certType: 'project',
      certId: `ATX-PC-2026-8801`,
      title: 'Project Completion Certificate',
      issueDate: todayAttrMatch[1],
      metadata: { projectTitle: 'Capstone API', startDate: '15 Dec 2026', endDate: '31 Dec 2026' }
    });
    assert.strictEqual(s2IssueProjRes.status, 200, `Project certificate issues after Confirm adds requirement: ${JSON.stringify(s2IssueProjRes.json)}`);
    console.log('✅ CHECK 22 PASS: generatorValidationNotice 3-case possibilities, concise copy & inline Add Requirement + Confirm workflow verified');

    // CHECK 23: Public Verify Certificate portal, View-Only template preview, Course hover dropdown nav & Certificate QR auto-verify flow
    const repoRootDir = path.resolve(__dirname, '../..');
    for (const htmlName of ['index.html', 'about.html', 'services.html', 'training.html', 'contact.html', 'detail.html']) {
      const htmlSrc = fs.readFileSync(path.join(repoRootDir, htmlName), 'utf8');
      assert(htmlSrc.includes('class="nav-dropdown"')
        && htmlSrc.includes('<span>Courses</span>')
        && htmlSrc.includes('training.html?tab=training')
        && htmlSrc.includes('training.html?tab=internship')
        && htmlSrc.includes('/verify-certificate'), `${htmlName} navbar exposes Courses hover dropdown with Training, Internships & Verify Certificate`);
    }

    const certTplJs = fs.readFileSync(path.join(__dirname, '..', 'cert', 'js', 'script.js'), 'utf8');
    const projTplHtml = fs.readFileSync(path.join(__dirname, '..', 'project', 'index.html'), 'utf8');
    const projTplJs = fs.readFileSync(path.join(__dirname, '..', 'project', 'script.js'), 'utf8');
    assert(!certTplJs.includes('verify.html') && certTplJs.includes('/verify-certificate'), 'Internship/Completion cert QR builds /verify-certificate?id=... URL');
    assert(!projTplHtml.includes('arox.tech/certificate-verify') && projTplHtml.includes('/verify-certificate?id='), 'Project cert template QR syncs dynamically to /verify-certificate?id=...');
    assert(!projTplJs.includes('arox.tech/certificate-verify') && projTplJs.includes('/verify-certificate?id='), 'Project cert script QR syncs dynamically to /verify-certificate?id=...');

    const blankVerifyPage = await request(server, { path: '/verify-certificate' });
    assert.strictEqual(blankVerifyPage.status, 200);
    assert(blankVerifyPage.text.includes('Verify Student Certificate')
      && blankVerifyPage.text.includes('Official Certificate Verification Portal')
      && blankVerifyPage.text.includes('id="verifyCertIdInput"')
      && blankVerifyPage.text.includes('verifyCertificateById')
      && blankVerifyPage.text.includes('class="nav-dropdown"'), 'Blank /verify-certificate renders matching header, Course dropdown & search card');

    // Valid issued Project certificate QR / ID auto-fills & verifies view-only
    const validProjVerifyPage = await request(server, { path: '/verify-certificate?id=ATX-PC-2026-8801' });
    assert.strictEqual(validProjVerifyPage.status, 200);
    assert(validProjVerifyPage.text.includes('Certificate Verified Successfully')
      && validProjVerifyPage.text.includes('ATX-PC-2026-8801')
      && validProjVerifyPage.text.includes('Official Document Preview (View Only)')
      && validProjVerifyPage.text.includes('verify-view-only-shield')
      && /id="verifyPreviewCard"[^>]*class="verify-preview-card\s+is-visible/.test(validProjVerifyPage.text), 'Valid cert renders verified message & view-only document preview');

    const validProjVerifyApi = await request(server, { path: '/api/certificates/verify?id=ATX-PC-2026-8801' });
    assert.strictEqual(validProjVerifyApi.status, 200);
    assert.strictEqual(validProjVerifyApi.json.valid, true);
    assert.strictEqual(validProjVerifyApi.json.type, 'project');
    assert(validProjVerifyApi.json.metadata && validProjVerifyApi.json.metadata.projectTitle === 'Capstone API', 'Public verification payload carries safe certificate rendering metadata');

    // Invalid / fake QR ID auto-verifies & shows clear invalid alert with no preview card
    const fakeVerifyPage = await request(server, { path: '/verify-certificate?id=AT/FAKE/2099/9999' });
    assert.strictEqual(fakeVerifyPage.status, 200);
    assert(fakeVerifyPage.text.includes('Invalid Certificate ID or Certificate Not Found')
      && fakeVerifyPage.text.includes('AT/FAKE/2099/9999')
      && !/id="verifyPreviewCard"[^>]*class="[^"]*is-visible/.test(fakeVerifyPage.text), 'Invalid cert QR auto-verifies and shows Invalid Certificate ID alert without preview');

    const fakeVerifyApi = await request(server, { path: '/api/certificates/verify?id=AT/FAKE/2099/9999' });
    assert.strictEqual(fakeVerifyApi.status, 404);
    assert.strictEqual(fakeVerifyApi.json.valid, false);

    // Every service video file referenced in services.html exists on disk & preload/frame-hint set
    const servicesSrc = fs.readFileSync(path.join(repoRootDir, 'services.html'), 'utf8');
    const videoMatches = Array.from(servicesSrc.matchAll(/video:\s*"(service-video\/[^"]+)"/g));
    assert(videoMatches.length >= 14, `services.html defines all ${videoMatches.length} service videos`);
    for (const m of videoMatches) {
      const diskRel = decodeURIComponent(m[1]);
      assert(fs.existsSync(path.join(repoRootDir, diskRel)), `Missing service video file on disk: ${diskRel}`);
    }
    assert(servicesSrc.includes('#t=0.05') && servicesSrc.includes('onLoadedData'), 'services.html preloads and renders initial frames on all video cards');

    // Home-page header & footer parity + fit-to-page verify-main
    assert(blankVerifyPage.text.includes('min-height: 100vh;')
      && (blankVerifyPage.text.match(/class="footer-social-btn"/g) || []).length === 4
      && (blankVerifyPage.text.match(/class="footer-link"/g) || []).length === 19
      && (blankVerifyPage.text.match(/class="footer-chevron"/g) || []).length === 5, 'verify-certificate matches Home page footer structure & verify-main 100vh fit');
    console.log('✅ CHECK 23 PASS: Course dropdown navbar, service videos, Home header/footer parity, QR verification & Verify Certificate portal verified');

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
