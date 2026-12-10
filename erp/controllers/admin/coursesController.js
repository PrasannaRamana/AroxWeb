const logger = require('../../utils/logger');
const { getDb, flushDbToDisk } = require('../../config/database');
const helpers = require('../../utils/helpers');
const syncService = require('../../services/syncService');
const { logAudit } = require('../../services/auditService');
const batchService = require('../../services/batchService');
const Notification = require('../../models/Notification');

function resolveBatchProgramType(rawProg, fallbackCourseCategory = 'training') {
  const clean = String(rawProg || '').trim().toLowerCase();
  if (clean === 'internship' || clean === 'internships') return 'internship';
  if (clean === 'training' || clean === 'trainings') return 'training';
  return String(fallbackCourseCategory || '').trim().toLowerCase() === 'internship' ? 'internship' : 'training';
}

function resolveBatchTrainer(db, trainerIdRaw, trainerNameRaw, fallbackId = null, fallbackName = null) {
  const tId = trainerIdRaw !== undefined
    ? (trainerIdRaw ? parseInt(trainerIdRaw, 10) : null)
    : fallbackId;
  let tName = trainerNameRaw !== undefined
    ? (trainerNameRaw ? String(trainerNameRaw).trim() : null)
    : (trainerIdRaw !== undefined ? null : fallbackName);
  if (tId && (trainerIdRaw !== undefined || !tName)) {
    const tu = db.prepare('SELECT first_name, last_name, email FROM users WHERE id = ? AND deleted_at IS NULL').get(tId);
    if (tu) tName = helpers.formatDisplayName(tu.first_name, tu.last_name, tu.email);
  }
  return { trainerId: tId || null, trainerName: tName || null };
}

function ensureNoDuplicateCourseForBatchStudents(db, regs, targetCourseId, targetProgramType) {
  for (const r of regs) {
    const conflict = db.prepare(`
      SELECT id, registration_id FROM registrations
      WHERE student_id = ?
        AND course_id = ?
        AND LOWER(COALESCE(NULLIF(TRIM(program_type), ''), ?)) = LOWER(?)
        AND id != ?
        AND deleted_at IS NULL
        AND COALESCE(LOWER(status), '') != 'cancelled'
      LIMIT 1
    `).get(r.student_id, targetCourseId, targetProgramType, targetProgramType, r.id);
    if (conflict) {
      const stu = db.prepare('SELECT first_name, last_name, student_id FROM students WHERE id = ?').get(r.student_id);
      const stuName = stu ? helpers.formatDisplayName(stu.first_name, stu.last_name, stu.student_id) : ('Student #' + r.student_id);
      const err = new Error(`${stuName} already has another active enrollment (#${conflict.registration_id || conflict.id}) in the selected course & program type.`);
      err.statusCode = 409;
      throw err;
    }
  }
}

function normalizeBatchRequirements(raw) {
  if (raw === undefined) return undefined;
  if (Array.isArray(raw)) {
    return raw.map(v => String(v || '').trim()).filter(Boolean).join(', ') || null;
  }
  const clean = String(raw || '').trim();
  return clean || null;
}

