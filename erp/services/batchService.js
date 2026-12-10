const { getDb, flushDbToDisk } = require('../config/database');
const Notification = require('../models/Notification');
const syncService = require('./syncService');
const { formatDisplayName } = require('../utils/helpers');
const logger = require('../utils/logger');

function getTodayIST() {
  return new Date(Date.now() + 330 * 60000).toISOString().split('T')[0];
}

function addDaysIST(dateStr, daysDelta) {
  if (!dateStr) return null;
  const clean = String(dateStr).slice(0, 10);
  const dt = new Date(`${clean}T00:00:00Z`);
  if (isNaN(dt.getTime())) return null;
  dt.setUTCDate(dt.getUTCDate() + Number(daysDelta || 0));
  return dt.toISOString().split('T')[0];
}

function diffDaysInclusive(startStr, endStr) {
  if (!startStr || !endStr) return 0;
  const s = new Date(`${String(startStr).slice(0, 10)}T00:00:00Z`);
  const e = new Date(`${String(endStr).slice(0, 10)}T00:00:00Z`);
  if (isNaN(s.getTime()) || isNaN(e.getTime())) return 0;
  return Math.floor((e.getTime() - s.getTime()) / 86400000) + 1;
}

const WEEKDAY_ORDER = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const CANONICAL_DISPLAY_ORDER = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAY_TOKEN_MAP = {
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, weds: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6
};

function normalizeScheduleDays(raw) {
  if (raw === null || raw === undefined) return null;
  if (Array.isArray(raw)) {
    const joined = raw.map(v => String(v || '').trim()).filter(Boolean).join(',');
    if (!joined) return null;
    raw = joined;
  }
  const str = String(raw || '').trim();
  if (!str) return null;
  const low = str.toLowerCase().replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ' ').trim();
  if (['mon-fri', 'mon - fri', 'mon_fri', 'weekdays', 'weekday'].includes(low)) return 'Mon-Fri';
  if (['mon-sat', 'mon - sat', 'mon_sat'].includes(low)) return 'Mon-Sat';
  if (['sat-sun', 'sat - sun', 'sat_sun', 'weekend', 'weekends'].includes(low)) return 'Sat-Sun';
  if (['daily', 'all', 'mon-sun', 'mon - sun', 'every day', 'everyday'].includes(low)) return 'Daily';

  const parts = low.split(/[,\s/|]+/).filter(Boolean);
  const idxSet = new Set();
  for (const p of parts) {
    if (Object.prototype.hasOwnProperty.call(WEEKDAY_TOKEN_MAP, p)) {
      idxSet.add(WEEKDAY_TOKEN_MAP[p]);
    }
  }
  if (!idxSet.size) return str;
  const ordered = CANONICAL_DISPLAY_ORDER.filter(d => idxSet.has(WEEKDAY_TOKEN_MAP[d.toLowerCase()]));
  const joined = ordered.join(',');
  if (joined === 'Mon,Tue,Wed,Thu,Fri') return 'Mon-Fri';
  if (joined === 'Mon,Tue,Wed,Thu,Fri,Sat') return 'Mon-Sat';
  if (joined === 'Sat,Sun') return 'Sat-Sun';
  if (ordered.length === 7) return 'Daily';
  return joined;
}

function getAllowedWeekdays(scheduleDays = 'Mon-Sat') {
  const norm = normalizeScheduleDays(scheduleDays) || 'Mon-Sat';
  const low = norm.toLowerCase();
  if (low === 'daily') return new Set([0, 1, 2, 3, 4, 5, 6]);
  if (low === 'sat-sun' || low === 'weekend') return new Set([0, 6]);
  if (low === 'mon-fri') return new Set([1, 2, 3, 4, 5]);
  if (low === 'mon-sat') return new Set([1, 2, 3, 4, 5, 6]);

  const tokens = low.split(/[,\s/|]+/).filter(Boolean);
  const set = new Set();
  for (const tok of tokens) {
    if (Object.prototype.hasOwnProperty.call(WEEKDAY_TOKEN_MAP, tok)) {
      set.add(WEEKDAY_TOKEN_MAP[tok]);
    }
  }
  return set.size ? set : new Set([1, 2, 3, 4, 5, 6]);
}

