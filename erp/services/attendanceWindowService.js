const syncService = require('./syncService');
const logger = require('../utils/logger');

function getIstNowInfo(nowMs = Date.now()) {
  const istNow = new Date(nowMs + 330 * 60000);
  const todayStr = istNow.toISOString().split('T')[0];
  const hours = istNow.getUTCHours();
  const minutes = istNow.getUTCMinutes();
  const timeStr = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  const nowMinutes = hours * 60 + minutes;
  return {
    istNow,
    todayStr,
    timeStr,
    nowMinutes,
    istTime12Hr: formatMinutesTo12Hr(nowMinutes)
  };
}

function formatMinutesTo12Hr(totalMins) {
  const safe = ((Number(totalMins) % 1440) + 1440) % 1440;
  const h24 = Math.floor(safe / 60);
  const m = safe % 60;
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : (h24 % 12);
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}

function parseTimeTokenToMinutes(token, fallbackMeridiem = null) {
  if (!token) return null;
  const match = String(token).trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (!match) return null;
  let hour = parseInt(match[1], 10);
  const minute = match[2] !== undefined ? parseInt(match[2], 10) : 0;
  const rawMeridiem = match[3] ? match[3].toLowerCase() : null;
  const meridiem = rawMeridiem || fallbackMeridiem;

  if (minute < 0 || minute > 59) return null;

  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === 'am') {
      hour = hour === 12 ? 0 : hour;
    } else if (meridiem === 'pm') {
      hour = hour === 12 ? 12 : hour + 12;
    }
  } else if (hour < 0 || hour > 23) {
    return null;
  }

  return hour * 60 + minute;
}

function parseClassTimingWindow(classTimingStr) {
  const raw = String(classTimingStr || '').trim();
  if (!raw || /^(flexible|self[- ]?paced|tbd|anytime|n\/a)$/i.test(raw)) {
    return { hasWindow: false, label: raw || 'Flexible Schedule' };
  }

  const parts = raw.split(/\s*(?:-|–|—|\bto\b)\s*/i).filter(Boolean);
  if (parts.length < 2) {
    return { hasWindow: false, label: raw };
  }

  const endPart = parts[1].trim();
  const startPart = parts[0].trim();

  const endMeridiemMatch = endPart.match(/\b(am|pm)\b/i);
  const endMeridiem = endMeridiemMatch ? endMeridiemMatch[1].toLowerCase() : null;
  const endMins = parseTimeTokenToMinutes(endPart);
  if (endMins === null) {
    return { hasWindow: false, label: raw };
  }

  let startMins = parseTimeTokenToMinutes(startPart);
  if (startMins === null && endMeridiem) {
    // e.g. "2 - 4 PM" or "10 - 12 PM"
    const asSameMeridiem = parseTimeTokenToMinutes(startPart, endMeridiem);
    const asAm = parseTimeTokenToMinutes(startPart, 'am');
    if (asSameMeridiem !== null && asSameMeridiem < endMins) {
      startMins = asSameMeridiem;
    } else if (asAm !== null && asAm < endMins) {
      startMins = asAm;
    }
  }

  if (startMins === null || endMins <= startMins) {
    return { hasWindow: false, label: raw };
  }

  return {
    hasWindow: true,
    startMins,
    endMins,
    startFormatted: formatMinutesTo12Hr(startMins),
    endFormatted: formatMinutesTo12Hr(endMins),
    label: `${formatMinutesTo12Hr(startMins)} - ${formatMinutesTo12Hr(endMins)}`
  };
}

