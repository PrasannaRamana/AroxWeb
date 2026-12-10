const { Referral, User } = require('../../models');
const { getDb } = require('../../config/database');
const logger = require('../../utils/logger');

exports.index = (req, res) => {
  try {
    const db = getDb();
    const referrals = Referral.findAll();

    // Build employee-wise referred students grouping (Employee + unique Referral Code + attributed students)
    const empUsers = db.prepare(`
      SELECT id, first_name, last_name, email, phone, designation, department, status, referral_code
      FROM users
      WHERE role_id = 4 AND deleted_at IS NULL
      ORDER BY first_name ASC, last_name ASC
    `).all();

    const employeeReferrals = empUsers.map(emp => {
      const refCode = emp.referral_code || User.ensureEmployeeReferralCode(
        emp.id, emp.first_name, emp.last_name, emp.email, null
      );

      const empCodesRows = db.prepare(`
        SELECT UPPER(TRIM(code)) as code FROM referrals WHERE employee_id = ?
      `).all(emp.id);
      const codeSet = new Set(empCodesRows.map(r => r.code).filter(Boolean));
      if (refCode) codeSet.add(String(refCode).trim().toUpperCase());
      const upperCodes = Array.from(codeSet);

      let students = [];
      if (upperCodes.length > 0) {
        const placeholders = upperCodes.map(() => '?').join(', ');
        students = db.prepare(`
          SELECT
            s.id,
            s.student_id,
            s.first_name,
            s.last_name,
            s.email,
            s.phone,
            s.college,
            s.department,
            COALESCE(NULLIF(r.referral_code, ''), ?) as applied_referral_code,
            s.created_at as account_created_at,
            r.id as reg_db_id,
            r.registration_id,
            r.status as reg_status,
            r.mode as reg_mode,
            r.created_at as registered_at,
            c.title as course_title
          FROM registrations r
          JOIN students s ON r.student_id = s.id
          LEFT JOIN courses c ON r.course_id = c.id
          WHERE s.deleted_at IS NULL AND r.deleted_at IS NULL AND COALESCE(LOWER(r.status), '') != 'cancelled' AND (
            r.referred_by = ?
            OR UPPER(TRIM(COALESCE(r.referral_code, ''))) IN (${placeholders})
          )
          UNION ALL
          SELECT
            s.id,
            s.student_id,
            s.first_name,
            s.last_name,
            s.email,
            s.phone,
            s.college,
            s.department,
            COALESCE(NULLIF(s.referral_code, ''), ?) as applied_referral_code,
            s.created_at as account_created_at,
            NULL as reg_db_id,
            NULL as registration_id,
            NULL as reg_status,
            NULL as reg_mode,
            s.created_at as registered_at,
            NULL as course_title
          FROM students s
          WHERE s.deleted_at IS NULL AND (
            s.referred_by = ?
            OR UPPER(TRIM(COALESCE(s.referral_code, ''))) IN (${placeholders})
          )
          AND NOT EXISTS (
            SELECT 1 FROM registrations r2
            WHERE r2.student_id = s.id AND r2.deleted_at IS NULL AND COALESCE(LOWER(r2.status), '') != 'cancelled' AND (
              r2.referred_by = ?
              OR UPPER(TRIM(COALESCE(r2.referral_code, ''))) IN (${placeholders})
            )
          )
          ORDER BY registered_at DESC
        `).all(refCode || '', emp.id, ...upperCodes, refCode || '', emp.id, ...upperCodes, emp.id, ...upperCodes);
      } else {
        students = db.prepare(`
          SELECT
            s.id,
            s.student_id,
            s.first_name,
            s.last_name,
            s.email,
            s.phone,
            s.college,
            s.department,
            NULLIF(r.referral_code, '') as applied_referral_code,
            s.created_at as account_created_at,
            r.id as reg_db_id,
            r.registration_id,
            r.status as reg_status,
            r.mode as reg_mode,
            r.created_at as registered_at,
            c.title as course_title
          FROM registrations r
          JOIN students s ON r.student_id = s.id
          LEFT JOIN courses c ON r.course_id = c.id
          WHERE s.deleted_at IS NULL AND r.deleted_at IS NULL AND COALESCE(LOWER(r.status), '') != 'cancelled' AND r.referred_by = ?
          UNION ALL
          SELECT
            s.id,
            s.student_id,
            s.first_name,
            s.last_name,
            s.email,
            s.phone,
            s.college,
            s.department,
            s.referral_code as applied_referral_code,
            s.created_at as account_created_at,
            NULL as reg_db_id,
            NULL as registration_id,
            NULL as reg_status,
            NULL as reg_mode,
            s.created_at as registered_at,
            NULL as course_title
          FROM students s
          WHERE s.deleted_at IS NULL AND s.referred_by = ?
            AND NOT EXISTS (
              SELECT 1 FROM registrations r2
              WHERE r2.student_id = s.id AND r2.deleted_at IS NULL AND COALESCE(LOWER(r2.status), '') != 'cancelled' AND r2.referred_by = ?
            )
          ORDER BY registered_at DESC
        `).all(emp.id, emp.id, emp.id);
      }

      return {
        employee: {
          ...emp,
          referral_code: refCode
        },
        referral_code: refCode,
        students
      };
    });

    const empCountByEmpId = new Map();
    const empCountByCode = new Map();
    for (const grp of employeeReferrals) {
      const cnt = Array.isArray(grp.students) ? grp.students.length : 0;
      if (grp.employee && grp.employee.id) {
        empCountByEmpId.set(String(grp.employee.id), cnt);
      }
      if (grp.referral_code) {
        empCountByCode.set(String(grp.referral_code).trim().toUpperCase(), cnt);
      }
    }

    const enrichedReferrals = (referrals || []).map(ref => {
      const codeKey = String(ref.code || '').trim().toUpperCase();
      const empKey = ref.employee_id ? String(ref.employee_id) : '';
      let actualCount = null;
      if (empKey && empCountByEmpId.has(empKey)) {
        actualCount = empCountByEmpId.get(empKey);
      } else if (codeKey && empCountByCode.has(codeKey)) {
        actualCount = empCountByCode.get(codeKey);
      } else {
        try {
          actualCount = (Referral.getReferredStudents(ref.id) || []).length;
        } catch (_) {
          actualCount = Number(ref.times_used || 0);
        }
      }
      return {
        ...ref,
        actual_student_count: Number(actualCount || 0)
      };
    });

    res.render('admin/referrals/index', {
      layout: 'layouts/admin',
      title: 'Referral Management | AROX ERP',
      pageTitle: 'Referral Management',
      currentPath: '/admin/referrals',
      user: req.user,
      referrals: enrichedReferrals,
      employeeReferrals
    });
  } catch (error) {
    logger.error('Admin Referrals Index Error:', error);
    res.status(500).render('website/error', {
      layout: 'layouts/admin',
      title: 'Error - AROX ERP',
      code: 500,
      message: 'Failed to load referral management page.',
      user: req.user
    });
  }
};