function syncBatchAttributesToStudents(db, updatedBatch, opts = {}) {
  const { syncFee = true, timingChanged = false, syncDates = false, syncRequirements = false } = opts;
  const targetProg = resolveBatchProgramType(updatedBatch.program_type);
  const mappedStatus = batchService.mapBatchStatusToRegStatus(updatedBatch.status, 'active');
  const batchFee = updatedBatch.fee !== undefined && updatedBatch.fee !== null ? Math.max(0, Number(updatedBatch.fee) || 0) : null;

  const enrolled = db.prepare(`
    SELECT * FROM registrations
    WHERE batch_id = ? AND deleted_at IS NULL AND COALESCE(LOWER(status), '') NOT IN ('cancelled', 'dropped')
  `).all(updatedBatch.id);

  if (enrolled.length > 0 && (opts.courseChanged || opts.programChanged)) {
    ensureNoDuplicateCourseForBatchStudents(db, enrolled, updatedBatch.course_id, targetProg);
  }

  for (const reg of enrolled) {
    const existingRegTotal = Number(reg.total_amount || 0);
    const nextTotal = (batchFee !== null && (syncFee || existingRegTotal <= 0)) ? batchFee : existingRegTotal;
    const nextPaid = Number(reg.paid_amount || 0);
    const nextBalance = Math.max(0, Number((nextTotal - nextPaid).toFixed(2)));
    const nextStart = updatedBatch.start_date && (syncDates || opts.durationChanged || !reg.start_date)
      ? updatedBatch.start_date
      : reg.start_date;
    const nextEnd = updatedBatch.end_date && (syncDates || opts.durationChanged || !reg.end_date)
      ? updatedBatch.end_date
      : reg.end_date;
    const nextDurationDays = (updatedBatch.duration_days !== undefined && updatedBatch.duration_days !== null && Number(updatedBatch.duration_days) > 0)
      ? Number(updatedBatch.duration_days)
      : reg.duration_days;
    const nextRequirements = syncRequirements
      ? (normalizeBatchRequirements(updatedBatch.requirements) || null)
      : reg.requirements;

    db.prepare(`
      UPDATE registrations
      SET course_id = CASE WHEN ? THEN ? ELSE course_id END,
          program_type = CASE WHEN ? THEN ? ELSE program_type END,
          duration_track_id = COALESCE(?, duration_track_id),
          duration_days = COALESCE(?, duration_days),
          batch_name = ?,
          trainer_id = ?,
          trainer_name = ?,
          mode = ?,
          confirmed_schedule_days = ?,
          class_timing = ?,
          prev_class_timing = CASE WHEN ? THEN COALESCE(class_timing, prev_class_timing) ELSE prev_class_timing END,
          class_timing_changed_at = CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE class_timing_changed_at END,
          classroom_location = ?,
          class_available = ?,
          trainer_available_today = ?,
          trainer_status_note = ?,
          status = CASE WHEN LOWER(COALESCE(status, '')) = 'cancelled' THEN status ELSE ? END,
          completed_at = CASE WHEN ? = 'completed' THEN COALESCE(completed_at, CURRENT_TIMESTAMP) ELSE completed_at END,
          total_amount = ?,
          balance_amount = ?,
          start_date = ?,
          end_date = ?,
          requirements = ?,
          assignment_confirmed = 1,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      opts.courseChanged ? 1 : 0,
      updatedBatch.course_id,
      opts.programChanged ? 1 : 0,
      targetProg,
      updatedBatch.duration_track_id || null,
      nextDurationDays || null,
      updatedBatch.name,
      updatedBatch.trainer_id || null,
      updatedBatch.trainer_name || null,
      updatedBatch.mode || reg.mode || 'online',
      updatedBatch.schedule_days || 'Mon-Sat',
      updatedBatch.class_timing || null,
      timingChanged ? 1 : 0,
      timingChanged ? 1 : 0,
      updatedBatch.classroom_location || null,
      updatedBatch.class_available !== undefined && updatedBatch.class_available !== null ? updatedBatch.class_available : 1,
      updatedBatch.trainer_available_today !== undefined && updatedBatch.trainer_available_today !== null ? updatedBatch.trainer_available_today : 1,
      updatedBatch.trainer_status_note || null,
      mappedStatus,
      mappedStatus,
      nextTotal,
      nextBalance,
      nextStart,
      nextEnd,
      nextRequirements,
      reg.id
    );
  }
  return enrolled;
}

function loadBatchWithStudents(db, batchId) {
  const batch = db.prepare(`
    SELECT b.*,
           c.title AS course_title,
           COALESCE(NULLIF(TRIM(b.program_type), ''), c.category, 'training') AS program_type,
           dt.label AS track_label,
           COALESCE(rc.cnt, 0) AS student_count
    FROM batches b
    JOIN courses c ON b.course_id = c.id
    LEFT JOIN duration_tracks dt ON b.duration_track_id = dt.id
    LEFT JOIN (
      SELECT batch_id, COUNT(*) AS cnt FROM registrations
      WHERE deleted_at IS NULL AND COALESCE(LOWER(status), '') NOT IN ('cancelled', 'dropped') AND batch_id IS NOT NULL
      GROUP BY batch_id
    ) rc ON rc.batch_id = b.id
    WHERE b.id = ? AND b.deleted_at IS NULL
  `).get(batchId);
  if (!batch) return null;

  const students = db.prepare(`
    SELECT r.*,
           LOWER(COALESCE(NULLIF(TRIM(r.program_type), ''), c.category, 'training')) AS program_type,
           s.student_id AS student_code, s.first_name, s.last_name, s.email, s.phone, s.college, s.department,
           c.title AS course_title, c.duration AS course_duration
    FROM registrations r
    JOIN students s ON r.student_id = s.id
    JOIN courses c ON r.course_id = c.id
    WHERE r.batch_id = ? AND r.deleted_at IS NULL AND s.deleted_at IS NULL
      AND COALESCE(LOWER(r.status), '') NOT IN ('cancelled', 'dropped')
    ORDER BY s.first_name ASC, r.id ASC
  `).all(batchId) || [];

  return { batch, students };
}

const DETAIL_SLUG_MAP = {
  'full-stack-web-engineering': 'full-stack-web-development',
  'python-backend-microservices': 'python-dev',
  'python-full-stack-development': 'python-dev',
  'python-full-stack': 'python-dev',
  'java-full-stack': 'java-fsd',
  'aws-cloud-computing': 'cloud-aws',
  'devops': 'devops-engineering',
  'data-analytics-data-science': 'data-science-and-ai',
  'ai-agent-engineering': 'ai-agent-internship',
  'generative-ai': 'ai-agent-internship',
  'ai-ml': 'data-science-and-ai',
  'selenium-testing': 'software-development',
  'data-science-ai-systems': 'data-science-and-ai',
  'data-science-ai': 'data-science-and-ai',
  'cyber-security-pentesting': 'cyber-security',
  'cloud-devops-engineering': 'devops-engineering',
  'cross-platform-mobile-dev': 'app-development',
  'ui-ux-product-design': 'ui-ux-designing',
  'ui-ux-design': 'ui-ux-designing',
  'embedded-systems-iot': 'embedded-systems-and-iot',
  'embedded-system': 'embedded-systems-and-iot',
  'iot': 'embedded-systems-and-iot',
  'iot-robotics': 'embedded-systems-and-iot',
  'mern-stack-cloud-engineering': 'mern-stack'
};

function resolveWebsiteDetailUrl(course) {
  const catType = String(course.category || course.type || 'training').toLowerCase() === 'internship' ? 'internships' : 'training';
  const rawSlug = String(course.slug || '').toLowerCase().trim() || helpers.slugify(course.title || '');
  const resolvedSlug = DETAIL_SLUG_MAP[rawSlug] || rawSlug;
  return `/detail.html?course=${encodeURIComponent(resolvedSlug)}&from=${catType}`;
}

exports.index = (req, res) => {
  try {
    const db = getDb();

    const staffUsers = db.prepare(`
      SELECT u.id, u.first_name, u.last_name, u.email, COALESCE(r.name, 'employee') as role_name
      FROM users u
      LEFT JOIN roles r ON u.role_id = r.id
      WHERE u.deleted_at IS NULL AND u.status = 'active' AND (u.role_id IN (1, 2, 4) OR LOWER(COALESCE(r.name, '')) IN ('super_admin', 'admin', 'employee', 'trainer', 'staff'))
      ORDER BY u.first_name ASC
    `).all() || [];

    // Fetch courses with enrollment counts, resolved website links & explicit publish status
    const rawCourses = db.prepare(`
      SELECT 
        c.*,
        coalesce(c.price, 0) as fee,
        coalesce(c.category, 'training') as type,
        coalesce(c.category, 'training') as category,
        COALESCE(c.status, CASE WHEN c.is_active = 1 THEN 'active' ELSE 'draft' END) as status,
        (SELECT COUNT(*) FROM registrations r WHERE r.course_id = c.id AND r.deleted_at IS NULL AND COALESCE(LOWER(r.status), '') != 'cancelled') as enrolled_count,
        (SELECT COUNT(*) FROM batches b WHERE b.course_id = c.id AND b.deleted_at IS NULL) as batch_count
      FROM courses c
      WHERE c.deleted_at IS NULL
      ORDER BY CASE WHEN LOWER(COALESCE(c.status, 'active')) = 'archived' THEN 1 ELSE 0 END ASC, c.created_at DESC
    `).all() || [];

    // Fetch centralized duration tracks, batches (with enrolled student count), and enrolled students in O(1) queries
    const allTracks = db.prepare(`
      SELECT * FROM duration_tracks
      WHERE is_active = 1
      ORDER BY course_id ASC, sort_order ASC, id ASC
    `).all() || [];
    const tracksByCourse = {};
    allTracks.forEach(t => {
      if (!tracksByCourse[t.course_id]) tracksByCourse[t.course_id] = [];
      tracksByCourse[t.course_id].push(t);
    });

    const allBatches = db.prepare(`
      SELECT b.*,
             c.title AS course_title,
             COALESCE(c.category, 'training') AS course_category,
             dt.label AS track_label,
             dt.duration_days AS track_duration_days,
             COALESCE(rc.cnt, 0) AS student_count
      FROM batches b
      JOIN courses c ON b.course_id = c.id
      LEFT JOIN duration_tracks dt ON b.duration_track_id = dt.id
      LEFT JOIN (
        SELECT batch_id, COUNT(*) AS cnt
        FROM registrations
        WHERE deleted_at IS NULL AND COALESCE(LOWER(status), '') != 'cancelled' AND batch_id IS NOT NULL
        GROUP BY batch_id
      ) rc ON rc.batch_id = b.id
      WHERE b.deleted_at IS NULL AND c.deleted_at IS NULL
      ORDER BY b.created_at DESC, b.id DESC
    `).all() || [];
    const batchesByCourse = {};
    allBatches.forEach(b => {
      if (!batchesByCourse[b.course_id]) batchesByCourse[b.course_id] = [];
      batchesByCourse[b.course_id].push(b);
    });

    const enrolledStudents = db.prepare(`
      SELECT r.id, r.registration_id, r.student_id AS student_db_id, r.course_id, r.program_type,
             r.duration_track_id, r.duration_days, r.duration_mode, r.start_date, r.end_date,
             r.requested_schedule_days, r.confirmed_schedule_days,
             r.mode, r.status, r.assignment_confirmed, r.batch_id, r.batch_name,
             r.trainer_id, r.trainer_name, r.class_timing, r.classroom_location,
             r.total_amount, r.paid_amount, r.balance_amount,
             s.student_id AS student_code, s.first_name, s.last_name, s.email, s.phone,
             c.title AS course_title, COALESCE(c.category, 'training') AS course_category,
             b.name AS assigned_batch_name, b.batch_code AS assigned_batch_code, b.start_date AS batch_start_date, b.end_date AS batch_end_date
      FROM registrations r
      JOIN students s ON r.student_id = s.id
      JOIN courses c ON r.course_id = c.id
      LEFT JOIN batches b ON r.batch_id = b.id AND b.deleted_at IS NULL
      WHERE r.deleted_at IS NULL AND s.deleted_at IS NULL AND c.deleted_at IS NULL
        AND LOWER(COALESCE(r.status, '')) != 'cancelled'
      ORDER BY CASE WHEN (r.batch_id IS NULL OR COALESCE(r.assignment_confirmed, 0) = 0) THEN 0 ELSE 1 END ASC, r.created_at DESC
    `).all() || [];

    const unassignedRegistrations = enrolledStudents.filter(r => !r.batch_id || Number(r.assignment_confirmed || 0) === 0);

    let scheduleOverrides = [];
    try {
      scheduleOverrides = db.prepare(`
        SELECT o.*,
               b.name AS batch_name,
               c.title AS course_title
        FROM class_schedule_overrides o
        LEFT JOIN batches b ON o.batch_id = b.id
        LEFT JOIN courses c ON o.course_id = c.id
        WHERE DATE(o.override_date) >= DATE(?, '-7 days')
        ORDER BY DATE(o.override_date) ASC, o.id DESC
        LIMIT 80
      `).all(batchService.getTodayIST()) || [];
    } catch (_) {}

    let projectSubmissions = [];
    try {
      projectSubmissions = db.prepare(`
        SELECT ps.*, p.title AS project_title, p.course_id, p.max_marks,
               c.title AS course_title,
               s.student_id AS student_code, s.first_name, s.last_name, s.email
        FROM project_submissions ps
        JOIN projects p ON ps.project_id = p.id
        JOIN courses c ON p.course_id = c.id
        JOIN students s ON ps.student_id = s.id
        WHERE s.deleted_at IS NULL
        ORDER BY CASE WHEN LOWER(COALESCE(ps.status, 'submitted')) IN ('submitted', 'pending') THEN 0 ELSE 1 END, ps.submitted_at DESC, ps.id DESC
        LIMIT 60
      `).all() || [];
    } catch (_) {}

    const courses = rawCourses.map(c => ({
      ...c,
      detail_url: resolveWebsiteDetailUrl(c),
      tracks: tracksByCourse[c.id] || [],
      batches: batchesByCourse[c.id] || []
    }));

    res.render('admin/courses/index', {
      layout: 'layouts/admin',
      title: 'Courses & Internships | AROX ERP',
      pageTitle: 'Courses & Internships',
      currentPath: '/admin/courses',
      user: req.user,
      courses,
      staffUsers,
      allTracks,
      allBatches,
      enrolledStudents,
      unassignedRegistrations,
      scheduleOverrides,
      projectSubmissions,
      todayIST: batchService.getTodayIST()
    });
  } catch (error) {
    logger.error('Courses Index Error:', error);
    res.status(500).render('website/error', { 
      layout: 'layouts/admin', 
      code: 500,
      message: 'Failed to load courses.',
      user: req.user || { first_name: 'Admin', last_name: '', role: 'admin' }
    });
  }
};

exports.create = (req, res) => {
  try {
    const { 
      title, type, mode, batch_name, duration, fee, 
      start_date, end_date, max_students, description, status,
      trainer_id, trainer_name, class_timing, schedule_days, class_available, trainer_available_today, trainer_status_note, classroom_location
    } = req.body;
    
    if (!title) {
      return res.status(400).json({ error: 'Course title is required.' });
    }

    const db = getDb();
    let resolvedTrainerId = trainer_id ? parseInt(trainer_id, 10) : null;
    let resolvedTrainerName = trainer_name ? String(trainer_name).trim() : null;
    let assignedMentorUser = null;
    if (resolvedTrainerId) {
      assignedMentorUser = db.prepare('SELECT id, first_name, last_name, email FROM users WHERE id = ? AND deleted_at IS NULL').get(resolvedTrainerId);
      if (assignedMentorUser && !resolvedTrainerName) {
        resolvedTrainerName = `${assignedMentorUser.first_name || ''} ${assignedMentorUser.last_name || ''}`.trim() || assignedMentorUser.email;
      }
    }

    const slug = helpers.slugify(title) + '-' + helpers.slugify(type || 'training') + '-' + Date.now().toString().slice(-4);

    const newId = require('../../models/Course').create({
      title,
      slug,
      type: type || 'training',
      mode: mode || 'online',
      batch_name: batch_name ? String(batch_name).trim() : null,
      duration,
      fee: parseFloat(fee) || 0,
      start_date,
      end_date,
      max_students: parseInt(max_students) || 50,
      description,
      trainer_id: resolvedTrainerId,
      trainer_name: resolvedTrainerName,
      class_timing,
      schedule_days: batchService.normalizeScheduleDays(schedule_days) || 'Mon-Sat',
      class_available: class_available === undefined ? 1 : (class_available === true || class_available === '1' || class_available === 1 || class_available === 'true' ? 1 : 0),
      trainer_available_today: trainer_available_today === undefined ? 1 : (trainer_available_today === true || trainer_available_today === '1' || trainer_available_today === 1 || trainer_available_today === 'true' ? 1 : 0),
      trainer_status_note,
      classroom_location,
      status: status || 'active'
    });

    if (resolvedTrainerId) {
      const Notification = require('../../models/Notification');
      const actorName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || 'Admin';
      Notification.createTargeted({
        recipientUserId: resolvedTrainerId,
        recipientRole: 'employee',
        actorUserId: req.user.id,
        actorName,
        eventType: 'mentor:assigned',
        title: 'Assigned as Course Mentor',
        message: `You were assigned as Mentor for "${title}" (${batch_name || 'Standard Batch'}).`,
        targetUrl: '/employee/dashboard'
      });
      syncService.broadcast('mentor:assigned', {
        courseId: newId,
        trainerId: resolvedTrainerId,
        title,
        message: `${resolvedTrainerName || 'Mentor'} assigned to ${title}.`
      });
    }

    syncService.broadcast('offline_class:updated', {
      courseId: newId,
      title,
      mode: mode || 'online',
      duration,
      classTiming: class_timing,
      message: `Course "${title}" created/scheduled.`
    });

    res.json({ success: true, message: 'Course created successfully', id: newId });
  } catch (error) {
    logger.error('Course Create Error:', error);
    res.status(500).json({ error: 'Failed to create course' });
  }
};

exports.update = (req, res) => {
  try {
    const { id } = req.params;
    const { 
      title, type, mode, batch_name, duration, fee, 
      start_date, end_date, max_students, description, status,
      trainer_id, trainer_name, class_timing, schedule_days, class_available, trainer_available_today, trainer_status_note, classroom_location
    } = req.body;

    const db = getDb();
    const existing = db.prepare('SELECT * FROM courses WHERE id = ?').get(id);
    if (!existing) {
      return res.status(404).json({ error: 'Course not found' });
    }

    const nextStatus = status !== undefined && ['active', 'draft', 'completed', 'archived'].includes(String(status).toLowerCase())
      ? String(status).toLowerCase()
      : (status !== undefined ? ((status === '1' || status === 1) ? 'active' : 'draft') : (existing.status || (existing.is_active === 1 ? 'active' : 'draft')));
    const isActive = nextStatus === 'active' ? 1 : 0;

    const cleanTiming = class_timing !== undefined ? (class_timing ? String(class_timing).trim() : null) : existing.class_timing;
    const timingChanged = Boolean(existing.class_timing && cleanTiming && String(existing.class_timing).trim() !== cleanTiming);
    const nextScheduleDays = schedule_days !== undefined ? (batchService.normalizeScheduleDays(schedule_days) || existing.schedule_days || 'Mon-Sat') : (existing.schedule_days || 'Mon-Sat');

    let resolvedTrainerId = trainer_id !== undefined
      ? (trainer_id ? parseInt(trainer_id, 10) : null)
      : existing.trainer_id;
    let resolvedTrainerName = trainer_name !== undefined
      ? (trainer_name ? String(trainer_name).trim() : null)
      : existing.trainer_name;
    if (resolvedTrainerId) {
      const mentorUser = db.prepare('SELECT id, first_name, last_name, email FROM users WHERE id = ? AND deleted_at IS NULL').get(resolvedTrainerId);
      if (mentorUser && (trainer_name === undefined || !String(trainer_name || '').trim() || resolvedTrainerId !== existing.trainer_id)) {
        resolvedTrainerName = `${mentorUser.first_name || ''} ${mentorUser.last_name || ''}`.trim() || mentorUser.email;
      }
    }

    const parseBoolFlag = (val, fallback) => {
      if (val === undefined || val === null || val === '') return fallback;
      if (val === true || val === 1 || val === '1' || val === 'true' || val === 'on' || val === 'available') return 1;
      return 0;
    };

    const nextMode = (mode && ['online', 'offline', 'hybrid'].includes(String(mode).toLowerCase()))
      ? String(mode).toLowerCase()
      : existing.mode;
    const nextClassAvailable = parseBoolFlag(class_available, existing.class_available !== undefined && existing.class_available !== null ? existing.class_available : 1);
    const nextTrainerAvailable = parseBoolFlag(trainer_available_today, existing.trainer_available_today !== undefined && existing.trainer_available_today !== null ? existing.trainer_available_today : 1);

    db.prepare(`
      UPDATE courses SET
        title = COALESCE(@title, title),
        category = COALESCE(@category, category),
        mode = COALESCE(@mode, mode),
        batch_name = COALESCE(@batch_name, batch_name),
        duration = COALESCE(@duration, duration),
        price = COALESCE(@price, price),
        start_date = COALESCE(@start_date, start_date),
        end_date = COALESCE(@end_date, end_date),
        max_students = COALESCE(@max_students, max_students),
        description = COALESCE(@description, description),
        trainer_id = @trainer_id,
        trainer_name = @trainer_name,
        class_timing = @class_timing,
        prev_class_timing = @prev_class_timing,
        class_timing_changed_at = @class_timing_changed_at,
        schedule_days = @schedule_days,
        class_available = @class_available,
        trainer_available_today = @trainer_available_today,
        trainer_status_note = COALESCE(@trainer_status_note, trainer_status_note),
        classroom_location = COALESCE(@classroom_location, classroom_location),
        status = @status,
        is_active = @is_active,
        archived_at = CASE WHEN @status = 'archived' THEN COALESCE(archived_at, CURRENT_TIMESTAMP) ELSE NULL END,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = @id
    `).run({
      id,
      title: title || null,
      category: type || null,
      mode: nextMode,
      batch_name: batch_name !== undefined ? (batch_name || null) : null,
      duration: duration !== undefined ? (duration || null) : null,
      price: (fee !== undefined && fee !== '') ? (parseFloat(fee) || 0) : null,
      start_date: start_date !== undefined ? (start_date || null) : null,
      end_date: end_date !== undefined ? (end_date || null) : null,
      max_students: (max_students !== undefined && max_students !== '') ? (parseInt(max_students, 10) || 50) : null,
      description: description !== undefined ? (description || null) : null,
      trainer_id: resolvedTrainerId,
      trainer_name: resolvedTrainerName,
      class_timing: cleanTiming,
      prev_class_timing: timingChanged ? existing.class_timing : (existing.prev_class_timing || null),
      class_timing_changed_at: timingChanged ? new Date().toISOString() : (existing.class_timing_changed_at || null),
      schedule_days: nextScheduleDays,
      class_available: nextClassAvailable,
      trainer_available_today: nextTrainerAvailable,
      trainer_status_note: trainer_status_note !== undefined ? (trainer_status_note || null) : null,
      classroom_location: classroom_location !== undefined ? (classroom_location || null) : null,
      status: nextStatus,
      is_active: isActive
    });

    // Propagate explicitly supplied course-level today availability flags to active batches under this course
    try {
      const batchSetClauses = [];
      const batchParams = [];
      if (class_available !== undefined || is_open_today !== undefined) {
        batchSetClauses.push('class_available = ?');
        batchParams.push(nextClassAvailable);
      }
      if (trainer_available_today !== undefined) {
        batchSetClauses.push('trainer_available_today = ?');
        batchParams.push(nextTrainerAvailable);
      }
      if (trainer_status_note !== undefined) {
        batchSetClauses.push('trainer_status_note = ?');
        batchParams.push(trainer_status_note || null);
      }
      if (batchSetClauses.length > 0) {
        batchSetClauses.push('updated_at = CURRENT_TIMESTAMP');
        batchParams.push(parseInt(id, 10));
        db.prepare(`UPDATE batches SET ${batchSetClauses.join(', ')} WHERE course_id = ? AND deleted_at IS NULL`).run(...batchParams);
      }
    } catch (_) {}

    const updated = db.prepare('SELECT * FROM courses WHERE id = ?').get(id);

    logAudit(req, {
      action: 'UPDATE_COURSE_AND_OFFLINE_SCHEDULE',
      module: 'courses',
      entityType: 'course',
      entityId: parseInt(id, 10),
      newValues: {
        mode: updated.mode,
        status: updated.status,
        trainer_id: updated.trainer_id,
        trainer_name: updated.trainer_name,
        duration: updated.duration,
        class_timing: updated.class_timing,
        class_available: updated.class_available,
        trainer_available_today: updated.trainer_available_today
      }
    });

    const Notification = require('../../models/Notification');
    if (resolvedTrainerId && resolvedTrainerId !== existing.trainer_id) {
      const actorName = `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || 'Admin';
      Notification.createTargeted({
        recipientUserId: resolvedTrainerId,
        recipientRole: 'employee',
        actorUserId: req.user.id,
        actorName,
        eventType: 'mentor:assigned',
        title: 'Course Mentor Assigned',
        message: `You were assigned as Mentor for "${updated.title}" (${updated.batch_name || 'Standard Batch'}).`,
        targetUrl: '/employee/dashboard'
      });
      syncService.broadcast('mentor:assigned', {
        courseId: updated.id,
        trainerId: resolvedTrainerId,
        title: updated.title,
        message: `${updated.trainer_name || 'Mentor'} assigned to ${updated.title}.`
      });
    }

    syncService.broadcast('offline_class:updated', {
      courseId: parseInt(id, 10),
      title: updated.title,
      mode: updated.mode,
      duration: updated.duration,
      classTiming: updated.class_timing,
      classAvailable: updated.class_available === 1,
      trainerAvailableToday: updated.trainer_available_today === 1,
      trainerName: updated.trainer_name,
      trainerStatusNote: updated.trainer_status_note,
      classroomLocation: updated.classroom_location,
      message: `${updated.title} schedule updated (${updated.duration}, ${updated.class_timing || 'Timing TBA'} — Class ${updated.class_available === 1 ? 'Available' : 'Unavailable'}, Trainer ${updated.trainer_available_today === 1 ? 'Available Today' : 'Unavailable Today'}).`
    });

    Notification.notifyStudentsByCourse(updated.id, {
      actorUserId: req.user.id,
      actorName: 'Admin',
      eventType: 'offline_class:updated',
      title: 'Class Schedule Updated',
      message: `${updated.title}: ${updated.class_timing || 'Timing updated'} · Class ${updated.class_available === 1 ? 'Available' : 'Unavailable'} · Trainer ${updated.trainer_available_today === 1 ? 'Available' : 'Unavailable'}.`,
      targetUrl: '/student/dashboard'
    });

    res.json({ success: true, message: 'Course & live class schedule updated and synced!', data: updated });
  } catch (error) {
    logger.error('Course Update Error:', error);
    res.status(500).json({ error: 'Failed to update course' });
  }
};