function evaluateCourseAttendanceWindow(courseRow, istInfo = getIstNowInfo(), todayOverride = null) {
  const todayStr = istInfo.todayStr;
  const startDate = courseRow && courseRow.start_date ? String(courseRow.start_date).slice(0, 10) : '';
  const endDate = courseRow && courseRow.end_date ? String(courseRow.end_date).slice(0, 10) : '';

  const isPendingAssign = courseRow && courseRow.hasOwnProperty('assignment_confirmed') &&
    Number(courseRow.assignment_confirmed || 0) === 0 &&
    !courseRow.batch_id &&
    !(courseRow.reg_trainer_id || courseRow.trainer_id) &&
    !(courseRow.reg_batch_name && String(courseRow.reg_batch_name).trim());

  const effectiveTimingRaw = (todayOverride && todayOverride.class_timing)
    ? todayOverride.class_timing
    : (courseRow ? (courseRow.class_timing || courseRow.reg_class_timing || courseRow.batch_class_timing || '') : '');
  const timingParsed = parseClassTimingWindow(effectiveTimingRaw);

  if (todayOverride && (Number(todayOverride.is_holiday) === 1 || String(todayOverride.override_type || '').toLowerCase() === 'holiday')) {
    return {
      state: 'holiday',
      canMark: false,
      isExpired: false,
      isHoliday: true,
      hasWindow: timingParsed.hasWindow,
      startFormatted: timingParsed.startFormatted || null,
      endFormatted: timingParsed.endFormatted || null,
      windowLabel: 'Holiday',
      reason: todayOverride.note ? `Holiday: ${todayOverride.note}` : 'Today is marked as a Holiday by Admin.'
    };
  }

  if (todayOverride && String(todayOverride.override_type || '').toLowerCase() === 'cancelled') {
    return {
      state: 'class_off',
      canMark: false,
      isExpired: false,
      hasWindow: timingParsed.hasWindow,
      startFormatted: timingParsed.startFormatted || null,
      endFormatted: timingParsed.endFormatted || null,
      windowLabel: timingParsed.label,
      reason: todayOverride.note ? `Cancelled: ${todayOverride.note}` : 'Class is cancelled for today by Admin.'
    };
  }

  if (isPendingAssign) {
    return {
      state: 'pending_assignment',
      canMark: false,
      isExpired: false,
      hasWindow: false,
      startFormatted: null,
      endFormatted: null,
      windowLabel: 'Pending Admin Confirmation',
      reason: 'Attendance opens after Admin confirms your batch and class timing.'
    };
  }

  if (startDate && todayStr < startDate) {
    return {
      state: 'before_start',
      canMark: false,
      isExpired: false,
      hasWindow: timingParsed.hasWindow,
      startFormatted: timingParsed.startFormatted || null,
      endFormatted: timingParsed.endFormatted || null,
      windowLabel: timingParsed.label,
      reason: `Course starts on ${startDate}`
    };
  }

  if (endDate && todayStr > endDate) {
    return {
      state: 'after_end',
      canMark: false,
      isExpired: true,
      hasWindow: timingParsed.hasWindow,
      startFormatted: timingParsed.startFormatted || null,
      endFormatted: timingParsed.endFormatted || null,
      windowLabel: timingParsed.label,
      reason: `Course ended on ${endDate}`
    };
  }

  const effectiveAvail = (todayOverride && todayOverride.class_available !== undefined && todayOverride.class_available !== null)
    ? todayOverride.class_available
    : (courseRow ? courseRow.class_available : 1);
  if (effectiveAvail === 0 || effectiveAvail === '0' || effectiveAvail === false) {
    return {
      state: 'class_off',
      canMark: false,
      isExpired: false,
      hasWindow: timingParsed.hasWindow,
      startFormatted: timingParsed.startFormatted || null,
      endFormatted: timingParsed.endFormatted || null,
      windowLabel: timingParsed.label,
      reason: 'Today\'s class is marked OFF by Admin.'
    };
  }

  // Respect recurring schedule weekday check when confirmed_schedule_days or schedule_days is present
  const schDays = courseRow && (courseRow.confirmed_schedule_days || courseRow.schedule_days || courseRow.batch_schedule_days);
  if (schDays && !(todayOverride && ['time_change', 'rescheduled'].includes(String(todayOverride.override_type || '').toLowerCase()))) {
    try {
      const bSvc = require('./batchService');
      if (!bSvc.isScheduledClassDay(todayStr, schDays)) {
        return {
          state: 'not_scheduled',
          canMark: false,
          isExpired: false,
          hasWindow: timingParsed.hasWindow,
          startFormatted: timingParsed.startFormatted || null,
          endFormatted: timingParsed.endFormatted || null,
          windowLabel: timingParsed.label,
          reason: `No class scheduled today (${schDays})`
        };
      }
    } catch (_) {}
  }

  if (!timingParsed.hasWindow) {
    return {
      state: 'open',
      canMark: true,
      isExpired: false,
      hasWindow: false,
      startFormatted: null,
      endFormatted: null,
      windowLabel: timingParsed.label,
      reason: 'Session open for today'
    };
  }

  if (istInfo.nowMinutes < timingParsed.startMins) {
    return {
      state: 'upcoming',
      canMark: false,
      isExpired: false,
      hasWindow: true,
      startMins: timingParsed.startMins,
      endMins: timingParsed.endMins,
      startFormatted: timingParsed.startFormatted,
      endFormatted: timingParsed.endFormatted,
      windowLabel: timingParsed.label,
      reason: `Attendance opens during class (${timingParsed.label} IST)`
    };
  }

  if (istInfo.nowMinutes > timingParsed.endMins) {
    return {
      state: 'closed',
      canMark: false,
      isExpired: true,
      hasWindow: true,
      startMins: timingParsed.startMins,
      endMins: timingParsed.endMins,
      startFormatted: timingParsed.startFormatted,
      endFormatted: timingParsed.endFormatted,
      windowLabel: timingParsed.label,
      reason: `Class window closed at ${timingParsed.endFormatted} IST`
    };
  }

  return {
    state: 'open',
    canMark: true,
    isExpired: false,
    hasWindow: true,
    startMins: timingParsed.startMins,
    endMins: timingParsed.endMins,
    startFormatted: timingParsed.startFormatted,
    endFormatted: timingParsed.endFormatted,
    windowLabel: timingParsed.label,
    reason: `Session open until ${timingParsed.endFormatted} IST`
  };
}

