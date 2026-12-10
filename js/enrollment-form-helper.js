/**
 * Shared 4-Step Enrollment Form Helper
 * Handles Degree -> Specialization cascading dropdowns, "Other" custom input fields,
 * clean form resets on modal close/open, and academic value resolution.
 */
(function (window) {
  'use strict';

  const DEGREE_SPECIALIZATIONS = {
    'B.E': [
      'Computer Science & Engineering',
      'Electronics & Communication Engineering (ECE)',
      'Electrical & Electronics Engineering (EEE)',
      'Mechanical Engineering',
      'Civil Engineering',
      'Information Technology',
      'Artificial Intelligence & Data Science',
      'Mechatronics Engineering',
      'Aeronautical Engineering',
      'Biomedical Engineering',
      'Other'
    ],
    'B.Tech': [
      'Information Technology',
      'Computer Science & Business Systems',
      'Artificial Intelligence & Machine Learning',
      'Data Science & Engineering',
      'Cyber Security',
      'Cloud Computing',
      'Biotechnology',
      'Chemical Engineering',
      'Other'
    ],
    'B.Sc': [
      'Computer Science',
      'Information Technology',
      'Data Science & Analytics',
      'Artificial Intelligence',
      'Mathematics',
      'Physics',
      'Electronics',
      'Visual Communication',
      'Biotechnology',
      'Other'
    ],
    'BCA': [
      'Computer Applications',
      'Cloud Computing & Cyber Security',
      'Data Analytics',
      'Full Stack Development',
      'Mobile App Development',
      'Other'
    ],
    'B.Com': [
      'Computer Applications',
      'Accounting & Finance',
      'Corporate Secretaryship',
      'Banking & Insurance',
      'E-Commerce',
      'Professional Accounting',
      'Other'
    ],
    'BBA': [
      'Business Administration',
      'Digital Marketing',
      'Human Resource Management',
      'Finance & Analytics',
      'International Business',
      'Other'
    ],
    'M.E': [
      'Computer Science & Engineering',
      'Applied Electronics',
      'VLSI Design',
      'Power Systems Engineering',
      'Structural Engineering',
      'Manufacturing Engineering',
      'Software Engineering',
      'Other'
    ],
    'M.Tech': [
      'Artificial Intelligence & Data Science',
      'Cyber Security',
      'Cloud Computing',
      'Information Technology',
      'Embedded Systems',
      'Machine Learning',
      'Other'
    ],
    'M.Sc': [
      'Computer Science',
      'Information Technology',
      'Data Science',
      'Software Systems',
      'Cyber Security',
      'Mathematics',
      'Other'
    ],
    'MCA': [
      'Computer Applications',
      'Artificial Intelligence & Machine Learning',
      'Cloud & DevOps',
      'Full Stack Engineering',
      'Cyber Security',
      'Other'
    ],
    'MBA': [
      'Business Analytics',
      'Information Technology Management',
      'Marketing & Digital Strategy',
      'Finance',
      'Human Resources',
      'Operations & Supply Chain',
      'Other'
    ],
    'Diploma': [
      'Computer Engineering',
      'Electronics & Communication',
      'Electrical Engineering',
      'Mechanical Engineering',
      'Civil Engineering',
      'Information Technology',
      'Other'
    ],
    'Other': ['Other']
  };

  function toggleWrap(wrapEl, inputEl, show) {
    if (!wrapEl) return;
    if (show) {
      wrapEl.style.display = 'block';
      if (inputEl) setTimeout(() => inputEl.focus(), 40);
    } else {
      wrapEl.style.display = 'none';
      if (inputEl) inputEl.value = '';
    }
  }

  function populateSpecializations(degreeVal) {
    const specSelect = document.getElementById('form-spec');
    const specOtherWrap = document.getElementById('spec-other-wrap');
    const specOtherInput = document.getElementById('form-spec-other');
    if (!specSelect) return;

    specSelect.innerHTML = '';
    toggleWrap(specOtherWrap, specOtherInput, false);

    if (!degreeVal) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'Select degree first...';
      opt.disabled = true;
      opt.selected = true;
      specSelect.appendChild(opt);
      specSelect.disabled = true;
      return;
    }

    specSelect.disabled = false;
    const list = DEGREE_SPECIALIZATIONS[degreeVal] || ['Other'];

    const placeholderOpt = document.createElement('option');
    placeholderOpt.value = '';
    placeholderOpt.textContent = 'Select specialization / department...';
    placeholderOpt.disabled = true;
    placeholderOpt.selected = true;
    specSelect.appendChild(placeholderOpt);

    list.forEach((item) => {
      const opt = document.createElement('option');
      opt.value = item;
      opt.textContent = item === 'Other' ? 'Other (Enter manually)' : item;
      specSelect.appendChild(opt);
    });

    if (degreeVal === 'Other') {
      specSelect.value = 'Other';
      toggleWrap(specOtherWrap, specOtherInput, true);
    }
  }

  function initAcademicCascadingSelects() {
    const univSelect = document.getElementById('form-university');
    const univOtherWrap = document.getElementById('university-other-wrap');
    const univOtherInput = document.getElementById('form-university-other');

    const degreeSelect = document.getElementById('form-degree');
    const degreeOtherWrap = document.getElementById('degree-other-wrap');
    const degreeOtherInput = document.getElementById('form-degree-other');

    const specSelect = document.getElementById('form-spec');
    const specOtherWrap = document.getElementById('spec-other-wrap');
    const specOtherInput = document.getElementById('form-spec-other');

    if (univSelect && !univSelect.dataset.boundCascade) {
      univSelect.dataset.boundCascade = '1';
      univSelect.addEventListener('change', () => {
        toggleWrap(univOtherWrap, univOtherInput, univSelect.value === 'Other');
      });
    }

    if (degreeSelect && !degreeSelect.dataset.boundCascade) {
      degreeSelect.dataset.boundCascade = '1';
      degreeSelect.addEventListener('change', () => {
        const val = degreeSelect.value;
        toggleWrap(degreeOtherWrap, degreeOtherInput, val === 'Other');
        populateSpecializations(val);
      });
    }

    if (specSelect && !specSelect.dataset.boundCascade) {
      specSelect.dataset.boundCascade = '1';
      specSelect.addEventListener('change', () => {
        toggleWrap(specOtherWrap, specOtherInput, specSelect.value === 'Other');
      });
    }

    populateSpecializations(degreeSelect ? degreeSelect.value : '');
  }

  function getAcademicValues() {
    const univSel = document.getElementById('form-university');
    const univOther = document.getElementById('form-university-other');
    const degreeSel = document.getElementById('form-degree');
    const degreeOther = document.getElementById('form-degree-other');
    const specSel = document.getElementById('form-spec');
    const specOther = document.getElementById('form-spec-other');
    const gradSel = document.getElementById('form-grad-year');

    const university = univSel && univSel.value === 'Other'
      ? (univOther ? univOther.value.trim() : '')
      : (univSel ? univSel.value : '');

    const degree = degreeSel && degreeSel.value === 'Other'
      ? (degreeOther ? degreeOther.value.trim() : '')
      : (degreeSel ? degreeSel.value : '');

    const specialization = specSel && specSel.value === 'Other'
      ? (specOther ? specOther.value.trim() : '')
      : (specSel ? specSel.value : '');

    const gradYear = gradSel ? gradSel.value : '';

    return {
      university,
      degree,
      specialization,
      gradYear,
      univRaw: univSel ? univSel.value : '',
      degreeRaw: degreeSel ? degreeSel.value : '',
      specRaw: specSel ? specSel.value : ''
    };
  }

  function resetEnrollmentModalForm() {
    ['google-form-1', 'google-form-2', 'google-form-3'].forEach((id) => {
      const f = document.getElementById(id);
      if (f) f.reset();
    });

    const clearIds = [
      'form-name',
      'form-email',
      'form-password',
      'form-phone',
      'form-college',
      'form-university-other',
      'form-degree-other',
      'form-spec-other',
      'form-start-date',
      'form-referral-code'
    ];
    clearIds.forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        el.value = '';
        el.readOnly = false;
        el.disabled = false;
        el.style.background = '';
        el.style.color = '';
        el.style.cursor = '';
      }
    });

    ['form-gender', 'form-university', 'form-degree', 'form-grad-year', 'form-learning-mode', 'form-duration'].forEach((id) => {
      const sel = document.getElementById(id);
      if (sel) {
        sel.selectedIndex = 0;
        sel.disabled = false;
        sel.style.background = '';
        sel.style.color = '';
        sel.style.cursor = '';
      }
    });

    const schedCustomWrap = document.getElementById('form-schedule-custom-wrap');
    if (schedCustomWrap) schedCustomWrap.style.display = 'none';
    document.querySelectorAll('input[name="customScheduleDay"]').forEach((cb) => {
      cb.checked = false;
    });
    const endPreviewEl = document.getElementById('form-expected-end-preview');
    if (endPreviewEl) {
      endPreviewEl.style.display = 'none';
      endPreviewEl.textContent = '';
    }

    populateSpecializations('');

    ['university-other-wrap', 'degree-other-wrap', 'spec-other-wrap'].forEach((id) => {
      const wrap = document.getElementById(id);
      if (wrap) wrap.style.display = 'none';
    });

    document.querySelectorAll('input[name="req"]').forEach((cb) => {
      cb.checked = false;
    });

    const confirmCheck = document.getElementById('form-confirm-check');
    if (confirmCheck) confirmCheck.checked = false;

    const modalPassGrp = document.getElementById('modal-password-group');
    if (modalPassGrp) modalPassGrp.style.display = 'none';

    ['error-step1', 'error-step2', 'error-step3', 'error-step4'].forEach((id) => {
      const err = document.getElementById(id);
      if (err) err.textContent = '';
    });

    const refInput = document.getElementById('form-referral-code');
    if (refInput) {
      delete refInput.dataset.refApplied;
      refInput.value = '';
      initReferralAntiAutofill(refInput);
    }
    const refBtn = document.getElementById('btn-validate-referral');
    if (refBtn) {
      refBtn.disabled = false;
      refBtn.textContent = 'Apply';
      refBtn.style.background = '';
    }
    const refMsg = document.getElementById('referral-status-msg');
    if (refMsg) {
      refMsg.style.display = 'none';
      refMsg.textContent = '';
    }

    const previewBox = document.getElementById('modal-preview-summary');
    if (previewBox) previewBox.innerHTML = '';

    const submitBtn = document.getElementById('form-btn-submit');
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = 'Submit Application &#10003;';
    }
  }

  function escapeHtml(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function buildSuccessSummaryHtml({
    studentId,
    fullName,
    email,
    programTitle,
    learningMode,
    duration,
    referralCode,
    discountPercent,
    apiData
  }) {
    const safeEmail = String(email || '').trim();
    const progMeta = [learningMode, duration].filter(Boolean).join(', ');

    return `
      <div><strong>Reference ID:</strong> <span style="color:#0066ff;font-weight:700;">${escapeHtml(studentId)}</span></div>
      <div><strong>Name:</strong> ${escapeHtml(fullName)}</div>
      <div><strong>Email:</strong> ${escapeHtml(safeEmail)}</div>
      <div><strong>Program:</strong> ${escapeHtml(programTitle || '')}${progMeta ? ` (${escapeHtml(progMeta)})` : ''}</div>
      ${referralCode ? `<div><strong>Referral Applied:</strong> <span style="color:#16a34a;font-weight:700;">${escapeHtml(referralCode)}${discountPercent ? ` (${escapeHtml(String(discountPercent))}% Off)` : ''}</span></div>` : ''}
      <div><strong>Status:</strong> Registration Received &#10003;</div>
    `;
  }

  const PENDING_ENROLL_KEY = 'arox_pending_enrollment_v1';

  function savePendingEnrollment(extra = {}) {
    try {
      const acad = getAcademicValues();
      const draft = {
        fullName: document.getElementById('form-name')?.value?.trim() || '',
        email: document.getElementById('form-email')?.value?.trim() || '',
        phone: document.getElementById('form-phone')?.value?.trim() || '',
        gender: document.getElementById('form-gender')?.value || '',
        college: document.getElementById('form-college')?.value?.trim() || '',
        university: document.getElementById('form-university')?.value || '',
        universityOther: document.getElementById('form-university-other')?.value?.trim() || '',
        degree: document.getElementById('form-degree')?.value || '',
        degreeOther: document.getElementById('form-degree-other')?.value?.trim() || '',
        specialization: document.getElementById('form-spec')?.value || '',
        specializationOther: document.getElementById('form-spec-other')?.value?.trim() || '',
        gradYear: acad.gradYear || '',
        startDate: document.getElementById('form-start-date')?.value || '',
        learningMode: document.getElementById('form-learning-mode')?.value || '',
        duration: document.getElementById('form-duration')?.value || '',
        customScheduleDays: Array.from(document.querySelectorAll('input[name="customScheduleDay"]:checked')).map(c => c.value),
        referralCode: document.getElementById('form-referral-code')?.value?.trim() || '',
        ...extra,
        savedAt: Date.now()
      };
      localStorage.setItem(PENDING_ENROLL_KEY, JSON.stringify(draft));
    } catch (e) {}
  }

  function consumePendingEnrollment() {
    try {
      const raw = localStorage.getItem(PENDING_ENROLL_KEY);
      if (!raw) return null;
      localStorage.removeItem(PENDING_ENROLL_KEY);
      const parsed = JSON.parse(raw);
      if (parsed && parsed.savedAt && (Date.now() - parsed.savedAt) > 3600 * 1000) return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function applyDraftToModalForm(draft) {
    if (!draft) return;
    const setIf = (id, val) => {
      const el = document.getElementById(id);
      if (el && val && !el.value) el.value = val;
    };
    setIf('form-name', draft.fullName);
    setIf('form-email', draft.email);
    setIf('form-phone', draft.phone);
    setIf('form-gender', draft.gender);
    setIf('form-college', draft.college);
    if (draft.university) {
      const u = document.getElementById('form-university');
      if (u) {
        u.value = draft.university;
        u.dispatchEvent(new Event('change'));
        setIf('form-university-other', draft.universityOther);
      }
    }
    if (draft.degree) {
      const d = document.getElementById('form-degree');
      if (d) {
        d.value = draft.degree;
        d.dispatchEvent(new Event('change'));
        setIf('form-degree-other', draft.degreeOther);
      }
    }
    if (draft.specialization) {
      const s = document.getElementById('form-spec');
      if (s) {
        s.value = draft.specialization;
        s.dispatchEvent(new Event('change'));
        setIf('form-spec-other', draft.specializationOther);
      }
    }
    setIf('form-grad-year', draft.gradYear);
    setIf('form-start-date', draft.startDate);
    setIf('form-learning-mode', draft.learningMode);
    setIf('form-duration', draft.duration);
    if (window.location.search && window.location.search.indexOf('resumeApply=1') !== -1) {
      setIf('form-referral-code', draft.referralCode);
    }
  }

  function initReferralAntiAutofill(input) {
    if (!input) return;
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('data-lpignore', 'true');
    input.setAttribute('data-form-type', 'other');
    input.setAttribute('name', 'arox_ref_nofill_' + Date.now() + '_' + Math.floor(Math.random() * 10000));
    if (input.dataset.refApplied !== '1') {
      input.readOnly = true;
    }
    if (!input.dataset.refUnlockBound) {
      input.dataset.refUnlockBound = '1';
      const unlock = () => {
        if (input.dataset.refApplied !== '1') {
          input.readOnly = false;
        }
      };
      input.addEventListener('pointerdown', unlock);
      input.addEventListener('focus', unlock);
    }
  }

  function buildReturnToLoginUrl(extraParams = {}) {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('resumeApply', '1');
      Object.entries(extraParams).forEach(([k, v]) => {
        if (v) url.searchParams.set(k, v);
      });
      const ret = url.pathname + url.search + url.hash;
      return `/login?role=student&returnTo=${encodeURIComponent(ret)}`;
    } catch (e) {
      return '/login?role=student';
    }
  }

  async function prefillModalStudentSession(opts = {}) {
    const emailEl = document.getElementById('form-email');
    const existingNote = document.getElementById('modal-student-session-hint');
    if (existingNote) existingNote.remove();

    try {
      const res = await fetch('/api/auth/me', {
        credentials: 'same-origin',
        headers: { 'X-Role': 'student' }
      });
      if (!res.ok) {
        if (emailEl) {
          emailEl.readOnly = false;
          emailEl.title = '';
        }
        return null;
      }
      const json = await res.json();
      if (!json || !json.success || !json.data || String(json.data.role || '').toLowerCase() !== 'student') {
        if (emailEl) {
          emailEl.readOnly = false;
          emailEl.title = '';
        }
        return null;
      }
      const u = json.data;
      const st = u.student || {};
      const fullName = [st.first_name || u.first_name, st.last_name || u.last_name].filter(Boolean).join(' ').trim() || u.name || '';
      const accountEmail = (st.email || u.email || '').trim();
      const cleanPhone = String(st.phone || u.phone || '').replace(/^\+91\s*/, '').trim();

      const lockTitle = 'Locked to your existing AROX Student profile — update it in Student Portal → Settings';
      const setField = (id, val) => {
        const el = document.getElementById(id);
        if (!el || !val) return;
        if (!el.value.trim()) el.value = val;
      };
      const lockField = (id, val) => {
        const el = document.getElementById(id);
        if (!el || !val) return false;
        el.value = val;
        el.readOnly = true;
        el.title = lockTitle;
        el.style.background = '#f1f5f9';
        el.style.color = '#64748b';
        el.style.cursor = 'not-allowed';
        return true;
      };
      const lockSelect = (id) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.disabled = true;
        el.title = lockTitle;
        el.style.background = '#f1f5f9';
        el.style.color = '#64748b';
        el.style.cursor = 'not-allowed';
      };

      lockField('form-name', fullName);
      if (accountEmail) {
        const emailField = document.getElementById('form-email');
        if (emailField) {
          emailField.value = accountEmail;
          emailField.readOnly = true;
          emailField.title = 'Signed-in AROX Student account email';
        }
      }
      const passGrp = document.getElementById('modal-password-group');
      if (passGrp) passGrp.style.display = 'none';
      const passInp = document.getElementById('form-password');
      if (passInp) passInp.value = '';
      lockField('form-phone', cleanPhone);
      if (st.gender) {
        const gEl = document.getElementById('form-gender');
        if (gEl) {
          gEl.value = String(st.gender).toLowerCase();
          lockSelect('form-gender');
        }
      }
      lockField('form-college', st.college);
      if (st.university) {
        const uSel = document.getElementById('form-university');
        if (uSel) {
          const hasOpt = Array.from(uSel.options).some(o => o.value === st.university);
          uSel.value = hasOpt ? st.university : 'Other';
          uSel.dispatchEvent(new Event('change'));
          lockSelect('form-university');
          if (!hasOpt) lockField('form-university-other', st.university);
        }
      }
      if (st.degree) {
        const dSel = document.getElementById('form-degree');
        if (dSel) {
          const hasOpt = Array.from(dSel.options).some(o => o.value === st.degree);
          dSel.value = hasOpt ? st.degree : 'Other';
          dSel.dispatchEvent(new Event('change'));
          lockSelect('form-degree');
          if (!hasOpt) lockField('form-degree-other', st.degree);
        }
      }
      if (st.department) {
        const sSel = document.getElementById('form-spec');
        if (sSel) {
          const hasOpt = Array.from(sSel.options).some(o => o.value === st.department);
          sSel.value = hasOpt ? st.department : 'Other';
          sSel.dispatchEvent(new Event('change'));
          lockSelect('form-spec');
          if (!hasOpt) lockField('form-spec-other', st.department);
        }
      }
      if (st.graduation_year) {
        const ySel = document.getElementById('form-grad-year');
        if (ySel) {
          ySel.value = String(st.graduation_year);
          lockSelect('form-grad-year');
        }
      }
      if (emailEl && emailEl.parentElement && accountEmail) {
        let noteEl = document.getElementById('modal-student-session-hint');
        if (!noteEl) {
          noteEl = document.createElement('div');
          noteEl.id = 'modal-student-session-hint';
          noteEl.style.cssText = 'margin-top:6px;font-size:0.75rem;line-height:1.45;color:var(--muted,#64748b);';
          emailEl.parentElement.appendChild(noteEl);
        }
        noteEl.innerHTML = `<span style="color:#1d4ed8;font-weight:700;">Signed in as ${escapeHtml(accountEmail)}</span>${st.student_id ? ` (${escapeHtml(st.student_id)})` : ''} &mdash; enrollment will be linked to your permanent Student ID. Profile details are locked; update them in <a href="/student/settings" style="color:#0066ff;font-weight:700;text-decoration:underline;">Student Portal &rarr; Settings</a>.`;
      }
      const accountRefCode = (st && st.referral_code) ? String(st.referral_code).trim().toUpperCase() : '';
      u._accountReferralCode = accountRefCode || null;
      u._isProfileComplete = isStudentProfileComplete(u);
      window._aroxSessionStudent = u;
      return u;
    } catch (e) {
      window._aroxSessionStudent = null;
      return null;
    }
  }

  function isStudentProfileComplete(u) {
    if (!u || String(u.role || '').toLowerCase() !== 'student') return false;
    const st = u.student || {};
    if (Number(u.profile_completed) === 1 || Number(st.profile_completed) === 1) return true;
    return Boolean(
      st.college &&
      st.college !== 'AROX Tech Academy' &&
      st.university &&
      st.degree &&
      st.department &&
      st.gender
    );
  }

  async function fetchActiveStudentSession() {
    try {
      const res = await fetch('/api/auth/me', {
        credentials: 'same-origin',
        headers: { 'X-Role': 'student' }
      });
      if (!res.ok) {
        window._aroxSessionStudent = null;
        return null;
      }
      const json = await res.json();
      if (!json || !json.success || !json.data || String(json.data.role || '').toLowerCase() !== 'student') {
        window._aroxSessionStudent = null;
        return null;
      }
      const u = json.data;
      const accountRefCode = (st && st.referral_code) ? String(st.referral_code).trim().toUpperCase() : '';
      u._accountReferralCode = accountRefCode || null;
      u._isProfileComplete = isStudentProfileComplete(u);
      window._aroxSessionStudent = u;
      return u;
    } catch (_) {
      window._aroxSessionStudent = null;
      return null;
    }
  }

  function configureModalStepperForSession(isStreamlined, sessionUser) {
    const stepperHeader = document.getElementById('modal-stepper-header');
    const step1Node = document.getElementById('mstep-node-1');
    const step2Node = document.getElementById('mstep-node-2');
    const line1El = document.getElementById('mstep-line-1');
    const line2El = document.getElementById('mstep-line-2');
    const circle3 = document.getElementById('mstep-circle-3');
    const circle4 = document.getElementById('mstep-circle-4');
    const step3Sub = document.querySelector('#modal-view-form-step3 .google-form-subtitle');
    const step4Sub = document.querySelector('#modal-view-form-step4 .google-form-subtitle');
    const step3BackBtn = document.getElementById('form-btn-back-step2');

    if (step1Node) step1Node.style.display = isStreamlined ? 'none' : 'flex';
    if (step2Node) step2Node.style.display = isStreamlined ? 'none' : 'flex';
    if (line1El && line1El.parentElement) line1El.parentElement.style.display = isStreamlined ? 'none' : 'block';
    if (line2El && line2El.parentElement) line2El.parentElement.style.display = isStreamlined ? 'none' : 'block';
    if (stepperHeader) stepperHeader.dataset.streamlined = isStreamlined ? '1' : '0';

    if (isStreamlined) {
      if (circle3) circle3.dataset.displayNum = '1';
      if (circle4) circle4.dataset.displayNum = '2';
      if (step3Sub) step3Sub.textContent = 'Step 1 of 2: Select course mode, schedule & requirements';
      if (step4Sub) step4Sub.textContent = 'Step 2 of 2: Preview & confirm your enrollment';
      if (step3BackBtn && !step3BackBtn.dataset.origLabel) {
        step3BackBtn.dataset.origLabel = step3BackBtn.innerHTML;
      }
      if (step3BackBtn) {
        step3BackBtn.innerHTML = step3BackBtn.dataset.cancelLabel || '&larr; Back';
      }
      const existingBanner = document.getElementById('modal-streamlined-student-banner');
      if (existingBanner) existingBanner.remove();
    } else {
      if (circle3) delete circle3.dataset.displayNum;
      if (circle4) delete circle4.dataset.displayNum;
      if (step3Sub) step3Sub.textContent = 'Step 3 of 4: Select learning mode & requirements';
      if (step4Sub) step4Sub.textContent = 'Step 4 of 4: Confirm your application';
      if (step3BackBtn && step3BackBtn.dataset.origLabel) {
        step3BackBtn.innerHTML = step3BackBtn.dataset.origLabel;
      }
      const banner = document.getElementById('modal-streamlined-student-banner');
      if (banner) banner.remove();
    }
  }

  async function checkExistingStudentEmail(email) {
    const clean = String(email || '').trim().toLowerCase();
    if (!clean || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      return { success: false, exists: false, invalid: true };
    }
    try {
      const res = await fetch('/api/registrations/check-email', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Role': 'student' },
        body: JSON.stringify({ email: clean })
      });
      const json = await res.json();
      return { success: !!res.ok, exists: !!(json && json.exists), ...(json || {}) };
    } catch (e) {
      return { success: false, exists: false, error: true };
    }
  }

  function renderExistingEmailLoginHtml() {
    return renderApplyErrorHtml({
      code: 'LOGIN_REQUIRED_EXISTING_ACCOUNT',
      message: 'Sign in with your Student Portal password to continue.'
    });
  }

  function renderApplyErrorHtml(data, extraDraft = {}) {
    const code = data && data.code ? String(data.code) : '';
    const msg = escapeHtml((data && data.message) || 'Could not complete enrollment. Please check your details and try again.');

    if (code === 'LOGIN_REQUIRED_EXISTING_ACCOUNT') {
      const loginHref = buildReturnToLoginUrl(extraDraft.returnParams || {});
      return `
        <div style="margin-top:8px;padding:12px 14px;border-radius:10px;background:rgba(239,68,68,0.08);border:1px solid rgba(239,68,68,0.28);font-size:0.82rem;line-height:1.5;color:#b91c1c;">
          <div style="font-weight:700;margin-bottom:4px;">Existing Student Account Detected</div>
          <div>${msg}</div>
          <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">
            <a href="${loginHref}" class="arox-resume-login-link" style="display:inline-block;padding:7px 14px;border-radius:8px;background:#0066ff;color:#fff;font-weight:700;text-decoration:none;font-size:0.78rem;">Log in &amp; Continue &rarr;</a>
          </div>
        </div>
      `;
    }

    if (code === 'ALREADY_ENROLLED') {
      const targetCourseUrl = (data && data.existingCourseUrl) ? escapeHtml(data.existingCourseUrl) : '/student/courses';
      return `
        <div style="margin-top:8px;padding:12px 14px;border-radius:10px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.35);font-size:0.82rem;line-height:1.5;color:#92400e;">
          <div style="font-weight:700;margin-bottom:6px;">Already Enrolled</div>
          <div>${msg}</div>
          <div style="margin-top:10px;">
            <a href="${targetCourseUrl}" style="display:inline-block;padding:7px 14px;border-radius:8px;background:#0f172a;color:#fff;font-weight:700;text-decoration:none;font-size:0.78rem;">View Course Details &rarr;</a>
          </div>
        </div>
      `;
    }

    return `<div style="margin-top:6px;color:#dc2626;font-size:0.82rem;font-weight:600;">${msg}</div>`;
  }

  const SCHEDULE_DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const SCHEDULE_DAY_TO_UTC = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

  function resolveScheduleString(modeOrValue, customDaysArr) {
    const raw = String(modeOrValue || '').trim();
    if (!raw) return '';
    if (raw === 'Custom') {
      const checked = Array.isArray(customDaysArr)
        ? customDaysArr
        : Array.from(document.querySelectorAll('input[name="customScheduleDay"]:checked')).map(c => c.value);
      const picked = SCHEDULE_DAY_NAMES.filter(d => checked.includes(d));
      return picked.join(',');
    }
    return raw;
  }

  function getAllowedWeekdaysClient(scheduleDays) {
    const low = String(scheduleDays || 'Mon-Sat').toLowerCase().trim();
    if (low === 'daily') return new Set([0, 1, 2, 3, 4, 5, 6]);
    if (low === 'sat-sun' || low === 'weekend' || low === 'weekends') return new Set([0, 6]);
    if (low === 'mon-fri') return new Set([1, 2, 3, 4, 5]);
    if (low === 'mon-sat') return new Set([1, 2, 3, 4, 5, 6]);
    const set = new Set();
    low.split(/[,\s/|]+/).forEach((tok) => {
      if (Object.prototype.hasOwnProperty.call(SCHEDULE_DAY_TO_UTC, tok)) {
        set.add(SCHEDULE_DAY_TO_UTC[tok]);
      }
    });
    return set.size ? set : new Set([1, 2, 3, 4, 5, 6]);
  }

  function parseDurationClient(durationLabel) {
    const s = String(durationLabel || '').trim().toLowerCase();
    const m = s.match(/(\d+)\s*(day|session|week|month|year)?/);
    if (!m) return { days: 30, mode: 'calendar_days' };
    const val = Math.max(1, parseInt(m[1], 10) || 30);
    const unit = m[2] || 'days';
    if (unit.startsWith('session')) return { days: val, mode: 'scheduled_sessions' };
    if (unit.startsWith('week')) return { days: val * 7, mode: 'weeks' };
    if (unit.startsWith('month')) return { days: val * 30, mode: 'months' };
    if (unit.startsWith('year')) return { days: val * 365, mode: 'calendar_days' };
    return { days: val, mode: 'calendar_days' };
  }

  function computeExpectedEndDateClient(startDateStr, durationLabel, scheduleDays, explicitMode) {
    if (!startDateStr || !durationLabel) return null;
    const clean = String(startDateStr).slice(0, 10);
    const dt = new Date(`${clean}T00:00:00Z`);
    if (isNaN(dt.getTime())) return null;
    const parsed = parseDurationClient(durationLabel);
    const mode = explicitMode || parsed.mode || 'calendar_days';
    if (mode === 'scheduled_sessions') {
      const allowed = getAllowedWeekdaysClient(scheduleDays || 'Mon-Sat');
      let cur = new Date(dt.getTime());
      let count = 0;
      let guard = 0;
      while (guard < parsed.days * 8 + 60) {
        guard++;
        if (allowed.has(cur.getUTCDay())) {
          count++;
          if (count >= parsed.days) break;
        }
        cur.setUTCDate(cur.getUTCDate() + 1);
      }
      return cur.toISOString().split('T')[0];
    }
    const endDt = new Date(dt.getTime());
    endDt.setUTCDate(endDt.getUTCDate() + Math.max(1, parsed.days) - 1);
    return endDt.toISOString().split('T')[0];
  }

  function getModalScheduleDays() {
    return '';
  }

  function initScheduleSelector() {
    const previewEl = document.getElementById('form-expected-end-preview');
    if (previewEl) {
      previewEl.style.display = 'none';
      previewEl.textContent = '';
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', initScheduleSelector);
  }

  window.AroxEnrollForm = {
    DEGREE_SPECIALIZATIONS,
    SCHEDULE_DAY_NAMES,
    initAcademicCascadingSelects,
    populateSpecializations,
    getAcademicValues,
    resolveScheduleString,
    parseDurationClient,
    computeExpectedEndDateClient,
    getModalScheduleDays,
    initScheduleSelector,
    resetEnrollmentModalForm,
    initReferralAntiAutofill,
    buildSuccessSummaryHtml,
    savePendingEnrollment,
    consumePendingEnrollment,
    applyDraftToModalForm,
    buildReturnToLoginUrl,
    prefillModalStudentSession,
    fetchActiveStudentSession,
    isStudentProfileComplete,
    configureModalStepperForSession,
    checkExistingStudentEmail,
    renderExistingEmailLoginHtml,
    renderApplyErrorHtml
  };
})(window);