exports.updateStatus = (req, res) => {
  try {
    const { id } = req.params;
    const rawStatus = String(req.body.status || 'draft').toLowerCase();
    const nextStatus = ['active', 'draft', 'completed', 'archived'].includes(rawStatus) ? rawStatus : 'draft';
    const isActive = nextStatus === 'active' ? 1 : 0;

    const db = getDb();
    db.prepare(`
      UPDATE courses
      SET status = @status,
          is_active = @is_active,
          archived_at = CASE WHEN @status = 'archived' THEN COALESCE(archived_at, CURRENT_TIMESTAMP) ELSE NULL END,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = @id
    `).run({
      status: nextStatus,
      is_active: isActive,
      id
    });

    flushDbToDisk();
    syncService.broadcast('course:updated', { courseId: parseInt(id, 10), status: nextStatus });

    res.json({ success: true, message: `Course status updated to ${nextStatus}`, status: nextStatus });
  } catch (error) {
    logger.error('Course Status Update Error:', error);
    res.status(500).json({ error: 'Failed to update course status' });
  }
};

exports.archive = (req, res) => {
  try {
    const { id } = req.params;
    const db = getDb();
    const course = db.prepare('SELECT id, title FROM courses WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!course) {
      return res.status(404).json({ success: false, message: 'Course not found.' });
    }
    db.prepare(`
      UPDATE courses
      SET status = 'archived',
          is_active = 0,
          archived_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(id);
    logAudit(req, {
      action: 'ARCHIVE_COURSE',
      module: 'courses',
      entityType: 'course',
      entityId: parseInt(id, 10),
      newValues: { status: 'archived' }
    });
    flushDbToDisk();
    syncService.broadcast('course:updated', { courseId: parseInt(id, 10), status: 'archived' });
    res.json({ success: true, message: `Course "${course.title}" archived cleanly while preserving all student & financial history.`, status: 'archived' });
  } catch (error) {
    logger.error('Course Archive Error:', error);
    res.status(500).json({ success: false, message: 'Failed to archive course.' });
  }
};

exports.updateTodayClass = (req, res) => {
  try {
    const { id } = req.params;
    const db = getDb();
    const existing = db.prepare('SELECT * FROM courses WHERE id = ?').get(id);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Course not found' });
    }

    const val = req.body.class_available !== undefined ? req.body.class_available : req.body.is_open_today;
    const classAvailable = (val === 1 || val === '1' || val === true || val === 'true' || val === 'on') ? 1 : 0;
    const trainerVal = req.body.trainer_available_today;
    const trainerAvailable = trainerVal !== undefined
      ? ((trainerVal === 1 || trainerVal === '1' || trainerVal === true || trainerVal === 'true' || trainerVal === 'on') ? 1 : 0)
      : (existing.trainer_available_today !== undefined && existing.trainer_available_today !== null ? existing.trainer_available_today : classAvailable);
    const statusNote = req.body.note !== undefined ? String(req.body.note || '').trim() : existing.trainer_status_note;

    db.prepare(`
      UPDATE courses
      SET class_available = @class_available,
          trainer_available_today = @trainer_available_today,
          trainer_status_note = @trainer_status_note,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = @id
    `).run({
      id,
      class_available: classAvailable,
      trainer_available_today: trainerAvailable,
      trainer_status_note: statusNote || null
    });

    // Propagate explicitly updated course-level today availability flags to active batches under this course
    try {
      db.prepare(`
        UPDATE batches
        SET class_available = ?,
            trainer_available_today = ?,
            trainer_status_note = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE course_id = ? AND deleted_at IS NULL
      `).run(classAvailable, trainerAvailable, statusNote || null, parseInt(id, 10));
    } catch (_) {}

    const updated = db.prepare('SELECT * FROM courses WHERE id = ?').get(id);

    logAudit(req, {
      action: 'UPDATE_TODAY_CLASS_STATUS',
      module: 'courses',
      entityType: 'course',
      entityId: parseInt(id, 10),
      oldValues: { class_available: existing.class_available, trainer_available_today: existing.trainer_available_today },
      newValues: { class_available: classAvailable, trainer_available_today: trainerAvailable }
    });

    syncService.broadcast('offline_class:updated', {
      courseId: updated.id,
      title: updated.title,
      classAvailable: classAvailable === 1,
      trainerAvailableToday: trainerAvailable === 1,
      message: `${updated.title}: Today's Class marked ${classAvailable === 1 ? 'ON' : 'OFF'}.`
    });

    const Notification = require('../../models/Notification');
    Notification.notifyStudentsByCourse(updated.id, {
      actorUserId: req.user.id,
      actorName: 'Admin',
      eventType: 'offline_class:updated',
      title: `Today's Class ${classAvailable === 1 ? 'ON' : 'OFF'}`,
      message: `${updated.title}: Today's session is ${classAvailable === 1 ? 'Available (ON)' : 'Cancelled / Rescheduled (OFF)'}.`,
      targetUrl: '/student/dashboard'
    });

    if (updated.trainer_id) {
      Notification.createTargeted({
        recipientUserId: updated.trainer_id,
        recipientRole: 'employee',
        actorUserId: req.user.id,
        actorName: 'Admin',
        eventType: 'offline_class:updated',
        title: `Today's Class ${classAvailable === 1 ? 'ON' : 'OFF'}`,
        message: `${updated.title} class status today changed to ${classAvailable === 1 ? 'Class ON' : 'Class OFF'}.`,
        targetUrl: '/employee/dashboard'
      });
    }

    res.json({
      success: true,
      message: `Today's class updated to ${classAvailable === 1 ? 'Class ON' : 'Class OFF'}.`,
      data: updated
    });
  } catch (error) {
    logger.error('Update Today Class Error:', error);
    res.status(500).json({ success: false, error: 'Failed to update today class status' });
  }
};

exports.delete = (req, res) => {
  try {
    const { id } = req.params;
    const db = getDb();

    const course = db.prepare('SELECT id, title FROM courses WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!course) {
      return res.status(404).json({ success: false, error: 'Course not found', message: 'Course not found.' });
    }

    // Check historical & active references before allowing permanent deletion
    const regCount = db.prepare('SELECT COUNT(*) as count FROM registrations WHERE course_id = ?').get(id);
    const batchCount = db.prepare('SELECT COUNT(*) as count FROM batches WHERE course_id = ? AND deleted_at IS NULL').get(id);
    const certCount = db.prepare('SELECT COUNT(*) as count FROM certificates WHERE course_id = ?').get(id);
    const attCount = db.prepare('SELECT COUNT(*) as count FROM attendance WHERE course_id = ?').get(id);

    const hasRefs = (
      (regCount && Number(regCount.count) > 0) ||
      (batchCount && Number(batchCount.count) > 0) ||
      (certCount && Number(certCount.count) > 0) ||
      (attCount && Number(attCount.count) > 0)
    );
    if (hasRefs) {
      return res.status(400).json({
        success: false,
        code: 'COURSE_HAS_HISTORICAL_DATA',
        error: 'Cannot delete course with existing enrollments, batches, attendance, or certificates. Use Archive instead.',
        message: 'Cannot delete course with existing enrollments, batches, attendance, or certificates. Use Archive instead.'
      });
    }

    db.prepare('DELETE FROM duration_tracks WHERE course_id = ?').run(id);
    db.prepare('DELETE FROM courses WHERE id = ?').run(id);
    logAudit(req, {
      action: 'DELETE_COURSE',
      module: 'courses',
      entityType: 'course',
      entityId: parseInt(id, 10),
      oldValues: { title: course.title }
    });
    flushDbToDisk();
    syncService.broadcast('course:deleted', { courseId: parseInt(id, 10) });
    res.json({ success: true, message: 'Course permanently deleted (no historical enrollments existed).' });
  } catch (error) {
    logger.error('Course Delete Error:', error);
    res.status(500).json({ error: 'Failed to delete course' });
  }
};