function parseDurationDays(durationLabel, explicitDays = null, opts = {}) {
  const explicitMode = opts && opts.durationMode ? String(opts.durationMode).trim().toLowerCase() : null;
  const numExplicit = parseInt(explicitDays, 10);
  const str = String(durationLabel || '').trim().toLowerCase();

  if (Number.isFinite(numExplicit) && numExplicit > 0) {
    const inferredMode = explicitMode || (/session/i.test(str) ? 'scheduled_sessions' : 'calendar_days');
    return {
      duration_value: numExplicit,
      duration_unit: inferredMode === 'weeks' ? 'weeks' : (inferredMode === 'months' ? 'months' : 'days'),
      duration_days: numExplicit,
      duration_mode: inferredMode
    };
  }
  const match = str.match(/(\d+)\s*(day|session|week|month|year)?/);
  if (!match) {
    return { duration_value: 30, duration_unit: 'days', duration_days: 30, duration_mode: explicitMode || 'calendar_days' };
  }
  const val = Math.max(1, parseInt(match[1], 10) || 30);
  const unitRaw = match[2] || 'days';
  if (unitRaw.startsWith('session')) {
    return { duration_value: val, duration_unit: 'days', duration_days: val, duration_mode: explicitMode || 'scheduled_sessions' };
  }
  if (unitRaw.startsWith('week')) {
    return { duration_value: val, duration_unit: 'weeks', duration_days: val * 7, duration_mode: explicitMode || 'weeks' };
  }
  if (unitRaw.startsWith('month')) {
    return { duration_value: val, duration_unit: 'months', duration_days: val * 30, duration_mode: explicitMode || 'months' };
  }
  if (unitRaw.startsWith('year')) {
    return { duration_value: val, duration_unit: 'months', duration_days: val * 365, duration_mode: explicitMode || 'calendar_days' };
  }
  return { duration_value: val, duration_unit: 'days', duration_days: val, duration_mode: explicitMode || 'calendar_days' };
}

function isScheduledClassDay(dateStr, scheduleDays = 'Mon-Sat') {
  const clean = String(dateStr || '').slice(0, 10);
  const dt = new Date(`${clean}T00:00:00Z`);
  if (isNaN(dt.getTime())) return true;
  const day = dt.getUTCDay(); // 0=Sun..6=Sat
  const allowed = getAllowedWeekdays(scheduleDays);
  return allowed.has(day);
}

function countScheduledDaysBetween(startStr, endStr, scheduleDays = 'Mon-Sat', holidaySet = null) {
  if (!startStr || !endStr) return 0;
  const cleanStart = String(startStr).slice(0, 10);
  const cleanEnd = String(endStr).slice(0, 10);
  if (cleanEnd < cleanStart) return 0;
  let cur = cleanStart;
  let count = 0;
  let guard = 0;
  while (cur <= cleanEnd && guard < 2000) {
    guard++;
    const isHoliday = holidaySet && holidaySet.has(cur);
    if (!isHoliday && isScheduledClassDay(cur, scheduleDays)) {
      count++;
    }
    cur = addDaysIST(cur, 1);
  }
  return count;
}

function calculateExpectedEndDate(startDateStr, durationDays, opts = {}) {
  const cleanStart = startDateStr ? String(startDateStr).slice(0, 10) : getTodayIST();
  const days = Math.max(1, parseInt(durationDays, 10) || 30);
  const durationMode = String(opts.durationMode || opts.duration_mode || 'calendar_days').trim().toLowerCase();
  const scheduleDays = normalizeScheduleDays(opts.scheduleDays || opts.schedule_days) || 'Mon-Sat';
  const holidaySet = opts.holidayDates instanceof Set ? opts.holidayDates : null;

  let endByDuration = addDaysIST(cleanStart, days - 1);
  if (durationMode === 'scheduled_sessions') {
    let cur = cleanStart;
    let counted = 0;
    let guard = 0;
    const maxLoop = Math.max(365, days * 8 + 60);
    while (guard < maxLoop) {
      guard++;
      const isHoliday = holidaySet && holidaySet.has(cur);
      if (!isHoliday && isScheduledClassDay(cur, scheduleDays)) {
        counted++;
        if (counted >= days) {
          endByDuration = cur;
          break;
        }
      }
      cur = addDaysIST(cur, 1);
    }
  }

  const batchStart = opts.batchStartDate ? String(opts.batchStartDate).slice(0, 10) : null;
  const batchEnd = opts.batchEndDate ? String(opts.batchEndDate).slice(0, 10) : null;

  const isLateJoiner = Boolean(batchStart && cleanStart > batchStart);
  const batchShortForLateJoiner = Boolean(batchEnd && endByDuration && endByDuration > batchEnd);
  const expectedEnd = (opts.alignToBatchEnd && batchEnd) ? batchEnd : endByDuration;

  return {
    start_date: cleanStart,
    expected_end_date: expectedEnd,
    end_by_duration: endByDuration,
    batch_end_date: batchEnd,
    duration_days: days,
    duration_mode: durationMode,
    schedule_days: scheduleDays,
    late_joiner: isLateJoiner,
    needs_extension: isLateJoiner && batchShortForLateJoiner && !opts.alignToBatchEnd
  };
}

