const { getDb, flushDbToDisk } = require('../config/database');
const User = require('../models/User');
const Student = require('../models/Student');
const Course = require('../models/Course');
const Registration = require('../models/Registration');
const { generateStudentId, generateRegistrationId, generatePassword, calculateGST, splitFullName, normalizeNamePair, formatDisplayName } = require('../utils/helpers');
const paymentService = require('../services/paymentService');
const pdfService = require('../services/pdfService');
const emailService = require('../services/emailService');
const logger = require('../utils/logger');

// Safe require for Internship (may not exist in all deployments)
let Internship;
try {
  Internship = require('../models/Internship');
} catch (e) {
  Internship = null;
}

const registrationController = {
  /**
   * POST /api/registrations
   * Complete registration flow (all steps combined)
   */
  async create(req, res) {
    const db = getDb();
    
    try {
      const {
        // Step 1: Personal
        first_name, last_name, email, phone, gender, dob, address, city, state, pincode,
        // Step 2: College
        college, university, degree, department, year_of_study, graduation_year, roll_number,
        // Step 3: Course
        course_id, internship_id,
        // Step 4: Payment
        payment_plan, payment_method, coupon_code
      } = req.body;

      // Validate required fields (last_name is optional for single-word names)
      if (!first_name || !email || !phone || !course_id) {
        return res.status(400).json({
          success: false,
          message: 'Missing required fields: first_name, email, phone, and course_id are required.'
        });
      }
      const normCreateName = normalizeNamePair(first_name, last_name);
      const cleanFirst = normCreateName.first_name;
      const cleanLast = normCreateName.last_name;

      // Check if email already registered (case-insensitive)
      const cleanEmail = String(email || '').trim().toLowerCase();
      const existingUser = User.findByEmail(cleanEmail);
      const existingStudent = Student.findByEmail(cleanEmail);
      if (existingStudent) {
        return res.status(409).json({
          success: false,
          message: 'A student with this email already exists.'
        });
      }
      if (existingUser) {
        return res.status(409).json({
          success: false,
          message: 'A user account with this email already exists. Please log in.'
        });
      }

      // Get course details
      const course = Course.findById(course_id);
      if (!course) {
        return res.status(404).json({ success: false, message: 'Course not found.' });
      }

      // Calculate pricing
      const basePrice = course.discounted_price || course.price || 0;
      let discount = 0;
      let appliedCoupon = null;

      if (coupon_code) {
        const couponResult = paymentService.verifyCoupon(db, coupon_code, basePrice);
        if (couponResult.valid) {
          discount = couponResult.coupon.discount;
          appliedCoupon = couponResult.coupon;
        }
      }

      // Check for referral code if provided (supports active referrals table + active employee referral codes)
      const rawRefCode = (req.body.referral_code || req.body.referral || '').trim().toUpperCase();
      let validatedReferralCode = null;
      let referredByEmployeeId = null;
      let referralDiscount = 0;

      if (rawRefCode) {
        const refRecord = db.prepare('SELECT * FROM referrals WHERE UPPER(TRIM(code)) = ? AND is_active = 1').get(rawRefCode);
        const empRefUser = db.prepare(`
          SELECT u.id, u.referral_code
          FROM users u
          LEFT JOIN roles rl ON u.role_id = rl.id
          WHERE UPPER(TRIM(u.referral_code)) = ?
            AND u.deleted_at IS NULL
            AND (u.role_id = 4 OR LOWER(COALESCE(rl.name, '')) IN ('employee', 'trainer', 'staff'))
        `).get(rawRefCode);
        if (!refRecord && !empRefUser) {
          return res.status(400).json({
            success: false,
            message: `Invalid referral code "${rawRefCode}". Please check code or leave blank.`
          });
        }
        if (refRecord && refRecord.max_uses > 0 && refRecord.times_used >= refRecord.max_uses) {
          return res.status(400).json({
            success: false,
            message: `Referral code "${rawRefCode}" has reached its maximum usage limit.`
          });
        }
        validatedReferralCode = (refRecord ? refRecord.code : empRefUser.referral_code).trim().toUpperCase();
        referredByEmployeeId = (refRecord && refRecord.employee_id) || (empRefUser && empRefUser.id) || null;
        referralDiscount = refRecord ? Math.round(basePrice * ((refRecord.discount_percent || 0) / 100)) : 0;
      }

      if (referralDiscount > discount) {
        discount = referralDiscount;
      }

      const priceAfterDiscount = basePrice - discount;
      const gstInfo = calculateGST(priceAfterDiscount);
      const totalAmount = priceAfterDiscount;
      
      // Calculate payment amounts based on plan
      let paidAmount = totalAmount;
      let balanceAmount = 0;

      if (payment_plan === 'advance') {
        paidAmount = Math.round(totalAmount * 0.5); // 50% advance
        balanceAmount = totalAmount - paidAmount;
      }

      // Generate IDs (reg-id is omitted for course enrollments)
      const rawSubmittedPassword = String((req.body && req.body.password) || '');
      if (!rawSubmittedPassword || rawSubmittedPassword.trim().length < 6) {
        return res.status(400).json({
          success: false,
          code: 'PASSWORD_REQUIRED',
          message: 'Please create a password (minimum 6 characters) for your new account.'
        });
      }
      const studentId = generateStudentId(db);
      const registrationId = null;
      const rawPassword = rawSubmittedPassword;

      // Start transaction
      const transaction = db.transaction(() => {
        // 1. Create user account
        const userResult = db.prepare(`
          INSERT INTO users (email, password_hash, role_id, status, first_name, last_name, phone, email_verified, password_changed)
          VALUES (?, ?, 3, 'active', ?, ?, ?, 0, 1)
        `).run(cleanEmail, require('bcryptjs').hashSync(rawPassword, 12), cleanFirst, cleanLast, phone);

        const userId = userResult.lastInsertRowid;

        // 2. Create student profile
        const photoPath = req.file ? `/uploads/photos/${req.file.filename}` : null;
        
        const studentResult = db.prepare(`
          INSERT INTO students (
            user_id, student_id, photo, first_name, last_name, email, phone,
            gender, dob, address, city, state, pincode,
            college, university, degree, department, year_of_study, graduation_year, roll_number,
            referred_by, referral_code, profile_completed
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        `).run(
          userId, studentId, photoPath, cleanFirst, cleanLast, cleanEmail, phone,
          gender, dob, address, city || '', state || '', pincode || '',
          college, university, degree, department, year_of_study, graduation_year, roll_number || '',
          referredByEmployeeId, validatedReferralCode || null
        );

        const studentDbId = studentResult.lastInsertRowid;

        // 3. Create registration with individual start/end dates & duration tracking
        const batchService = require('../services/batchService');
        const requestedSchedule = batchService.normalizeScheduleDays(
          req.body.requested_schedule_days || req.body.class_schedule || req.body.schedule_days || req.body.preferred_schedule
        );
        const requestedDurationMode = req.body.duration_mode ? String(req.body.duration_mode).trim().toLowerCase() : null;
        const createDur = batchService.parseDurationDays(
          req.body.course_duration || course.duration,
          req.body.duration_days,
          { durationMode: requestedDurationMode }
        );
        const createTrack = batchService.findMatchingDurationTrack(db, course_id, req.body.course_duration || course.duration, createDur.duration_days);
        const createStart = (req.body.start_date && String(req.body.start_date).trim()) ? String(req.body.start_date).trim().slice(0, 10) : batchService.getTodayIST();
        const createEndCalc = batchService.calculateExpectedEndDate(createStart, createDur.duration_days, {
          durationMode: createDur.duration_mode,
          scheduleDays: requestedSchedule || 'Mon-Sat'
        });
        const rawCreateHint = String(req.body.program_type || req.body.enrollment_type || req.body.category || req.body.from || '').trim().toLowerCase();
        const createProgramType = (
          rawCreateHint === 'internship' || rawCreateHint === 'internships' ||
          internship_id ||
          (rawCreateHint !== 'training' && String(course.category || '').toLowerCase() === 'internship')
        ) ? 'internship' : 'training';
        const createReqsRaw = req.body.requirements !== undefined ? req.body.requirements : req.body.certificate_types;
        const createReqs = Array.isArray(createReqsRaw)
          ? (createReqsRaw.map(v => String(v || '').trim()).filter(Boolean).join(', ') || null)
          : (createReqsRaw ? String(createReqsRaw).trim() : null);

        const regResult = db.prepare(`
          INSERT INTO registrations (
            registration_id, student_id, course_id, internship_id, program_type,
            duration_track_id, duration_days, duration_unit, duration_mode,
            requested_schedule_days, confirmed_schedule_days, batch_name, start_date, end_date, mode,
            status, assignment_confirmed, payment_plan, total_amount, paid_amount, balance_amount,
            coupon_code, referral_code, referred_by, discount_amount, gst_amount, requirements
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          registrationId, studentDbId, course_id, internship_id || null, createProgramType,
          createTrack ? createTrack.id : null, createDur.duration_days, createDur.duration_unit, createDur.duration_mode || 'calendar_days',
          requestedSchedule, req.body.batch_name || null, createStart, createEndCalc.expected_end_date, req.body.learning_mode || req.body.mode || course.mode || 'online',
          'pending', 0, payment_plan || 'full', totalAmount, paidAmount, balanceAmount,
          coupon_code || null, validatedReferralCode || null, referredByEmployeeId || null, discount, gstInfo.gstAmount, createReqs
        );

        const regDbId = regResult.lastInsertRowid;

        // 4. Increment enrollment counters
        Course.incrementEnrollment(course_id);
        if (internship_id && Internship) {
          try {
            Internship.incrementEnrollment(internship_id);
          } catch (e) {
            logger.warn('Could not increment internship enrollment:', e.message);
          }
        }

        // 5. Use coupon or referral if applied
        if (appliedCoupon) {
          paymentService.useCoupon(db, coupon_code);
        }
        if (validatedReferralCode) {
          db.prepare('UPDATE referrals SET times_used = times_used + 1, updated_at = CURRENT_TIMESTAMP WHERE UPPER(code) = ?').run(validatedReferralCode);
        }

        // 6. Log activity
        try {
          db.prepare(`
            INSERT INTO activity_logs (user_id, action, module, entity_type, entity_id, description)
            VALUES (?, 'registration', 'registrations', 'registration', ?, ?)
          `).run(userId, regDbId, `New registration: ${first_name} ${last_name} for ${course.title}`);
        } catch (e) {
          logger.warn('Activity log write failed:', e.message);
        }

        return {
          userId,
          studentDbId,
          regDbId,
          studentId,
          registrationId,
          createStart,
          createEnd: createEndCalc.expected_end_date,
          createMode: req.body.learning_mode || req.body.mode || course.mode || 'online',
          createBatchName: req.body.batch_name || null
        };
      });

      const result = transaction();

      // Generate offer letter (async, don't block response; never attach unassigned course batch_name)
      pdfService.generateOfferLetter(
        { student_id: studentId, first_name, last_name },
        { registration_id: registrationId, batch_name: result.createBatchName, start_date: result.createStart, end_date: result.createEnd, mode: result.createMode },
        course
      ).then(pdf => {
        db.prepare('UPDATE registrations SET offer_letter_generated = 1, offer_letter_path = ? WHERE id = ?')
          .run(pdf.relativePath, result.regDbId);
      }).catch(err => logger.error('Offer letter generation failed:', err));

      // Send welcome email (async)
      emailService.sendWelcomeEmail(
        { first_name, last_name, email, student_id: studentId },
        { email }
      ).catch(err => logger.error('Welcome email failed:', err));

      const syncService = require('../services/syncService');
      const Notification = require('../models/Notification');

      if (validatedReferralCode) {
        syncService.broadcast('referral:used', {
          code: validatedReferralCode,
          studentName: `${first_name} ${last_name}`,
          message: `Referral code ${validatedReferralCode} used by ${first_name} ${last_name}.`
        });

        const refOwner = db.prepare(`
          SELECT id as emp_id FROM users WHERE UPPER(referral_code) = UPPER(?) AND deleted_at IS NULL
          UNION
          SELECT employee_id as emp_id FROM referrals WHERE UPPER(code) = UPPER(?) AND employee_id IS NOT NULL
          LIMIT 1
        `).get(validatedReferralCode, validatedReferralCode);
        if (refOwner && refOwner.emp_id) {
          Notification.createTargeted({
            recipientUserId: refOwner.emp_id,
            recipientRole: 'employee',
            eventType: 'referral:used',
            title: 'Referred Student Registered',
            message: `${first_name} ${last_name} registered using your referral code ${validatedReferralCode}.`,
            targetUrl: '/employee/students'
          });
        }
      }

      Notification.notifyAdmins({
        actorUserId: req.user ? req.user.id : null,
        eventType: 'registration:created',
        title: 'New Course Registration',
        message: `${first_name} ${last_name} registered for ${course.title}.`,
        targetUrl: '/admin/internships'
      });

      if (req.user && result.studentDbId) {
        Notification.notifyStudentByDbId(result.studentDbId, {
          actorUserId: req.user.id,
          actorName: `${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || 'Admin',
          eventType: totalAmount > 0 ? 'fee:assigned' : 'registration:created',
          title: totalAmount > 0 ? 'Program Enrolled & Fee Assigned' : 'Program Enrolled',
          message: totalAmount > 0
            ? `You are enrolled in ${course.title}. Total Fee: ₹${Number(totalAmount).toLocaleString('en-IN')} (Balance: ₹${Number(balanceAmount).toLocaleString('en-IN')}).`
            : `You have been enrolled in ${course.title}.`,
          targetUrl: totalAmount > 0 ? '/student/payments' : '/student/courses'
        });
      }

      res.status(201).json({
        success: true,
        message: 'Registration successful! 🎉',
        data: {
          studentId,
          registrationId,
          courseName: course.title,
          batchName: course.batch_name,
          startDate: course.start_date,
          endDate: course.end_date,
          mode: course.mode || 'online',
          trainerName: course.trainer_name,
          totalAmount: totalAmount,
          paidAmount,
          balanceAmount,
          discount,
          gst: gstInfo.gstAmount,
          paymentPlan: payment_plan || 'full',
          credentials: {
            email
          },
          offerLetterUrl: `/api/registrations/${result.regDbId}/offer-letter`
        }
      });
    } catch (error) {
      logger.error('Registration error:', error);
      res.status(500).json({ success: false, message: 'Registration failed. Please try again.' });
    }
  },

  /**
   * GET /api/registrations/:regId/offer-letter
   */

  /**
   * POST /api/registrations/apply
   * Public application submission
   */
  /**
   * POST /api/registrations/check-email
   * Public, lightweight check used by enrollment forms to immediately detect
   * an existing Student account before the applicant continues.
   */
  checkEmail(req, res) {
    const db = getDb();
    try {
      const email = String((req.body && req.body.email) || (req.query && req.query.email) || '').trim().toLowerCase();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
      }

      const existingUser = db.prepare(
        'SELECT id FROM users WHERE LOWER(TRIM(email)) = ? AND deleted_at IS NULL LIMIT 1'
      ).get(email);
      const existingStudent = db.prepare(
        'SELECT id, student_id FROM students WHERE LOWER(TRIM(email)) = ? AND deleted_at IS NULL LIMIT 1'
      ).get(email);
      const exists = !!(existingUser || existingStudent);

      return res.json({
        success: true,
        exists,
        loginUrl: exists ? '/login?role=student' : null,
        message: exists
          ? 'An account with this email already exists. Please log in to continue enrollment.'
          : 'Email is available for a new enrollment.'
      });
    } catch (err) {
      logger.error('Check enrollment email error:', err);
      return res.status(500).json({ success: false, message: 'Could not check email availability.' });
    }
  },

  async apply(req, res) {
    const db = getDb();
    
    try {
      const {
        // Step 1: Personal
        first_name, last_name, email, phone, gender,
        // Step 2: College
        college, university, degree, department, year_of_study, graduation_year,
        // Step 3: Course
        course, course_start_date, course_duration, requirements,
        // Step 4: Payment
        payment_plan
      } = req.body;

      // Identify authenticated student session first so logged-in students submitting only course details resolve seamlessly
      const isStudentSession = !!(req.user && req.user.id && String(req.user.role || '').toLowerCase() === 'student');
      const authUserEarly = isStudentSession
        ? db.prepare('SELECT id, email, status, first_name, last_name, phone FROM users WHERE id = ? AND deleted_at IS NULL').get(req.user.id)
        : null;
      const authStudentEarly = isStudentSession
        ? db.prepare('SELECT * FROM students WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id)
        : null;

      const resolvedFirstName = String(first_name || (authStudentEarly && authStudentEarly.first_name) || (authUserEarly && authUserEarly.first_name) || '').trim();
      const resolvedLastName = last_name !== undefined ? last_name : ((authStudentEarly && authStudentEarly.last_name) || (authUserEarly && authUserEarly.last_name) || '');
      const emailClean = String(email || (authStudentEarly && authStudentEarly.email) || (authUserEarly && authUserEarly.email) || '').trim().toLowerCase();
      const resolvedPhone = String(phone || (authStudentEarly && authStudentEarly.phone) || (authUserEarly && authUserEarly.phone) || '').trim();

      if (!resolvedFirstName || !emailClean || !resolvedPhone || resolvedPhone === 'N/A') {
        return res.status(400).json({
          success: false,
          message: 'Missing required fields: first_name, email, and phone are required.'
        });
      }
      const normApplyName = normalizeNamePair(resolvedFirstName, resolvedLastName);
      const applyFirstName = normApplyName.first_name;
      const applyLastName = normApplyName.last_name;
      const applyDisplayName = formatDisplayName(applyFirstName, applyLastName, emailClean);

      // Normalize selected requirements (offer_letter, completion, attendance, project)
      const rawReqSource = (requirements !== undefined && requirements !== null && requirements !== '')
        ? requirements
        : req.body.certificate_types;
      let normalizedRequirements = null;
      if (Array.isArray(rawReqSource)) {
        normalizedRequirements = rawReqSource.map(r => String(r || '').trim()).filter(Boolean).join(', ') || null;
      } else if (typeof rawReqSource === 'string' && rawReqSource.trim()) {
        const trimmedReq = rawReqSource.trim();
        if (trimmedReq.startsWith('[')) {
          try {
            const parsedReqs = JSON.parse(trimmedReq);
            if (Array.isArray(parsedReqs)) {
              normalizedRequirements = parsedReqs.map(r => String(r || '').trim()).filter(Boolean).join(', ') || null;
            }
          } catch (_) {}
        }
        if (!normalizedRequirements) {
          normalizedRequirements = trimmedReq;
        }
      }

      // Determine requested program type ('internship' vs 'training') explicitly when provided
      const rawCourse = (course || req.body.course_name || req.body.track || req.body.program || '').trim();
      const rawTypeHint = String(
        req.body.program_type || req.body.enrollment_type || req.body.category || req.body.from || ''
      ).trim().toLowerCase();
      let explicitProgramType = null;
      if (rawTypeHint === 'internship' || rawTypeHint === 'internships') {
        explicitProgramType = 'internship';
      } else if (rawTypeHint === 'training' || rawTypeHint === 'course' || rawTypeHint === 'courses') {
        explicitProgramType = 'training';
      } else if (/internship/i.test(rawCourse) || req.body.internship_id) {
        explicitProgramType = 'internship';
      }

      // Find or get course (matching requested category when specified so training and internship tracks stay separate)
      let courseRecord = null;
      if (req.body.course_id) {
        const byId = Course.findById(req.body.course_id);
        if (byId && (!explicitProgramType || String(byId.category || 'training').toLowerCase() === explicitProgramType)) {
          courseRecord = byId;
        }
      }

      if (!courseRecord && rawCourse) {
        const cleanName = rawCourse.replace(/\s+(Internship|Training|Program)$/i, '').trim();
        const { slugify } = require('../utils/helpers');
        const slug = slugify(cleanName || rawCourse);
        const catFilter = explicitProgramType ? " AND LOWER(COALESCE(category, 'training')) = ?" : '';
        const catParams = explicitProgramType ? [explicitProgramType] : [];

        // 1. Exact case-insensitive match
        courseRecord = db.prepare(`SELECT * FROM courses WHERE deleted_at IS NULL${catFilter} AND LOWER(TRIM(title)) = LOWER(TRIM(?))`).get(...catParams, rawCourse);

        // 2. Cleaned name match (e.g. without trailing "Internship")
        if (!courseRecord && cleanName) {
          courseRecord = db.prepare(`SELECT * FROM courses WHERE deleted_at IS NULL${catFilter} AND LOWER(TRIM(title)) = LOWER(TRIM(?))`).get(...catParams, cleanName);
        }

        // 3. Slug match
        if (!courseRecord && slug) {
          const slugCandidates = explicitProgramType === 'internship' ? [slugify(rawCourse), `${slug}-internship`, slug] : [slugify(rawCourse), slug];
          for (const sCand of slugCandidates) {
            if (!sCand) continue;
            courseRecord = db.prepare(`SELECT * FROM courses WHERE deleted_at IS NULL${catFilter} AND slug = ?`).get(...catParams, sCand);
            if (courseRecord) break;
          }
        }

        // 4. Partial LIKE match
        if (!courseRecord && cleanName) {
          courseRecord = db.prepare(`SELECT * FROM courses WHERE deleted_at IS NULL${catFilter} AND LOWER(title) LIKE LOWER(?)`).get(...catParams, `%${cleanName}%`);
        }

        // Fallback to any category ONLY when program type was not explicitly specified
        if (!courseRecord && !explicitProgramType) {
          courseRecord = db.prepare('SELECT * FROM courses WHERE deleted_at IS NULL AND LOWER(TRIM(title)) = LOWER(TRIM(?))').get(rawCourse)
            || (cleanName ? db.prepare('SELECT * FROM courses WHERE deleted_at IS NULL AND LOWER(TRIM(title)) = LOWER(TRIM(?))').get(cleanName) : null)
            || (slug ? db.prepare('SELECT * FROM courses WHERE deleted_at IS NULL AND slug = ?').get(slug) : null)
            || (cleanName ? db.prepare('SELECT * FROM courses WHERE deleted_at IS NULL AND LOWER(title) LIKE LOWER(?)').get(`%${cleanName}%`) : null);
        }

        // 5. If STILL not found, auto-create this exact course record dynamically with accurate category + Website catalog data
        if (!courseRecord) {
          const isInternship = explicitProgramType === 'internship';
          const baseClean = cleanName || rawCourse;
          const finalTitle = isInternship
            ? (/internship/i.test(rawCourse) ? rawCourse : `${baseClean} Internship`)
            : baseClean;
          let finalSlug = slugify(finalTitle) || `program-${Date.now()}`;
          if (db.prepare('SELECT id FROM courses WHERE slug = ?').get(finalSlug)) {
            finalSlug = `${finalSlug}-${Date.now().toString().slice(-4)}`;
          }
          const coursePrice = 0; // Fee remains unassigned (₹0) until explicitly configured by Admin
          const { findWebsiteCourseMatch, extractCourseRichData } = require('../data/websiteCatalog');
          const webMatch = findWebsiteCourseMatch({ title: finalTitle, slug: finalSlug, programType: explicitProgramType });
          const richData = webMatch ? extractCourseRichData(webMatch) : null;

          const result = db.prepare(`
            INSERT INTO courses (
              slug, title, short_description, description, duration, price, discounted_price,
              category, status, is_active, batch_name, start_date, curriculum, skills, projects, learning_outcomes, tech_stack
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, NULL, NULL, ?, ?, ?, ?, ?)
          `).run(
            finalSlug,
            finalTitle,
            richData ? (richData.short_description || null) : null,
            richData ? (richData.description || null) : null,
            course_duration || '3 Months',
            coursePrice,
            coursePrice,
            isInternship ? 'internship' : 'training',
            richData ? JSON.stringify(richData.curriculum || []) : null,
            richData ? JSON.stringify(richData.skills || []) : null,
            richData ? JSON.stringify(richData.projects || []) : null,
            richData ? JSON.stringify(richData.outcomes || []) : null,
            richData ? JSON.stringify(richData.tech_stack || []) : null
          );
          courseRecord = db.prepare('SELECT * FROM courses WHERE id = ?').get(result.lastInsertRowid);
          logger.info(`✨ Dynamically registered exact ${isInternship ? 'internship' : 'training'} course: "${finalTitle}" (ID: ${courseRecord.id})`);
        }
      }

      // 6. Only if NO course at all was passed in the request, fallback to first active course
      if (!courseRecord) {
        courseRecord = db.prepare('SELECT * FROM courses WHERE deleted_at IS NULL AND is_active = 1 ORDER BY id ASC LIMIT 1').get();
      }

      const resolvedProgramType = explicitProgramType || (courseRecord && String(courseRecord.category || '').toLowerCase() === 'internship' ? 'internship' : 'training');

      // Case 1-4: Strict identity resolution without silent email account hijacking
      const emailUser = db.prepare('SELECT id, email, status, role_id FROM users WHERE LOWER(TRIM(email)) = ? AND deleted_at IS NULL').get(emailClean);
      const emailStudent = db.prepare('SELECT * FROM students WHERE LOWER(TRIM(email)) = ? AND deleted_at IS NULL').get(emailClean);

      let existingUser = null;
      let existingStudent = null;

      if (isStudentSession) {
        // Case 3: Authenticated student enrolling in additional courses keeps their account, Student ID & email
        const authUser = authUserEarly;
        const authStudent = authStudentEarly;
        if (!authUser) {
          return res.status(401).json({
            success: false,
            code: 'LOGIN_REQUIRED_EXISTING_ACCOUNT',
            message: 'Session expired. Please sign in to continue.'
          });
        }
        // Case 4 guard while logged in: never overwrite registered email or merge with another user's email
        if ((emailUser && emailUser.id !== authUser.id) || (emailStudent && authStudent && emailStudent.id !== authStudent.id)) {
          return res.status(409).json({
            success: false,
            code: 'EMAIL_BELONGS_TO_OTHER_ACCOUNT',
            message: 'This email belongs to a different account. Use your signed-in account email or log out before applying.'
          });
        }
        existingUser = authUser;
        existingStudent = authStudent;
      } else {
        // Case 2: Guest submission using an already-registered email MUST authenticate first (no OTP, use existing password)
        if (emailUser || emailStudent) {
          return res.status(409).json({
            success: false,
            code: 'LOGIN_REQUIRED_EXISTING_ACCOUNT',
            message: 'Sign in with your Student Portal password to continue.',
            loginUrl: '/login?role=student'
          });
        }
      }

      const rawSubmittedPassword = String((req.body && req.body.password) || '');
      if (!existingUser && (!rawSubmittedPassword || rawSubmittedPassword.trim().length < 6)) {
        return res.status(400).json({
          success: false,
          code: 'PASSWORD_REQUIRED',
          message: 'Please create a password (minimum 6 characters) for your new account.'
        });
      }

      const alreadyRegisteredUser = !!existingUser;
      const effectiveEmail = existingUser ? existingUser.email : emailClean;

      // Case 5: Block active/confirmed/pending duplicate enrollments of same program & type; allow different programs or training+internship separately
      if (existingStudent && courseRecord) {
        const existingReg = db.prepare(`
          SELECT * FROM registrations
          WHERE student_id = ? AND course_id = ? AND deleted_at IS NULL
            AND LOWER(COALESCE(NULLIF(TRIM(program_type), ''), ?)) = LOWER(?)
            AND LOWER(COALESCE(status, 'pending')) NOT IN ('cancelled', 'completed')
          ORDER BY id DESC LIMIT 1
        `).get(existingStudent.id, courseRecord.id, resolvedProgramType, resolvedProgramType);
        if (existingReg) {
          return res.status(409).json({
            success: false,
            code: 'ALREADY_ENROLLED',
            existingRegistrationId: existingReg.id,
            existingCourseUrl: `/student/courses/${existingReg.id}`,
            message: `You are already enrolled in "${courseRecord.title}". Visit My Courses to open this enrollment.`
          });
        }
      }

      // Validate enrollment referral code strictly from this enrollment submission.
      // Never inherit or overwrite an existing student's original account-registration referrer.
      let validatedReferralCode = null;
      let referredByEmployeeId = null;
      let referralDiscountPercent = 0;
      const rawRefCode = (req.body.referral_code || req.body.referral || '').trim().toUpperCase();

      if (rawRefCode) {
        const refRecord = db.prepare('SELECT * FROM referrals WHERE UPPER(TRIM(code)) = ? AND is_active = 1').get(rawRefCode);
        const empRefUser = db.prepare(`
          SELECT u.id, u.referral_code
          FROM users u
          LEFT JOIN roles rl ON u.role_id = rl.id
          WHERE UPPER(TRIM(u.referral_code)) = ?
            AND u.deleted_at IS NULL
            AND (u.role_id = 4 OR LOWER(COALESCE(rl.name, '')) IN ('employee', 'trainer', 'staff'))
        `).get(rawRefCode);
        if (!refRecord && !empRefUser) {
          return res.status(400).json({
            success: false,
            message: `Invalid referral code "${rawRefCode}". Please check code or leave blank.`
          });
        }
        if (refRecord && refRecord.max_uses > 0 && refRecord.times_used >= refRecord.max_uses) {
          return res.status(400).json({
            success: false,
            message: `Referral code "${rawRefCode}" has reached its maximum usage limit.`
          });
        }
        validatedReferralCode = (refRecord ? refRecord.code : empRefUser.referral_code).trim().toUpperCase();
        referredByEmployeeId = (refRecord && refRecord.employee_id) || (empRefUser && empRefUser.id) || null;
        referralDiscountPercent = refRecord ? (refRecord.discount_percent || 0) : 0;
      }

      // Compute pricing — Initially, total, paid, balance stay 0 until Admin assigns fees
      const totalAmount = 0;
      const paidAmount = 0;
      const balanceAmount = 0;
      const paymentPlan = 'full';

      // Generate collision-safe Student ID (reg-id is omitted for course enrollments)
      const studentId = generateStudentId(db);
      const registrationId = null;
      const rawPassword = rawSubmittedPassword;

      // Start atomic transaction (includes concurrency/retry duplicate guard)
      const transaction = db.transaction(() => {
        // 1. Resolve or create user account safely
        let userId = existingUser ? existingUser.id : null;
        if (!userId) {
          const concurrentUser = db.prepare('SELECT id FROM users WHERE LOWER(TRIM(email)) = ? AND deleted_at IS NULL').get(effectiveEmail);
          const concurrentStu = db.prepare('SELECT id FROM students WHERE LOWER(TRIM(email)) = ? AND deleted_at IS NULL').get(effectiveEmail);
          if (concurrentUser || concurrentStu) {
            const err = new Error('Sign in with your Student Portal password to continue.');
            err.statusCode = 409;
            err.code = 'LOGIN_REQUIRED_EXISTING_ACCOUNT';
            err.loginUrl = '/login?role=student';
            throw err;
          }
          const userResult = db.prepare(`
            INSERT INTO users (email, password_hash, role_id, status, first_name, last_name, phone, email_verified, password_changed)
            VALUES (?, ?, 3, 'active', ?, ?, ?, 0, 1)
          `).run(effectiveEmail, require('bcryptjs').hashSync(rawPassword, 12), applyFirstName, applyLastName, resolvedPhone);
          userId = userResult.lastInsertRowid;
        }

        // 2. Create permanent student profile if not existing
        let studentDbId = existingStudent ? existingStudent.id : null;
        let finalStudentId = existingStudent ? existingStudent.student_id : studentId;
        const photoPath = req.file ? `/uploads/photos/${req.file.filename}` : (existingStudent ? existingStudent.photo : null);
        
        if (!studentDbId) {
          const studentResult = db.prepare(`
            INSERT INTO students (
              user_id, student_id, photo, first_name, last_name, email, phone,
              gender, college, university, degree, department, year_of_study, graduation_year,
              referred_by, referral_code, profile_completed
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
          `).run(
            userId, finalStudentId, photoPath, applyFirstName, applyLastName, effectiveEmail, resolvedPhone,
            gender || null, college || null, university || null, degree || null, department || null, year_of_study || null, graduation_year || null,
            referredByEmployeeId, validatedReferralCode || null
          );
          studentDbId = studentResult.lastInsertRowid;
        } else if (Number(existingStudent.profile_completed || 0) !== 1 && college && university && degree && department) {
          db.prepare(`
            UPDATE students
            SET gender = COALESCE(NULLIF(TRIM(gender), ''), ?),
                college = COALESCE(NULLIF(TRIM(college), ''), ?),
                university = COALESCE(NULLIF(TRIM(university), ''), ?),
                degree = COALESCE(NULLIF(TRIM(degree), ''), ?),
                department = COALESCE(NULLIF(TRIM(department), ''), ?),
                graduation_year = COALESCE(NULLIF(TRIM(graduation_year), ''), ?),
                profile_completed = 1,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `).run(gender || null, college, university, degree, department, graduation_year || null, studentDbId);
        }
        // Existing student profile details are immutable during enrollment.
        // They can only be updated from the Student Portal profile panel.

        // Atomic duplicate check for concurrent retries of the exact same course/program_type
        if (courseRecord) {
          const concurrentReg = db.prepare(`
            SELECT id FROM registrations
            WHERE student_id = ? AND course_id = ? AND deleted_at IS NULL
              AND LOWER(COALESCE(NULLIF(TRIM(program_type), ''), ?)) = LOWER(?)
              AND LOWER(COALESCE(status, 'pending')) NOT IN ('cancelled', 'completed')
            ORDER BY id DESC LIMIT 1
          `).get(studentDbId, courseRecord.id, resolvedProgramType, resolvedProgramType);
          if (concurrentReg) {
            const err = new Error(`You are already enrolled in "${courseRecord.title}". Visit My Courses to open this enrollment.`);
            err.statusCode = 409;
            err.code = 'ALREADY_ENROLLED';
            err.existingRegistrationId = concurrentReg.id;
            err.existingCourseUrl = `/student/courses/${concurrentReg.id}`;
            throw err;
          }
        }

        // 3. Create distinct registration / enrollment record with individual dates & duration tracking
        // Batch, mentor, timing & classroom remain Pending Admin Assignment until Admin confirms
        const batchService = require('../services/batchService');
        const requestedSchedule = batchService.normalizeScheduleDays(
          req.body.requested_schedule_days || req.body.class_schedule || req.body.schedule_days || req.body.preferred_schedule
        );
        const requestedDurationMode = req.body.duration_mode ? String(req.body.duration_mode).trim().toLowerCase() : null;
        const parsedDur = batchService.parseDurationDays(
          course_duration || courseRecord.duration,
          req.body.duration_days,
          { durationMode: requestedDurationMode }
        );
        const matchingTrack = batchService.findMatchingDurationTrack(
          db,
          courseRecord.id,
          course_duration || courseRecord.duration,
          parsedDur.duration_days
        );
        const effectiveStartDate = (course_start_date && String(course_start_date).trim())
          ? String(course_start_date).trim().slice(0, 10)
          : batchService.getTodayIST();
        const endCalc = batchService.calculateExpectedEndDate(effectiveStartDate, parsedDur.duration_days, {
          durationMode: parsedDur.duration_mode,
          scheduleDays: requestedSchedule || 'Mon-Sat'
        });

        const chosenMode = (req.body.learning_mode || req.body.mode || courseRecord.mode || 'online').toLowerCase();
        const validMode = ['online', 'offline', 'hybrid'].includes(chosenMode)
          ? chosenMode
          : (chosenMode.includes('offline') ? 'offline' : (chosenMode.includes('hybrid') ? 'hybrid' : (courseRecord.mode || 'online')));
        const regResult = db.prepare(`
          INSERT INTO registrations (
            registration_id, student_id, course_id, program_type,
            duration_track_id, duration_days, duration_unit, duration_mode,
            requested_schedule_days, confirmed_schedule_days, batch_id, batch_name,
            mode, start_date, end_date, status, assignment_confirmed,
            payment_plan, total_amount, paid_amount, balance_amount,
            referral_code, referred_by, requirements, notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, 'pending', 0, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          registrationId, studentDbId, courseRecord.id, resolvedProgramType,
          matchingTrack ? matchingTrack.id : null,
          parsedDur.duration_days,
          parsedDur.duration_unit,
          parsedDur.duration_mode || 'calendar_days',
          requestedSchedule,
          validMode,
          effectiveStartDate,
          endCalc.expected_end_date,
          paymentPlan, totalAmount, paidAmount, balanceAmount, validatedReferralCode || null,
          referredByEmployeeId || null, normalizedRequirements || null, normalizedRequirements || null
        );

        const regDbId = regResult.lastInsertRowid;

        // 4. Increment course enrollment counter
        try {
          db.prepare('UPDATE courses SET total_enrolled = COALESCE(total_enrolled, 0) + 1 WHERE id = ?').run(courseRecord.id);
        } catch (e) {}

        // 5. Increment referral usage case-insensitively if applied
        if (validatedReferralCode) {
          db.prepare('UPDATE referrals SET times_used = COALESCE(times_used, 0) + 1, updated_at = CURRENT_TIMESTAMP WHERE UPPER(code) = UPPER(?)').run(validatedReferralCode);
        }

        return {
          userId,
          studentDbId,
          regDbId,
          studentId: finalStudentId,
          registrationId,
          requestedScheduleDays: requestedSchedule || null,
          durationMode: parsedDur.duration_mode || 'calendar_days',
          expectedEndDate: endCalc.expected_end_date
        };
      });

      const result = transaction();

      // Broadcast triangular sync event
      const syncService = require('../services/syncService');
      const Notification = require('../models/Notification');
      syncService.broadcast('registration:created', {
        registrationId: result.registrationId,
        studentId: result.studentId,
        studentName: applyDisplayName,
        course: courseRecord.title,
        category: resolvedProgramType,
        programType: resolvedProgramType,
        requestedScheduleDays: result.requestedScheduleDays,
        referralCode: validatedReferralCode,
        referredBy: referredByEmployeeId || null,
        message: `New student registration: ${applyDisplayName} enrolled in ${courseRecord.title}${validatedReferralCode ? ` (Referral: ${validatedReferralCode})` : ''}.`
      });

      Notification.notifyAdmins({
        actorUserId: result.userId,
        actorName: applyDisplayName,
        eventType: 'registration:created',
        title: resolvedProgramType === 'internship' ? 'New Internship Application' : 'New Course Application',
        message: `${applyDisplayName} enrolled in ${courseRecord.title} (${resolvedProgramType === 'internship' ? 'Internship' : 'Training'}).`,
        targetUrl: `/admin/internships?type=${resolvedProgramType}`
      });

      if (validatedReferralCode) {
        syncService.broadcast('referral:used', {
          code: validatedReferralCode,
          referredBy: referredByEmployeeId || null,
          programType: resolvedProgramType,
          studentName: applyDisplayName,
          message: `Referral code ${validatedReferralCode} used by ${applyDisplayName}.`
        });
        if (referredByEmployeeId) {
          const isInternCat = resolvedProgramType === 'internship';
          Notification.createTargeted({
            recipientUserId: referredByEmployeeId,
            recipientRole: 'employee',
            actorUserId: result.userId,
            actorName: applyDisplayName,
            eventType: 'referral:used',
            title: isInternCat ? 'Referred Internship Enrolled' : 'Referred Training Enrolled',
            message: `${applyDisplayName} enrolled in ${courseRecord.title} (${isInternCat ? 'Internship' : 'Training'}) using referral ${validatedReferralCode}.`,
            targetUrl: '/employee/internships'
          });
        }
      }

      // Send welcome email only for newly created user accounts (existing users keep their existing password)
      if (!alreadyRegisteredUser) {
        emailService.sendWelcomeEmail(
          { first_name: applyFirstName, last_name: applyLastName, email: effectiveEmail, student_id: result.studentId },
          { email: effectiveEmail }
        ).catch(err => logger.error('Welcome email failed:', err));
      }

      try { flushDbToDisk(); } catch (e) {}

      res.status(201).json({
        success: true,
        message: alreadyRegisteredUser
          ? 'Application submitted and linked to your existing account! 🎉'
          : 'Application submitted successfully! 🎉',
        data: {
          id: result.regDbId,
          studentId: result.studentId,
          registrationId: null,
          courseId: courseRecord.id,
          courseTitle: courseRecord.title,
          programType: resolvedProgramType,
          requestedScheduleDays: result.requestedScheduleDays,
          durationMode: result.durationMode,
          expectedEndDate: result.expectedEndDate,
          existingCourseUrl: `/student/courses/${result.regDbId}`,
          alreadyRegisteredUser,
          referralCode: validatedReferralCode || null,
          credentials: alreadyRegisteredUser ? null : {
            email: effectiveEmail
          },
          offerLetterUrl: `/api/registrations/${result.regDbId}/offer-letter`,
          applicationPdfUrl: `/api/registrations/${result.regDbId}/application-pdf`
        }
      });
    } catch (error) {
      if (error && error.statusCode === 409) {
        return res.status(409).json({
          success: false,
          code: error.code || 'CONFLICT',
          existingRegistrationId: error.existingRegistrationId,
          existingCourseUrl: error.existingCourseUrl,
          loginUrl: error.loginUrl,
          message: error.message
        });
      }
      logger.error('Application error:', error);
      res.status(500).json({ success: false, message: error.message || 'Application failed. Please try again.' });
    }
  },

  /**
   * GET /api/registrations/:regId/application-pdf
   */
  async downloadApplicationPdf(req, res) {
    try {
      const reg = Registration.findByRegistrationId(req.params.regId);
      const student = reg ? Student.findById(reg.student_id) : null;
      const PDFDocument = require('pdfkit');
      const doc = new PDFDocument({ size: 'A4', margin: 50 });

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="Application-${req.params.regId}.pdf"`);
      doc.pipe(res);

      doc.rect(0, 0, doc.page.width, 95).fill('#0F172A');
      doc.fontSize(22).fillColor('#FFFFFF').font('Helvetica-Bold').text('AROX TECH', 50, 30);
      doc.fontSize(11).fillColor('#CBD5E1').font('Helvetica').text('Official Course / Internship Application Record', 50, 58);

      doc.y = 120;
      doc.fontSize(15).fillColor('#0F172A').font('Helvetica-Bold').text('Enrollment Confirmation Summary');
      doc.moveDown(0.5);
      doc.moveTo(50, doc.y).lineTo(doc.page.width - 50, doc.y).stroke('#CBD5E1');
      doc.moveDown(1);

      const rows = [
        ['Permanent Student ID', (student && student.student_id) || (reg && reg.student_code) || 'Pending'],
        ['Applicant Name', student ? `${student.first_name || ''} ${student.last_name || ''}`.trim() : 'Applicant'],
        ['Email', (student && student.email) || (reg && reg.student_email) || 'N/A'],
        ['Phone', (student && student.phone) || 'N/A'],
        ['College / Institution', (student && student.college) || 'N/A'],
        ['Degree & Department', [student && student.degree, student && student.department].filter(Boolean).join(' - ') || 'N/A'],
        ['Program', (reg && (reg.course_title || reg.internship_title)) || 'AROX Program'],
        ['Batch', (reg && reg.batch_name) || 'TBA'],
        ['Mode', ((reg && reg.mode) || 'online').toUpperCase()],
        ['Referral Code', (reg && reg.referral_code) || (student && student.referral_code) || 'None'],
        ['Status', ((reg && reg.status) || 'pending').toUpperCase()]
      ];
      rows.forEach(([label, val]) => {
        doc.font('Helvetica-Bold').fontSize(11).fillColor('#334155').text(`${label}:`, 50, doc.y, { continued: true, width: 170 });
        doc.font('Helvetica').fillColor('#0F172A').text(` ${val}`);
        doc.moveDown(0.35);
      });

      doc.end();
    } catch (err) {
      logger.error('Application PDF error:', err);
      if (!res.headersSent) {
        res.status(500).json({ success: false, message: 'Failed to generate application PDF.' });
      }
    }
  },

  async getOfferLetter(req, res) {
    try {
      const registration = Registration.findByRegistrationId(req.params.regId);
      if (!registration) {
        return res.status(404).json({ success: false, message: 'Registration not found.' });
      }

      if (registration.offer_letter_path) {
        const path = require('path');
        const filePath = path.join(__dirname, '..', 'public', registration.offer_letter_path);
        if (require('fs').existsSync(filePath)) {
          return res.download(filePath, `Offer-Letter-${registration.registration_id || registration.id}.pdf`);
        }
      }

      // Generate on demand
      const student = Student.findById(registration.student_id);
      const course = Course.findById(registration.course_id);
      
      if (!student || !course) {
        return res.status(404).json({ success: false, message: 'Student or course data not found.' });
      }

      const pdf = await pdfService.generateOfferLetter(student, registration, course);

      const db = getDb();
      db.prepare('UPDATE registrations SET offer_letter_generated = 1, offer_letter_path = ? WHERE id = ?')
        .run(pdf.relativePath, registration.id);

      res.download(pdf.filePath, `Offer-Letter-${registration.registration_id || registration.id}.pdf`);
    } catch (error) {
      logger.error('Offer letter error:', error);
      res.status(500).json({ success: false, message: 'Failed to generate offer letter.' });
    }
  },

  async checkDownload(req, res) {
    try {
      const { student_id, document_type, registration_id } = req.body;
      if (!student_id || !document_type) {
        return res.status(400).json({ success: false, message: 'student_id and document_type are required.' });
      }
      const regKey = parseInt(registration_id || 0, 10) || 0;
      const db = getDb();
      const existing = db.prepare('SELECT id FROM certificate_downloads WHERE student_id = ? AND COALESCE(registration_id, 0) = ? AND document_type = ?')
        .get(student_id, regKey, document_type);
      return res.json({ success: true, downloaded: !!existing });
    } catch (error) {
      logger.error('Check download error:', error);
      res.status(500).json({ success: false, message: 'Failed to check download.' });
    }
  },

  async logDownload(req, res) {
    try {
      const { student_id, document_type, registration_id } = req.body;
      if (!student_id || !document_type) {
        return res.status(400).json({ success: false, message: 'student_id and document_type are required.' });
      }
      const regKey = parseInt(registration_id || 0, 10) || 0;
      const db = getDb();
      const existing = db.prepare('SELECT id FROM certificate_downloads WHERE student_id = ? AND COALESCE(registration_id, 0) = ? AND document_type = ?')
        .get(student_id, regKey, document_type);
      if (existing) {
        return res.json({ success: false, message: 'This document has already been downloaded for this student.' });
      }
      db.prepare('INSERT INTO certificate_downloads (student_id, registration_id, document_type) VALUES (?, ?, ?)').run(student_id, regKey, document_type);
      return res.json({ success: true, message: 'Download logged successfully.' });
    } catch (error) {
      logger.error('Log download error:', error);
      res.status(500).json({ success: false, message: 'Failed to log download.' });
    }
  },

  /**
   * PUT /api/registrations/:id
   * Admin or Employee updates internship / registration details (all fields editable)
   */
  async update(req, res) {
    try {
      const roleLow = String((req.user && req.user.role) || '').toLowerCase();
      if (!['admin', 'super_admin'].includes(roleLow)) {
        return res.status(403).json({ success: false, message: 'Forbidden: Only admins can edit student enrollment or fee details.' });
      }
      const { id } = req.params;
      const {
        first_name, last_name, email, phone, college, department, degree, year_of_study,
        course_id, program_type, duration_track_id, batch_id, duration_days, batch_name, start_date, end_date, mode, status,
        confirmed_schedule_days, schedule_days,
        trainer_id, trainer_name, class_timing, classroom_location, assignment_confirmed, align_to_batch_end,
        class_available, trainer_available_today, trainer_status_note,
        total_amount, paid_amount, balance_amount, payment_method, referral_code, requirements, certificate_types, notes
      } = req.body;
      const batchService = require('../services/batchService');
      const db = getDb();
      const syncService = require('../services/syncService');
      const { logAudit } = require('../services/auditService');

      let reg = null;
      if (!isNaN(id) && Number.isInteger(Number(id))) {
        reg = db.prepare(`
          SELECT r.*, s.id as student_db_id, s.first_name, s.last_name, s.student_id as student_code, c.title as course_title
          FROM registrations r
          JOIN students s ON r.student_id = s.id
          JOIN courses c ON r.course_id = c.id
          WHERE r.id = ?
        `).get(parseInt(id, 10));
      }
      if (!reg) {
        reg = db.prepare(`
          SELECT r.*, s.id as student_db_id, s.first_name, s.last_name, s.student_id as student_code, c.title as course_title
          FROM registrations r
          JOIN students s ON r.student_id = s.id
          JOIN courses c ON r.course_id = c.id
          WHERE r.registration_id = ?
        `).get(String(id));
      }
      if (!reg) {
        return res.status(404).json({ success: false, message: 'Internship / Registration record not found.' });
      }

      const oldValues = { ...reg };

      // Referral code validation, adjustment, and usage count sync (isolated to this enrollment only)
      let finalReferralCode = reg.referral_code;
      let finalReferredBy = reg.referred_by || null;
      const oldRef = reg.referral_code ? reg.referral_code.trim().toUpperCase() : null;
      const newRef = referral_code !== undefined ? (String(referral_code).trim().toUpperCase() || null) : undefined;
      let newRefRecord = null;

      if (newRef !== undefined && newRef !== oldRef) {
        if (newRef) {
          newRefRecord = db.prepare('SELECT * FROM referrals WHERE UPPER(TRIM(code)) = ? AND is_active = 1').get(newRef);
          const empUserMatch = db.prepare(`
            SELECT u.id, u.referral_code
            FROM users u
            LEFT JOIN roles rl ON u.role_id = rl.id
            WHERE UPPER(TRIM(u.referral_code)) = ?
              AND u.deleted_at IS NULL
              AND (u.role_id = 4 OR LOWER(COALESCE(rl.name, '')) IN ('employee', 'trainer', 'staff'))
          `).get(newRef);
          if (!newRefRecord && !empUserMatch) {
            return res.status(400).json({
              success: false,
              message: `Referral code "${newRef}" is invalid or inactive. Please provide an active referral code or leave empty.`
            });
          }
          if (newRefRecord && newRefRecord.max_uses > 0 && newRefRecord.times_used >= newRefRecord.max_uses) {
            return res.status(400).json({
              success: false,
              message: `Referral code "${newRef}" has reached its maximum usage limit.`
            });
          }
          finalReferralCode = (newRefRecord ? newRefRecord.code : empUserMatch.referral_code).trim().toUpperCase();
          finalReferredBy = (newRefRecord && newRefRecord.employee_id) || (empUserMatch && empUserMatch.id) || null;
        } else {
          finalReferralCode = null;
          finalReferredBy = null;
        }
      }

      // Calculate new pricing & enforce all-paid lock + fixed fee cap
      const oldTotal = Number(reg.total_amount || 0);
      const oldPaid = Number(reg.paid_amount || 0);
      const oldBalance = reg.balance_amount !== undefined && reg.balance_amount !== null
        ? Number(reg.balance_amount)
        : Math.max(0, oldTotal - oldPaid);
      const isAlreadySettled = oldTotal > 0 && (oldPaid >= oldTotal || oldBalance <= 0);

      let newTotal = (total_amount !== undefined && total_amount !== '' && !isNaN(total_amount)) ? Math.max(0, parseFloat(total_amount)) : oldTotal;
      if (newRefRecord && newRefRecord.discount_percent > 0 && total_amount === undefined && !isAlreadySettled) {
        const base = oldTotal;
        const disc = Math.round(base * (newRefRecord.discount_percent / 100));
        newTotal = Math.max(0, base - disc);
      }
      const newPaid = (paid_amount !== undefined && paid_amount !== '' && !isNaN(paid_amount)) ? Math.max(0, parseFloat(paid_amount)) : oldPaid;

      if (isAlreadySettled && (Math.abs(newTotal - oldTotal) > 0.001 || Math.abs(newPaid - oldPaid) > 0.001)) {
        return res.status(400).json({
          success: false,
          code: 'FEE_ALREADY_SETTLED',
          message: 'Update Fee is not accessible because this student has already paid all fees.'
        });
      }

      if (newPaid > newTotal) {
        return res.status(400).json({
          success: false,
          code: 'PAYMENT_EXCEEDS_FIXED_FEE',
          message: `Paid amount (₹${newPaid.toLocaleString('en-IN')}) cannot exceed the student's fixed course fee (₹${newTotal.toLocaleString('en-IN')}).`
        });
      }

      const newBalance = Math.max(0, Number((newTotal - newPaid).toFixed(2)));
      const rawMethod = payment_method !== undefined ? String(payment_method).trim().toLowerCase() : '';
      const validPaymentMethods = ['cash', 'upi', 'card', 'netbanking', 'cheque', 'other'];
      const chosenPaymentMethod = validPaymentMethods.includes(rawMethod) ? rawMethod : null;
      let recordedPaymentRecord = null;

      const tx = db.transaction(() => {
        // 1. Student profile details are immutable here — they can only be changed from the Students panel.

        // 2. Update Registration / Internship record + Batch/Duration/Timeline resolution
        let selectedBatch = null;
        if (batch_id !== undefined && batch_id !== '') {
          const parsedBatchId = parseInt(batch_id, 10);
          selectedBatch = db.prepare('SELECT * FROM batches WHERE id = ? AND deleted_at IS NULL').get(parsedBatchId);
          if (!selectedBatch) {
            const err = new Error('Selected batch not found.');
            err.statusCode = 404;
            throw err;
          }
          batchService.assertEnrollmentNotInOtherBatch(db, reg, selectedBatch.id, course_id || reg.course_id);
        } else if (batch_id === undefined && reg.batch_id) {
          selectedBatch = db.prepare('SELECT * FROM batches WHERE id = ? AND deleted_at IS NULL').get(reg.batch_id);
        }

        const nextDurationTrackId = duration_track_id !== undefined
          ? (duration_track_id ? parseInt(duration_track_id, 10) : null)
          : (selectedBatch && selectedBatch.duration_track_id && batch_id !== undefined ? selectedBatch.duration_track_id : reg.duration_track_id);

        const trackRow = nextDurationTrackId ? db.prepare('SELECT * FROM duration_tracks WHERE id = ?').get(nextDurationTrackId) : null;
        const resolvedDurationDays = (duration_days !== undefined && duration_days !== '')
          ? Math.max(1, parseInt(duration_days, 10) || 30)
          : (trackRow ? Number(trackRow.duration_days) : (reg.duration_days || null));

        const nextStartDate = start_date !== undefined && start_date !== ''
          ? String(start_date).slice(0, 10)
          : (reg.start_date ? String(reg.start_date).slice(0, 10) : (selectedBatch && selectedBatch.start_date ? String(selectedBatch.start_date).slice(0, 10) : null));

        let nextEndDate = end_date !== undefined && end_date !== ''
          ? String(end_date).slice(0, 10)
          : reg.end_date;

        if ((end_date === undefined || end_date === '') && nextStartDate && resolvedDurationDays && (start_date !== undefined || duration_days !== undefined || duration_track_id !== undefined)) {
          const calc = batchService.calculateExpectedEndDate(nextStartDate, resolvedDurationDays, {
            batchStartDate: selectedBatch ? selectedBatch.start_date : null,
            batchEndDate: selectedBatch ? selectedBatch.end_date : null,
            alignToBatchEnd: Boolean(align_to_batch_end)
          });
          nextEndDate = calc.expected_end_date;
        }

        const nextBatchName = batch_name !== undefined
          ? (batch_name ? String(batch_name).trim() : null)
          : (selectedBatch && batch_id !== undefined ? selectedBatch.name : reg.batch_name);

        let nextTrainerId = trainer_id !== undefined
          ? (trainer_id ? parseInt(trainer_id, 10) : null)
          : (selectedBatch && batch_id !== undefined ? selectedBatch.trainer_id : reg.trainer_id);
        let nextTrainerName = trainer_name !== undefined
          ? (trainer_name ? String(trainer_name).trim() : null)
          : (selectedBatch && batch_id !== undefined ? selectedBatch.trainer_name : reg.trainer_name);
        if (nextTrainerId && (trainer_id !== undefined || !nextTrainerName)) {
          const tu = db.prepare('SELECT first_name, last_name, email FROM users WHERE id = ? AND deleted_at IS NULL').get(nextTrainerId);
          if (tu) nextTrainerName = formatDisplayName(tu.first_name, tu.last_name, tu.email);
        }

        const nextTiming = class_timing !== undefined
          ? (class_timing ? String(class_timing).trim() : null)
          : (selectedBatch && batch_id !== undefined ? selectedBatch.class_timing : reg.class_timing);
        const nextLocation = classroom_location !== undefined
          ? (classroom_location ? String(classroom_location).trim() : null)
          : (selectedBatch && batch_id !== undefined ? selectedBatch.classroom_location : reg.classroom_location);
        const nextMode = mode !== undefined && mode !== ''
          ? mode
          : (selectedBatch && batch_id !== undefined && selectedBatch.mode ? selectedBatch.mode : reg.mode);

        const parseOptAvail = (val) => (val === undefined || val === null || val === '')
          ? undefined
          : ((val === 1 || val === '1' || val === true || val === 'true') ? 1 : 0);
        const parsedClassAvail = parseOptAvail(class_available);
        const parsedTrainerAvail = parseOptAvail(trainer_available_today);
        const nextClassAvailable = parsedClassAvail !== undefined
          ? parsedClassAvail
          : (reg.class_available !== undefined ? reg.class_available : null);
        const nextTrainerAvailable = parsedTrainerAvail !== undefined
          ? parsedTrainerAvail
          : (reg.trainer_available_today !== undefined ? reg.trainer_available_today : null);
        const nextStatusNote = trainer_status_note !== undefined
          ? (String(trainer_status_note || '').trim() || null)
          : (reg.trainer_status_note !== undefined ? reg.trainer_status_note : null);

        const nextConfirmed = assignment_confirmed !== undefined
          ? (assignment_confirmed ? 1 : 0)
          : ((selectedBatch || nextBatchName || nextTrainerId || nextTrainerName || nextTiming || parsedClassAvail !== undefined) ? 1 : (reg.assignment_confirmed || 0));

        const nextStatus = status || reg.status;
        const rawProgType = program_type !== undefined ? String(program_type).trim().toLowerCase() : '';
        const nextProgramType = ['training', 'internship'].includes(rawProgType) ? rawProgType : (reg.program_type || null);
        const rawSchedDays = confirmed_schedule_days !== undefined ? confirmed_schedule_days : schedule_days;
        const nextScheduleDays = rawSchedDays !== undefined
          ? (String(rawSchedDays).trim() || null)
          : (selectedBatch && batch_id !== undefined && selectedBatch.schedule_days ? selectedBatch.schedule_days : reg.confirmed_schedule_days);

        const reqInput = requirements !== undefined ? requirements : certificate_types;
        const hasRequirementsUpdate = reqInput !== undefined;
        let nextRequirements = reg.requirements || null;
        if (hasRequirementsUpdate) {
          if (Array.isArray(reqInput)) {
            nextRequirements = reqInput.map(v => String(v || '').trim()).filter(Boolean).join(', ') || null;
          } else if (typeof reqInput === 'string') {
            const trimmedReq = reqInput.trim();
            if (trimmedReq.startsWith('[')) {
              try {
                const parsed = JSON.parse(trimmedReq);
                if (Array.isArray(parsed)) {
                  nextRequirements = parsed.map(v => String(v || '').trim()).filter(Boolean).join(', ') || null;
                }
              } catch (_) {}
            }
            if (!trimmedReq) nextRequirements = null;
            else if (nextRequirements === (reg.requirements || null) || !trimmedReq.startsWith('[')) {
              nextRequirements = trimmedReq;
            }
          } else {
            nextRequirements = null;
          }
        }

        db.prepare(`
          UPDATE registrations SET
            course_id = COALESCE(?, course_id),
            program_type = COALESCE(?, program_type),
            duration_track_id = ?,
            batch_id = ?,
            duration_days = COALESCE(?, duration_days),
            batch_name = ?,
            trainer_id = ?,
            trainer_name = ?,
            confirmed_schedule_days = ?,
            class_timing = ?,
            classroom_location = ?,
            class_available = ?,
            trainer_available_today = ?,
            trainer_status_note = ?,
            start_date = COALESCE(?, start_date),
            end_date = COALESCE(?, end_date),
            mode = COALESCE(?, mode),
            status = COALESCE(?, status),
            completed_at = CASE WHEN LOWER(COALESCE(?, '')) = 'completed' THEN COALESCE(completed_at, CURRENT_TIMESTAMP) ELSE completed_at END,
            assignment_confirmed = ?,
            total_amount = ?,
            paid_amount = ?,
            balance_amount = ?,
            referral_code = ?,
            referred_by = ?,
            requirements = ?,
            notes = COALESCE(?, notes),
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(
          course_id || null,
          nextProgramType,
          nextDurationTrackId || null,
          selectedBatch ? selectedBatch.id : (batch_id === '' || batch_id === null ? null : reg.batch_id),
          resolvedDurationDays || null,
          nextBatchName || null,
          nextTrainerId || null,
          nextTrainerName || null,
          nextScheduleDays,
          nextTiming || null,
          nextLocation || null,
          nextClassAvailable,
          nextTrainerAvailable,
          nextStatusNote,
          nextStartDate || null,
          nextEndDate || null,
          nextMode || null,
          nextStatus || null,
          nextStatus || '',
          nextConfirmed,
          newTotal,
          newPaid,
          newBalance,
          finalReferralCode,
          finalReferredBy,
          nextRequirements,
          notes !== undefined ? notes : null,
          reg.id
        );

        // 3. Update referral code usage counters for this enrollment only (do NOT overwrite student registration referrer)
        if (newRef !== undefined && newRef !== oldRef) {
          if (newRef) {
            db.prepare('UPDATE referrals SET times_used = times_used + 1, updated_at = CURRENT_TIMESTAMP WHERE UPPER(TRIM(code)) = ?').run(newRef);
          }
          if (oldRef) {
            db.prepare('UPDATE referrals SET times_used = MAX(0, times_used - 1), updated_at = CURRENT_TIMESTAMP WHERE UPPER(TRIM(code)) = ?').run(oldRef);
          }
        }

        // 4. Immutable ledger sync when Admin updates paid amount on registration:
        // NEVER overwrite or mutate existing confirmed payment records!
        const deltaPaid = Number((newPaid - oldPaid).toFixed(2));
        const adminDisplayName = req.user
          ? (`${req.user.first_name || ''} ${req.user.last_name || ''}`.trim() || req.user.email || 'Admin')
          : 'Admin';
        const effectiveMethod = chosenPaymentMethod || 'upi';
        const paymentTypeVal = (newBalance <= 0 && newTotal > 0)
          ? (oldPaid > 0 ? 'balance' : 'full')
          : 'advance';

        if (deltaPaid > 0) {
          const payCode = 'PAY-' + Date.now().toString().slice(-6) + Math.floor(10 + Math.random() * 89);
          const txnRef = (effectiveMethod === 'cash' ? 'CASH-' : 'UPI-') +
            String(reg.registration_id || reg.id).replace(/[^A-Z0-9]/gi, '').slice(-6) + '-' +
            Date.now().toString().slice(-4);
          const payNote = notes && String(notes).trim()
            ? String(notes).trim()
            : `Recorded by Admin via ${effectiveMethod.toUpperCase()}`;

          const insPay = db.prepare(`
            INSERT INTO payments (
              payment_id, registration_id, student_id, amount, gst_amount, total_amount,
              payment_method, payment_type, transaction_id, status, notes, paid_at,
              verified_by, verified_by_name, verified_at,
              entry_type, reason, created_by
            ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, 'completed', ?, CURRENT_TIMESTAMP, ?, ?, CURRENT_TIMESTAMP, 'payment', ?, ?)
          `).run(
            payCode,
            reg.id,
            reg.student_id,
            deltaPaid,
            deltaPaid,
            effectiveMethod,
            paymentTypeVal,
            txnRef,
            payNote,
            req.user ? req.user.id : null,
            adminDisplayName,
            payNote,
            req.user ? req.user.id : null
          );
          recordedPaymentRecord = db.prepare('SELECT * FROM payments WHERE id = ?').get(insPay.lastInsertRowid);
        } else if (deltaPaid < 0) {
          // Record an explicit negative adjustment entry linked to the latest confirmed payment rather than overwriting history
          const latestConfirmed = db.prepare(`
            SELECT id FROM payments
            WHERE registration_id = ? AND deleted_at IS NULL AND status IN ('completed', 'verified')
            ORDER BY id DESC LIMIT 1
          `).get(reg.id);
          const adjCode = 'ADJ-' + Date.now().toString().slice(-6) + Math.floor(10 + Math.random() * 89);
          const adjReason = notes && String(notes).trim()
            ? String(notes).trim()
            : `Admin registration fee adjustment (${deltaPaid})`;

          const insAdj = db.prepare(`
            INSERT INTO payments (
              payment_id, registration_id, student_id, amount, gst_amount, total_amount,
              payment_method, payment_type, transaction_id, status, notes, paid_at,
              verified_by, verified_by_name, verified_at,
              entry_type, parent_transaction_id, reason, created_by
            ) VALUES (?, ?, ?, ?, 0, ?, ?, 'refund', ?, 'completed', ?, CURRENT_TIMESTAMP, ?, ?, CURRENT_TIMESTAMP, 'adjustment', ?, ?, ?)
          `).run(
            adjCode,
            reg.id,
            reg.student_id,
            deltaPaid,
            deltaPaid,
            effectiveMethod,
            `ADJ-${Date.now().toString().slice(-6)}`,
            adjReason,
            req.user ? req.user.id : null,
            adminDisplayName,
            latestConfirmed ? latestConfirmed.id : null,
            adjReason,
            req.user ? req.user.id : null
          );
          recordedPaymentRecord = db.prepare('SELECT * FROM payments WHERE id = ?').get(insAdj.lastInsertRowid);
        } else if (newPaid > 0 && chosenPaymentMethod) {
          // Only backfill a missing ledger entry if zero completed rows exist yet; never modify confirmed rows!
          const existingPayCount = db.prepare(`
            SELECT COUNT(*) AS cnt FROM payments
            WHERE registration_id = ? AND deleted_at IS NULL AND status IN ('completed', 'verified')
          `).get(reg.id);
          if (!existingPayCount || Number(existingPayCount.cnt || 0) === 0) {
            const payCode = 'PAY-' + Date.now().toString().slice(-6) + Math.floor(10 + Math.random() * 89);
            const txnRef = (chosenPaymentMethod === 'cash' ? 'CASH-' : 'UPI-') +
              String(reg.registration_id || reg.id).replace(/[^A-Z0-9]/gi, '').slice(-6) + '-' +
              Date.now().toString().slice(-4);
            const payNote = notes && String(notes).trim()
              ? String(notes).trim()
              : `Recorded by Admin via ${chosenPaymentMethod.toUpperCase()}`;

            const insPay = db.prepare(`
              INSERT INTO payments (
                payment_id, registration_id, student_id, amount, gst_amount, total_amount,
                payment_method, payment_type, transaction_id, status, notes, paid_at,
                verified_by, verified_by_name, verified_at,
                entry_type, reason, created_by
              ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, 'completed', ?, CURRENT_TIMESTAMP, ?, ?, CURRENT_TIMESTAMP, 'payment', ?, ?)
            `).run(
              payCode,
              reg.id,
              reg.student_id,
              newPaid,
              newPaid,
              chosenPaymentMethod,
              paymentTypeVal,
              txnRef,
              payNote,
              req.user ? req.user.id : null,
              adminDisplayName,
              payNote,
              req.user ? req.user.id : null
            );
            recordedPaymentRecord = db.prepare('SELECT * FROM payments WHERE id = ?').get(insPay.lastInsertRowid);
          }
        }
      });

      tx();

      if (newRef && newRef !== oldRef) {
        const refStuMeta = db.prepare('SELECT first_name, last_name FROM students WHERE id = ?').get(reg.student_id);
        const refDispName = formatDisplayName(
          (refStuMeta && refStuMeta.first_name) || reg.first_name,
          (refStuMeta && refStuMeta.last_name) || reg.last_name,
          'Student'
        );
        syncService.broadcast('referral:used', {
          code: finalReferralCode,
          studentName: refDispName,
          message: `Referral code ${finalReferralCode} linked to registration #${reg.registration_id}.`
        });
      }

      logAudit(req, {
        action: 'UPDATE_INTERNSHIP',
        module: 'internships',
        entityType: 'registration',
        entityId: reg.id,
        oldValues,
        newValues: req.body
      });

      // If financial amounts were updated, broadcast payment sync event
      const Notification = require('../models/Notification');
      const feeUpdated = (newTotal !== reg.total_amount || newPaid !== reg.paid_amount || newBalance !== reg.balance_amount || !!recordedPaymentRecord);
      if (feeUpdated) {
        const feeStuMeta = db.prepare('SELECT first_name, last_name FROM students WHERE id = ?').get(reg.student_id);
        const feeDispName = formatDisplayName(
          (feeStuMeta && feeStuMeta.first_name) || reg.first_name,
          (feeStuMeta && feeStuMeta.last_name) || reg.last_name,
          'Student'
        );
        syncService.broadcast('payment:updated', {
          id: reg.id,
          registrationId: reg.registration_id,
          studentId: reg.student_id,
          totalAmount: newTotal,
          paidAmount: newPaid,
          balanceAmount: newBalance,
          paymentMethod: recordedPaymentRecord ? recordedPaymentRecord.payment_method : (chosenPaymentMethod || null),
          paymentId: recordedPaymentRecord ? recordedPaymentRecord.id : null,
          message: `Payment & fee details updated for ${feeDispName} (₹${newTotal.toLocaleString('en-IN')}).`
        });
      }

      Notification.notifyStudentByDbId(reg.student_id, {
        actorUserId: req.user ? req.user.id : null,
        actorName: 'Admin',
        eventType: feeUpdated ? 'fee:assigned' : 'registration:updated',
        title: feeUpdated ? 'Fee Assigned / Updated' : 'Program Details Updated',
        message: feeUpdated
          ? `Course fee ledger updated — Total: ₹${Number(newTotal || 0).toLocaleString('en-IN')}, Balance: ₹${Number(newBalance || 0).toLocaleString('en-IN')}.`
          : `Admin updated your ${reg.course_title || 'course'} enrollment details.`,
        targetUrl: feeUpdated ? '/student/payments' : '/student/courses'
      });

      if (finalReferredBy && !feeUpdated) {
        const stuRefRow = db.prepare('SELECT first_name, last_name FROM students WHERE id = ?').get(reg.student_id);
        const sRefName = formatDisplayName(stuRefRow ? stuRefRow.first_name : null, stuRefRow ? stuRefRow.last_name : null, 'Student');
        Notification.createTargeted({
          recipientUserId: finalReferredBy,
          recipientRole: 'employee',
          actorUserId: req.user ? req.user.id : null,
          actorName: 'Admin',
          eventType: 'registration:updated',
          title: 'Referred Enrollment Updated',
          message: `Enrollment for ${sRefName} (${reg.course_title || 'Course'}) was updated by Admin.`,
          targetUrl: '/employee/internships'
        });
      }

      try { flushDbToDisk(); } catch (_) {}

      syncService.broadcast('internship:updated', {
        id: reg.id,
        registrationId: reg.registration_id,
        studentId: reg.student_id,
        message: `Internship / Registration record updated.`
      });

      syncService.broadcast('registration:updated', {
        id: reg.id,
        registrationId: reg.registration_id,
        studentId: reg.student_id,
        message: `Registration details updated.`
      });

      if (class_available !== undefined || trainer_available_today !== undefined || trainer_status_note !== undefined) {
        syncService.broadcast('offline_class:updated', {
          registrationId: reg.id,
          courseId: course_id ? parseInt(course_id, 10) : reg.course_id,
          studentId: reg.student_id,
          class_available: class_available !== undefined ? ((class_available === 1 || class_available === '1' || class_available === true || class_available === 'true') ? 1 : 0) : null,
          trainer_available_today: trainer_available_today !== undefined ? ((trainer_available_today === 1 || trainer_available_today === '1' || trainer_available_today === true || trainer_available_today === 'true') ? 1 : 0) : null,
          trainer_status_note: trainer_status_note !== undefined ? (String(trainer_status_note || '').trim() || null) : null
        });
      }

      try {
        const certificateService = require('../services/certificateService');
        certificateService.evaluateAndRequestApproval(reg.id, req.user ? req.user.id : null);
      } catch (certEvalErr) {
        logger.warn('Registration update certificate check skipped:', certEvalErr.message);
      }

      res.json({
        success: true,
        message: 'Internship record updated and synced successfully across all panels! ✅',
        data: { id: reg.id, registration_id: reg.registration_id }
      });
    } catch (err) {
      logger.error('Update registration error:', err);
      res.status(err.statusCode || 500).json({ success: false, ...(err.code ? { code: err.code } : {}), message: err.message || 'Failed to update record.' });
    }
  },

  /**
   * DELETE /api/registrations/:id (and /admin/enrollments/:id)
   * Permanently delete a single student enrollment and sync across portals
   */
  async delete(req, res) {
    try {
      const roleLow = String((req.user && req.user.role) || '').toLowerCase();
      if (!['admin', 'super_admin'].includes(roleLow)) {
        return res.status(403).json({ success: false, message: 'Forbidden: Only admins can delete student enrollments.' });
      }
      const { id } = req.params;
      const db = getDb();
      const { permanentlyDeleteRegistration } = require('../services/accountDeletionService');
      const syncService = require('../services/syncService');
      const { logAudit } = require('../services/auditService');
      const Notification = require('../models/Notification');

      const result = permanentlyDeleteRegistration(db, id);
      if (!result.found) {
        return res.status(404).json({ success: false, message: 'Enrollment record not found.' });
      }
      const reg = result.registration;
      const stuName = formatDisplayName(reg.first_name, reg.last_name, 'Student');
      const courseTitle = reg.course_title || 'Course';

      logAudit(req, {
        action: 'DELETE_ENROLLMENT',
        module: 'internships',
        entityType: 'registration',
        entityId: reg.id,
        oldValues: reg
      });

      if (reg.student_id) {
        try {
          Notification.notifyStudentByDbId(reg.student_id, {
            actorUserId: req.user ? req.user.id : null,
            actorName: 'Admin',
            eventType: 'registration:deleted',
            title: 'Enrollment Removed',
            message: `Your enrollment in ${courseTitle} was removed by Admin.`,
            targetUrl: '/student/courses'
          });
        } catch (_) {}
      }

      const refOwnerId = reg.referred_by || reg.student_referred_by || null;
      if (refOwnerId) {
        try {
          Notification.createTargeted({
            recipientUserId: refOwnerId,
            recipientRole: 'employee',
            actorUserId: req.user ? req.user.id : null,
            actorName: 'Admin',
            eventType: 'registration:deleted',
            title: 'Enrollment Removed',
            message: `Enrollment for ${stuName} (${courseTitle}) was deleted by Admin.`,
            targetUrl: '/employee/internships'
          });
        } catch (_) {}
      }

      syncService.broadcast('registration:deleted', {
        id: reg.id,
        registrationId: reg.registration_id,
        studentId: reg.student_id,
        courseId: reg.course_id,
        batchId: reg.batch_id,
        message: `Enrollment for ${stuName} (${courseTitle}) deleted.`
      });
      syncService.broadcast('internship:deleted', {
        id: reg.id,
        registrationId: reg.registration_id,
        studentId: reg.student_id,
        courseId: reg.course_id,
        message: `Enrollment deleted.`
      });
      if (reg.batch_id) {
        syncService.broadcast('batch:updated', {
          batchId: reg.batch_id,
          courseId: reg.course_id,
          message: `${stuName} enrollment deleted from batch.`
        });
      }

      res.json({
        success: true,
        message: `Enrollment for ${stuName} (${courseTitle}) deleted successfully.`,
        data: { id: reg.id, student_id: reg.student_id, course_id: reg.course_id }
      });
    } catch (err) {
      logger.error('Delete registration error:', err);
      res.status(err.statusCode || 500).json({ success: false, message: err.message || 'Failed to delete enrollment.' });
    }
  }
};

module.exports = registrationController;
