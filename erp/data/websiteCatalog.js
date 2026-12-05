const fs = require('fs');
const path = require('path');
const vm = require('vm');
const logger = require('../utils/logger');

let cachedCatalog = null;
let cachedHeroResolver = null;
const ROOT_DIR = path.resolve(__dirname, '..', '..');

const SLUG_ALIASES = {
  'vlsi-design-semiconductor-verification': 'vlsi-design',
  'ui-ux': 'ui-ux-designing',
  'ui-ux-design': 'ui-ux-designing',
  'ui-ux-product-design': 'ui-ux-designing',
  'ui-ux-internship': 'ui-ux-design-internship',
  'ui-ux-design-internship': 'ui-ux-design-internship',
  'full-stack-web-engineering': 'full-stack-web-development',
  'python-full-stack': 'python-dev',
  'python-full-stack-training': 'python-dev',
  'python-full-stack-development': 'python-dev',
  'python-backend-microservices': 'python-backend-internship',
  'python-internship': 'python-backend-internship',
  'java-full-stack': 'java-fsd',
  'java-full-stack-training': 'java-fsd',
  'java-full-stack-development': 'java-fsd',
  'java-internship': 'java-full-stack',
  'devops': 'devops-engineering',
  'devops-internship': 'cloud-devops-internship',
  'cloud-devops-engineering': 'cloud-devops-internship',
  'aws-cloud-computing': 'cloud-aws',
  'data-analytics-data-science': 'data-science-and-ai',
  'data-science-ai': 'data-science-and-ai',
  'data-science-ai-systems': 'data-science-and-ai',
  'ai-ml': 'data-science-and-ai',
  'generative-ai': 'ai-agent-internship',
  'ai-agent-engineering': 'ai-agent-internship',
  'cyber-security-pentesting': 'cyber-security',
  'embedded-system': 'embedded-systems-and-iot',
  'embedded-systems-iot': 'embedded-systems-and-iot',
  'iot': 'embedded-systems-and-iot',
  'iot-robotics': 'embedded-systems-and-iot',
  'mern-stack-cloud-engineering': 'mern-stack',
  'cross-platform-mobile-dev': 'app-development'
};

function loadWebsiteCatalog() {
  if (cachedCatalog) return cachedCatalog;
  try {
    const filePath = path.resolve(__dirname, '..', '..', 'js', 'courses-detail-data.js');
    if (!fs.existsSync(filePath)) {
      cachedCatalog = [];
      return cachedCatalog;
    }
    const src = fs.readFileSync(filePath, 'utf8');
    const ctx = { window: {} };
    vm.runInNewContext(
      `${src}\n;this.__exportCourses = (typeof coursesData !== 'undefined' && Array.isArray(coursesData)) ? coursesData : [];`,
      ctx,
      { timeout: 1000 }
    );
    cachedCatalog = ctx.__exportCourses || [];
  } catch (err) {
    logger.warn('Could not load website courses-detail-data.js:', err.message);
    cachedCatalog = [];
  }
  return cachedCatalog;
}