function findMatchingDurationTrack(db, courseId, durationLabel, explicitDays = null) {
  if (!db || !courseId) return null;
  const tracks = db.prepare('SELECT * FROM duration_tracks WHERE course_id = ? AND is_active = 1 ORDER BY sort_order ASC, id ASC').all(courseId);
  if (!tracks.length) return null;

  const cleanLbl = String(durationLabel || '').trim().toLowerCase();
  if (cleanLbl) {
    const exact = tracks.find(t => String(t.label || '').trim().toLowerCase() === cleanLbl);
    if (exact) return exact;
  }
  const parsed = parseDurationDays(durationLabel, explicitDays);
  const byDays = tracks.find(t => Number(t.duration_days) === parsed.duration_days);
  return byDays || tracks[0];
}

function computeEnrollmentTimeline(row, todayStr = getTodayIST()) {
  const regStatus = String(row.status || row.reg_status || 'pending').trim().toLowerCase();
  const hasExplicitAssignment = Boolean(
    Number(row.assignment_confirmed || 0) === 1 ||
    row.batch_id ||
    row.reg_trainer_id ||
    (row.reg_trainer_name && String(row.reg_trainer_name).trim()) ||
    (row.reg_batch_name && String(row.reg_batch_name).trim())
  );

  const startDate = (row.start_date || row.reg_start_date || row.batch_start_date || row.course_start_date || (row.created_at ? String(row.created_at).slice(0, 10) : todayStr));
  const cleanStart = startDate ? String(startDate).slice(0, 10) : todayStr;
  const durationMode = String(row.duration_mode || row.reg_duration_mode || 'calendar_days').trim().toLowerCase();
  const requestedScheduleDays = normalizeScheduleDays(row.requested_schedule_days || row.reg_requested_schedule_days) || null;
  const confirmedScheduleDays = hasExplicitAssignment
    ? (normalizeScheduleDays(row.confirmed_schedule_days || row.batch_schedule_days || row.schedule_days) || 'Mon-Sat')
    : null;
  const effectiveScheduleDays = confirmedScheduleDays || requestedScheduleDays || null;

  const parsedDur = parseDurationDays(
    row.track_label || row.course_duration || row.duration,
    row.duration_days || row.track_duration_days,
    { durationMode }
  );
  const durationDays = parsedDur.duration_days;

  const rawEnd = row.end_date || row.reg_end_date || calculateExpectedEndDate(cleanStart, durationDays, {
    durationMode,
    scheduleDays: effectiveScheduleDays || 'Mon-Sat'
  }).expected_end_date;
  const cleanEnd = rawEnd ? String(rawEnd).slice(0, 10) : addDaysIST(cleanStart, durationDays - 1);

  const totalDays = Math.max(1, diffDaysInclusive(cleanStart, cleanEnd));
  let elapsedDays = 0;
  let remainingDays = totalDays;
  const totalScheduledDays = effectiveScheduleDays
    ? Math.max(1, countScheduledDaysBetween(cleanStart, cleanEnd, effectiveScheduleDays))
    : totalDays;
  let elapsedScheduledDays = 0;

  if (todayStr >= cleanStart) {
    const cappedToday = todayStr > cleanEnd ? cleanEnd : todayStr;
    elapsedDays = Math.max(0, Math.min(totalDays, diffDaysInclusive(cleanStart, cappedToday)));
    remainingDays = Math.max(0, totalDays - elapsedDays);
    if (effectiveScheduleDays) {
      elapsedScheduledDays = countScheduledDaysBetween(cleanStart, cappedToday, effectiveScheduleDays);
    }
  }
  const durationPercent = regStatus === 'completed'
    ? 100
    : (durationMode === 'scheduled_sessions' && effectiveScheduleDays
        ? Math.min(100, Math.max(0, Math.round((elapsedScheduledDays / Math.max(1, totalScheduledDays)) * 100)))
        : Math.min(100, Math.max(0, Math.round((elapsedDays / totalDays) * 100))));

  let state = 'active';
  if (['cancelled', 'dropped'].includes(regStatus)) {
    state = 'cancelled';
  } else if (regStatus === 'completed') {
    state = 'completed';
  } else if (todayStr < cleanStart) {
    state = 'upcoming';
  } else if (cleanEnd && todayStr > cleanEnd) {
    state = 'duration_completed_review';
  }

  return {
    startDate: cleanStart,
    endDate: cleanEnd,
    durationDays,
    durationMode,
    durationLabel: row.track_label || (durationMode === 'scheduled_sessions'
      ? `${durationDays} Sessions`
      : (durationDays % 30 === 0 && durationDays >= 30 ? `${durationDays / 30} Month${durationDays / 30 > 1 ? 's' : ''}` : `${durationDays} Days`)),
    totalDays,
    elapsedDays,
    remainingDays,
    totalScheduledDays,
    elapsedScheduledDays,
    durationPercent,
    state,
    isPendingAssignment: !hasExplicitAssignment,
    effectiveBatchName: hasExplicitAssignment ? (row.reg_batch_name || row.batch_name || row.b_name || row.course_batch_name || null) : null,
    effectiveBatchCode: hasExplicitAssignment ? (row.batch_code || null) : null,
    effectiveTrainerId: hasExplicitAssignment ? (row.reg_trainer_id || row.batch_trainer_id || row.course_trainer_id || null) : null,
    effectiveTrainerName: hasExplicitAssignment ? (row.reg_trainer_name || row.batch_trainer_name || row.course_trainer_name || null) : null,
    effectiveTiming: hasExplicitAssignment ? (row.reg_class_timing || row.batch_class_timing || row.class_timing || null) : null,
    prevClassTiming: row.reg_prev_class_timing || row.batch_prev_class_timing || row.prev_class_timing || null,
    classTimingChangedAt: row.reg_class_timing_changed_at || row.batch_class_timing_changed_at || row.class_timing_changed_at || null,
    effectiveLocation: hasExplicitAssignment ? (row.reg_classroom_location || row.batch_classroom_location || row.classroom_location || null) : null,
    effectiveMode: row.mode || row.reg_mode || row.batch_mode || row.course_mode || 'online',
    requestedScheduleDays,
    confirmedScheduleDays,
    scheduleDays: confirmedScheduleDays || null
  };
}

