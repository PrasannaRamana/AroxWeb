const express = require('express');
const fs = require('fs');
const router = express.Router();
const { getDb } = require('../../config/database');
const { authenticate } = require('../../middleware/auth');
const roleGuard = require('../../middleware/roleGuard');
const Certificate = require('../../models/Certificate');
const certificateService = require('../../services/certificateService');
const { generateCertificateId } = require('../../utils/helpers');
const { logAudit } = require('../../services/auditService');
const logger = require('../../utils/logger');

function getOriginUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.get('host');
  return host ? `${proto}://${host}` : undefined;
}

/**
 * PUBLIC VERIFICATION API (No private phone/email/fees exposed)
 * GET /api/certificates/verify?id=AROX-CERT-...
 * GET /api/certificates/verify/:certId
 */
router.get(['/verify', '/verify/:certId'], (req, res) => {
  try {
    const rawId = req.params.certId || req.query.id;
    if (!rawId || !String(rawId).trim()) {
      return res.status(400).json({ success: false, message: 'Certificate ID is required.' });
    }
    const cert = Certificate.findByCertificateId(rawId);
    if (!cert) {
      return res.status(404).json({ success: false, valid: false, message: 'No certificate found for this ID.' });
    }
    const payload = certificateService.buildVerificationPublicPayload(cert);
    return res.json({ success: true, ...payload });
  } catch (err) {
    logger.error('Certificate verification API error:', err);
    return res.status(500).json({ success: false, message: 'Failed to verify certificate.' });
  }
});

// All routes below require valid authenticated ERP session
router.use(authenticate);

/**
 * GET /api/certificates
 * Admin / Staff list of approval queue and issued certificates
 */
router.get('/', roleGuard('admin', 'super_admin', 'employee', 'trainer', 'staff'), (req, res) => {
  try {
    const certs = Certificate.listAll({
      approval_status: req.query.approval_status,
      status: req.query.status
    });
    return res.json({ success: true, data: certs });
  } catch (err) {
    logger.error('List certificates error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch certificates.' });
  }
});

/**
 * GET /api/certificates/my
 * Student's own certificates + live eligibility across enrollments
 */
router.get('/my', roleGuard('student', 'admin', 'super_admin'), (req, res) => {
  try {
    const db = getDb();
    const student = db.prepare('SELECT id FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
    if (!student) {
      return res.json({ success: true, certificates: [], eligibilities: [] });
    }
    const certs = Certificate.findByStudentId(student.id);
    const regs = db.prepare('SELECT id FROM registrations WHERE student_id = ? AND deleted_at IS NULL ORDER BY id DESC').all(student.id);
    const eligibilities = regs.map(r => certificateService.evaluateRegistrationEligibility(r.id));
    return res.json({ success: true, certificates: certs, eligibilities });
  } catch (err) {
    logger.error('Student certificates fetch error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load certificates.' });
  }
});

/**
 * POST /api/certificates/eligibility/:registrationId/check
 * Evaluates completion, attendance, fee verification, and projects; queues pending_approval without auto-issuing.
 */