function addCalendarDaysStr(dateStr, deltaDays) {
  const dt = new Date(String(dateStr).slice(0, 10) + 'T12:00:00Z');
  if (isNaN(dt.getTime())) return String(dateStr).slice(0, 10);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().split('T')[0];
}

function resolveOverrideForDate(db, { registrationId = 0, batchId = 0, courseId = 0, targetDate }) {
  if (!db || !targetDate) return null;
  try {
    return db.prepare(`
      SELECT *
      FROM class_schedule_overrides
      WHERE DATE(override_date) = DATE(?)
        AND (
          (scope_type = 'registration' AND scope_id = ?)
          OR (scope_type = 'batch' AND scope_id = ?)
          OR (scope_type = 'course' AND scope_id = ?)
        )
      ORDER BY CASE scope_type WHEN 'registration' THEN 1 WHEN 'batch' THEN 2 ELSE 3 END ASC, id DESC
      LIMIT 1
    `).get(String(targetDate).slice(0, 10), registrationId || 0, batchId || 0, courseId || 0) || null;
  } catch (_) {
    return null;
  }
}

function listOverridesInRange(db, { registrationId = 0, batchId = 0, courseId = 0, startDate, endDate }) {
  const map = {};
  if (!db || !startDate || !endDate) return map;
  try {
    const rows = db.prepare(`
      SELECT *
      FROM class_schedule_overrides
      WHERE DATE(override_date) >= DATE(?)
        AND DATE(override_date) <= DATE(?)
        AND (
          (scope_type = 'registration' AND scope_id = ?)
          OR (scope_type = 'batch' AND scope_id = ?)
          OR (scope_type = 'course' AND scope_id = ?)
        )
      ORDER BY override_date ASC,
               CASE scope_type WHEN 'registration' THEN 1 WHEN 'batch' THEN 2 ELSE 3 END ASC,
               id DESC
    `).all(String(startDate).slice(0, 10), String(endDate).slice(0, 10), registrationId || 0, batchId || 0, courseId || 0) || [];
    for (const r of rows) {
      const k = String(r.override_date).slice(0, 10);
      if (!map[k]) map[k] = r;
    }
  } catch (_) {}
  return map;
}

function resolveAttendanceMethodForEnrollment(effectiveMode, requestedMethod = null) {
  const base = String(effectiveMode || 'online').trim().toLowerCase();
  if (base === 'offline') return 'offline';
  if (base === 'online') return 'online';
  if (base === 'hybrid') {
    const reqM = String(requestedMethod || '').trim().toLowerCase();
    return (reqM === 'offline' || reqM === 'online') ? reqM : 'online';
  }
  return 'online';
}