function checkBatchConflicts(db, { trainerId, classTiming, classroomLocation, mode, excludeBatchId = null }) {
  const conflicts = [];
  if (!db) return conflicts;
  const timingNorm = String(classTiming || '').trim().toLowerCase();
  if (!timingNorm) return conflicts;

  const activeBatches = db.prepare(`
    SELECT id, name, batch_code, trainer_id, trainer_name, class_timing, classroom_location, mode
    FROM batches
    WHERE deleted_at IS NULL AND status IN ('active', 'upcoming')
      ${excludeBatchId ? 'AND id != ?' : ''}
  `).all(...(excludeBatchId ? [excludeBatchId] : []));

  for (const b of activeBatches) {
    const bTiming = String(b.class_timing || '').trim().toLowerCase();
    if (!bTiming || bTiming !== timingNorm) continue;
    if (trainerId && b.trainer_id && Number(trainerId) === Number(b.trainer_id)) {
      conflicts.push(`Mentor ${b.trainer_name || ('User #' + trainerId)} already conducts "${b.name}" at ${b.class_timing}.`);
    }
    const locNorm = String(classroomLocation || '').trim().toLowerCase();
    const bLocNorm = String(b.classroom_location || '').trim().toLowerCase();
    if (locNorm && bLocNorm && locNorm === bLocNorm && ['offline', 'hybrid'].includes(String(mode || b.mode || '').toLowerCase())) {
      conflicts.push(`Classroom "${b.classroom_location}" is already scheduled for "${b.name}" at ${b.class_timing}.`);
    }
  }
  return conflicts;
}

