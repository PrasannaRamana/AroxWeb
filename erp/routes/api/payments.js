const express = require('express');
const router = express.Router();
const paymentController = require('../../controllers/paymentController');
const upload = require('../../middleware/upload');

const { authenticate } = require('../../middleware/auth');
const roleGuard = require('../../middleware/roleGuard');

// Public / Shared UPI QR & config endpoints (uses configured UPI / uploaded QR image from settingsService)
router.get('/qr', paymentController.generateQrPng);
router.get('/config', paymentController.getConfig);
router.post('/qr-image', authenticate, roleGuard('admin', 'super_admin'), upload.single('qr_image'), paymentController.uploadQrImage);
router.delete('/qr-image', authenticate, roleGuard('admin', 'super_admin'), paymentController.deleteQrImage);

// Student submits payment proof (single course or multi-course split allocation)
router.post('/submit-proof', authenticate, roleGuard('student', 'admin', 'super_admin'), upload.single('receipt'), paymentController.submitProof);
router.post('/submit-proof-split', authenticate, roleGuard('student', 'admin', 'super_admin'), upload.single('receipt'), paymentController.submitProofSplit);

// Admin-only payment verification, immutable adjustments/reversals, split recording & legacy pending draft update
router.put('/:id', authenticate, roleGuard('admin', 'super_admin'), paymentController.updatePayment);
router.post('/:id/verify', authenticate, roleGuard('admin', 'super_admin'), paymentController.verifyPayment);
router.post('/:id/adjust', authenticate, roleGuard('admin', 'super_admin'), paymentController.adjustOrReversePayment);
router.post('/admin-record', authenticate, roleGuard('admin', 'super_admin'), paymentController.adminRecordPayment);
router.post('/admin-record-split', authenticate, roleGuard('admin', 'super_admin'), paymentController.adminRecordSplitPayment);
router.delete('/:id', authenticate, roleGuard('admin', 'super_admin'), paymentController.preventDelete);

// POST /api/payments - Process payment (Admin only)
router.post('/', authenticate, roleGuard('admin', 'super_admin'), paymentController.processPayment);

// POST /api/payments/verify-coupon - Verify coupon code
router.post('/verify-coupon', paymentController.verifyCoupon);

module.exports = router;