exports.listCourseHierarchy = (req, res) => {
  try {
    const db = getDb();
    const courseId = parseInt(req.params.id, 10);
    const course = db.prepare('SELECT * FROM courses WHERE id = ? AND deleted_at IS NULL').get(courseId);
    if (!course) return res.status(404).json({ success: false, message: 'Course not found.' });

    const tracks = db.prepare('SELECT * FROM duration_tracks WHERE course_id = ? AND is_active = 1 ORDER BY sort_order ASC, id ASC').all(courseId);
    const batches = db.prepare(`
      SELECT b.*, dt.label AS track_label, dt.duration_days AS track_duration_days,
             COALESCE(rc.cnt, 0) AS student_count
      FROM batches b
      LEFT JOIN duration_tracks dt ON b.duration_track_id = dt.id
      LEFT JOIN (
        SELECT batch_id, COUNT(*) AS cnt FROM registrations
        WHERE deleted_at IS NULL AND COALESCE(LOWER(status), '') != 'cancelled' AND batch_id IS NOT NULL
        GROUP BY batch_id
      ) rc ON rc.batch_id = b.id
      WHERE b.course_id = ? AND b.deleted_at IS NULL
      ORDER BY b.created_at DESC, b.id DESC
    `).all(courseId);

    const studentsInCourse = db.prepare(`
      SELECT r.id AS registration_id, r.registration_id AS reg_code, r.batch_id, r.batch_name, r.duration_track_id,
             r.duration_days, r.start_date, r.end_date, r.status, r.assignment_confirmed,
             s.id AS student_db_id, s.student_id AS student_code, s.first_name, s.last_name, s.email
      FROM registrations r
      JOIN students s ON r.student_id = s.id
      WHERE r.course_id = ? AND r.deleted_at IS NULL AND s.deleted_at IS NULL AND LOWER(COALESCE(r.status, '')) != 'cancelled'
      ORDER BY r.created_at DESC
    `).all(courseId);

    res.json({ success: true, data: { course, tracks, batches, students: studentsInCourse } });
  } catch (err) {
    logger.error('listCourseHierarchy error:', err);
    res.status(500).json({ success: false, message: 'Failed to load course hierarchy.' });
  }
};

exports.createTrack = (req, res) => {
  try {
    const db = getDb();
    const courseId = parseInt(req.params.id, 10);
    const course = db.prepare('SELECT id FROM courses WHERE id = ? AND deleted_at IS NULL').get(courseId);
    if (!course) return res.status(404).json({ success: false, message: 'Course not found.' });

    const { label, duration_value, duration_unit, duration_days, schedule_days, fee } = req.body;
    const parsed = batchService.parseDurationDays(label, duration_days);
    const val = parseInt(duration_value, 10) || parsed.duration_value;
    const unit = ['days', 'weeks', 'months'].includes(String(duration_unit || '').toLowerCase())
      ? String(duration_unit).toLowerCase()
      : parsed.duration_unit;
    const totalDays = parseInt(duration_days, 10) || parsed.duration_days;
    const trackLabel = String(label || `${val} ${unit}`).trim();

    const maxSortRow = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM duration_tracks WHERE course_id = ?').get(courseId);
    const ins = db.prepare(`
      INSERT INTO duration_tracks (course_id, label, duration_value, duration_unit, duration_days, schedule_days, fee, is_active, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
    `).run(courseId, trackLabel, val, unit, totalDays, schedule_days || 'Mon-Sat', Number(fee || 0), (maxSortRow ? maxSortRow.m : 0) + 1);

    flushDbToDisk();
    const created = db.prepare('SELECT * FROM duration_tracks WHERE id = ?').get(ins.lastInsertRowid);
    res.status(201).json({ success: true, message: 'Duration track added.', data: created });
  } catch (err) {
    logger.error('createTrack error:', err);
    res.status(500).json({ success: false, message: 'Failed to create duration track.' });
  }
};

exports.deleteTrack = (req, res) => {
  try {
    const db = getDb();
    const trackId = parseInt(req.params.trackId, 10);
    const linked = db.prepare('SELECT COUNT(*) AS c FROM batches WHERE duration_track_id = ? AND deleted_at IS NULL').get(trackId);
    if (linked && linked.c > 0) {
      return res.status(400).json({ success: false, message: 'Cannot delete duration track while active batches reference it.' });
    }
    db.prepare('DELETE FROM duration_tracks WHERE id = ?').run(trackId);
    flushDbToDisk();
    res.json({ success: true, message: 'Duration track removed.' });
  } catch (err) {
    logger.error('deleteTrack error:', err);
    res.status(500).json({ success: false, message: 'Failed to delete track.' });
  }
};

exports.createBatch = (req, res) => {
  try {
    const db = getDb();
    const courseId = parseInt(req.params.id, 10);
    const course = db.prepare('SELECT * FROM courses WHERE id = ? AND deleted_at IS NULL').get(courseId);
    if (!course) return res.status(404).json({ success: false, message: 'Course not found.' });

    const {
      name, batch_code, duration_track_id, duration_days, trainer_id, trainer_name,
      mode, class_timing, classroom_location, schedule_days,
      start_date, end_date, max_students, status, force, program_type, fee,
      class_available, trainer_available_today, trainer_status_note, requirements
    } = req.body;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ success: false, message: 'Batch name is required.' });
    }

    const track = duration_track_id ? db.prepare('SELECT * FROM duration_tracks WHERE id = ?').get(parseInt(duration_track_id, 10)) : null;
    const { trainerId: tId, trainerName: tName } = resolveBatchTrainer(db, trainer_id, trainer_name);
    const validProg = resolveBatchProgramType(program_type, course.category);
    const parsedFee = fee !== undefined && fee !== '' && !isNaN(fee) ? Math.max(0, Number(fee)) : 0;

    const validMode = ['online', 'offline', 'hybrid'].includes(String(mode || '').toLowerCase()) ? String(mode).toLowerCase() : (course.mode || 'online');
    const conflicts = batchService.checkBatchConflicts(db, {
      trainerId: tId,
      classTiming: class_timing,
      classroomLocation: classroom_location,
      mode: validMode
    });
    if (conflicts.length > 0 && !force) {
      return res.status(409).json({
        success: false,
        code: 'BATCH_SCHEDULE_CONFLICT',
        conflicts,
        message: conflicts.join(' ')
      });
    }

    const startStr = (start_date || course.start_date || batchService.getTodayIST()).slice(0, 10);
    const dDays = (duration_days !== undefined && duration_days !== '' && Number(duration_days) > 0)
      ? Math.max(1, parseInt(duration_days, 10) || 1)
      : (track ? track.duration_days : batchService.parseDurationDays(course.duration).duration_days);
    const endStr = end_date ? String(end_date).slice(0, 10) : batchService.calculateExpectedEndDate(startStr, dDays).expected_end_date;
    const finalCode = batch_code ? String(batch_code).trim().toUpperCase() : null;

    const bClassAvail = class_available === undefined || class_available === ''
      ? 1
      : ((class_available === 1 || class_available === '1' || class_available === true || class_available === 'true') ? 1 : 0);
    const bTrainerAvail = trainer_available_today === undefined || trainer_available_today === ''
      ? 1
      : ((trainer_available_today === 1 || trainer_available_today === '1' || trainer_available_today === true || trainer_available_today === 'true') ? 1 : 0);
    const bStatusNote = trainer_status_note !== undefined ? (String(trainer_status_note || '').trim() || null) : null;
    const bRequirements = normalizeBatchRequirements(requirements) || null;

    const ins = db.prepare(`
      INSERT INTO batches (
        batch_code, name, course_id, program_type, fee, duration_track_id, duration_days, trainer_id, trainer_name,
        mode, class_timing, classroom_location, schedule_days, start_date, end_date,
        max_students, status, class_available, trainer_available_today, trainer_status_note, requirements, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      finalCode,
      String(name).trim(),
      courseId,
      validProg,
      parsedFee,
      track ? track.id : null,
      dDays,
      tId,
      tName,
      validMode,
      class_timing ? String(class_timing).trim() : null,
      classroom_location ? String(classroom_location).trim() : null,
      batchService.normalizeScheduleDays(schedule_days) || (track ? track.schedule_days : 'Mon-Sat'),
      startStr,
      endStr,
      parseInt(max_students, 10) || 50,
      ['draft', 'upcoming', 'active', 'completed', 'archived'].includes(String(status || '').toLowerCase()) ? String(status).toLowerCase() : 'active',
      bClassAvail,
      bTrainerAvail,
      bStatusNote,
      bRequirements,
      req.user ? req.user.id : null
    );

    const created = db.prepare('SELECT * FROM batches WHERE id = ?').get(ins.lastInsertRowid);
    if (tId) {
      try {
        Notification.createTargeted({
          recipientUserId: tId,
          recipientRole: 'employee',
          actorUserId: req.user ? req.user.id : null,
          actorName: helpers.formatDisplayName(req.user.first_name, req.user.last_name, 'Admin'),
          eventType: 'mentor:assigned',
          title: 'Batch Assigned',
          message: `You were assigned as Mentor for "${course.title}" — ${created.name} (${startStr} to ${endStr}).`,
          targetUrl: '/employee/dashboard'
        });
      } catch (_) {}
    }

    flushDbToDisk();
    res.status(201).json({ success: true, message: 'Batch created successfully.', data: created });
  } catch (err) {
    logger.error('createBatch error:', err);
    res.status(500).json({ success: false, message: 'Failed to create batch: ' + err.message });
  }
};

exports.updateBatch = (req, res) => {
  try {
    const db = getDb();
    const batchId = parseInt(req.params.batchId, 10);
    const existing = db.prepare('SELECT * FROM batches WHERE id = ? AND deleted_at IS NULL').get(batchId);
    if (!existing) return res.status(404).json({ success: false, message: 'Batch not found.' });

    const {
      name, course_id, program_type, fee, duration_track_id, duration_days, trainer_id, trainer_name, mode, class_timing,
      classroom_location, schedule_days, start_date, end_date, max_students, status,
      requirements, propagate_to_students, force
    } = req.body;

    const nextCourseId = course_id ? parseInt(course_id, 10) : existing.course_id;
    const targetCourse = db.prepare('SELECT id, title, category FROM courses WHERE id = ? AND deleted_at IS NULL').get(nextCourseId);
    if (!targetCourse) {
      return res.status(404).json({ success: false, message: 'Selected course does not exist.' });
    }
    const nextProgramType = resolveBatchProgramType(
      program_type !== undefined ? program_type : existing.program_type,
      targetCourse.category
    );
    const nextFee = (fee !== undefined && fee !== '' && !isNaN(fee))
      ? Math.max(0, Number(fee))
      : Number(existing.fee || 0);

    const { trainerId: nextTrainerId, trainerName: nextTrainerName } = resolveBatchTrainer(
      db, trainer_id, trainer_name, existing.trainer_id, existing.trainer_name
    );

    const nextMode = mode && ['online', 'offline', 'hybrid'].includes(String(mode).toLowerCase()) ? String(mode).toLowerCase() : existing.mode;
    const nextTiming = class_timing !== undefined ? (class_timing || null) : existing.class_timing;
    const nextLocation = classroom_location !== undefined ? (classroom_location || null) : existing.classroom_location;

    const conflicts = batchService.checkBatchConflicts(db, {
      trainerId: nextTrainerId,
      classTiming: nextTiming,
      classroomLocation: nextLocation,
      mode: nextMode,
      excludeBatchId: batchId
    });
    if (conflicts.length > 0 && !force) {
      return res.status(409).json({ success: false, code: 'BATCH_SCHEDULE_CONFLICT', conflicts, message: conflicts.join(' ') });
    }

    const nextTrackId = duration_track_id !== undefined ? (duration_track_id ? parseInt(duration_track_id, 10) : null) : existing.duration_track_id;
    const nextStatus = status && ['draft', 'upcoming', 'active', 'completed', 'archived'].includes(String(status).toLowerCase()) ? String(status).toLowerCase() : existing.status;
    const normalizedSchDays = schedule_days ? (batchService.normalizeScheduleDays(schedule_days) || existing.schedule_days || 'Mon-Sat') : (existing.schedule_days || 'Mon-Sat');
    const timingChanged = Boolean(existing.class_timing && nextTiming && String(existing.class_timing).trim() !== String(nextTiming).trim());
    const nextClassAvailable = req.body.class_available !== undefined
      ? ((req.body.class_available === 1 || req.body.class_available === '1' || req.body.class_available === true || req.body.class_available === 'true') ? 1 : 0)
      : (existing.class_available !== undefined ? existing.class_available : 1);
    const nextTrainerAvailable = req.body.trainer_available_today !== undefined
      ? ((req.body.trainer_available_today === 1 || req.body.trainer_available_today === '1' || req.body.trainer_available_today === true || req.body.trainer_available_today === 'true') ? 1 : 0)
      : (existing.trainer_available_today !== undefined ? existing.trainer_available_today : 1);
    const nextStatusNote = req.body.trainer_status_note !== undefined ? (String(req.body.trainer_status_note || '').trim() || null) : existing.trainer_status_note;
    const nextStartStr = start_date ? String(start_date).slice(0, 10) : existing.start_date;
    const nextDurationDays = (duration_days !== undefined && duration_days !== '' && Number(duration_days) > 0)
      ? Math.max(1, parseInt(duration_days, 10) || 1)
      : (existing.duration_days || null);
    const durationChanged = Boolean(duration_days !== undefined && duration_days !== '' && Number(nextDurationDays) !== Number(existing.duration_days || 0));
    let nextEndStr = end_date ? String(end_date).slice(0, 10) : existing.end_date;
    if ((!end_date || String(end_date).trim() === '') && nextStartStr && nextDurationDays && (durationChanged || (start_date && nextStartStr !== existing.start_date))) {
      nextEndStr = batchService.calculateExpectedEndDate(nextStartStr, nextDurationDays).expected_end_date;
    }
    const datesChanged = Boolean((start_date && nextStartStr !== existing.start_date) || (nextEndStr && nextEndStr !== existing.end_date));
    const hasReqField = Object.prototype.hasOwnProperty.call(req.body || {}, 'requirements');
    const nextRequirements = hasReqField ? (normalizeBatchRequirements(requirements) || null) : (existing.requirements || null);
    const reqChanged = hasReqField && String(nextRequirements || '') !== String(existing.requirements || '');

    const batchStudents = db.prepare(`
      SELECT * FROM registrations
      WHERE batch_id = ? AND deleted_at IS NULL AND COALESCE(LOWER(status), '') NOT IN ('cancelled', 'dropped')
    `).all(batchId);
    const courseChanged = Number(nextCourseId) !== Number(existing.course_id);
    const programChanged = nextProgramType !== String(existing.program_type || '').toLowerCase();
    if (batchStudents.length > 0 && (courseChanged || programChanged)) {
      ensureNoDuplicateCourseForBatchStudents(db, batchStudents, nextCourseId, nextProgramType);
    }

    let impactedStudents = [];
    let updatedBatch = null;

    const tx = db.transaction(() => {
      db.prepare(`
        UPDATE batches
        SET name = COALESCE(?, name),
            course_id = ?,
            program_type = ?,
            fee = ?,
            duration_track_id = ?,
            duration_days = ?,
            trainer_id = ?,
            trainer_name = ?,
            mode = ?,
            class_timing = ?,
            prev_class_timing = ?,
            class_timing_changed_at = ?,
            classroom_location = ?,
            schedule_days = ?,
            start_date = COALESCE(?, start_date),
            end_date = COALESCE(?, end_date),
            max_students = COALESCE(?, max_students),
            status = ?,
            class_available = ?,
            trainer_available_today = ?,
            trainer_status_note = ?,
            requirements = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        name ? String(name).trim() : null,
        nextCourseId,
        nextProgramType,
        nextFee,
        nextTrackId,
        nextDurationDays,
        nextTrainerId,
        nextTrainerName,
        nextMode,
        nextTiming,
        timingChanged ? existing.class_timing : (existing.prev_class_timing || null),
        timingChanged ? new Date().toISOString() : (existing.class_timing_changed_at || null),
        nextLocation,
        normalizedSchDays,
        nextStartStr || null,
        nextEndStr || null,
        max_students !== undefined && max_students !== '' ? Math.max(2, parseInt(max_students, 10) || 2) : null,
        nextStatus,
        nextClassAvailable,
        nextTrainerAvailable,
        nextStatusNote,
        nextRequirements,
        batchId
      );

      updatedBatch = db.prepare('SELECT * FROM batches WHERE id = ?').get(batchId);

      if (propagate_to_students !== false) {
        impactedStudents = syncBatchAttributesToStudents(db, updatedBatch, {
          syncFee: req.body.sync_fee === true || req.body.sync_fee === 'true' || (fee !== undefined && Number(nextFee) !== Number(existing.fee || 0)),
          timingChanged,
          syncDates: datesChanged || durationChanged,
          durationChanged,
          courseChanged,
          programChanged,
          syncRequirements: hasReqField && (reqChanged || Boolean(nextRequirements))
        });
      }
    });
    tx();

    const mappedRegStatus = batchService.mapBatchStatusToRegStatus(updatedBatch.status, 'active');
    if (mappedRegStatus === 'completed') {
      for (const st of impactedStudents) {
        try {
          require('../../services/certificateService').evaluateAndRequestApproval(st.id, req.user ? req.user.id : null);
        } catch (_) {}
      }
    }

    const seenStu = new Set();
    for (const st of impactedStudents) {
      if (seenStu.has(st.student_id)) continue;
      seenStu.add(st.student_id);
      try {
        Notification.notifyStudentByDbId(st.student_id, {
          actorUserId: req.user ? req.user.id : null,
          actorName: 'Admin',
          eventType: 'batch:updated',
          title: 'Batch Details Updated',
          message: `Batch "${updatedBatch.name}" (${targetCourse.title}) updated — ${updatedBatch.mode.toUpperCase()}, ${updatedBatch.schedule_days || 'Mon-Sat'}${updatedBatch.class_timing ? `, ${updatedBatch.class_timing}` : ''}.`,
          targetUrl: `/student/courses/${st.id}`
        });
      } catch (_) {}
    }

    if (nextTrainerId && (nextTrainerId !== existing.trainer_id || courseChanged)) {
      try {
        Notification.createTargeted({
          recipientUserId: nextTrainerId,
          recipientRole: 'employee',
          actorUserId: req.user ? req.user.id : null,
          actorName: helpers.formatDisplayName(req.user.first_name, req.user.last_name, 'Admin'),
          eventType: 'mentor:assigned',
          title: 'Batch Schedule / Cohort Updated',
          message: `You are Mentor for batch "${updatedBatch.name}" (${targetCourse.title}).`,
          targetUrl: '/employee/dashboard'
        });
      } catch (_) {}
    }

    syncService.broadcast('batch:updated', {
      batchId,
      courseId: updatedBatch.course_id,
      name: updatedBatch.name,
      studentCount: impactedStudents.length,
      message: `Batch "${updatedBatch.name}" updated across ${impactedStudents.length} student(s).`
    });
    syncService.broadcast('offline_class:updated', {
      batchId,
      courseId: updatedBatch.course_id,
      title: updatedBatch.name,
      classTiming: updatedBatch.class_timing,
      mode: updatedBatch.mode
    });

    flushDbToDisk();
    res.json({
      success: true,
      message: `Batch "${updatedBatch.name}" updated and reflected across ${impactedStudents.length} assigned student(s).`,
      data: updatedBatch
    });
  } catch (err) {
    logger.error('updateBatch error:', err);
    res.status(err.statusCode || 500).json({ success: false, message: err.message || 'Failed to update batch.' });
  }
};