function mapBatchStatusToRegStatus(batchStatus, fallback = 'active') {
  const s = String(batchStatus || '').trim().toLowerCase();
  if (s === 'completed') return 'completed';
  if (s === 'active' || s === 'upcoming' || s === 'confirmed') return 'active';
  if (s === 'draft' || s === 'pending') return 'pending';
  return fallback;
}

function assertEnrollmentNotInOtherBatch(db, reg, targetBatchId, targetCourseId = null) {
  if (!reg) return;
  const studentDisplay = formatDisplayName(reg.first_name, reg.last_name, reg.student_code || ('Student #' + reg.student_id));

  if (reg.batch_id && (!targetBatchId || Number(reg.batch_id) !== Number(targetBatchId))) {
    const existingBatch = db.prepare('SELECT id, name FROM batches WHERE id = ? AND deleted_at IS NULL').get(reg.batch_id);
    if (existingBatch) {
      const err = new Error(`${studentDisplay} (${reg.course_title || 'this course'}) is already assigned to batch "${existingBatch.name}". Remove the student from that batch before assigning another batch.`);
      err.statusCode = 409;
      err.code = 'ALREADY_IN_BATCH';
      throw err;
    }
  }

  const checkCourseId = targetCourseId || reg.course_id;
  const siblingBatchReg = db.prepare(`
    SELECT r.id, b.id AS batch_id, b.name AS batch_name, c.title AS course_title
    FROM registrations r
    JOIN batches b ON r.batch_id = b.id AND b.deleted_at IS NULL
    JOIN courses c ON r.course_id = c.id
    WHERE r.student_id = ?
      AND r.course_id = ?
      AND r.id != ?
      AND r.deleted_at IS NULL
      AND COALESCE(LOWER(r.status), '') NOT IN ('cancelled', 'dropped')
      AND r.batch_id IS NOT NULL
    LIMIT 1
  `).get(reg.student_id, checkCourseId, reg.id);

  if (siblingBatchReg && (!targetBatchId || Number(siblingBatchReg.batch_id) !== Number(targetBatchId))) {
    const err = new Error(`${studentDisplay} already has "${siblingBatchReg.course_title}" assigned to batch "${siblingBatchReg.batch_name}". Remove them from that batch before assigning another batch.`);
    err.statusCode = 409;
    err.code = 'ALREADY_IN_BATCH';
    throw err;
  }
}

