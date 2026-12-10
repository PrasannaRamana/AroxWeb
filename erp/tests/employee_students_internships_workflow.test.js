/**
 * Comprehensive Verification Suite:
 * Employee Panel -> Students & Internships Workflows, Website Registration Sync,
 * Duplicate Prevention, Referral Attribution, and RBAC Data Privacy (Scenarios 1-10)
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

function buildMultipart(fields) {
  const boundary = '----AroxWorkflowBoundary' + Date.now() + Math.floor(Math.random() * 1000);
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

function countOccurrences(haystack, needle) {
  if (!haystack || !needle) return 0;
  return haystack.split(needle).length - 1;
}

async function runTests() {
  console.log('\n================================================================');
  console.log('🧪 AROX ERP: EMPLOYEE STUDENTS & INTERNSHIPS WORKFLOW SUITE');
  console.log('================================================================\n');

  const dbPath = path.join(__dirname, '../database/arox.sqlite');
  const backupPath = path.join(os.tmpdir(), `arox_backup_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.sqlite`);
  const hadOriginalDb = fs.existsSync(dbPath);
  if (hadOriginalDb) {
    fs.copyFileSync(dbPath, backupPath);
  }

  await initDb();
  migrate();
  const db = getDb();
  const app = require('../server');
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  console.log(`📡 Test server listening on 127.0.0.1:${server.address().port}`);

  try {
    const ts = Date.now();

    // Login Admin
    const adminLogin = await request(server, { method: 'POST', path: '/api/auth/login' }, {
      email: 'admin@arox.com', password: 'admin', role: 'admin'
    });
    assert.strictEqual(adminLogin.status, 200, 'Admin login succeeds');
    const adminToken = adminLogin.json.data.token;

    // Create Employee 1 (Rahul) and Employee 2 (Priya)
    const rahulRes = await request(server, { method: 'POST', path: '/api/auth/register' }, {
      name: 'Rahul Verma', email: `rahul.${ts}@arox.com`, phone: '9800000001', password: 'Password@123', role: 'employee'
    });
    assert.strictEqual(rahulRes.status, 201, 'Employee Rahul registered');
    const rahulId = rahulRes.json.data.user.id;
    const rahulCode = rahulRes.json.data.user.referral_code;
    const rahulToken = rahulRes.json.data.token;
    assert(rahulCode && rahulCode.startsWith('AROX-'), `Rahul received referral code: ${rahulCode}`);

    const priyaRes = await request(server, { method: 'POST', path: '/api/auth/register' }, {
      name: 'Priya Menon', email: `priya.${ts}@arox.com`, phone: '9800000002', password: 'Password@123', role: 'employee'
    });
    assert.strictEqual(priyaRes.status, 201, 'Employee Priya registered');
    const priyaId = priyaRes.json.data.user.id;
    const priyaCode = priyaRes.json.data.user.referral_code;
    const priyaToken = priyaRes.json.data.token;
    assert(priyaCode && priyaCode !== rahulCode, `Priya received distinct referral code: ${priyaCode}`);

    // Scenario 1: New student signs up with a referral code but does NOT enroll
    const stu1Email = `signup.only.${ts}@example.com`;
    const stu1Reg = await request(server, { method: 'POST', path: '/api/auth/register' }, {
      name: 'Kiran SignupOnly', email: stu1Email, phone: '9811100001', password: 'Password@123', role: 'student', referral_code: rahulCode
    });
    assert.strictEqual(stu1Reg.status, 201, 'Scenario 1: Signup-only referred student created');
    const stu1PermanentId = stu1Reg.json.data.user.student.student_id;

    let rahulStudentsPage = await request(server, { path: '/employee/students', headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } });
    let rahulInternshipsPage = await request(server, { path: '/employee/internships', headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } });
    assert.strictEqual(rahulStudentsPage.status, 200);
    assert.strictEqual(rahulInternshipsPage.status, 200);
    assert(rahulStudentsPage.text.includes(stu1PermanentId) && rahulStudentsPage.text.includes('Not Enrolled'), 'Scenario 1: Student appears in Employee -> Students as Not Enrolled');
    assert(!rahulInternshipsPage.text.includes(stu1PermanentId), 'Scenario 1: Account-only signup must NOT appear on Employee -> Internships');
    console.log('✅ SCENARIO 1 PASS: Referred signup-only student appears in Students (Not Enrolled) and NOT in Internships');

    // Scenario 2: New student enrolls directly in a TRAINING course using a referral code
    const stu2Email = `training.direct.${ts}@example.com`;
    const mpTrain = buildMultipart({
      first_name: 'Meera',
      last_name: 'Trainee',
      email: stu2Email,
      password: 'UserPass@123',
      phone: '9811100002',
      gender: 'female',
      college: 'CIT Coimbatore',
      department: 'IT',
      graduation_year: '2026',
      course: 'Full Stack Web Development',
      program_type: 'training',
      learning_mode: 'online',
      course_duration: '30 Days',
      course_start_date: '2026-12-10',
      referral_code: rahulCode
    });
    const trainApply = await request(server, {
      method: 'POST',
      path: '/api/registrations/apply',
      headers: { 'Content-Type': mpTrain.contentType }
    }, mpTrain.body);
    assert.strictEqual(trainApply.status, 201, 'Scenario 2: Direct training enrollment succeeds');
    assert.strictEqual(trainApply.json.data.programType, 'training', 'Program classified as training');
    const stu2PermanentId = trainApply.json.data.studentId;

    rahulStudentsPage = await request(server, { path: '/employee/students', headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } });
    rahulInternshipsPage = await request(server, { path: '/employee/internships', headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } });
    const rahulInternOnlyPage = await request(server, { path: '/employee/internships?type=internship', headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } });
    const rahulTrainingOnlyPage = await request(server, { path: '/employee/internships?type=training', headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } });
    assert(rahulStudentsPage.text.includes(stu2PermanentId) && rahulStudentsPage.text.includes('Full Stack Web Development'), 'Scenario 2: Training student appears in Employee -> Students');
    assert(rahulInternshipsPage.text.includes(stu2PermanentId) && rahulTrainingOnlyPage.text.includes(stu2PermanentId), 'Scenario 2 (Part 1.4 All Courses filter): Training enrollment visible under All Courses & Training filter');
    assert(!rahulInternOnlyPage.text.includes(stu2PermanentId), 'Scenario 2: Training-only enrollment excluded when Internship filter is active');
    console.log('✅ SCENARIO 2 PASS: Direct training enrollment appears in Students and All Courses/Training filters, excluded from Internship-only filter');

    // Scenario 3: New student enrolls directly in an INTERNSHIP using a referral code
    const stu3Email = `intern.direct.${ts}@example.com`;
    const mpInternDirect = buildMultipart({
      first_name: 'Divya',
      last_name: 'InternDirect',
      email: stu3Email,
      password: 'UserPass@123',
      phone: '9811100003',
      gender: 'female',
      college: 'PSG Tech',
      department: 'CSE',
      graduation_year: '2026',
      course: 'DevOps Engineering',
      program_type: 'internship',
      learning_mode: 'offline',
      course_duration: '3 Months',
      course_start_date: '2026-12-15',
      referral_code: rahulCode
    });
    const internDirectRes = await request(server, {
      method: 'POST',
      path: '/api/registrations/apply',
      headers: { 'Content-Type': mpInternDirect.contentType }
    }, mpInternDirect.body);
    assert.strictEqual(internDirectRes.status, 201, 'Scenario 3: Direct internship enrollment succeeds');
    assert.strictEqual(internDirectRes.json.data.programType, 'internship', 'Classified as internship even when base course title existed as training');
    assert.strictEqual(internDirectRes.json.data.registrationId, null, 'Reg ID is not generated on enrollment');
    const stu3PermanentId = internDirectRes.json.data.studentId;
    const stu3RegDbId = internDirectRes.json.data.id;

    rahulStudentsPage = await request(server, { path: '/employee/students', headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } });
    rahulInternshipsPage = await request(server, { path: '/employee/internships', headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } });
    assert(rahulStudentsPage.text.includes(stu3PermanentId), 'Scenario 3: Direct internship student appears in Employee -> Students');
    assert(rahulInternshipsPage.text.includes(`id="intern-row-${stu3RegDbId}"`) && rahulInternshipsPage.text.includes(stu3PermanentId), 'Scenario 3: Direct internship enrollment appears in Employee -> Internships with Student ID');
    console.log('✅ SCENARIO 3 PASS: Direct internship enrollment appears in both Students and Internships');

    // Check unauthenticated existing-account enforcement before Scenario 4
    const arunEmail = `arun.${ts}@example.com`;
    const arunPass = 'ArunSecret#2026';
    const arunSignup = await request(server, { method: 'POST', path: '/api/auth/register' }, {
      name: 'Arun Kumar', email: arunEmail, phone: '9811100004', password: arunPass, role: 'student', referral_code: rahulCode
    });
    assert.strictEqual(arunSignup.status, 201, 'Arun signed up with Rahul referral code');
    const arunStudentId = arunSignup.json.data.user.student.student_id;
    const arunDbId = arunSignup.json.data.user.student.id;
    const arunToken = arunSignup.json.data.token;

    // Guest attempt with Arun's email must require login (409 LOGIN_REQUIRED_EXISTING_ACCOUNT)
    const guestArunMp = buildMultipart({
      first_name: 'Arun', last_name: 'Kumar', email: arunEmail, phone: '9811100004',
      course: 'Python Internship', program_type: 'internship', referral_code: priyaCode
    });
    const guestArunRes = await request(server, {
      method: 'POST',
      path: '/api/registrations/apply',
      headers: { 'Content-Type': guestArunMp.contentType }
    }, guestArunMp.body);
    assert.strictEqual(guestArunRes.status, 409, 'Unauthenticated existing-account enrollment blocked (409)');
    assert.strictEqual(guestArunRes.json.code, 'LOGIN_REQUIRED_EXISTING_ACCOUNT');

    // Scenario B (Part 1): Existing student registered WITHOUT a referral code later enrolls using Rahul's referral code
    const existingPriyaStuEmail = `existing.nostu.${ts}@example.com`;
    const existingPriyaStuSignup = await request(server, { method: 'POST', path: '/api/auth/register' }, {
      name: 'Priya ExistingStu', email: existingPriyaStuEmail, phone: '9811100088', password: 'Password@123', role: 'student'
    });
    assert.strictEqual(existingPriyaStuSignup.status, 201, 'Scenario B: Existing student created without referral');
    const existingPriyaStuDbId = existingPriyaStuSignup.json.data.user.student.id;
    const existingPriyaStuCode = existingPriyaStuSignup.json.data.user.student.student_id;
    const existingPriyaStuToken = existingPriyaStuSignup.json.data.token;

    const existingPriyaPyMp = buildMultipart({
      first_name: 'Priya', last_name: 'ExistingStu', email: existingPriyaStuEmail, phone: '9811100088',
      gender: 'female', college: 'SRM Tech', department: 'IT', graduation_year: '2026',
      course: 'Python Internship', program_type: 'internship', learning_mode: 'online',
      course_duration: '3 Months', course_start_date: '2026-12-18', referral_code: rahulCode
    });
    const existingPriyaPyRes = await request(server, {
      method: 'POST', path: '/api/registrations/apply',
      headers: { Authorization: `Bearer ${existingPriyaStuToken}`, 'Content-Type': existingPriyaPyMp.contentType }
    }, existingPriyaPyMp.body);
    assert.strictEqual(existingPriyaPyRes.status, 201, 'Scenario B: Existing student enrolls in Python Internship via Rahul referral');
    const existingPriyaPyRegId = existingPriyaPyRes.json.data.id;
    assert.strictEqual(existingPriyaPyRes.json.data.referralCode, rahulCode, 'Scenario B: Enrollment carries Rahul referral code');

    rahulStudentsPage = await request(server, { path: '/employee/students', headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } });
    rahulInternshipsPage = await request(server, { path: '/employee/internships', headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } });
    assert(!rahulStudentsPage.text.includes(existingPriyaStuCode), 'Scenario B: Existing student who enrolled with Rahul code must NOT be added to Rahul -> Students');
    assert(rahulInternshipsPage.text.includes(`id="intern-row-${existingPriyaPyRegId}"`), 'Scenario B: Existing student enrollment DOES appear in Rahul -> Referred Enrollments');
    const existingStuDetailBlock = await request(server, { path: `/api/employee/students/${existingPriyaStuDbId}`, headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } });
    assert.strictEqual(existingStuDetailBlock.status, 403, 'Scenario B: Rahul blocked (403) from viewing existing student on Students detail endpoint');
    const existingStuDbRow = db.prepare('SELECT referred_by, referral_code FROM students WHERE id = ?').get(existingPriyaStuDbId);
    assert.strictEqual(existingStuDbRow.referred_by, null, 'Scenario B: Existing student referred_by stays NULL in DB');
    assert.strictEqual(existingStuDbRow.referral_code, null, 'Scenario B: Existing student referral_code stays NULL in DB');
    console.log('✅ SCENARIO B PASS: Existing student enrolling with referral appears in Referred Enrollments ONLY and not Students');

    // Scenario 4 & 5 (Decoupled Account vs Enrollment Referral):
    // 4a. Arun (registered via Rahul) enrolls in Full Stack Web Development WITHOUT entering a referral code -> does NOT auto-inherit into Rahul Referred Enrollments
    const unrefMp = buildMultipart({
      first_name: 'Arun', last_name: 'Kumar', email: arunEmail, phone: '9811100004',
      gender: 'male', college: 'Anna University', department: 'CSE', graduation_year: '2026',
      course: 'Full Stack Web Development', program_type: 'training', learning_mode: 'online',
      course_duration: '30 Days', course_start_date: '2026-12-19'
    });
    const unrefRes = await request(server, {
      method: 'POST', path: '/api/registrations/apply',
      headers: { Authorization: `Bearer ${arunToken}`, 'Content-Type': unrefMp.contentType }
    }, unrefMp.body);
    assert.strictEqual(unrefRes.status, 201, 'Arun un-referred Training enrollment succeeds');
    assert.strictEqual(unrefRes.json.data.referralCode, null, 'Enrollment without code stays un-attributed (no auto-inherit from account referral)');
    const unrefRegId = unrefRes.json.data.id;

    // 4b. Arun (registered via Rahul) enrolls in DevOps Engineering (Training) using PRIYA's code -> attributed to Priya Referred Enrollments ONLY; Arun stays in Rahul Students ONLY!
    const priyaCrossMp = buildMultipart({
      first_name: 'Arun', last_name: 'Kumar', email: arunEmail, phone: '9811100004',
      gender: 'male', college: 'Anna University', department: 'CSE', graduation_year: '2026',
      course: 'DevOps Engineering', program_type: 'training', learning_mode: 'hybrid',
      course_duration: '30 Days', course_start_date: '2026-12-20',
      referral_code: priyaCode
    });
    const priyaCrossRes = await request(server, {
      method: 'POST', path: '/api/registrations/apply',
      headers: { Authorization: `Bearer ${arunToken}`, 'Content-Type': priyaCrossMp.contentType }
    }, priyaCrossMp.body);
    assert.strictEqual(priyaCrossRes.status, 201, 'Arun cross-employee Training enrollment using Priya code succeeds');
    assert.strictEqual(priyaCrossRes.json.data.studentId, arunStudentId, 'Retains permanent Student ID');
    assert.strictEqual(priyaCrossRes.json.data.referralCode, priyaCode, 'Enrollment stores Priya referral code without being overwritten by Rahul');
    const priyaCrossRegId = priyaCrossRes.json.data.id;

    // 4c & 5. Arun enrolls in 3 courses using RAHUL's code (Python Internship, Java Internship, Cloud Computing Training) -> 1 Student row, 3 Referred Enrollment rows for Rahul
    const pyMp = buildMultipart({
      first_name: 'Arun', last_name: 'Kumar', email: arunEmail, phone: '9811100004',
      gender: 'male', college: 'Anna University', department: 'CSE', graduation_year: '2026',
      course: 'Python Internship', program_type: 'internship', learning_mode: 'online',
      course_duration: '3 Months', course_start_date: '2026-12-21', referral_code: rahulCode
    });
    const pyRes = await request(server, {
      method: 'POST', path: '/api/registrations/apply',
      headers: { Authorization: `Bearer ${arunToken}`, 'Content-Type': pyMp.contentType }
    }, pyMp.body);
    assert.strictEqual(pyRes.status, 201, 'Arun Python Internship with Rahul code succeeds');
    assert.strictEqual(pyRes.json.data.referralCode, rahulCode);
    const pyRegId = pyRes.json.data.id;

    const javaMp = buildMultipart({
      first_name: 'Arun', last_name: 'Kumar', email: arunEmail, phone: '9811100004',
      gender: 'male', college: 'Anna University', department: 'CSE', graduation_year: '2026',
      course: 'Java Internship', program_type: 'internship', learning_mode: 'hybrid',
      course_duration: '3 Months', course_start_date: '2026-12-25', referral_code: rahulCode
    });
    const javaRes = await request(server, {
      method: 'POST', path: '/api/registrations/apply',
      headers: { Authorization: `Bearer ${arunToken}`, 'Content-Type': javaMp.contentType }
    }, javaMp.body);
    assert.strictEqual(javaRes.status, 201, 'Arun Java Internship with Rahul code succeeds');
    assert.strictEqual(javaRes.json.data.referralCode, rahulCode);
    const javaRegId = javaRes.json.data.id;

    const cloudMp = buildMultipart({
      first_name: 'Arun', last_name: 'Kumar', email: arunEmail, phone: '9811100004',
      gender: 'male', college: 'Anna University', department: 'CSE', graduation_year: '2026',
      course: 'Cloud Computing Training', program_type: 'training', learning_mode: 'online',
      course_duration: '45 Days', course_start_date: '2026-12-28', referral_code: rahulCode
    });
    const cloudRes = await request(server, {
      method: 'POST', path: '/api/registrations/apply',
      headers: { Authorization: `Bearer ${arunToken}`, 'Content-Type': cloudMp.contentType }
    }, cloudMp.body);
    assert.strictEqual(cloudRes.status, 201, 'Arun 3rd enrollment (Training) with Rahul code succeeds');
    const cloudRegId = cloudRes.json.data.id;

    // Verify Arun password & original account referral attribution unchanged
    const arunLoginCheck = await request(server, { method: 'POST', path: '/api/auth/login' }, {
      email: arunEmail, password: arunPass, role: 'student'
    });
    assert.strictEqual(arunLoginCheck.status, 200, 'Arun password remains intact');
    const arunDbRow = db.prepare('SELECT referred_by, referral_code FROM students WHERE id = ?').get(arunDbId);
    assert.strictEqual(arunDbRow.referred_by, rahulId, 'Arun original account-registration referred_by stays Rahul even after using Priya code');
    assert.strictEqual(arunDbRow.referral_code, rahulCode, 'Arun original account-registration referral_code stays Rahul');
    console.log('✅ SCENARIOS 4 & 5 PASS: Decoupled account vs enrollment referrals, non-inheritance & multi-enrollment uniqueness verified');

    // Scenario 6: Same internship application submitted twice -> rejected with ALREADY_ENROLLED, no duplicate created
    const dupPyMp = buildMultipart({
      first_name: 'Arun', last_name: 'Kumar', email: arunEmail, phone: '9811100004',
      course: 'Python Internship', program_type: 'internship'
    });
    const dupPyRes = await request(server, {
      method: 'POST',
      path: '/api/registrations/apply',
      headers: { Authorization: `Bearer ${arunToken}`, 'Content-Type': dupPyMp.contentType }
    }, dupPyMp.body);
    assert.strictEqual(dupPyRes.status, 409, 'Scenario 6: Duplicate internship application rejected with 409');
    assert.strictEqual(dupPyRes.json.code, 'ALREADY_ENROLLED');
    console.log('✅ SCENARIO 6 PASS: Duplicate internship submission blocked atomically without creating duplicate enrollment');

    // Scenario 7 & 10: Employee refreshes Students and Internships pages -> exact counts & zero row duplication
    rahulStudentsPage = await request(server, { path: '/employee/students', headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } });
    rahulInternshipsPage = await request(server, { path: '/employee/internships', headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } });

    // Arun must appear ONCE in Students table (one <tr> with Arun's Student ID)
    assert.strictEqual(countOccurrences(rahulStudentsPage.text, `>${arunStudentId}<`), 1, 'Scenario 7/10: Arun appears EXACTLY ONCE in Employee -> Students');
    // Both Python Internship and Java Internship appear ONCE in Employee -> Internships (note: present once in list view & once in kanban view -> 1 each in list-view section)
    const listSectionStart = rahulInternshipsPage.text.indexOf('<!-- 1. LIST VIEW');
    const kanbanSectionStart = rahulInternshipsPage.text.indexOf('<!-- 2. KANBAN / GRID VIEW');
    const internListHtml = rahulInternshipsPage.text.slice(listSectionStart, kanbanSectionStart);
    const rahulInternFilterPage = await request(server, { path: '/employee/internships?type=internship', headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } });
    const internOnlyListStart = rahulInternFilterPage.text.indexOf('<!-- 1. LIST VIEW');
    const internOnlyKanbanStart = rahulInternFilterPage.text.indexOf('<!-- 2. KANBAN / GRID VIEW');
    const internOnlyListHtml = rahulInternFilterPage.text.slice(internOnlyListStart, internOnlyKanbanStart);
    assert.strictEqual(countOccurrences(internListHtml, `id="intern-row-${pyRes.json.data.id}"`), 1, 'Python Internship appears ONCE in list view');
    assert.strictEqual(countOccurrences(internListHtml, `id="intern-row-${javaRes.json.data.id}"`), 1, 'Java Internship appears ONCE in list view');
    assert.strictEqual(countOccurrences(internListHtml, `id="intern-row-${cloudRes.json.data.id}"`), 1, 'Cloud Computing Training appears ONCE in Rahul list view');
    assert.strictEqual(countOccurrences(internListHtml, `id="intern-row-${internDirectRes.json.data.id}"`), 1, 'DevOps Internship appears ONCE in list view');
    assert.strictEqual(countOccurrences(internListHtml, `id="intern-row-${existingPriyaPyRes.json.data.id}"`), 1, 'Existing student Python Internship appears ONCE in Rahul Referred Enrollments');
    assert(!internListHtml.includes(`id="intern-row-${unrefRegId}"`), 'Un-referred enrollment of Rahul student MUST NOT appear in Rahul Referred Enrollments');
    assert(!internListHtml.includes(`id="intern-row-${priyaCrossRegId}"`), 'Priya-referred enrollment of Rahul student MUST NOT appear in Rahul Referred Enrollments');
    assert(!internOnlyListHtml.includes('Full Stack Web Development') && !internOnlyListHtml.includes('Cloud Computing Training'), 'Training courses excluded when Internship filter is selected');
    assert(!internListHtml.includes(stu1PermanentId), 'Signup-only student excluded from Internships/All Courses enrollments list');

    // Re-running startup migrations must NOT copy registration referrals onto existing student accounts
    migrate();
    const postMigrateExistingStu = db.prepare('SELECT referred_by, referral_code FROM students WHERE id = ?').get(existingPriyaStuDbId);
    assert.strictEqual(postMigrateExistingStu.referred_by, null, 'Startup migration preserves existing student referred_by = NULL');
    assert.strictEqual(postMigrateExistingStu.referral_code, null, 'Startup migration preserves existing student referral_code = NULL');

    // View Student API returns Arun once with ONLY his 3 Rahul-referred programs (excluding un-referred Full Stack & Priya-referred DevOps)
    const viewArunRes = await request(server, {
      path: `/api/employee/students/${arunDbId}`,
      headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' }
    });
    assert.strictEqual(viewArunRes.status, 200, 'Rahul can view Arun student details');
    assert.strictEqual(viewArunRes.json.data.student.programs.length, 3, 'Arun student details ONLY show programs enrolled with Rahul referral code');
    assert(!viewArunRes.json.data.student.programs.some(p => /Full Stack Web Development|DevOps Engineering/i.test(p.course_title)), 'Un-referred and Priya-referred courses excluded from Rahul student panel');
    const arunTrIdx = rahulStudentsPage.text.indexOf(`>${arunStudentId}<`);
    const arunTrHtml = rahulStudentsPage.text.slice(arunTrIdx, rahulStudentsPage.text.indexOf('</tr>', arunTrIdx));
    assert(!arunTrHtml.includes('DevOps Engineering') && !arunTrHtml.includes('Full Stack Web Development'), 'Rahul -> Students row for Arun excludes courses enrolled without Rahul code or with Priya code');
    assert.strictEqual(viewArunRes.json.data.student.effective_referral_code, rahulCode, 'Arun Students effective_referral_code reflects account registration referral');

    // Scenario 7b: Student registered with Rahul code (E77) enrolls FIRST course using Priya code (E88) -> course shown ONLY in Priya panel, NOT in Rahul Students or Rahul Dashboard/Internships
    const crossFirstEmail = `cross.first.${ts}@example.com`;
    const crossFirstSignup = await request(server, { method: 'POST', path: '/api/auth/register' }, {
      name: 'Riya CrossFirst', email: crossFirstEmail, phone: '9811100091', password: 'Password@123', role: 'student', referral_code: rahulCode
    });
    assert.strictEqual(crossFirstSignup.status, 201);
    const crossFirstToken = crossFirstSignup.json.data.token;
    const crossFirstStuId = crossFirstSignup.json.data.user.student.id;
    const crossFirstMp = buildMultipart({
      first_name: 'Riya', last_name: 'CrossFirst', email: crossFirstEmail, phone: '9811100091',
      gender: 'female', college: 'Anna Univ', department: 'IT', graduation_year: '2026',
      course: 'Cyber Security Training', program_type: 'training', learning_mode: 'online',
      course_duration: '30 Days', course_start_date: '2026-12-22', referral_code: priyaCode
    });
    const crossFirstEnroll = await request(server, {
      method: 'POST', path: '/api/registrations/apply',
      headers: { Authorization: `Bearer ${crossFirstToken}`, 'Content-Type': crossFirstMp.contentType }
    }, crossFirstMp.body);
    assert.strictEqual(crossFirstEnroll.status, 201);

    const [rahulViewCrossStu, rahulDashCheck, priyaDashCheck, priyaInternCheck] = await Promise.all([
      request(server, { path: `/api/employee/students/${crossFirstStuId}`, headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } }),
      request(server, { path: '/employee/dashboard', headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } }),
      request(server, { path: '/employee/dashboard', headers: { Authorization: `Bearer ${priyaToken}`, 'X-Role': 'employee' } }),
      request(server, { path: '/employee/internships', headers: { Authorization: `Bearer ${priyaToken}`, 'X-Role': 'employee' } })
    ]);
    assert.strictEqual(rahulViewCrossStu.status, 200);
    assert.strictEqual(rahulViewCrossStu.json.data.student.programs.length, 0, 'Rahul student detail hides first course enrolled with Priya code');
    assert.strictEqual(rahulViewCrossStu.json.data.student.is_enrolled, false, 'Rahul sees Not Enrolled when first course used Priya code');
    assert(!rahulDashCheck.text.includes('Cyber Security'), 'Rahul dashboard does NOT show Priya-referred course');
    assert(priyaInternCheck.text.includes(`id="intern-row-${crossFirstEnroll.json.data.id}"`), 'Priya Referred Enrollments shows Riya first course enrolled with Priya code');
    assert(priyaDashCheck.text.includes('Cyber Security'), 'Priya dashboard shows Priya-referred course');

    // Verify exact DB counts for Rahul:
    // Total Referred Students = 4 (Kiran signup-only, Meera training, Divya internship, Arun multi-internship)
    // Enrolled Students = 3 (Meera, Divya, Arun)
    // Not Enrolled Students = 1 (Kiran)
    assert(rahulStudentsPage.text.includes('Total Referred Students'), 'Students metric card labeled Total Referred Students');
    assert(rahulStudentsPage.text.includes('Enrolled Students'), 'Students metric card labeled Enrolled Students');
    assert(rahulStudentsPage.text.includes('Not Enrolled Students'), 'Students metric card labeled Not Enrolled Students');
    const cardVals = [...rahulStudentsPage.text.matchAll(/class="erp-card-value"[^>]*>(\d+)</g)].map(m => Number(m[1]));
    assert.deepStrictEqual(cardVals.slice(0, 3), [4, 3, 1], `Scenario 10: Accurate counts [Total=4, Enrolled=3, NotEnrolled=1], got ${JSON.stringify(cardVals.slice(0, 3))}`);
    console.log('✅ SCENARIOS 7 & 10 PASS: Unique student rows, unique internship rows, accurate counts [4, 3, 1], and multi-program student detail verified');

    // Scenario 8: Two employees log in separately & backend RBAC / Data Privacy enforcement
    const priyaStudentEmail = `priya.stu.${ts}@example.com`;
    const priyaStuMp = buildMultipart({
      first_name: 'Neha', last_name: 'PriyaRef', email: priyaStudentEmail, password: 'UserPass@123', phone: '9811100009',
      course: 'AI Agent Internship', program_type: 'internship', referral_code: priyaCode
    });
    const priyaStuRes = await request(server, {
      method: 'POST',
      path: '/api/registrations/apply',
      headers: { 'Content-Type': priyaStuMp.contentType }
    }, priyaStuMp.body);
    assert.strictEqual(priyaStuRes.status, 201);
    const priyaStuRegId = priyaStuRes.json.data.id;
    const priyaStuCode = priyaStuRes.json.data.studentId;

    const priyaStudentsPage = await request(server, { path: '/employee/students', headers: { Authorization: `Bearer ${priyaToken}`, 'X-Role': 'employee' } });
    const priyaInternshipsPage = await request(server, { path: '/employee/internships', headers: { Authorization: `Bearer ${priyaToken}`, 'X-Role': 'employee' } });
    assert(priyaStudentsPage.text.includes(priyaStuCode), 'Priya sees her own registered student');
    assert(!priyaStudentsPage.text.includes(arunStudentId) && !priyaStudentsPage.text.includes(stu1PermanentId), 'Priya cannot see Rahul students (even though Arun used Priya code for DevOps)');
    assert(priyaInternshipsPage.text.includes(`id="intern-row-${priyaStuRegId}"`), 'Priya sees her own referred internship');
    assert(priyaInternshipsPage.text.includes(`id="intern-row-${priyaCrossRegId}"`), 'Priya sees Arun DevOps Training enrollment submitted with Priya code under Referred Enrollments');
    assert(!priyaInternshipsPage.text.includes(`id="intern-row-${pyRegId}"`) && !priyaInternshipsPage.text.includes(`id="intern-row-${javaRegId}"`) && !priyaInternshipsPage.text.includes(`id="intern-row-${unrefRegId}"`), 'Priya cannot see Rahul or un-referred enrollments');

    // Backend API isolation checks (403)
    const priyaReadArun = await request(server, { path: `/api/employee/students/${arunDbId}`, headers: { Authorization: `Bearer ${priyaToken}`, 'X-Role': 'employee' } });
    assert.strictEqual(priyaReadArun.status, 403, 'Priya blocked (403) from Arun student detail on Students endpoint');
    const priyaReadPyIntern = await request(server, { path: `/api/employee/internships/${pyRegId}`, headers: { Authorization: `Bearer ${priyaToken}`, 'X-Role': 'employee' } });
    assert.strictEqual(priyaReadPyIntern.status, 403, 'Priya blocked (403) from Rahul internship detail API');
    const rahulReadCrossIntern = await request(server, { path: `/api/employee/internships/${priyaCrossRegId}`, headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } });
    assert.strictEqual(rahulReadCrossIntern.status, 403, 'Rahul blocked (403) from viewing Arun DevOps enrollment referred by Priya');
    const rahulReadUnrefIntern = await request(server, { path: `/api/employee/internships/${unrefRegId}`, headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' } });
    assert.strictEqual(rahulReadUnrefIntern.status, 403, 'Rahul blocked (403) from viewing Arun un-referred Full Stack enrollment');

    // Employee blocked from Admin fee edit / payment verification / attendance override
    const empEditReg = await request(server, {
      method: 'PUT', path: `/api/registrations/${pyRes.json.data.id}`,
      headers: { Authorization: `Bearer ${rahulToken}`, 'X-Role': 'employee' }
    }, { total_amount: 100 });
    assert.strictEqual(empEditReg.status, 403, 'Employee blocked from PUT /api/registrations/:id (403)');
    console.log('✅ SCENARIO 8 & PRIVACY PASS: Cross-employee isolation & privilege boundaries enforced in UI and API');

    // Scenario 9: Admin synchronization & employee notifications
    const [adminStudentsPage, adminInternshipsPage, adminReferralsPage] = await Promise.all([
      request(server, { path: '/admin/students', headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' } }),
      request(server, { path: '/admin/internships', headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' } }),
      request(server, { path: '/admin/referrals', headers: { Authorization: `Bearer ${adminToken}`, 'X-Role': 'admin' } })
    ]);
    assert.strictEqual(adminStudentsPage.status, 200);
    assert.strictEqual(adminInternshipsPage.status, 200);
    assert.strictEqual(adminReferralsPage.status, 200);
    const adminStuTableHtml = adminStudentsPage.text.slice(adminStudentsPage.text.indexOf('<table'), adminStudentsPage.text.indexOf('</table>'));
    assert.strictEqual(countOccurrences(adminStuTableHtml, `>${arunStudentId}<`), 1, 'Admin Students table shows Arun once');
    assert(adminInternshipsPage.text.includes(`id="intern-row-${pyRegId}"`) && adminInternshipsPage.text.includes(`id="intern-row-${javaRegId}"`), 'Admin Internships lists both Python & Java enrollments');
    assert(adminReferralsPage.text.includes(rahulCode) && adminReferralsPage.text.includes(arunStudentId), 'Admin Referrals synced with Rahul referrals');

    const rahulNotifs = db.prepare('SELECT event_type, target_url FROM notifications WHERE recipient_user_id = ?').all(rahulId);
    assert(rahulNotifs.some(n => n.event_type === 'referral:registered'), 'Rahul received referral:registered notification');
    assert(rahulNotifs.some(n => n.event_type === 'referral:used' && n.target_url === '/employee/internships'), 'Rahul received referral:used internship notification');

    // No duplicate student rows in DB for Arun
    const arunCountDb = db.prepare('SELECT COUNT(*) as c FROM students WHERE LOWER(email) = LOWER(?) AND deleted_at IS NULL').get(arunEmail).c;
    assert.strictEqual(arunCountDb, 1, 'Only 1 DB student record exists for Arun');
    const priyaNotifs = db.prepare('SELECT event_type, target_url FROM notifications WHERE recipient_user_id = ?').all(priyaId);
    assert.strictEqual(priyaNotifs.length, 3, 'Priya received exactly 3 notifications (Riya Cyber Security + Neha AI Internship + Arun DevOps Training)');
    assert(priyaNotifs.every(n => n.target_url === '/employee/internships'), 'All Priya enrollment referral notifications route to /employee/internships');
    console.log('✅ SCENARIO 9 PASS: Admin synchronization, notification targeting & DB uniqueness verified');

    console.log('\n🎉 ALL 10 EMPLOYEE STUDENTS & INTERNSHIPS SCENARIOS PASSED!\n');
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
  console.error('\n❌ WORKFLOW TEST FAILED:', err);
  process.exit(1);
});