router.post('/eligibility/:registrationId/check', roleGuard('student', 'admin', 'super_admin'), (req, res) => {
  try {
    const db = getDb();
    const regId = parseInt(req.params.registrationId, 10);
    if (!regId) {
      return res.status(400).json({ success: false, message: 'Valid registration ID required.' });
    }

    if (req.user.role === 'student') {
      const stu = db.prepare('SELECT id FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
      const reg = db.prepare('SELECT student_id FROM registrations WHERE id = ? AND deleted_at IS NULL').get(regId);
      if (!stu || !reg || reg.student_id !== stu.id) {
        return res.status(403).json({ success: false, message: 'Access denied for this registration.' });
      }
    }

    const result = certificateService.evaluateAndRequestApproval(regId, req.user.id);
    return res.json({
      success: true,
      eligible: result.evaluation.eligible,
      queued: result.queued,
      reasons: result.evaluation.reasons,
      metrics: result.evaluation.metrics,
      certificate: result.certificate
    });
  } catch (err) {
    logger.error('Certificate eligibility check error:', err);
    return res.status(500).json({ success: false, message: 'Failed to evaluate certificate eligibility.' });
  }
});

/**
 * POST /api/certificates/:id/approve (Admin only)
 */
router.post('/:id/approve', roleGuard('admin', 'super_admin'), async (req, res) => {
  try {
    const result = await certificateService.approveCertificate(
      parseInt(req.params.id, 10),
      req.user,
      req,
      {
        allowOverride: req.body && (req.body.override === true || req.body.override === 'true'),
        issueDate: req.body && req.body.issue_date,
        customCertCode: req.body && req.body.certificate_id,
        originUrl: getOriginUrl(req)
      }
    );
    if (!result.ok) {
      return res.status(result.status || 400).json({ success: false, message: result.message, evaluation: result.evaluation });
    }
    return res.json({ success: true, message: 'Certificate approved and issued!', data: result.certificate, artifacts: result.artifacts });
  } catch (err) {
    logger.error('Certificate approve error:', err);
    return res.status(500).json({ success: false, message: 'Failed to approve certificate: ' + err.message });
  }
});

/**
 * POST /api/certificates/approve-registration/:registrationId (Admin only)
 */
router.post('/approve-registration/:registrationId', roleGuard('admin', 'super_admin'), async (req, res) => {
  try {
    const result = await certificateService.approveRegistrationDirect(
      parseInt(req.params.registrationId, 10),
      req.user,
      req,
      {
        allowOverride: req.body && (req.body.override === true || req.body.override === 'true'),
        issueDate: req.body && req.body.issue_date,
        customCertCode: req.body && req.body.certificate_id,
        originUrl: getOriginUrl(req)
      }
    );
    if (!result.ok) {
      return res.status(result.status || 400).json({ success: false, message: result.message, evaluation: result.evaluation });
    }
    return res.json({ success: true, message: 'Certificate approved and issued!', data: result.certificate, artifacts: result.artifacts });
  } catch (err) {
    logger.error('Approve registration certificate error:', err);
    return res.status(500).json({ success: false, message: 'Failed to issue certificate: ' + err.message });
  }
});

/**
 * POST /api/certificates/:id/hold (Admin only)
 */
router.post('/:id/hold', roleGuard('admin', 'super_admin'), (req, res) => {
  try {
    const result = certificateService.holdCertificate(
      parseInt(req.params.id, 10),
      req.body && req.body.reason,
      req.user,
      req
    );
    if (!result.ok) {
      return res.status(result.status || 400).json({ success: false, message: result.message });
    }
    return res.json({ success: true, message: 'Certificate placed on hold.', data: result.certificate });
  } catch (err) {
    logger.error('Hold certificate error:', err);
    return res.status(500).json({ success: false, message: 'Failed to place certificate on hold.' });
  }
});

/**
 * POST /api/certificates/:id/reject (Admin only)
 */
router.post('/:id/reject', roleGuard('admin', 'super_admin'), (req, res) => {
  try {
    const result = certificateService.rejectCertificate(
      parseInt(req.params.id, 10),
      req.body && req.body.reason,
      req.user,
      req
    );
    if (!result.ok) {
      return res.status(result.status || 400).json({ success: false, message: result.message });
    }
    return res.json({ success: true, message: 'Certificate rejected.', data: result.certificate });
  } catch (err) {
    logger.error('Reject certificate error:', err);
    return res.status(500).json({ success: false, message: 'Failed to reject certificate.' });
  }
});

/**
 * POST /api/certificates
 * Admin-only certificate save/issuance endpoint (replaces old unauthenticated stub).
 */
router.post('/', roleGuard('admin', 'super_admin'), async (req, res) => {
  try {
    const db = getDb();
      const {
        registration_id,
        student_id,
        course_id,
        certType,
        type,
        certId,
        certificate_id,
        issueDate,
        issue_date,
        override,
        domain,
        course,
        title,
        metadata
      } = req.body;

      const requestedType = String(certType || type || 'completion').trim().toLowerCase();
      const shouldUseGeneratorFlow = Boolean(certType || type || registration_id || student_id);

      if (shouldUseGeneratorFlow) {
        const issuedTyped = await certificateService.issueCredentialFromGenerator({
          studentId: student_id ? parseInt(student_id, 10) : null,
          registrationId: registration_id ? parseInt(registration_id, 10) : null,
          courseId: course_id ? parseInt(course_id, 10) : null,
          certType: requestedType,
          certCode: certId || certificate_id,
          title: title || domain || course,
          issueDate: issueDate || issue_date,
          metadata: metadata && typeof metadata === 'object' ? metadata : {},
          adminUser: req.user,
          req,
          originUrl: getOriginUrl(req)
        });
        if (!issuedTyped.ok) {
          return res.status(issuedTyped.status || 400).json({ success: false, code: issuedTyped.code, message: issuedTyped.message });
        }
        return res.json({
          success: true,
          message: 'Credential issued and sent to Student Portal!',
          data: issuedTyped.certificate,
          certId: issuedTyped.certificate.certificate_id,
          artifacts: issuedTyped.artifacts
        });
      }

    if (registration_id) {
      const direct = await certificateService.approveRegistrationDirect(
        parseInt(registration_id, 10),
        req.user,
        req,
        {
          allowOverride: override === true || override === 'true',
          reissue: req.body && (req.body.reissue === true || req.body.reissue === 'true'),
          issueDate: issueDate || issue_date,
          customCertCode: certId || certificate_id,
          metadata: metadata && typeof metadata === 'object' ? metadata : undefined,
          originUrl: getOriginUrl(req)
        }
      );
      if (!direct.ok) {
        return res.status(direct.status || 400).json({ success: false, code: direct.code, message: direct.message, data: direct.certificate });
      }
      return res.json({ success: true, message: 'Certificate issued and recorded!', data: direct.certificate, certId: direct.certificate.certificate_id });
    }

    const parsedStudentId = parseInt(student_id, 10);
    if (!parsedStudentId) {
      return res.status(400).json({ success: false, message: 'student_id or registration_id is required.' });
    }
    const student = db.prepare('SELECT id, first_name, last_name, student_id FROM students WHERE id = ? AND deleted_at IS NULL').get(parsedStudentId);
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student not found.' });
    }

    let resolvedCourseId = course_id ? parseInt(course_id, 10) : null;
    if (!resolvedCourseId) {
      const regRow = db.prepare('SELECT course_id FROM registrations WHERE student_id = ? AND deleted_at IS NULL AND COALESCE(LOWER(status), \'\') != \'cancelled\' ORDER BY id DESC LIMIT 1').get(parsedStudentId);
      if (regRow) resolvedCourseId = regRow.course_id;
    }
    if (!resolvedCourseId) {
      return res.status(400).json({ success: false, message: 'Active course enrollment or course_id is required before issuing a certificate.' });
    }

    const regMatch = db.prepare(`
      SELECT id FROM registrations
      WHERE student_id = ? AND course_id = ? AND deleted_at IS NULL AND COALESCE(LOWER(status), '') != 'cancelled'
      ORDER BY id DESC LIMIT 1
    `).get(parsedStudentId, resolvedCourseId);

    const allowOverrideFlag = override === true || override === 'true';
    const reissueFlag = req.body && (req.body.reissue === true || req.body.reissue === 'true');

    if (regMatch) {
      const direct = await certificateService.approveRegistrationDirect(
        regMatch.id,
        req.user,
        req,
        {
          allowOverride: allowOverrideFlag,
          reissue: reissueFlag,
          issueDate: issueDate || issue_date,
          customCertCode: certId || certificate_id,
          metadata: metadata && typeof metadata === 'object' ? metadata : undefined,
          originUrl: getOriginUrl(req)
        }
      );
      if (!direct.ok) {
        return res.status(direct.status || 400).json({ success: false, code: direct.code, message: direct.message, data: direct.certificate });
      }
      return res.json({ success: true, message: 'Certificate issued and recorded!', data: direct.certificate, certId: direct.certificate.certificate_id, artifacts: direct.artifacts });
    }

    // Never allow issuing certificates for unregistered / uncompleted requirements unless explicit Admin override
    if (!allowOverrideFlag) {
      return res.status(400).json({
        success: false,
        message: 'Student does not have an active completed enrollment for this course meeting attendance, fee, and project requirements.'
      });
    }

    const existingStandalone = db.prepare(`
      SELECT * FROM certificates
      WHERE student_id = ? AND course_id = ? AND COALESCE(type, 'completion') = 'completion'
        AND status = 'issued' AND approval_status = 'approved'
      LIMIT 1
    `).get(parsedStudentId, resolvedCourseId);
    if (existingStandalone && !reissueFlag) {
      return res.status(409).json({
        success: false,
        code: 'DUPLICATE_CERTIFICATE',
        message: `Certificate ${existingStandalone.certificate_id} is already issued for this student and course.`,
        data: existingStandalone
      });
    }

    const finalCode = (certId || certificate_id || '').trim() || generateCertificateId(db);
    const verifyUrl = certificateService.buildVerifyUrl(finalCode, getOriginUrl(req));
    const courseRow = db.prepare('SELECT title, category, duration FROM courses WHERE id = ?').get(resolvedCourseId);
    const issued = Certificate.createDirectIssued({
      certificateId: finalCode,
      studentId: parsedStudentId,
      courseId: resolvedCourseId,
      registrationId: null,
      type: 'completion',
      title: `${domain || course || (courseRow && courseRow.title) || 'Program'} Certificate`,
      issueDate: issueDate || issue_date || null,
      verificationUrl: verifyUrl,
      approvedBy: req.user.id,
      metadata: { issuedFromGenerator: true, adminOverride: true }
    });

    const artifacts = await certificateService.ensureCertificateArtifacts(issued);
    const finalCert = Certificate.approveAndIssue(issued.id, {
      certificateId: finalCode,
      approvedBy: req.user.id,
      pdfPath: artifacts.pdfUrl,
      pngPath: artifacts.pngUrl,
      verificationUrl: verifyUrl
    });

    logAudit(req, {
      action: 'CREATE_ISSUED_CERTIFICATE',
      module: 'certificates',
      entityType: 'certificate',
      entityId: finalCert.id,
      newValues: { certificate_id: finalCert.certificate_id, student_id: parsedStudentId }
    });

    return res.json({ success: true, message: 'Certificate issued and stored!', data: finalCert, certId: finalCert.certificate_id, artifacts });
  } catch (err) {
    logger.error('POST /api/certificates error:', err);
    return res.status(500).json({ success: false, message: 'Failed to create certificate: ' + err.message });
  }
});