exports.deleteBatch = (req, res) => {
  try {
    const db = getDb();
    const batchId = parseInt(req.params.batchId, 10);
    const batch = db.prepare('SELECT id, name, course_id FROM batches WHERE id = ? AND deleted_at IS NULL').get(batchId);
    if (!batch) {
      return res.status(404).json({ success: false, message: 'Batch not found.' });
    }

    const assignedRegs = db.prepare(`
      SELECT id, student_id
      FROM registrations
      WHERE batch_id = ? AND deleted_at IS NULL
    `).all(batchId);

    const tx = db.transaction(() => {
      if (assignedRegs.length > 0) {
        db.prepare(`
          UPDATE registrations
          SET batch_id = NULL,
              batch_name = NULL,
              trainer_id = NULL,
              trainer_name = NULL,
              class_timing = NULL,
              classroom_location = NULL,
              confirmed_schedule_days = NULL,
              assignment_confirmed = 0,
              assignment_confirmed_at = NULL,
              updated_at = CURRENT_TIMESTAMP
          WHERE batch_id = ? AND deleted_at IS NULL
        `).run(batchId);
      }
      db.prepare('UPDATE batches SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(batchId);
    });
    tx();

    const seenStu = new Set();
    for (const r of assignedRegs) {
      if (seenStu.has(r.student_id)) continue;
      seenStu.add(r.student_id);
      try {
        Notification.notifyStudentByDbId(r.student_id, {
          actorUserId: req.user ? req.user.id : null,
          actorName: 'Admin',
          eventType: 'batch:updated',
          title: 'Batch Removed',
          message: `Batch "${batch.name}" was deleted by Admin. Your enrollment is now awaiting batch reassignment.`,
          targetUrl: `/student/courses/${r.id}`
        });
      } catch (_) {}
    }

    syncService.broadcast('batch:updated', {
      batchId,
      courseId: batch.course_id,
      name: batch.name,
      deleted: true,
      unassignedCount: assignedRegs.length,
      message: `Batch "${batch.name}" deleted${assignedRegs.length ? ` (${assignedRegs.length} student(s) unassigned)` : ''}.`
    });
    logAudit(req, {
      action: 'DELETE_BATCH',
      module: 'batches',
      entityType: 'batch',
      entityId: batchId,
      oldValues: { name: batch.name, unassigned_students: assignedRegs.length }
    });
    flushDbToDisk();
    res.json({
      success: true,
      unassignedCount: assignedRegs.length,
      message: assignedRegs.length > 0
        ? `Batch "${batch.name}" deleted and ${assignedRegs.length} student(s) unassigned.`
        : `Batch "${batch.name}" removed.`
    });
  } catch (err) {
    logger.error('deleteBatch error:', err);
    res.status(500).json({ success: false, message: 'Failed to delete batch.' });
  }
};

exports.assignRegistrationBatch = (req, res) => {
  try {
    const db = getDb();
    const regId = parseInt(req.params.id, 10);
    const result = batchService.confirmAndAssignEnrollment({
      db,
      registrationId: regId,
      payload: req.body || {},
      actorUser: req.user
    });
    logAudit(req, {
      action: 'ASSIGN_BATCH_ENROLLMENT',
      module: 'courses',
      entityType: 'registration',
      entityId: regId,
      newValues: req.body || {}
    });
    res.json({
      success: true,
      message: result.endCalc.needs_extension
        ? `Batch assigned! Individual end date extended to ${result.registration.end_date} so full ${result.registration.duration_days}-day duration is covered.`
        : 'Batch and mentor assigned cleanly!',
      data: result.registration,
      timelineNotice: result.endCalc
    });
  } catch (err) {
    logger.error('assignRegistrationBatch error:', err);
    res.status(err.statusCode || 500).json({ success: false, ...(err.code ? { code: err.code } : {}), message: err.message || 'Failed to assign batch.' });
  }
};

exports.updateCurriculum = (req, res) => {
  try {
    const db = getDb();
    const courseId = parseInt(req.params.id, 10);
    const existing = db.prepare('SELECT id FROM courses WHERE id = ? AND deleted_at IS NULL').get(courseId);
    if (!existing) return res.status(404).json({ success: false, message: 'Course not found.' });

    const { curriculum, skills, projects, learning_outcomes, tech_stack } = req.body;
    const toJson = (v) => (v === undefined ? undefined : (typeof v === 'string' ? v : JSON.stringify(v || [])));

    db.prepare(`
      UPDATE courses SET
        curriculum = COALESCE(?, curriculum),
        skills = COALESCE(?, skills),
        projects = COALESCE(?, projects),
        learning_outcomes = COALESCE(?, learning_outcomes),
        tech_stack = COALESCE(?, tech_stack),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      toJson(curriculum) ?? null,
      toJson(skills) ?? null,
      toJson(projects) ?? null,
      toJson(learning_outcomes) ?? null,
      toJson(tech_stack) ?? null,
      courseId
    );
    flushDbToDisk();
    res.json({ success: true, message: 'Course curriculum & deliverables updated.' });
  } catch (err) {
    logger.error('updateCurriculum error:', err);
    res.status(500).json({ success: false, message: 'Failed to update curriculum.' });
  }
};

exports.reviewProjectSubmission = (req, res) => {
  try {
    const db = getDb();
    const submissionId = parseInt(req.params.submissionId, 10);
    const sub = db.prepare(`
      SELECT ps.*, p.course_id, p.title AS project_title, c.title AS course_title,
             s.id AS stu_db_id, s.first_name, s.last_name
      FROM project_submissions ps
      JOIN projects p ON ps.project_id = p.id
      JOIN courses c ON p.course_id = c.id
      JOIN students s ON ps.student_id = s.id
      WHERE ps.id = ?
    `).get(submissionId);
    if (!sub) {
      return res.status(404).json({ success: false, message: 'Project submission not found.' });
    }

    const rawStatus = String(req.body.status || 'approved').trim().toLowerCase();
    const statusMap = { graded: 'approved', pending: 'under_review' };
    const mappedStatus = statusMap[rawStatus] || rawStatus;
    const nextStatus = ['submitted', 'under_review', 'approved', 'rejected', 'resubmit'].includes(mappedStatus) ? mappedStatus : 'approved';
    const parsedMarks = req.body.marks !== undefined && req.body.marks !== ''
      ? Math.max(0, Math.min(100, parseInt(req.body.marks, 10) || 0))
      : (nextStatus === 'approved' ? 100 : (sub.marks ?? null));
    const feedback = req.body.feedback !== undefined ? String(req.body.feedback || '').trim() : (sub.feedback || '');

    db.prepare(`
      UPDATE project_submissions
      SET status = ?,
          marks = ?,
          feedback = ?,
          reviewed_at = CURRENT_TIMESTAMP,
          reviewed_by = ?
      WHERE id = ?
    `).run(nextStatus, parsedMarks, feedback || null, req.user ? req.user.id : null, submissionId);

    const updated = db.prepare('SELECT * FROM project_submissions WHERE id = ?').get(submissionId);

    logAudit(req, {
      action: 'ADMIN_REVIEW_PROJECT_SUBMISSION',
      module: 'courses',
      entityType: 'project_submissions',
      entityId: submissionId,
      oldValues: { status: sub.status, marks: sub.marks },
      newValues: { status: nextStatus, marks: parsedMarks, feedback }
    });

    syncService.broadcast('project:reviewed', {
      submissionId,
      studentId: sub.stu_db_id,
      courseId: sub.course_id,
      status: nextStatus,
      marks: parsedMarks,
      message: `Admin marked project "${sub.title || sub.project_title}" as ${nextStatus.toUpperCase()}.`
    });

    Notification.notifyStudentByDbId(sub.stu_db_id, {
      actorUserId: req.user.id,
      actorName: 'Admin',
      eventType: 'project:reviewed',
      title: `Project ${nextStatus === 'rejected' ? 'Needs Revision' : 'Approved & Graded'}`,
      message: `Your capstone project for ${sub.course_title} was marked ${nextStatus.toUpperCase()}${parsedMarks !== null ? ` (${parsedMarks}/100)` : ''}.`,
      targetUrl: '/student/courses'
    });

    try {
      const regRow = db.prepare('SELECT id FROM registrations WHERE student_id = ? AND course_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1').get(sub.stu_db_id, sub.course_id);
      if (regRow) {
        require('../../services/certificateService').evaluateAndRequestApproval(regRow.id, req.user.id);
      }
    } catch (_) {}

    flushDbToDisk();
    return res.json({ success: true, message: `Project submission marked ${nextStatus}.`, data: updated });
  } catch (err) {
    logger.error('reviewProjectSubmission error:', err);
    return res.status(500).json({ success: false, message: 'Failed to review project submission.' });
  }
};

/**
 * POST /admin/batches/assign-bulk
 * Assigns selected students to an existing batch OR creates a new batch,
 * optionally applying per-student fee/date overrides while preserving independent durations and flagging late joiners.
 */
exports.assignBulkBatch = (req, res) => {
  try {
    const db = getDb();
    const {
      registration_ids,
      batch_id,
      create_batch,
      overrides = {},
      default_fee,
      align_to_batch_end = false,
      force = false,
      reassign_existing = false
    } = req.body || {};
    const allowReassignExisting = Boolean(reassign_existing || (create_batch && create_batch.reassign_existing));
    const preserveStudentCourses = Boolean(
      req.body && (req.body.preserve_student_courses || (create_batch && create_batch.preserve_student_courses))
    );

    const regIds = Array.isArray(registration_ids)
      ? [...new Set(registration_ids.map(x => parseInt(x, 10)).filter(n => Number.isFinite(n) && n > 0))]
      : [];
    if (!regIds.length) {
      return res.status(400).json({ success: false, message: 'Select at least one student enrollment.' });
    }

    const placeholders = regIds.map(() => '?').join(',');
    const regs = db.prepare(`
      SELECT r.*, s.student_id AS student_code, s.first_name, s.last_name,
             c.title AS course_title, c.category AS course_category
      FROM registrations r
      JOIN students s ON r.student_id = s.id
      JOIN courses c ON r.course_id = c.id
      WHERE r.id IN (${placeholders}) AND r.deleted_at IS NULL AND s.deleted_at IS NULL
    `).all(...regIds);
    if (!regs.length) {
      return res.status(404).json({ success: false, message: 'No valid student enrollments found.' });
    }

    let targetBatch = null;
    if (batch_id) {
      targetBatch = db.prepare('SELECT * FROM batches WHERE id = ? AND deleted_at IS NULL').get(parseInt(batch_id, 10));
      if (!targetBatch) {
        return res.status(404).json({ success: false, message: 'Target batch not found.' });
      }
      if (!allowReassignExisting) {
        for (const r of regs) {
          batchService.assertEnrollmentNotInOtherBatch(db, r, targetBatch.id, preserveStudentCourses ? r.course_id : targetBatch.course_id);
        }
      }
      if (!preserveStudentCourses) {
        ensureNoDuplicateCourseForBatchStudents(
          db,
          regs,
          targetBatch.course_id,
          resolveBatchProgramType(targetBatch.program_type)
        );
      }
    } else if (create_batch && create_batch.name && String(create_batch.name).trim()) {
      const distinctStudents = new Set(regs.map(r => r.student_id));
      if (regs.length < 2 || distinctStudents.size < 2) {
        return res.status(400).json({
          success: false,
          message: 'Please select at least 2 student enrollments (from 2+ distinct students) to create a batch.'
        });
      }

      const courseIdForBatch = parseInt(create_batch.course_id || regs[0].course_id, 10);
      const batchCourse = db.prepare('SELECT id, title, category, duration FROM courses WHERE id = ? AND deleted_at IS NULL').get(courseIdForBatch);
      if (!batchCourse) {
        return res.status(404).json({ success: false, message: 'Selected course for batch not found.' });
      }
      const batchProgramType = resolveBatchProgramType(create_batch.program_type, batchCourse.category);

      // Single-batch lock unless explicitly reassigning existing batched students
      if (!allowReassignExisting) {
        for (const r of regs) {
          batchService.assertEnrollmentNotInOtherBatch(db, r, null, preserveStudentCourses ? r.course_id : courseIdForBatch);
        }
      }
      if (!preserveStudentCourses) {
        ensureNoDuplicateCourseForBatchStudents(db, regs, courseIdForBatch, batchProgramType);
      }

      const { trainerId: tId, trainerName: tName } = resolveBatchTrainer(db, create_batch.trainer_id, create_batch.trainer_name);
      const validMode = ['online', 'offline', 'hybrid'].includes(String(create_batch.mode || '').toLowerCase())
        ? String(create_batch.mode).toLowerCase()
        : (regs[0].mode || 'online');
      const conflicts = batchService.checkBatchConflicts(db, {
        trainerId: tId,
        classTiming: create_batch.class_timing,
        classroomLocation: create_batch.classroom_location,
        mode: validMode
      });
      if (conflicts.length > 0 && !force) {
        return res.status(409).json({ success: false, code: 'BATCH_SCHEDULE_CONFLICT', conflicts, message: conflicts.join(' ') });
      }
      const bStart = (create_batch.start_date || batchService.getTodayIST()).slice(0, 10);
      const bDurationDays = (create_batch.duration_days !== undefined && create_batch.duration_days !== '' && Number(create_batch.duration_days) > 0)
        ? Math.max(1, parseInt(create_batch.duration_days, 10) || 1)
        : (regs[0].duration_days || batchService.parseDurationDays(batchCourse.duration || '30 Days').duration_days || 30);
      const bEnd = create_batch.end_date ? String(create_batch.end_date).slice(0, 10) : batchService.calculateExpectedEndDate(bStart, bDurationDays).expected_end_date;
      const bCode = create_batch.batch_code ? String(create_batch.batch_code).trim().toUpperCase() : null;
      const bSchedule = batchService.normalizeScheduleDays(create_batch.schedule_days) || 'Mon-Sat';
      const bFee = create_batch.fee !== undefined && create_batch.fee !== '' && !isNaN(create_batch.fee)
        ? Math.max(0, Number(create_batch.fee))
        : (default_fee !== undefined && default_fee !== '' && !isNaN(default_fee) ? Math.max(0, Number(default_fee)) : 0);
      const bStatus = ['draft', 'upcoming', 'active', 'completed', 'archived'].includes(String(create_batch.status || '').toLowerCase())
        ? String(create_batch.status).toLowerCase()
        : 'active';
      const bClassAvail = create_batch.class_available === undefined || create_batch.class_available === ''
        ? 1
        : ((create_batch.class_available === 1 || create_batch.class_available === '1' || create_batch.class_available === true || create_batch.class_available === 'true') ? 1 : 0);
      const bTrainerAvail = create_batch.trainer_available_today === undefined || create_batch.trainer_available_today === ''
        ? 1
        : ((create_batch.trainer_available_today === 1 || create_batch.trainer_available_today === '1' || create_batch.trainer_available_today === true || create_batch.trainer_available_today === 'true') ? 1 : 0);
      const bStatusNote = create_batch.trainer_status_note !== undefined ? (String(create_batch.trainer_status_note || '').trim() || null) : null;
      const bRequirements = normalizeBatchRequirements(create_batch.requirements) || null;

      const parsedMaxStudents = (create_batch.max_students !== undefined && create_batch.max_students !== '')
        ? parseInt(create_batch.max_students, 10)
        : 50;
      if (!Number.isFinite(parsedMaxStudents) || parsedMaxStudents < 2) {
        return res.status(400).json({ success: false, message: 'Max Students must be at least 2.' });
      }
      if (regs.length > parsedMaxStudents) {
        return res.status(409).json({
          success: false,
          code: 'BATCH_CAPACITY_EXCEEDED',
          message: `Selected ${regs.length} student(s) exceed Max Students (${parsedMaxStudents}).`
        });
      }

      const ins = db.prepare(`
        INSERT INTO batches (
          batch_code, name, course_id, program_type, fee, duration_track_id, duration_days, trainer_id, trainer_name,
          mode, class_timing, classroom_location, schedule_days, start_date, end_date,
          max_students, status, class_available, trainer_available_today, trainer_status_note, requirements, created_by
        ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        bCode,
        String(create_batch.name).trim(),
        courseIdForBatch,
        batchProgramType,
        bFee,
        bDurationDays,
        tId,
        tName,
        validMode,
        create_batch.class_timing ? String(create_batch.class_timing).trim() : null,
        create_batch.classroom_location ? String(create_batch.classroom_location).trim() : null,
        bSchedule,
        bStart,
        bEnd,
        parsedMaxStudents,
        bStatus,
        bClassAvail,
        bTrainerAvail,
        bStatusNote,
        bRequirements,
        req.user ? req.user.id : null
      );
      targetBatch = db.prepare('SELECT * FROM batches WHERE id = ?').get(ins.lastInsertRowid);
    }

    if (targetBatch && !force) {
      const existingInBatch = db.prepare(`
        SELECT COUNT(*) AS c FROM registrations
        WHERE batch_id = ? AND deleted_at IS NULL AND COALESCE(LOWER(status), '') != 'cancelled'
          AND id NOT IN (${placeholders})
      `).get(targetBatch.id, ...regIds);
      const maxCap = Number(targetBatch.max_students || 50);
      if ((Number(existingInBatch ? existingInBatch.c : 0) + regs.length) > maxCap) {
        return res.status(409).json({
          success: false,
          code: 'BATCH_CAPACITY_EXCEEDED',
          message: `Batch "${targetBatch.name}" capacity (${maxCap}) would be exceeded by assigning ${regs.length} students.`
        });
      }
    }

    const results = [];
    const lateJoiners = [];

    const tx = db.transaction(() => {
      const targetMappedStatus = targetBatch
        ? batchService.mapBatchStatusToRegStatus(targetBatch.status, 'active')
        : undefined;
      for (const r of regs) {
        const studentOv = (overrides && (overrides[r.id] || overrides[String(r.id)])) || {};
        const assignPayload = {
          batch_id: targetBatch ? targetBatch.id : (req.body.batch_id || r.batch_id || null),
          course_id: (targetBatch && !preserveStudentCourses) ? targetBatch.course_id : r.course_id,
          program_type: (targetBatch && !preserveStudentCourses) ? resolveBatchProgramType(targetBatch.program_type) : r.program_type,
          sync_course: Boolean(targetBatch && !preserveStudentCourses),
          allow_batch_transfer: allowReassignExisting,
          trainer_id: req.body.trainer_id !== undefined ? req.body.trainer_id : (targetBatch ? targetBatch.trainer_id : undefined),
          trainer_name: req.body.trainer_name !== undefined ? req.body.trainer_name : (targetBatch ? targetBatch.trainer_name : undefined),
          class_timing: req.body.class_timing !== undefined ? req.body.class_timing : (targetBatch ? targetBatch.class_timing : undefined),
          classroom_location: req.body.classroom_location !== undefined ? req.body.classroom_location : (targetBatch ? targetBatch.classroom_location : undefined),
          schedule_days: req.body.schedule_days !== undefined ? req.body.schedule_days : (targetBatch ? targetBatch.schedule_days : undefined),
          start_date: studentOv.start_date || (targetBatch && targetBatch.start_date ? targetBatch.start_date : r.start_date),
          end_date: studentOv.end_date || (targetBatch && targetBatch.end_date ? targetBatch.end_date : undefined),
          duration_track_id: targetBatch && targetBatch.duration_track_id ? targetBatch.duration_track_id : undefined,
          duration_days: studentOv.duration_days || (targetBatch && targetBatch.duration_days ? targetBatch.duration_days : r.duration_days),
          mode: studentOv.mode || (targetBatch ? targetBatch.mode : r.mode),
          class_available: targetBatch && targetBatch.class_available !== undefined ? targetBatch.class_available : undefined,
          requirements: studentOv.requirements !== undefined
            ? normalizeBatchRequirements(studentOv.requirements)
            : (req.body.requirements !== undefined
                ? normalizeBatchRequirements(req.body.requirements)
                : (targetBatch && targetBatch.requirements && String(targetBatch.requirements).trim()
                    ? String(targetBatch.requirements).trim()
                    : undefined)),
          status: targetMappedStatus,
          align_to_batch_end: Boolean(align_to_batch_end),
          skipFlush: true
        };

        const out = batchService.confirmAndAssignEnrollment({
          db,
          registrationId: r.id,
          payload: assignPayload,
          actorUser: req.user
        });

        const batchLevelFee = (targetBatch && targetBatch.fee !== undefined && targetBatch.fee !== null)
          ? Number(targetBatch.fee)
          : null;
        const suppliedFee = studentOv.total_amount !== undefined && studentOv.total_amount !== ''
          ? Number(studentOv.total_amount)
          : (default_fee !== undefined && default_fee !== '' && default_fee !== null
              ? Number(default_fee)
              : batchLevelFee);
        if (suppliedFee !== null && Number.isFinite(suppliedFee) && suppliedFee >= 0) {
          const paidVal = Number(out.registration.paid_amount || 0);
          const newBal = Math.max(0, Number((suppliedFee - paidVal).toFixed(2)));
          db.prepare('UPDATE registrations SET total_amount = ?, balance_amount = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
            .run(suppliedFee, newBal, r.id);
        }

        if (out.endCalc && out.endCalc.late_joiner) {
          lateJoiners.push({
            registrationId: r.id,
            regCode: r.registration_id,
            studentStartDate: out.endCalc.start_date,
            individualEndDate: out.registration.end_date,
            batchEndDate: out.endCalc.batch_end_date,
            needsExtension: out.endCalc.needs_extension
          });
        }
        results.push(r.id);
      }
    });
    tx();

    if (targetBatch) {
      syncService.broadcast(create_batch ? 'batch:created' : 'batch:updated', {
        batchId: targetBatch.id,
        name: targetBatch.name,
        courseId: targetBatch.course_id,
        assignedCount: results.length
      });
      if (targetBatch.fee !== undefined && targetBatch.fee !== null) {
        syncService.broadcast('payment:updated', {
          batchId: targetBatch.id,
          courseId: targetBatch.course_id,
          totalAmount: Number(targetBatch.fee || 0),
          message: `Batch "${targetBatch.name}" total fee applied.`
        });
      }
    }

    logAudit(req, {
      action: 'BULK_ASSIGN_BATCH',
      module: 'courses',
      entityType: 'batch',
      entityId: targetBatch ? targetBatch.id : 0,
      newValues: { registration_ids: results, batch_id: targetBatch ? targetBatch.id : null, late_joiners: lateJoiners.length }
    });
    flushDbToDisk();

    return res.json({
      success: true,
      message: `${results.length} enrollment(s) assigned${targetBatch ? ` to ${targetBatch.name}` : ''}.${lateJoiners.length ? ` ${lateJoiners.length} late joiner(s) retained individual end dates.` : ''}`,
      assignedCount: results.length,
      batch: targetBatch,
      lateJoiners
    });
  } catch (err) {
    logger.error('assignBulkBatch error:', err);
    return res.status(err.statusCode || 500).json({ success: false, ...(err.code ? { code: err.code } : {}), message: err.message || 'Bulk assignment failed.' });
  }
};

exports.listBatchStudents = (req, res) => {
  try {
    const db = getDb();
    const batchId = parseInt(req.params.batchId, 10);
    const data = loadBatchWithStudents(db, batchId);
    if (!data) {
      return res.status(404).json({ success: false, message: 'Batch not found.' });
    }
    const eligibleEnrollments = db.prepare(`
      SELECT r.id, r.registration_id, r.student_id, r.course_id,
             LOWER(COALESCE(NULLIF(TRIM(r.program_type), ''), c.category, 'training')) AS program_type,
             r.mode, r.status, r.total_amount,
             s.student_id AS student_code, s.first_name, s.last_name, s.email, s.phone,
             c.title AS course_title
      FROM registrations r
      JOIN students s ON r.student_id = s.id
      JOIN courses c ON r.course_id = c.id
      WHERE r.deleted_at IS NULL AND s.deleted_at IS NULL
        AND COALESCE(LOWER(r.status), '') NOT IN ('cancelled', 'dropped')
        AND r.batch_id IS NULL
      ORDER BY r.created_at DESC, r.id DESC
    `).all() || [];

    return res.json({ success: true, data: { ...data, eligibleEnrollments } });
  } catch (err) {
    logger.error('listBatchStudents error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load batch students.' });
  }
};

exports.addStudentsToBatch = (req, res) => {
  req.body = {
    ...(req.body || {}),
    batch_id: parseInt(req.params.batchId, 10)
  };
  return exports.assignBulkBatch(req, res);
};

exports.removeStudentFromBatch = (req, res) => {
  try {
    const db = getDb();
    const batchId = parseInt(req.params.batchId, 10);
    const regId = parseInt(req.params.registrationId, 10);

    const batch = db.prepare('SELECT id, name FROM batches WHERE id = ? AND deleted_at IS NULL').get(batchId);
    if (!batch) {
      return res.status(404).json({ success: false, message: 'Batch not found.' });
    }

    const reg = db.prepare(`
      SELECT r.*, s.first_name, s.last_name, s.student_id AS student_code
      FROM registrations r
      JOIN students s ON r.student_id = s.id
      WHERE r.id = ? AND r.batch_id = ? AND r.deleted_at IS NULL
    `).get(regId, batchId);
    if (!reg) {
      return res.status(404).json({ success: false, message: 'Student enrollment is not currently assigned to this batch.' });
    }

    db.prepare(`
      UPDATE registrations
      SET batch_id = NULL,
          batch_name = NULL,
          trainer_id = NULL,
          trainer_name = NULL,
          class_timing = NULL,
          classroom_location = NULL,
          confirmed_schedule_days = NULL,
          assignment_confirmed = 0,
          assignment_confirmed_at = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND batch_id = ?
    `).run(regId, batchId);

    const stuName = helpers.formatDisplayName(reg.first_name, reg.last_name, reg.student_code);
    try {
      Notification.notifyStudentByDbId(reg.student_id, {
        actorUserId: req.user ? req.user.id : null,
        actorName: 'Admin',
        eventType: 'batch:updated',
        title: 'Batch Assignment Removed',
        message: `Your enrollment was removed from batch "${batch.name}".`,
        targetUrl: `/student/courses/${reg.id}`
      });
    } catch (_) {}

    syncService.broadcast('batch:updated', {
      batchId,
      registrationId: regId,
      removed: true,
      message: `${stuName} removed from batch "${batch.name}".`
    });
    logAudit(req, {
      action: 'REMOVE_STUDENT_FROM_BATCH',
      module: 'batches',
      entityType: 'registration',
      entityId: regId,
      oldValues: { batch_id: batchId, batch_name: batch.name }
    });
    flushDbToDisk();

    return res.json({
      success: true,
      message: `${stuName} removed from batch "${batch.name}" and can now be assigned to another batch.`
    });
  } catch (err) {
    logger.error('removeStudentFromBatch error:', err);
    return res.status(500).json({ success: false, message: 'Failed to remove student from batch.' });
  }
};

exports.updateBatchStudentFee = (req, res) => {
  try {
    const db = getDb();
    const roleLow = String((req.user && req.user.role) || '').toLowerCase();
    if (!['admin', 'super_admin'].includes(roleLow)) {
      return res.status(403).json({ success: false, message: 'Forbidden: Only admins can update student fees or payments.' });
    }

    const batchId = parseInt(req.params.batchId, 10);
    const regId = parseInt(req.params.registrationId, 10);
    if (!batchId || !regId) {
      return res.status(400).json({ success: false, message: 'Invalid batch or student registration ID.' });
    }

    const batch = db.prepare('SELECT id, name, fee FROM batches WHERE id = ? AND deleted_at IS NULL').get(batchId);
    if (!batch) {
      return res.status(404).json({ success: false, message: 'Batch not found.' });
    }

    const reg = db.prepare(`
      SELECT r.*, s.first_name, s.last_name, s.email, s.student_id AS stu_code, c.title AS course_title
      FROM registrations r
      JOIN students s ON r.student_id = s.id
      JOIN courses c ON r.course_id = c.id
      WHERE r.id = ? AND r.deleted_at IS NULL
    `).get(regId);

    if (!reg || Number(reg.batch_id) !== batchId) {
      return res.status(404).json({ success: false, message: 'Student enrollment is not in this batch.' });
    }

    const oldTotal = Number(reg.total_amount || 0);
    const oldPaid = Number(reg.paid_amount || 0);
    const oldBalance = Number(reg.balance_amount !== undefined && reg.balance_amount !== null ? reg.balance_amount : Math.max(0, oldTotal - oldPaid));

    // Lock Update Fee once the student has paid all fees
    if (oldTotal > 0 && (oldPaid >= oldTotal || oldBalance <= 0)) {
      return res.status(400).json({
        success: false,
        code: 'FEE_ALREADY_SETTLED',
        message: 'Update Fee is not accessible because this student has already paid all fees.'
      });
    }

    const nextTotal = (req.body.total_amount !== undefined && req.body.total_amount !== '')
      ? Number(req.body.total_amount)
      : oldTotal;
    if (!Number.isFinite(nextTotal) || nextTotal < 0) {
      return res.status(400).json({ success: false, message: 'Total fee must be a valid non-negative number.' });
    }

    const addPaymentAmt = (req.body.add_payment_amount !== undefined && req.body.add_payment_amount !== '')
      ? Number(req.body.add_payment_amount)
      : 0;
    if (!Number.isFinite(addPaymentAmt) || addPaymentAmt < 0) {
      return res.status(400).json({ success: false, message: 'Additional payment amount cannot be negative.' });
    }

    let nextPaid = oldPaid + addPaymentAmt;
    if (req.body.paid_amount !== undefined && req.body.paid_amount !== '' && addPaymentAmt === 0) {
      const explicitPaid = Number(req.body.paid_amount);
      if (!Number.isFinite(explicitPaid) || explicitPaid < 0) {
        return res.status(400).json({ success: false, message: 'Paid amount must be a valid non-negative number.' });
      }
      nextPaid = explicitPaid;
    }

    // Student paid amount must never exceed fixed course fee
    if (nextPaid > nextTotal) {
      return res.status(400).json({
        success: false,
        code: 'PAYMENT_EXCEEDS_FIXED_FEE',
        message: `Paid amount (₹${nextPaid.toLocaleString('en-IN')}) cannot exceed the student's fixed course fee (₹${nextTotal.toLocaleString('en-IN')}).`
      });
    }

    const nextBalance = Math.max(0, Number((nextTotal - nextPaid).toFixed(2)));
    const nextPaymentStatus = nextBalance <= 0 && nextTotal > 0 ? 'paid' : (nextPaid > 0 ? 'partial' : 'pending');
    const rawMethod = String(req.body.payment_method || 'upi').trim().toLowerCase();
    const paymentMethod = ['cash', 'upi', 'card', 'bank_transfer', 'netbanking', 'online'].includes(rawMethod) ? rawMethod : 'upi';
    const paymentNotes = String(req.body.payment_notes || req.body.reason || '').trim();
    const transactionIdInput = String(req.body.transaction_id || '').trim();
    const actorName = `${(req.user && req.user.first_name) || 'Admin'} ${(req.user && req.user.last_name) || ''}`.trim() || 'Admin';

    db.prepare(`
      UPDATE registrations
      SET total_amount = ?,
          paid_amount = ?,
          balance_amount = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(nextTotal, nextPaid, nextBalance, regId);

    const deltaPaid = Number((nextPaid - oldPaid).toFixed(2));
    let ledgerPaymentId = null;
    if (Math.abs(deltaPaid) > 0.001) {
      const prefix = deltaPaid < 0 ? 'ADJ-' : 'PAY-';
      const payCode = prefix + Date.now().toString().slice(-6) + Math.floor(10 + Math.random() * 89);
      const txnId = transactionIdInput || `ADM-B${batchId}-${String(reg.registration_id || reg.id).replace(/[^A-Z0-9]/gi, '').slice(-5)}-${Date.now().toString().slice(-4)}`;
      const payType = deltaPaid < 0 ? 'refund' : (nextBalance <= 0 && nextTotal > 0 ? 'full' : (oldPaid > 0 ? 'balance' : 'advance'));
      const entryType = deltaPaid < 0 ? 'adjustment' : 'payment';
      const defaultReason = deltaPaid < 0
        ? `Admin batch payment adjustment (${oldPaid} -> ${nextPaid})`
        : `Recorded by Admin within batch "${batch.name}"`;
      const payStmt = db.prepare(`
        INSERT INTO payments (
          payment_id, registration_id, student_id, amount, gst_amount, total_amount,
          payment_method, payment_type, transaction_id, status, notes, paid_at,
          verified_by, verified_by_name, verified_at, entry_type, reason, created_by
        ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, 'completed', ?, CURRENT_TIMESTAMP, ?, ?, CURRENT_TIMESTAMP, ?, ?, ?)
      `).run(
        payCode,
        regId,
        reg.student_id,
        deltaPaid,
        deltaPaid,
        paymentMethod,
        payType,
        txnId,
        paymentNotes || defaultReason,
        req.user ? req.user.id : null,
        actorName,
        entryType,
        paymentNotes || defaultReason,
        req.user ? req.user.id : null
      );
      ledgerPaymentId = payStmt.lastInsertRowid;
    }

    const updated = db.prepare(`
      SELECT r.id, r.registration_id, r.student_id, r.course_id, r.batch_id, r.batch_name,
             r.total_amount, r.paid_amount, r.balance_amount, r.status,
             s.first_name, s.last_name, s.email, s.student_id AS stu_code
      FROM registrations r
      JOIN students s ON r.student_id = s.id
      WHERE r.id = ?
    `).get(regId);

    const stuName = `${reg.first_name || ''} ${reg.last_name || ''}`.trim() || reg.email;

    logAudit(req, {
      action: 'BATCH_STUDENT_FEE_UPDATED',
      module: 'courses',
      entityType: 'registration',
      entityId: regId,
      oldValues: { batch_id: batchId, total_amount: oldTotal, paid_amount: oldPaid, balance_amount: oldBalance },
      newValues: { batch_id: batchId, total_amount: nextTotal, paid_amount: nextPaid, balance_amount: nextBalance, ledger_payment_id: ledgerPaymentId, notes: paymentNotes || null }
    });

    try {
      Notification.notifyStudentByDbId(reg.student_id, {
        actorUserId: req.user ? req.user.id : null,
        actorName: 'Admin',
        eventType: 'payment:updated',
        title: `Fee Updated — ${reg.course_title}`,
        message: `Admin updated your ${reg.course_title} (${batch.name}) fee summary: Total ₹${nextTotal.toLocaleString('en-IN')}, Paid ₹${nextPaid.toLocaleString('en-IN')}, Balance ₹${nextBalance.toLocaleString('en-IN')}.`,
        targetUrl: '/student/payments'
      });
    } catch (_) {}

    syncService.broadcast('payment:updated', {
      registrationId: regId,
      studentId: reg.student_id,
      batchId,
      courseId: reg.course_id,
      totalAmount: nextTotal,
      paidAmount: nextPaid,
      balanceAmount: nextBalance,
      paymentStatus: nextPaymentStatus,
      message: `${stuName}'s fee updated: Total ₹${nextTotal}, Paid ₹${nextPaid}, Balance ₹${nextBalance}.`
    });
    syncService.broadcast('batch:updated', {
      batchId,
      registrationId: regId,
      studentId: reg.student_id,
      message: `Student fee updated inside batch "${batch.name}".`
    });

    flushDbToDisk();
    return res.json({
      success: true,
      message: `Fee updated for ${stuName}: Total ₹${nextTotal.toLocaleString('en-IN')}, Paid ₹${nextPaid.toLocaleString('en-IN')}, Balance ₹${nextBalance.toLocaleString('en-IN')}.`,
      data: updated
    });
  } catch (err) {
    logger.error('updateBatchStudentFee error:', err);
    return res.status(500).json({ success: false, message: 'Failed to update student fee.' });
  }
};

