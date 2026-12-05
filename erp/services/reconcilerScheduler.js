const logger = require('../utils/logger');

let backgroundTimer = null;
let lastCycleAt = 0;

/**
 * Run periodic background reconciliation tasks (expired today attendance +
 * missed historical sessions + completed/due enrollments review alerts).
 */
function runReconcileCycle({ force = false, cooldownMs = 60000 } = {}) {
  const now = Date.now();
  if (!force && now - lastCycleAt < cooldownMs) {
    return { skipped: true };
  }
  lastCycleAt = now;

  try {
    const { getDb } = require('../config/database');
    const attWin = require('./attendanceWindowService');
    const batchService = require('./batchService');
    const db = getDb();
    if (!db) return { skipped: true };

    const istInfo = attWin.getIstNowInfo();
    let expiredToday = [];
    let historicalMissed = [];
    let completedReviews = [];

    try {
      expiredToday = attWin.reconcileExpiredTodayAbsentAllStudents(db, istInfo) || [];
    } catch (e) {
      logger.warn('Scheduled reconcileExpiredTodayAbsentAllStudents warning:', e.message);
    }

    try {
      if (typeof attWin.reconcileHistoricalMissedSessions === 'function') {
        historicalMissed = attWin.reconcileHistoricalMissedSessions(db, null, istInfo) || [];
      }
    } catch (e) {
      logger.warn('Scheduled reconcileHistoricalMissedSessions warning:', e.message);
    }

    try {
      completedReviews = batchService.reconcileExpiredEnrollmentsAndNotifyAdmins(db) || [];
    } catch (e) {
      logger.warn('Scheduled reconcileExpiredEnrollmentsAndNotifyAdmins warning:', e.message);
    }

    const toCount = (val) => {
      if (Array.isArray(val)) return val.length;
      if (val && typeof val === 'object') return Number(val.notified ?? val.notifiedCount ?? val.reviewedCount ?? val.inserted ?? 0) || 0;
      return Number(val) || 0;
    };

    return {
      skipped: false,
      expiredTodayCount: toCount(expiredToday),
      historicalMissedCount: toCount(historicalMissed),
      completedReviewsCount: toCount(completedReviews)
    };
  } catch (err) {
    logger.warn('Scheduled reconcile cycle error:', err.message);
    return { skipped: true, error: err.message };
  }
}

/**
 * Start the non-blocking background reconciler once per Node process.
 * Call only from actual server entrypoints (server.js / erp/server.js).
 */
function startBackgroundReconciler(intervalMs = 5 * 60 * 1000) {
  if (backgroundTimer) return backgroundTimer;

  // Defer immediate cycle slightly or run non-blocking
  runReconcileCycle({ force: true, cooldownMs: 0 });

  backgroundTimer = setInterval(() => {
    runReconcileCycle({ force: true, cooldownMs: 0 });
  }, intervalMs);

  if (typeof backgroundTimer.unref === 'function') {
    backgroundTimer.unref();
  }
  return backgroundTimer;
}

function stopBackgroundReconciler() {
  if (backgroundTimer) {
    clearInterval(backgroundTimer);
    backgroundTimer = null;
  }
}

module.exports = {
  runReconcileCycle,
  startBackgroundReconciler,
  stopBackgroundReconciler
};