/**
 * GET /api/certificates/:id/download?format=pdf|png
 * Repeated download allowed once approved/issued; strictly validates ownership.
 */
router.get('/:id/download', roleGuard('student', 'admin', 'super_admin'), async (req, res) => {
  try {
    const db = getDb();
    const rawId = req.params.id;
    let cert = !isNaN(rawId) ? Certificate.findById(parseInt(rawId, 10)) : Certificate.findByCertificateId(rawId);
    if (!cert) {
      return res.status(404).json({ success: false, message: 'Certificate not found.' });
    }

    if (req.user.role === 'student') {
      const stu = db.prepare('SELECT id FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
      if (!stu || cert.student_id !== stu.id) {
        return res.status(403).json({ success: false, message: 'Access denied. You can only download your own certificates.' });
      }
    }

    if (cert.approval_status !== 'approved' || cert.status !== 'issued') {
      return res.status(403).json({
        success: false,
        message: cert.approval_status === 'on_hold'
          ? `Certificate is currently ON HOLD (${cert.hold_reason || 'Admin review'})`
          : (cert.approval_status === 'rejected'
            ? `Certificate request was REJECTED (${cert.rejected_reason || 'Contact Admin'})`
            : 'Certificate has not been approved and issued by Admin yet.')
      });
    }

    const format = String(req.query.format || 'pdf').toLowerCase() === 'png' ? 'png' : 'pdf';
    const rawDocType = String(req.query.docType || '').trim().toLowerCase();
    const allowedDocTypes = ['internship', 'training', 'attendance', 'project', 'completion', 'offer_letter'];
    if (rawDocType && !allowedDocTypes.includes(rawDocType)) {
      return res.status(400).json({ success: false, message: 'Invalid certificate document type.' });
    }
    const certBaseType = String(cert.type || '').toLowerCase();
    const isDirectCompletionMatch = certBaseType === 'completion' && ['completion', 'internship', 'training'].includes(rawDocType);
    if (req.user.role === 'student' && rawDocType && rawDocType !== 'offer_letter' && cert.registration_id && certBaseType !== rawDocType && !isDirectCompletionMatch) {
      const regMeta = db.prepare('SELECT requirements, program_type FROM registrations WHERE id = ?').get(cert.registration_id);
      const rawReq = regMeta && regMeta.requirements ? String(regMeta.requirements).trim().toLowerCase() : '';
      const regProgType = regMeta && regMeta.program_type ? String(regMeta.program_type).trim().toLowerCase() : '';
      if (rawDocType === 'internship' && regProgType === 'training' && rawReq && !/internship/.test(rawReq)) {
        return res.status(403).json({
          success: false,
          message: 'Internship certificate is not valid for a Training program enrollment.'
        });
      }
      if (rawReq) {
        const wantsAttendance = /attendance/.test(rawReq);
        const wantsProject = /project/.test(rawReq);
        const wantsComp = /completion|graduation|certificate|internship|training/.test(rawReq);
        const permitted =
          (rawDocType === 'attendance' && wantsAttendance) ||
          (rawDocType === 'project' && wantsProject) ||
          (['internship', 'training', 'completion'].includes(rawDocType) && (wantsComp || (!wantsAttendance && !wantsProject)));
        if (!permitted) {
          return res.status(403).json({
            success: false,
            message: `This certificate type (${rawDocType}) was not selected during enrollment.`
          });
        }
      }
    }
    const docType = rawDocType && rawDocType !== 'completion' ? rawDocType : null;
    const baseSafeName = String(cert.certificate_id || 'AROX_Certificate').replace(/[^a-zA-Z0-9_-]+/g, '_');
    const safeName = docType ? `${baseSafeName}_${docType}.${format}` : `${baseSafeName}.${format}`;

    // Track repeated downloads cleanly in audit/reissue_count
    try {
      logAudit(req, {
        action: 'DOWNLOAD_CERTIFICATE',
        module: 'certificates',
        entityType: 'certificate',
        entityId: cert.id,
        newValues: { format, docType: docType || 'completion', certificate_id: cert.certificate_id }
      });
    } catch (_) {}

    if (docType) {
      const buf = format === 'png'
        ? certificateService.generateCertificatePngBuffer(cert, docType)
        : await certificateService.generateCertificatePdfBuffer(cert, docType);
      res.setHeader('Content-Type', format === 'png' ? 'image/png' : 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      return res.send(buf);
    }

    const artifacts = await certificateService.ensureCertificateArtifacts(cert);
    const filePath = format === 'png' ? artifacts.pngDiskPath : artifacts.pdfDiskPath;

    if (fs.existsSync(filePath)) {
      res.setHeader('Content-Type', format === 'png' ? 'image/png' : 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      return res.sendFile(filePath);
    }

    const buf = format === 'png'
      ? certificateService.generateCertificatePngBuffer(cert)
      : await certificateService.generateCertificatePdfBuffer(cert);
    res.setHeader('Content-Type', format === 'png' ? 'image/png' : 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    return res.send(buf);
  } catch (err) {
    logger.error('Certificate download error:', err);
    return res.status(500).json({ success: false, message: 'Failed to download certificate.' });
  }
});

module.exports = router;
