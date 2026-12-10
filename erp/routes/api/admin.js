const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { authenticate } = require('../../middleware/auth');
const roleGuard = require('../../middleware/roleGuard');
const adminAttendanceController = require('../../controllers/admin/attendanceController');
const EmployeeProof = require('../../models/EmployeeProof');
const Notification = require('../../models/Notification');
const syncService = require('../../services/syncService');
const logger = require('../../utils/logger');

// Strictly Admin & Super Admin only
router.use(authenticate, roleGuard('admin', 'super_admin'));

// Attendance full control
router.get('/attendance', adminAttendanceController.list);
router.post('/attendance', adminAttendanceController.upsert);
router.post('/attendance/bulk', adminAttendanceController.bulkMark);
router.post('/attendance/full-100', adminAttendanceController.markFull100);
router.put('/attendance/:id', adminAttendanceController.updateById);
router.delete('/attendance/:id', adminAttendanceController.deleteById);

// Employee Work Proofs oversight & review
router.get('/proofs', (req, res) => {
  try {
    const proofs = EmployeeProof.getAll({
      employee_id: req.query.employee_id,
      category: req.query.category,
      status: req.query.status
    });
    res.json({ success: true, data: proofs });
  } catch (err) {
    logger.error('Admin proofs list error:', err);
    res.status(500).json({ success: false, message: 'Failed to load employee proofs.' });
  }
});

router.put('/proofs/:id/review', (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const { status, review_notes } = req.body;
    const validStatuses = ['submitted', 'approved', 'needs_revision', 'rejected'];
    if (!status || !validStatuses.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid proof review status.' });
    }

    const existing = EmployeeProof.findById(id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Proof not found.' });
    }

    const updated = EmployeeProof.review(id, {
      status,
      reviewed_by: req.user.id,
      review_notes: review_notes ? String(review_notes).trim() : null
    });

    syncService.broadcast('proof:reviewed', {
      proofId: id,
      employeeId: existing.employee_id,
      status,
      message: `Admin marked work proof "${existing.title || existing.original_name}" as ${status}.`
    });

    Notification.createTargeted({
      recipientUserId: existing.employee_id,
      recipientRole: 'employee',
      actorUserId: req.user.id,
      actorName: `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || 'Admin',
      eventType: 'proof:reviewed',
      title: 'Work Proof Reviewed',
      message: `Admin marked work proof "${existing.title || existing.original_name}" as ${status}.`,
      targetUrl: '/employee/tasks'
    });

    res.json({ success: true, message: 'Proof status updated.', data: updated });
  } catch (err) {
    logger.error('Admin proof review error:', err);
    res.status(500).json({ success: false, message: 'Failed to update proof status.' });
  }
});

router.delete('/proofs/:id', (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const removed = EmployeeProof.deleteById(id);
    if (!removed) {
      return res.status(404).json({ success: false, message: 'Proof not found.' });
    }
    if (removed.file_name) {
      const diskPath = path.join(__dirname, '..', '..', 'public', 'uploads', 'proofs', removed.file_name);
      try { if (fs.existsSync(diskPath)) fs.unlinkSync(diskPath); } catch (e) {}
    }
    res.json({ success: true, message: 'Proof deleted.' });
  } catch (err) {
    logger.error('Admin proof delete error:', err);
    res.status(500).json({ success: false, message: 'Failed to delete proof.' });
  }
});

// Admin User & Student Password Reset (never returns old password; invalidates old sessions)
const usersController = require('../../controllers/admin/usersController');
const studentsController = require('../../controllers/admin/studentsController');
const coursesController = require('../../controllers/admin/coursesController');
router.post('/users/:id/reset-password', usersController.resetPassword);
router.delete('/users/:id', usersController.delete);
router.delete('/employees/:id', usersController.delete);
router.post('/students/:id/reset-password', studentsController.resetPassword);
router.delete('/students/:id', studentsController.delete);

// Admin Centralized Course -> Track -> Batch Hierarchy APIs
router.get('/courses/:id/hierarchy', coursesController.listCourseHierarchy);
router.put('/courses/:id/curriculum', coursesController.updateCurriculum);
router.post('/courses/:id/tracks', coursesController.createTrack);
router.delete('/courses/tracks/:trackId', coursesController.deleteTrack);
router.post('/courses/:id/batches', coursesController.createBatch);
router.post('/courses/:id/archive', coursesController.archive);
router.get('/batches/:batchId/students', coursesController.listBatchStudents);
router.post('/batches/:batchId/students', coursesController.addStudentsToBatch);
router.put('/batches/:batchId/students/:registrationId/fee', coursesController.updateBatchStudentFee);
router.post('/batches/:batchId/students/:registrationId/fee', coursesController.updateBatchStudentFee);
router.delete('/batches/:batchId/students/:registrationId', coursesController.removeStudentFromBatch);
router.post('/batches/:batchId/remove-student/:registrationId', coursesController.removeStudentFromBatch);
router.put('/batches/:batchId', coursesController.updateBatch);
router.put('/batches/:batchId/today-class', coursesController.updateBatchTodayClass);
router.post('/batches/:batchId/today-class', coursesController.updateBatchTodayClass);
router.post('/batches/assign-bulk', coursesController.assignBulkBatch);
router.delete('/batches/:batchId', coursesController.deleteBatch);
router.get('/schedule-overrides', coursesController.listScheduleOverrides);
router.post('/schedule-overrides', coursesController.upsertScheduleOverride);
router.delete('/schedule-overrides/:id', coursesController.deleteScheduleOverride);
router.post('/registrations/:id/assign-batch', coursesController.assignRegistrationBatch);
router.post('/projects/:submissionId/review', coursesController.reviewProjectSubmission);

module.exports = router;