function normStr(val) {
  return String(val || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normalizeSlug(val) {
  return String(val || '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Find matching Website course metadata (outcomes, skills, modules, projects, description)
 */
function findWebsiteCourseMatch({ slug, title, programType } = {}) {
  const catalog = loadWebsiteCatalog();
  if (!catalog.length) return null;

  const sNorm = normalizeSlug(slug || '');
  const tSlug = normalizeSlug(title || '');
  const tStripped = tSlug.replace(/-(training|course|program)$/i, '');
  const aliasSlug = SLUG_ALIASES[sNorm] || SLUG_ALIASES[tSlug] || SLUG_ALIASES[tStripped] || null;
  const pLow = String(programType || '').toLowerCase();
  const preferInternship = pLow === 'internship' || (pLow !== 'training' && /\binternship\b/i.test(`${slug || ''} ${title || ''}`));

  const isCatalogInternship = (c) => String((c && c.category) || '').toLowerCase().includes('internship') || Boolean(c && c.isInternship);
  const preferredCatalog = catalog.filter(c => preferInternship ? isCatalogInternship(c) : !isCatalogInternship(c));

  const candidates = [];
  if (preferInternship) {
    const base = (tStripped || sNorm).replace(/-internship$/, '');
    if (SLUG_ALIASES[`${base}-internship`]) candidates.push(SLUG_ALIASES[`${base}-internship`]);
    if (base) candidates.push(`${base}-internship`);
  } else if (aliasSlug && aliasSlug.endsWith('-internship')) {
    const baseAlias = aliasSlug.replace(/-internship$/, '');
    candidates.push(SLUG_ALIASES[baseAlias] || baseAlias);
  }
  [sNorm, tSlug, tStripped, aliasSlug].forEach(c => {
    if (c && !candidates.includes(c)) candidates.push(c);
  });

  // Search matching category bucket first so Training & Internship stay distinct
  for (const pool of [preferredCatalog, catalog]) {
    for (const cand of candidates) {
      const exact = pool.find(c => normalizeSlug(c.slug) === cand || normalizeSlug(c.id) === cand);
      if (exact) return exact;
    }
  }

  const targetWords = normStr(title || slug);
  if (targetWords) {
    const cleanWords = targetWords.replace(/\b(internship|training|program|course)\b/g, '').trim();
    for (const pool of [preferredCatalog, catalog]) {
      const titleMatch = pool.find(c => normStr(c.title) === targetWords)
        || (cleanWords ? pool.find(c => normStr(c.title).replace(/\b(internship|training|program|course)\b/g, '').trim() === cleanWords) : null)
        || (cleanWords ? pool.find(c => normStr(c.title).includes(cleanWords) || cleanWords.includes(normStr(c.title))) : null);
      if (titleMatch) return titleMatch;
    }
  }

  return null;
}

/**
 * Reuse canonical Website hero image mapping directly from js/detail.js without duplicating dictionaries.
 */
function loadDetailHeroHelper() {
  if (cachedHeroResolver) return cachedHeroResolver;
  try {
    const detailPath = path.join(ROOT_DIR, 'js', 'detail.js');
    if (!fs.existsSync(detailPath)) {
      cachedHeroResolver = null;
      return null;
    }
    let src = fs.readFileSync(detailPath, 'utf8');
    // Expose internal DETAIL_HERO_IMAGES and INTERNSHIP_CARD_IMAGES alongside getDetailHeroImage inside the sandbox
    src = src.replace(
      'window.getDetailHeroImage = getDetailHeroImage;',
      'window.getDetailHeroImage = getDetailHeroImage; window.__DETAIL_HERO_IMAGES = DETAIL_HERO_IMAGES; window.__INTERNSHIP_CARD_IMAGES = INTERNSHIP_CARD_IMAGES;'
    );
    const ctx = {
      window: {
        location: { search: '', pathname: '', hash: '' }
      },
      document: {
        addEventListener: () => {},
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => []
      },
      URLSearchParams,
      getCourseBySlug: () => null,
      console
    };
    vm.runInNewContext(src, ctx, { timeout: 1000 });
    cachedHeroResolver = {
      windowRef: ctx.window,
      getDetailHeroImage: ctx.window.getDetailHeroImage,
      detailMap: ctx.window.__DETAIL_HERO_IMAGES || {},
      internshipMap: ctx.window.__INTERNSHIP_CARD_IMAGES || {}
    };
  } catch (err) {
    logger.warn('Could not load js/detail.js hero resolver:', err.message);
    cachedHeroResolver = null;
  }
  return cachedHeroResolver;
}

function verifyPublicAssetUrl(relPath) {
  if (!relPath || typeof relPath !== 'string') return null;
  const clean = relPath.trim().replace(/^\/+/, '');
  if (!clean) return null;
  const candidates = [
    path.join(ROOT_DIR, clean),
    path.join(ROOT_DIR, 'public', clean),
    path.join(ROOT_DIR, 'erp', 'public', clean)
  ];
  for (const full of candidates) {
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      return encodeURI('/' + clean.replace(/\\/g, '/'));
    }
  }
  return null;
}

/**
 * Resolve exact program hero image URL (Training vs Internship aware, null when genuinely unknown).
 */
function resolveProgramHeroImage({ slug, title, programType, image } = {}) {
  // 1. Respect valid explicit non-placeholder custom DB image path if present on disk
  if (image && typeof image === 'string') {
    const trimmed = image.trim();
    const lowImg = trimmed.toLowerCase();
    if (
      trimmed &&
      !lowImg.includes('placeholder') &&
      !lowImg.includes('default-course') &&
      !lowImg.includes('via.placeholder')
    ) {
      if (/^https?:\/\//i.test(trimmed)) return trimmed;
      const verifiedExplicit = verifyPublicAssetUrl(trimmed);
      if (verifiedExplicit) return verifiedExplicit;
    }
  }

  const helper = loadDetailHeroHelper();
  if (!helper || typeof helper.getDetailHeroImage !== 'function') return null;

  const pTypeLow = String(programType || '').trim().toLowerCase();
  const isInternship = pTypeLow === 'internship' ||
    (pTypeLow !== 'training' && (normalizeSlug(slug || '').includes('internship') || /\binternship\b/i.test(String(title || ''))));
  const resolvedType = isInternship ? 'internship' : 'training';

  const webMatch = findWebsiteCourseMatch({ slug, title, programType: resolvedType });
  const rawSlugNorm = normalizeSlug(slug || '');
  const titleSlugNorm = normalizeSlug(title || '');
  const titleStripped = titleSlugNorm.replace(/-(training|course|program)$/i, '');

  const candidateSlug = (webMatch && (webMatch.slug || webMatch.id))
    || SLUG_ALIASES[rawSlugNorm]
    || SLUG_ALIASES[titleSlugNorm]
    || SLUG_ALIASES[titleStripped]
    || rawSlugNorm
    || titleStripped;

  // For internship offerings, try exact internship slug keys before generic fallback
  const lookupSlug = isInternship
    ? (SLUG_ALIASES[`${(titleStripped || rawSlugNorm).replace(/-internship$/, '')}-internship`]
      || (helper.internshipMap[candidateSlug] ? candidateSlug : null)
      || (helper.internshipMap[titleStripped.replace(/-internship$/, '')] ? titleStripped.replace(/-internship$/, '') : null)
      || candidateSlug)
    : candidateSlug;

  helper.windowRef.location.search = `?course=${encodeURIComponent(lookupSlug || '')}&from=${resolvedType}`;
  const resolvedRel = helper.getDetailHeroImage({
    slug: lookupSlug,
    id: lookupSlug,
    title: title || (webMatch && webMatch.title) || '',
    category: resolvedType,
    isInternship
  });

  if (!resolvedRel) return null;

  // Guard against js/detail.js final line fallback assigning Full-Stack image to unrelated custom courses
  const isGenericCatchAll = resolvedRel === 'assets/detail page images/Neon Full-Stack Developer Workspace.png';
  if (isGenericCatchAll) {
    const combinedText = `${lookupSlug} ${rawSlugNorm} ${titleSlugNorm} ${title || ''}`.toLowerCase();
    const isActuallyFullStackOrWeb = /\b(full[\s-]?stack|mern|web[\s-]?dev)/.test(combinedText);
    if (!isActuallyFullStackOrWeb) {
      return null;
    }
  }

  return verifyPublicAssetUrl(resolvedRel);
}

/**
 * Convert Website course entry into normalized ERP fields (curriculum modules, skills, outcomes, projects)
 */
function extractCourseRichData(entry) {
  if (!entry) return null;
  const curriculum = (Array.isArray(entry.topics) ? entry.topics : []).map((t, idx) => ({
    module_number: idx + 1,
    title: t.title || `Module ${idx + 1}`,
    tool: t.tool || '',
    description: t.desc || '',
    practicalLab: t.practicalLab || '',
    lessons: Array.isArray(t.points) && t.points.length > 0 ? t.points : [t.title || `Topic ${idx + 1}`]
  }));

  const outcomes = [];
  if (Array.isArray(entry.heroFeatures)) {
    entry.heroFeatures.forEach(f => { if (f && !outcomes.includes(f)) outcomes.push(f); });
  }
  curriculum.forEach(m => {
    if (m.practicalLab && !outcomes.includes(m.practicalLab)) outcomes.push(m.practicalLab);
  });

  const skills = Array.isArray(entry.techStack) ? entry.techStack.slice() : [];
  const projects = Array.isArray(entry.projects) ? entry.projects.map(p => ({
    title: p.title || '',
    subtitle: p.subtitle || '',
    desc: p.desc || '',
    tags: Array.isArray(p.tags) ? p.tags : []
  })) : [];

  return {
    short_description: entry.subtitle || entry.tagline || (entry.desc ? String(entry.desc).slice(0, 180) : ''),
    description: entry.desc || '',
    curriculum,
    skills,
    tech_stack: Array.isArray(entry.techStack) ? entry.techStack.slice() : skills,
    outcomes,
    projects
  };
}

module.exports = {
  loadWebsiteCatalog,
  findWebsiteCourseMatch,
  extractCourseRichData,
  resolveProgramHeroImage
};