function isRegistrationPendingAssignment(reg) {
  return Boolean(
    reg &&
    Object.prototype.hasOwnProperty.call(reg, 'assignment_confirmed') &&
    Number(reg.assignment_confirmed || 0) === 0 &&
    !reg.batch_id &&
    !(reg.reg_trainer_id || reg.trainer_id) &&
    !(reg.reg_batch_name && String(reg.reg_batch_name).trim())
  );
}

function autoInsertAbsentRows(db, registrations, istInfo) {
  const markedRows = [];

  for (const reg of registrations) {
    if (isRegistrationPendingAssignment(reg)) continue;

    const startBound = reg.start_date ? String(reg.start_date).slice(0, 10) : null;
    const endBound = reg.end_date ? String(reg.end_date).slice(0, 10) : null;
    if (startBound && istInfo.todayStr < startBound) continue;
    if (endBound && istInfo.todayStr > endBound) continue;

    const todayOverride = resolveOverrideForDate(db, {
      registrationId: reg.id || reg.registration_id,
      batchId: reg.batch_id,
      courseId: reg.course_id,
      targetDate: istInfo.todayStr
    });

    const winEval = evaluateCourseAttendanceWindow(reg, istInfo, todayOverride);
    if (winEval.state !== 'closed') continue;

    const existing = db.prepare(
      'SELECT id, status FROM attendance WHERE student_id = ? AND course_id = ? AND date = ?'
    ).get(reg.student_id, reg.course_id, istInfo.todayStr);
    if (existing) continue;

    try {
      const attMethod = resolveAttendanceMethodForEnrollment(reg.effective_mode);
      const remarkStr = `Auto-marked Absent (missed ${winEval.windowLabel} IST session)`;
      const insertRes = db.prepare(`
        INSERT INTO attendance (student_id, course_id, date, status, check_in_time, method, remarks, marked_by)
        VALUES (?, ?, ?, 'absent', NULL, ?, ?, NULL)
      `).run(
        reg.student_id,
        reg.course_id,
        istInfo.todayStr,
        attMethod,
        remarkStr
      );
      try {
        db.prepare(`
          INSERT INTO attendance_audit_logs (student_id, course_id, registration_id, date, previous_status, new_status, action_type, reason, actor_role)
          VALUES (?, ?, ?, ?, NULL, 'absent', 'auto_absent', ?, 'system')
        `).run(reg.student_id, reg.course_id, reg.id || reg.registration_id || null, istInfo.todayStr, remarkStr);
      } catch (_) {}

      const rowInfo = {
        id: insertRes.lastInsertRowid,
        studentId: reg.student_id,
        courseId: reg.course_id,
        date: istInfo.todayStr,
        status: 'absent',
        windowLabel: winEval.windowLabel
      };
      markedRows.push(rowInfo);

      try {
        syncService.broadcast('attendance:marked', {
          studentId: reg.student_id,
          studentName: reg.student_name || 'Student',
          courseId: reg.course_id,
          date: istInfo.todayStr,
          status: 'absent',
          method: attMethod,
          message: `Auto-marked Absent for ${reg.student_name || 'student'} (${istInfo.todayStr})`
        });
      } catch (_) {}
    } catch (err) {
      logger.warn('Auto-absent insert skipped:', err.message);
    }
  }
  if (markedRows.length > 0) {
    try { require('../config/database').flushDbToDisk(); } catch (_) {}
  }
  return markedRows;
}

function reconcileExpiredTodayAbsentForStudent(db, studentId, istInfo = getIstNowInfo()) {
  if (!db || !studentId) return [];
  const activeRegs = db.prepare(`
    SELECT r.id, r.student_id, r.course_id, r.batch_id, r.assignment_confirmed,
           r.trainer_id AS reg_trainer_id, r.batch_name AS reg_batch_name,
           COALESCE(r.start_date, b.start_date, c.start_date) AS start_date,
           COALESCE(r.end_date, b.end_date, c.end_date) AS end_date,
           COALESCE(r.mode, b.mode, c.mode, 'online') AS effective_mode,
           COALESCE(r.confirmed_schedule_days, b.schedule_days, 'Mon-Sat') AS schedule_days,
           COALESCE(NULLIF(TRIM(r.class_timing), ''), NULLIF(TRIM(b.class_timing), ''), c.class_timing) AS class_timing,
           COALESCE(b.class_available, c.class_available, 1) AS class_available,
           TRIM(s.first_name || ' ' || COALESCE(s.last_name, '')) AS student_name
    FROM registrations r
    JOIN courses c ON r.course_id = c.id
    LEFT JOIN batches b ON r.batch_id = b.id
    JOIN students s ON r.student_id = s.id
    WHERE r.student_id = ?
      AND r.deleted_at IS NULL
      AND s.deleted_at IS NULL
      AND LOWER(COALESCE(r.status, '')) NOT IN ('cancelled', 'completed', 'dropped')
  `).all(studentId);
  return autoInsertAbsentRows(db, activeRegs, istInfo);
}