exports.updateBatchTodayClass = (req, res) => {
  try {
    const db = getDb();
    const batchId = parseInt(req.params.batchId, 10);
    const existing = db.prepare('SELECT * FROM batches WHERE id = ? AND deleted_at IS NULL').get(batchId);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Batch not found.' });
    }

    const val = req.body.class_available !== undefined ? req.body.class_available : req.body.is_open_today;
    const classAvailable = (val === 1 || val === '1' || val === true || val === 'true' || val === 'on') ? 1 : 0;
    const tVal = req.body.trainer_available_today;
    const trainerAvailable = tVal !== undefined
      ? ((tVal === 1 || tVal === '1' || tVal === true || tVal === 'true' || tVal === 'on') ? 1 : 0)
      : (existing.trainer_available_today !== undefined && existing.trainer_available_today !== null ? existing.trainer_available_today : classAvailable);
    const statusNote = req.body.note !== undefined ? String(req.body.note || '').trim() : existing.trainer_status_note;

    db.prepare(`
      UPDATE batches
      SET class_available = ?,
          trainer_available_today = ?,
          trainer_status_note = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(classAvailable, trainerAvailable, statusNote || null, batchId);

    const updated = db.prepare('SELECT * FROM batches WHERE id = ?').get(batchId);

    const enrolledRows = db.prepare(`
      SELECT DISTINCT student_id FROM registrations
      WHERE batch_id = ? AND deleted_at IS NULL AND COALESCE(LOWER(status), '') NOT IN ('cancelled', 'dropped')
    `).all(batchId);

    syncService.broadcast('offline_class:updated', {
      batchId,
      courseId: existing.course_id,
      title: existing.name,
      classAvailable: classAvailable === 1,
      trainerAvailableToday: trainerAvailable === 1,
      message: `Batch ${existing.name}: Class status set to ${classAvailable === 1 ? 'ON' : 'OFF'}.`
    });

    for (const row of enrolledRows) {
      try {
        Notification.notifyStudentByDbId(row.student_id, {
          actorUserId: req.user ? req.user.id : null,
          actorName: 'Admin',
          eventType: 'offline_class:updated',
          title: `Batch Class ${classAvailable === 1 ? 'Available' : 'Unavailable'}`,
          message: `${existing.name}: Session availability changed to ${classAvailable === 1 ? 'Class Available' : 'Class OFF / Paused'}${statusNote ? ` — ${statusNote}` : ''}.`,
          targetUrl: '/student/dashboard'
        });
      } catch (_) {}
    }

    flushDbToDisk();
    return res.json({ success: true, message: `Batch availability updated to ${classAvailable === 1 ? 'ON' : 'OFF'}.`, data: updated });
  } catch (err) {
    logger.error('updateBatchTodayClass error:', err);
    return res.status(500).json({ success: false, message: 'Failed to update batch class availability.' });
  }
};

exports.listScheduleOverrides = (req, res) => {
  try {
    const db = getDb();
    const rows = db.prepare(`
      SELECT o.*, b.name AS batch_name, c.title AS course_title
      FROM class_schedule_overrides o
      LEFT JOIN batches b ON o.batch_id = b.id
      LEFT JOIN courses c ON o.course_id = c.id
      ORDER BY DATE(o.override_date) DESC, o.id DESC
      LIMIT 100
    `).all() || [];
    return res.json({ success: true, data: rows });
  } catch (err) {
    logger.error('listScheduleOverrides error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load schedule overrides.' });
  }
};

exports.upsertScheduleOverride = (req, res) => {
  try {
    const db = getDb();
    const {
      scope_type = 'batch',
      scope_id,
      batch_id,
      course_id,
      override_date,
      override_type = 'time_change',
      class_timing,
      classroom_location,
      is_holiday,
      class_available,
      trainer_available_today,
      note
    } = req.body || {};

    const cleanScopeType = ['course', 'batch', 'registration'].includes(String(scope_type).toLowerCase()) ? String(scope_type).toLowerCase() : 'batch';
    const cleanScopeId = parseInt(scope_id || (cleanScopeType === 'batch' ? batch_id : course_id), 10);
    const cleanDate = String(override_date || '').slice(0, 10);
    if (!Number.isFinite(cleanScopeId) || cleanScopeId <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      return res.status(400).json({ success: false, message: 'Valid target scope ID and override date (YYYY-MM-DD) are required.' });
    }

    const cleanType = ['time_change', 'holiday', 'cancelled', 'rescheduled'].includes(String(override_type).toLowerCase())
      ? String(override_type).toLowerCase()
      : 'time_change';
    const holidayFlag = (cleanType === 'holiday' || is_holiday === 1 || is_holiday === true || is_holiday === '1' || is_holiday === 'true') ? 1 : 0;
    const cAvailFlag = holidayFlag || cleanType === 'cancelled'
      ? 0
      : (class_available !== undefined ? ((class_available === 1 || class_available === true || class_available === '1') ? 1 : 0) : 1);
    const tAvailFlag = holidayFlag || cleanType === 'cancelled'
      ? 0
      : (trainer_available_today !== undefined ? ((trainer_available_today === 1 || trainer_available_today === true || trainer_available_today === '1') ? 1 : 0) : 1);

    let resolvedCourseId = course_id ? parseInt(course_id, 10) : null;
    let resolvedBatchId = batch_id ? parseInt(batch_id, 10) : (cleanScopeType === 'batch' ? cleanScopeId : null);
    if (cleanScopeType === 'course' && !resolvedCourseId) resolvedCourseId = cleanScopeId;
    if (cleanScopeType === 'batch' && !resolvedCourseId) {
      const bRow = db.prepare('SELECT course_id FROM batches WHERE id = ?').get(cleanScopeId);
      if (bRow) resolvedCourseId = bRow.course_id;
    } else if (cleanScopeType === 'registration') {
      const rRow = db.prepare('SELECT course_id, batch_id FROM registrations WHERE id = ?').get(cleanScopeId);
      if (rRow) {
        resolvedCourseId = resolvedCourseId || rRow.course_id;
        resolvedBatchId = resolvedBatchId || rRow.batch_id;
      }
    }

    db.prepare(`
      INSERT INTO class_schedule_overrides (
        scope_type, scope_id, course_id, batch_id, override_date, override_type,
        class_timing, classroom_location, is_holiday, class_available, trainer_available_today, note, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(scope_type, scope_id, override_date) DO UPDATE SET
        course_id = excluded.course_id,
        batch_id = excluded.batch_id,
        override_type = excluded.override_type,
        class_timing = excluded.class_timing,
        classroom_location = excluded.classroom_location,
        is_holiday = excluded.is_holiday,
        class_available = excluded.class_available,
        trainer_available_today = excluded.trainer_available_today,
        note = excluded.note,
        updated_at = CURRENT_TIMESTAMP
    `).run(
      cleanScopeType,
      cleanScopeId,
      resolvedCourseId,
      resolvedBatchId,
      cleanDate,
      cleanType,
      class_timing ? String(class_timing).trim() : null,
      classroom_location ? String(classroom_location).trim() : null,
      holidayFlag,
      cAvailFlag,
      tAvailFlag,
      note ? String(note).trim() : null,
      req.user ? req.user.id : null
    );

    const saved = db.prepare('SELECT * FROM class_schedule_overrides WHERE scope_type = ? AND scope_id = ? AND override_date = ?')
      .get(cleanScopeType, cleanScopeId, cleanDate);

    // Notify impacted students cleanly
    let impactedRegs = [];
    if (cleanScopeType === 'registration') {
      impactedRegs = db.prepare('SELECT student_id, trainer_id FROM registrations WHERE id = ? AND deleted_at IS NULL').all(cleanScopeId);
    } else if (cleanScopeType === 'batch') {
      impactedRegs = db.prepare("SELECT student_id, trainer_id FROM registrations WHERE batch_id = ? AND deleted_at IS NULL AND COALESCE(LOWER(status), '') NOT IN ('cancelled','dropped')").all(cleanScopeId);
    } else {
      impactedRegs = db.prepare("SELECT student_id, trainer_id FROM registrations WHERE course_id = ? AND deleted_at IS NULL AND COALESCE(LOWER(status), '') NOT IN ('cancelled','dropped')").all(cleanScopeId);
    }

    const labelText = holidayFlag
      ? `Holiday declared on ${cleanDate}${note ? ` (${note})` : ''}`
      : (cleanType === 'time_change' || cleanType === 'rescheduled'
          ? `One-day schedule updated for ${cleanDate}: ${class_timing || 'Updated timing'}${note ? ` (${note})` : ''}`
          : `Class cancelled on ${cleanDate}${note ? ` (${note})` : ''}`);

    const seenStu = new Set();
    for (const r of impactedRegs) {
      if (seenStu.has(r.student_id)) continue;
      seenStu.add(r.student_id);
      try {
        Notification.notifyStudentByDbId(r.student_id, {
          actorUserId: req.user ? req.user.id : null,
          actorName: 'Admin',
          eventType: 'offline_class:updated',
          title: holidayFlag ? 'Holiday Announced' : 'One-Day Schedule Update',
          message: labelText,
          targetUrl: '/student/dashboard'
        });
      } catch (_) {}
    }

    syncService.broadcast('offline_class:updated', {
      overrideId: saved ? saved.id : null,
      scopeType: cleanScopeType,
      scopeId: cleanScopeId,
      overrideDate: cleanDate,
      overrideType: cleanType,
      isHoliday: holidayFlag === 1,
      message: labelText
    });

    flushDbToDisk();
    return res.status(201).json({ success: true, message: labelText, data: saved });
  } catch (err) {
    logger.error('upsertScheduleOverride error:', err);
    return res.status(500).json({ success: false, message: 'Failed to save schedule override.' });
  }
};

exports.deleteScheduleOverride = (req, res) => {
  try {
    const db = getDb();
    const id = parseInt(req.params.id, 10);
    db.prepare('DELETE FROM class_schedule_overrides WHERE id = ?').run(id);
    flushDbToDisk();
    syncService.broadcast('offline_class:updated', { overrideId: id, deleted: true });
    return res.json({ success: true, message: 'Schedule override removed.' });
  } catch (err) {
    logger.error('deleteScheduleOverride error:', err);
    return res.status(500).json({ success: false, message: 'Failed to remove schedule override.' });
  }
};