function confirmAndAssignEnrollment({ db, registrationId, payload = {}, actorUser = null }) {
  const reg = db.prepare(`
    SELECT r.*, s.student_id as student_code, s.first_name, s.last_name, s.user_id as student_user_id,
           c.title as course_title, c.mode as course_mode, c.duration as course_duration
    FROM registrations r
    JOIN students s ON r.student_id = s.id
    JOIN courses c ON r.course_id = c.id
    WHERE r.id = ? AND r.deleted_at IS NULL
  `).get(registrationId);

  if (!reg) {
    const err = new Error('Enrollment record not found.');
    err.statusCode = 404;
    throw err;
  }

  let batch = null;
  if (payload.batch_id) {
    batch = db.prepare('SELECT * FROM batches WHERE id = ? AND deleted_at IS NULL').get(parseInt(payload.batch_id, 10));
    if (!batch) {
      const err = new Error('Selected batch does not exist.');
      err.statusCode = 404;
      throw err;
    }
    if (!payload.allow_batch_transfer) {
      assertEnrollmentNotInOtherBatch(db, reg, batch.id, payload.course_id || batch.course_id || reg.course_id);
    }
  }

  let track = null;
  if (payload.duration_track_id) {
    track = db.prepare('SELECT * FROM duration_tracks WHERE id = ?').get(parseInt(payload.duration_track_id, 10));
  } else if (batch && batch.duration_track_id) {
    track = db.prepare('SELECT * FROM duration_tracks WHERE id = ?').get(batch.duration_track_id);
  } else if (reg.duration_track_id) {
    track = db.prepare('SELECT * FROM duration_tracks WHERE id = ?').get(reg.duration_track_id);
  }

  const durationMode = String(payload.duration_mode || reg.duration_mode || 'calendar_days').trim().toLowerCase();
  const requestedScheduleDays = normalizeScheduleDays(payload.requested_schedule_days || reg.requested_schedule_days);
  const confirmedScheduleDays = normalizeScheduleDays(
    payload.confirmed_schedule_days !== undefined ? payload.confirmed_schedule_days
      : (payload.schedule_days !== undefined ? payload.schedule_days
        : (batch && batch.schedule_days ? batch.schedule_days : (reg.confirmed_schedule_days || requestedScheduleDays || 'Mon-Sat')))
  ) || 'Mon-Sat';

  const parsedDur = parseDurationDays(
    payload.duration || (track && track.label) || reg.course_duration,
    payload.duration_days || (track && track.duration_days) || reg.duration_days,
    { durationMode }
  );
  const startDate = (payload.start_date || reg.start_date || (batch && batch.start_date) || getTodayIST()).slice(0, 10);
  const endCalc = calculateExpectedEndDate(startDate, parsedDur.duration_days, {
    durationMode: parsedDur.duration_mode || durationMode,
    scheduleDays: confirmedScheduleDays,
    batchStartDate: batch ? batch.start_date : null,
    batchEndDate: batch ? batch.end_date : null,
    alignToBatchEnd: Boolean(payload.align_to_batch_end)
  });

  const finalEndDate = payload.end_date ? String(payload.end_date).slice(0, 10) : endCalc.expected_end_date;

  let trainerId = payload.trainer_id !== undefined
    ? (payload.trainer_id ? parseInt(payload.trainer_id, 10) : null)
    : (batch ? batch.trainer_id : reg.trainer_id);
  let trainerName = payload.trainer_name !== undefined
    ? (payload.trainer_name ? String(payload.trainer_name).trim() : null)
    : (batch ? batch.trainer_name : reg.trainer_name);

  if (trainerId) {
    const trainerUser = db.prepare('SELECT id, first_name, last_name, email FROM users WHERE id = ? AND deleted_at IS NULL').get(trainerId);
    if (trainerUser) {
      trainerName = formatDisplayName(trainerUser.first_name, trainerUser.last_name, trainerUser.email);
    }
  }

  const finalBatchName = payload.batch_name !== undefined
    ? (payload.batch_name ? String(payload.batch_name).trim() : null)
    : (batch ? batch.name : reg.batch_name);
  const finalTiming = payload.class_timing !== undefined
    ? (payload.class_timing ? String(payload.class_timing).trim() : null)
    : (batch ? batch.class_timing : reg.class_timing);
  const finalLocation = payload.classroom_location !== undefined
    ? (payload.classroom_location ? String(payload.classroom_location).trim() : null)
    : (batch ? batch.classroom_location : reg.classroom_location);
  const finalMode = payload.mode && ['online', 'offline', 'hybrid'].includes(String(payload.mode).toLowerCase())
    ? String(payload.mode).toLowerCase()
    : (batch && batch.mode ? batch.mode : (reg.mode || reg.course_mode || 'online'));
  const finalStatus = payload.status && ['pending', 'confirmed', 'active', 'completed', 'cancelled', 'dropped'].includes(String(payload.status).toLowerCase())
    ? String(payload.status).toLowerCase()
    : (batch ? mapBatchStatusToRegStatus(batch.status, 'active') : 'active');
  const finalCourseId = payload.course_id ? parseInt(payload.course_id, 10) : (batch && payload.sync_course && batch.course_id ? batch.course_id : reg.course_id);
  const finalProgramType = payload.program_type && ['training', 'internship'].includes(String(payload.program_type).toLowerCase())
    ? String(payload.program_type).toLowerCase()
    : (batch && payload.sync_course && batch.program_type ? String(batch.program_type).toLowerCase() : (reg.program_type || 'training'));
  const normalizeReqVal = (raw) => {
    if (Array.isArray(raw)) {
      return raw.map(v => String(v || '').trim()).filter(Boolean).join(', ') || null;
    }
    const clean = String(raw || '').trim();
    return clean || null;
  };
  const finalRequirements = payload.requirements !== undefined
    ? normalizeReqVal(payload.requirements)
    : (batch && batch.requirements && String(batch.requirements).trim()
        ? String(batch.requirements).trim()
        : (reg.requirements || null));

  const prevTimingToStore = (reg.class_timing && finalTiming && String(reg.class_timing).trim() !== String(finalTiming).trim())
    ? reg.class_timing
    : reg.prev_class_timing || null;
  const timingChangedAt = (reg.class_timing && finalTiming && String(reg.class_timing).trim() !== String(finalTiming).trim())
    ? new Date().toISOString()
    : (reg.class_timing_changed_at || null);

  db.prepare(`
    UPDATE registrations
    SET course_id = ?,
        program_type = ?,
        duration_track_id = ?,
        batch_id = ?,
        batch_name = ?,
        trainer_id = ?,
        trainer_name = ?,
        class_timing = ?,
        prev_class_timing = ?,
        class_timing_changed_at = ?,
        classroom_location = ?,
        class_available = COALESCE(?, class_available),
        mode = ?,
        start_date = ?,
        end_date = ?,
        duration_days = ?,
        duration_unit = ?,
        duration_mode = ?,
        requested_schedule_days = COALESCE(?, requested_schedule_days),
        confirmed_schedule_days = ?,
        requirements = ?,
        status = ?,
        completed_at = CASE WHEN ? = 'completed' THEN COALESCE(completed_at, CURRENT_TIMESTAMP) ELSE completed_at END,
        assignment_confirmed = 1,
        assignment_confirmed_at = COALESCE(assignment_confirmed_at, CURRENT_TIMESTAMP),
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(
    finalCourseId,
    finalProgramType,
    track ? track.id : null,
    batch ? batch.id : (reg.batch_id || null),
    finalBatchName || null,
    trainerId || null,
    trainerName || null,
    finalTiming || null,
    prevTimingToStore,
    timingChangedAt,
    finalLocation || null,
    payload.class_available !== undefined ? ((payload.class_available === 1 || payload.class_available === '1' || payload.class_available === true) ? 1 : 0) : (batch && batch.class_available !== undefined ? batch.class_available : null),
    finalMode,
    startDate,
    finalEndDate,
    parsedDur.duration_days,
    parsedDur.duration_unit,
    parsedDur.duration_mode || durationMode,
    requestedScheduleDays,
    confirmedScheduleDays,
    finalRequirements,
    finalStatus,
    finalStatus,
    reg.id
  );

  if (!payload.skipFlush) {
    flushDbToDisk();
  }

  const updatedReg = db.prepare('SELECT * FROM registrations WHERE id = ?').get(reg.id);
  const targetCourseRow = finalCourseId ? db.prepare('SELECT title FROM courses WHERE id = ?').get(finalCourseId) : null;
  const effectiveCourseTitle = (targetCourseRow && targetCourseRow.title) || reg.course_title;
  const actorName = actorUser ? formatDisplayName(actorUser.first_name, actorUser.last_name, 'Admin') : 'Admin';
  const studentDisplay = formatDisplayName(reg.first_name, reg.last_name, reg.student_code);

  try {
    Notification.notifyStudentByDbId(reg.student_id, {
      actorUserId: actorUser ? actorUser.id : null,
      actorName,
      eventType: 'batch:assigned',
      title: 'Batch & Mentor Assigned',
      message: `Your enrollment in "${effectiveCourseTitle}" is confirmed! Batch: ${finalBatchName || 'Assigned'}, Mentor: ${trainerName || 'TBA'}, Schedule: ${startDate} to ${finalEndDate}.`,
      targetUrl: `/student/courses/${reg.id}`
    });
    if (trainerId) {
      Notification.createTargeted({
        recipientUserId: trainerId,
        recipientRole: 'employee',
        actorUserId: actorUser ? actorUser.id : null,
        actorName,
        eventType: 'mentor:student_assigned',
        title: 'Student Assigned to Your Batch',
        message: `${studentDisplay} (${reg.student_code}) was assigned to ${finalBatchName || reg.course_title} (${startDate} – ${finalEndDate}).`,
        targetUrl: '/employee/dashboard'
      });
    }
    syncService.broadcast('batch:assigned', {
      registrationId: reg.id,
      regCode: reg.registration_id,
      studentId: reg.student_id,
      batchId: batch ? batch.id : null,
      batchName: finalBatchName,
      trainerId,
      trainerName,
      startDate,
      endDate: finalEndDate
    });
  } catch (nErr) {
    logger.warn('Batch assignment notification notice:', nErr.message);
  }

  return {
    registration: updatedReg,
    endCalc
  };
}

function reconcileExpiredEnrollmentsAndNotifyAdmins(db = getDb()) {
  try {
    const todayStr = getTodayIST();
    // Always notify Admin when an enrollment reaches its duration/end date, even if balance_amount > 0 or status is still pending
    const expired = db.prepare(`
      SELECT r.id, r.registration_id, r.student_id, r.course_id, r.status,
             r.balance_amount, r.total_amount, r.paid_amount,
             COALESCE(NULLIF(LOWER(TRIM(r.program_type)), ''), c.category, 'training') AS program_type,
             COALESCE(r.end_date, b.end_date) AS effective_end_date,
             s.student_id as student_code, s.first_name, s.last_name,
             c.title as course_title
      FROM registrations r
      JOIN students s ON r.student_id = s.id
      JOIN courses c ON r.course_id = c.id
      LEFT JOIN batches b ON r.batch_id = b.id
      WHERE r.deleted_at IS NULL AND s.deleted_at IS NULL
        AND LOWER(COALESCE(r.status, '')) IN ('pending', 'confirmed', 'active', 'enrolled')
        AND COALESCE(r.end_date, b.end_date) IS NOT NULL
        AND DATE(COALESCE(r.end_date, b.end_date)) <= DATE(?)
    `).all(todayStr);

    let notifiedCount = 0;
    for (const row of expired) {
      const marker = `[${row.registration_id || ('REG-' + row.id)}]`;
      const existingNotif = db.prepare(`
        SELECT id FROM notifications
        WHERE recipient_role = 'admin'
          AND event_type = 'duration:review_due'
          AND message LIKE ?
        LIMIT 1
      `).get(`%${marker}%`);
      if (!existingNotif) {
        const sName = formatDisplayName(row.first_name, row.last_name, row.student_code);
        const bal = Number(row.balance_amount || 0);
        const feeNote = bal > 0 ? `Fee Balance Due: ₹${bal.toLocaleString('en-IN')}` : (Number(row.total_amount || 0) > 0 ? 'Fees Cleared' : 'Fee Pending Setup');
        const progTag = row.program_type === 'internship' ? 'Internship' : 'Training';
        Notification.notifyAdmins({
          actorUserId: null,
          actorName: 'System',
          eventType: 'duration:review_due',
          title: 'Program Duration Ended — Completion Review Required',
          message: `${sName} (${row.student_code}) reached individual end date (${row.effective_end_date}) for ${progTag} "${row.course_title}" [${feeNote}] ${marker}. Review attendance, fees, and project submissions before approving completion/certificates.`,
          targetUrl: '/admin/enrollments'
        });
        try {
          syncService.broadcast('duration:review_due', {
            registrationId: row.id,
            regCode: row.registration_id,
            studentId: row.student_id,
            courseTitle: row.course_title,
            programType: row.program_type,
            balanceAmount: bal,
            endDate: row.effective_end_date,
            message: `Completion review due for ${sName} (${row.course_title}, ${feeNote}).`
          });
        } catch (_) {}
        notifiedCount++;
      }
    }
    return { checked: expired.length, notified: notifiedCount };
  } catch (err) {
    logger.warn('reconcileExpiredEnrollmentsAndNotifyAdmins notice:', err.message);
    return { checked: 0, notified: 0 };
  }
}

module.exports = {
  getTodayIST,
  addDaysIST,
  diffDaysInclusive,
  normalizeScheduleDays,
  getAllowedWeekdays,
  countScheduledDaysBetween,
  parseDurationDays,
  calculateExpectedEndDate,
  isScheduledClassDay,
  findMatchingDurationTrack,
  computeEnrollmentTimeline,
  checkBatchConflicts,
  mapBatchStatusToRegStatus,
  assertEnrollmentNotInOtherBatch,
  confirmAndAssignEnrollment,
  reconcileExpiredEnrollmentsAndNotifyAdmins
};
