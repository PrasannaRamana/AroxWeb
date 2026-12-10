const express = require('express');
const router = express.Router();
const registrationController = require('../../controllers/registrationController');
const upload = require('../../middleware/upload');
const { authenticate, optionalAuth } = require('../../middleware/auth');
const roleGuard = require('../../middleware/roleGuard');

// POST /api/registrations - Create new registration
router.post('/', upload.single('photo'), registrationController.create);

// POST /api/registrations/check-email - Public guest email availability check
router.post('/check-email', registrationController.checkEmail);

// POST /api/registrations/apply - Public application form (links logged-in account when present)
router.post('/apply', optionalAuth, upload.single('photo'), registrationController.apply);

// PUT /api/registrations/:id - Admin only updates registration/internship details
router.put('/:id', authenticate, roleGuard('admin', 'super_admin'), registrationController.update);

// DELETE /api/registrations/:id - Admin only deletes an enrollment record
router.delete('/:id', authenticate, roleGuard('admin', 'super_admin'), registrationController.delete);

// GET /api/registrations/:regId/offer-letter - Download offer letter
router.get('/:regId/offer-letter', registrationController.getOfferLetter);

// GET /api/registrations/:regId/application-pdf - Download application PDF
router.get('/:regId/application-pdf', registrationController.downloadApplicationPdf);

// Download constraints check and log
router.post('/check-download', registrationController.checkDownload);
router.post('/log-download', registrationController.logDownload);

module.exports = router;