function reconcileExpiredTodayAbsentAllStudents(db, istInfo = getIstNowInfo()) {
  if (!db) return [];
  const activeRegs = db.prepare(`
    SELECT r.id, r.student_id, r.course_id, r.batch_id, r.assignment_confirmed,
           r.trainer_id AS reg_trainer_id, r.batch_name AS reg_batch_name,
           COALESCE(r.start_date, b.start_date, c.start_date) AS start_date,
           COALESCE(r.end_date, b.end_date, c.end_date) AS end_date,
           COALESCE(r.mode, b.mode, c.mode, 'online') AS effective_mode,
           COALESCE(r.confirmed_schedule_days, b.schedule_days, 'Mon-Sat') AS schedule_days,
           COALESCE(NULLIF(TRIM(r.class_timing), ''), NULLIF(TRIM(b.class_timing), ''), c.class_timing) AS class_timing,
           COALESCE(b.class_available, c.class_available, 1) AS class_available,
           TRIM(s.first_name || ' ' || COALESCE(s.last_name, '')) AS student_name
    FROM registrations r
    JOIN courses c ON r.course_id = c.id
    LEFT JOIN batches b ON r.batch_id = b.id
    JOIN students s ON r.student_id = s.id
    WHERE r.deleted_at IS NULL
      AND s.deleted_at IS NULL
      AND LOWER(COALESCE(r.status, '')) NOT IN ('cancelled', 'completed', 'dropped')
  `).all();
  return autoInsertAbsentRows(db, activeRegs, istInfo);
}

/**
 * Reconcile missed scheduled class days strictly between enrollment start_date
 * and yesterday (IST), skipping non-scheduled weekdays and Admin holidays/cancellations.
 * Never touches pending-assignment enrollments or pre-join dates.
 */
function reconcileHistoricalMissedSessions(db, studentId = null, istInfo = getIstNowInfo(), maxLookbackDays = 45) {
  if (!db) return [];
  let batchService = null;
  try { batchService = require('./batchService'); } catch (_) {}
  if (!batchService) return [];

  const yesterdayStr = addCalendarDaysStr(istInfo.todayStr, -1);
  const lookbackFloor = addCalendarDaysStr(istInfo.todayStr, -Math.max(1, Math.min(maxLookbackDays, 90)));

  const querySql = `
    SELECT r.id, r.student_id, r.course_id, r.batch_id, r.assignment_confirmed,
           r.assignment_confirmed_at, r.created_at,
           r.trainer_id AS reg_trainer_id, r.batch_name AS reg_batch_name,
           COALESCE(r.start_date, b.start_date, c.start_date) AS start_date,
           COALESCE(r.end_date, b.end_date, c.end_date) AS end_date,
           COALESCE(r.mode, b.mode, c.mode, 'online') AS effective_mode,
           COALESCE(r.confirmed_schedule_days, b.schedule_days, 'Mon-Sat') AS schedule_days,
           COALESCE(NULLIF(TRIM(r.class_timing), ''), NULLIF(TRIM(b.class_timing), ''), c.class_timing) AS class_timing
    FROM registrations r
    JOIN courses c ON r.course_id = c.id
    LEFT JOIN batches b ON r.batch_id = b.id
    JOIN students s ON r.student_id = s.id
    WHERE r.deleted_at IS NULL
      AND s.deleted_at IS NULL
      AND LOWER(COALESCE(r.status, '')) NOT IN ('cancelled', 'completed', 'dropped')
      AND (r.assignment_confirmed = 1 OR r.batch_id IS NOT NULL OR r.trainer_id IS NOT NULL)
      ${studentId ? 'AND r.student_id = ?' : ''}
  `;
  const regs = studentId ? db.prepare(querySql).all(studentId) : db.prepare(querySql).all();
  if (!regs || regs.length === 0) return [];

  const inserted = [];
  const insStmt = db.prepare(`
    INSERT OR IGNORE INTO attendance (student_id, course_id, date, status, check_in_time, method, remarks, marked_by)
    VALUES (?, ?, ?, 'absent', NULL, ?, 'Auto-marked Absent (missed scheduled class)', NULL)
  `);
  const auditStmt = db.prepare(`
    INSERT INTO attendance_audit_logs (student_id, course_id, registration_id, date, previous_status, new_status, action_type, reason, actor_role)
    VALUES (?, ?, ?, ?, NULL, 'absent', 'auto_absent', 'Auto-marked Absent (missed scheduled class)', 'system')
  `);

  const tx = db.transaction(() => {
    for (const reg of regs) {
      const startBound = reg.start_date ? String(reg.start_date).slice(0, 10) : null;
      if (!startBound || startBound > yesterdayStr) continue;

      const endBound = reg.end_date ? String(reg.end_date).slice(0, 10) : null;
      const walkStart = startBound > lookbackFloor ? startBound : lookbackFloor;
      const walkEnd = (endBound && endBound < yesterdayStr) ? endBound : yesterdayStr;
      if (walkStart > walkEnd) continue;

      const existingRows = db.prepare(`
        SELECT date FROM attendance
        WHERE student_id = ? AND course_id = ? AND date >= ? AND date <= ?
      `).all(reg.student_id, reg.course_id, walkStart, walkEnd);
      const existingSet = new Set(existingRows.map(x => String(x.date).slice(0, 10)));

      const overrideMap = listOverridesInRange(db, {
        registrationId: reg.id,
        batchId: reg.batch_id,
        courseId: reg.course_id,
        startDate: walkStart,
        endDate: walkEnd
      });

      const attMethod = resolveAttendanceMethodForEnrollment(reg.effective_mode);
      let curDate = walkStart;
      let guard = 0;
      while (curDate <= walkEnd && guard++ < 100) {
        if (!existingSet.has(curDate)) {
          const ov = overrideMap[curDate] || null;
          const ovType = ov ? String(ov.override_type || '').toLowerCase() : '';
          const isHolidayOrCancel = ov && (Number(ov.is_holiday) === 1 || ovType === 'holiday' || ovType === 'cancelled');
          if (!isHolidayOrCancel) {
            const isExtraRescheduled = ov && (ovType === 'time_change' || ovType === 'rescheduled');
            if (isExtraRescheduled || batchService.isScheduledClassDay(curDate, reg.schedule_days || 'Mon-Sat')) {
              const info = insStmt.run(reg.student_id, reg.course_id, curDate, attMethod);
              if (info && info.changes > 0) {
                inserted.push({ studentId: reg.student_id, courseId: reg.course_id, date: curDate });
                try { auditStmt.run(reg.student_id, reg.course_id, reg.id, curDate); } catch (_) {}
              }
            }
          }
        }
        curDate = addCalendarDaysStr(curDate, 1);
      }
    }
  });
  tx();

  if (inserted.length > 0) {
    try { require('../config/database').flushDbToDisk(); } catch (_) {}
  }
  return inserted;
}

module.exports = {
  getIstNowInfo,
  formatMinutesTo12Hr,
  parseTimeTokenToMinutes,
  parseClassTimingWindow,
  evaluateCourseAttendanceWindow,
  resolveOverrideForDate,
  listOverridesInRange,
  resolveAttendanceMethodForEnrollment,
  isRegistrationPendingAssignment,
  reconcileExpiredTodayAbsentForStudent,
  reconcileExpiredTodayAbsentAllStudents,
  reconcileHistoricalMissedSessions,
  // Backward-compatible aliases pointing to strict Absent reconciler
  reconcileExpiredTodayLeaveForStudent: reconcileExpiredTodayAbsentForStudent,
  reconcileExpiredTodayLeaveAllStudents: reconcileExpiredTodayAbsentAllStudents
};
