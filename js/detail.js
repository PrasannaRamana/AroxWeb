/**
 * AROX TECH - Course Detail Interactive Controller (js/detail.js)
 * Dynamically populates hero, interactive 3-column syllabus, real-time projects,
 * student testimonials, FAQs, and application links based on URL query parameter (?course=...).
 */

(function () {
    'use strict';

    // ─── 1. URL & Course Extraction ───
    function getRawCourseSlugFromUrl() {
        const urlParams = new URLSearchParams(window.location.search);
        let slug = urlParams.get('course') || urlParams.get('program') || urlParams.get('internship') || urlParams.get('track') || urlParams.get('id') || urlParams.get('name');

        if (!slug && window.location.pathname) {
            const pathMatch = window.location.pathname.match(/\/(?:course|training|internship)\/([a-zA-Z0-9_-]+)/i);
            if (pathMatch) {
                slug = pathMatch[1];
            }
        }

        if (!slug && window.location.hash) {
            // Check if hash matches card-xyz or xyz
            slug = window.location.hash.replace('#card-', '').replace('#', '');
        }

        return slug ? String(slug).trim() : '';
    }

    function getSelectedCourse() {
        const slug = getRawCourseSlugFromUrl() || 'full-stack-web-development';
        return getCourseBySlug(slug);
    }


    // ─── Hero Visual 3D Graphic Image Mapping ───
    const DETAIL_HERO_IMAGES = {
        'cyber-security': 'assets/detail page images/Glowing 3D Cybersecurity Shield Network.png',
        'software-development': 'assets/detail page images/Neon 3D Software Development Hub.png',
        'java-fsd': 'assets/detail page images/Neon 3D Software Development Hub.png',
        'devops-engineering': 'assets/detail page images/Neon DevOps Engineering Infinity Loop.png',
        'cloud-aws': 'assets/detail page images/Neon DevOps Engineering Infinity Loop.png',
        'cloud-devops-internship': 'assets/internships/cards/devops.png',
        'digital-marketing': 'assets/detail page images/Neon Digital Marketing Megaphone Icons.png',
        'full-stack-web-development': 'assets/detail page images/Neon Full-Stack Developer Workspace.png',
        'mern-stack': 'assets/detail page images/Neon Full-Stack Developer Workspace.png',
        'full-stack-internship': 'assets/internships/cards/python-full-stack.png',
        'embedded-systems-and-iot': 'assets/detail page images/Neon IoT Rover Technology Hub.png',
        'app-development': 'assets/detail page images/Neon Mobile App Development Ecosystem.png',
        'mobile-app-internship': 'assets/internships/cards/iot.png',
        'data-science-and-ai': 'assets/detail page images/Neon Python Analytics Laptop Ecosystem.png',
        'python-dev': 'assets/detail page images/Neon Python Analytics Laptop Ecosystem.png',
        'python-backend-internship': 'assets/internships/cards/python-full-stack.png',
        'ai-agent-internship': 'assets/internships/cards/generative-ai.png',
        'ui-ux-designing': 'assets/detail page images/Neon UI_UX Design Workspace.png',
        'ui-ux-design-internship': 'assets/internships/cards/ui-ux-design.png'
    };

    // ─── Outside Internship Card Images (Exact 1:1 Matching with Training/Internship Cards) ───
    const INTERNSHIP_CARD_IMAGES = {
        'python-full-stack': 'assets/internships/cards/python-full-stack.png',
        'java-full-stack': 'assets/internships/cards/java-full-stack.png',
        'aws-cloud-computing': 'assets/internships/cards/aws-cloud-computing.png',
        'devops': 'assets/internships/cards/devops.png',
        'data-analytics-data-science': 'assets/internships/cards/data-analytics-data-science.png',
        'generative-ai': 'assets/internships/cards/generative-ai.png',
        'ai-ml': 'assets/internships/cards/ai-ml.png',
        'cyber-security': 'assets/internships/cards/cyber-security.png',
        'selenium-testing': 'assets/internships/cards/selenium-testing.png',
        'ui-ux-design': 'assets/internships/cards/ui-ux-design.png',
        'salesforce': 'assets/internships/cards/salesforce.png',
        'investment-banking': 'assets/internships/cards/investment-banking.png',
        'supply-chain': 'assets/internships/cards/supply-chain.png',
        'sap-fico': 'assets/internships/cards/sap-fico.png',
        'digital-marketing': 'assets/internships/cards/digital-marketing.png',
        'power-bi': 'assets/internships/cards/power-bi.png',
        'advanced-excel': 'assets/internships/cards/advanced-excel.png',
        'stock-market': 'assets/internships/cards/stock-market.png',
        'business-analytics': 'assets/internships/cards/business-analytics.png',
        'hr-finance': 'assets/internships/cards/hr-finance.png',
        'vlsi-design': 'assets/internships/cards/vlsi-design.png',
        'embedded-system': 'assets/internships/cards/embedded-system.png',
        'iot': 'assets/internships/cards/iot.png',
        'iot-robotics': 'assets/internships/cards/iot-robotics.png',
        'hybrid-ev': 'assets/internships/cards/hybrid-ev.png',
        'nptel-aircraft': 'assets/internships/cards/nptel-aircraft.png',
        'catia-english': 'assets/internships/cards/catia-english.png',
        'ic-engine-design': 'assets/internships/cards/ic-engine-design.png',
        'autocad': 'assets/internships/cards/autocad.png',
        'car-design': 'assets/internships/cards/car-design.png',
        'industrial-robotics': 'assets/internships/cards/industrial-robotics.png',
        'full-stack-internship': 'assets/internships/cards/python-full-stack.png',
        'python-backend-internship': 'assets/internships/cards/python-full-stack.png',
        'ai-agent-internship': 'assets/internships/cards/generative-ai.png',
        'cloud-devops-internship': 'assets/internships/cards/devops.png',
        'ui-ux-design-internship': 'assets/internships/cards/ui-ux-design.png',
        'mobile-app-internship': 'assets/internships/cards/iot.png',
        // Internal slug aliases from courses-detail-data
        'python-dev': 'assets/internships/cards/python-full-stack.png',
        'java-fsd': 'assets/internships/cards/java-full-stack.png',
        'cloud-aws': 'assets/internships/cards/aws-cloud-computing.png',
        'devops-engineering': 'assets/internships/cards/devops.png',
        'data-science-and-ai': 'assets/internships/cards/data-analytics-data-science.png',
        'data-science-ai-systems': 'assets/internships/cards/data-analytics-data-science.png',
        'ui-ux-designing': 'assets/internships/cards/ui-ux-design.png',
        'embedded-systems-and-iot': 'assets/internships/cards/embedded-system.png',
        'software-development': 'assets/internships/cards/selenium-testing.png',
        'app-development': 'assets/internships/cards/iot.png',
        'full-stack-web-development': 'assets/internships/cards/python-full-stack.png',
        'full-stack-web-engineering': 'assets/internships/cards/python-full-stack.png',
        'python-backend-microservices': 'assets/internships/cards/python-full-stack.png',
        'mern-stack': 'assets/internships/cards/python-full-stack.png',
        'mern-stack-cloud-engineering': 'assets/internships/cards/python-full-stack.png',
        'cyber-security-specialist': 'assets/internships/cards/cyber-security.png',
        'cyber-security-pentesting': 'assets/internships/cards/cyber-security.png',
        'qa-automation-testing': 'assets/internships/cards/selenium-testing.png',
        'ui-ux-product-design': 'assets/internships/cards/ui-ux-design.png',
        'cloud-devops-engineering': 'assets/internships/cards/devops.png',
        'data-science-ai': 'assets/internships/cards/data-analytics-data-science.png',
        'embedded-systems-iot': 'assets/internships/cards/embedded-system.png',
        'cross-platform-mobile-dev': 'assets/internships/cards/iot.png'
    };

    function getDetailHeroImage(course) {
        if (!course) return 'assets/detail page images/Neon Full-Stack Developer Workspace.png';
        const urlParams = new URLSearchParams(window.location.search);
        const fromParam = (urlParams.get('from') || '').toLowerCase();
        const rawQuerySlug = getRawCourseSlugFromUrl().toLowerCase();
        const querySlug = rawQuerySlug.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
        const slug = (course.slug || course.id || '').toLowerCase();
        const isInternship = fromParam === 'internship' ||
                             (course.category && course.category.toLowerCase().includes('internship')) ||
                             Boolean(course.isInternship) ||
                             (Boolean(INTERNSHIP_CARD_IMAGES[rawQuerySlug] || INTERNSHIP_CARD_IMAGES[querySlug]) && fromParam !== 'training') ||
                             (Boolean(INTERNSHIP_CARD_IMAGES[slug]) && fromParam !== 'training');

        // Always use the matching arox-intern-img-box card image on every internship detail page (desktop & mobile)
        if (isInternship) {
            if (INTERNSHIP_CARD_IMAGES[rawQuerySlug]) {
                return INTERNSHIP_CARD_IMAGES[rawQuerySlug];
            }
            if (INTERNSHIP_CARD_IMAGES[querySlug]) {
                return INTERNSHIP_CARD_IMAGES[querySlug];
            }
            if (INTERNSHIP_CARD_IMAGES[slug]) {
                return INTERNSHIP_CARD_IMAGES[slug];
            }
            if (querySlug) {
                return `assets/internships/cards/${querySlug}.png`;
            }
            if (slug) {
                return `assets/internships/cards/${slug}.png`;
            }
        }

        // Non-internship training detail views continue using their rich 3D Neon illustrations
        if (DETAIL_HERO_IMAGES[slug]) {
            return DETAIL_HERO_IMAGES[slug];
        }
        if (querySlug && DETAIL_HERO_IMAGES[querySlug]) {
            return DETAIL_HERO_IMAGES[querySlug];
        }
        const title = (course.title || '').toLowerCase();

        if (slug.includes('cyber') || title.includes('cyber') || title.includes('security')) {
            return 'assets/detail page images/Glowing 3D Cybersecurity Shield Network.png';
        }
        if (slug.includes('ui-ux') || title.includes('ui') || title.includes('ux') || title.includes('design')) {
            return 'assets/detail page images/Neon UI_UX Design Workspace.png';
        }
        if (slug.includes('python') || slug.includes('data') || slug.includes('ai') || title.includes('python') || title.includes('data') || title.includes('ai') || title.includes('analytics') || slug.includes('excel') || slug.includes('power-bi')) {
            return 'assets/detail page images/Neon Python Analytics Laptop Ecosystem.png';
        }
        if (slug.includes('devops') || slug.includes('cloud') || slug.includes('aws') || title.includes('devops') || title.includes('cloud') || title.includes('aws')) {
            return 'assets/detail page images/Neon DevOps Engineering Infinity Loop.png';
        }
        if (slug.includes('mobile') || slug.includes('app') || title.includes('mobile') || title.includes('app') || title.includes('android') || title.includes('flutter')) {
            return 'assets/detail page images/Neon Mobile App Development Ecosystem.png';
        }
        if (slug.includes('iot') || slug.includes('embedded') || title.includes('iot') || title.includes('embedded') || title.includes('rover') || slug.includes('vlsi') || slug.includes('robotics')) {
            return 'assets/detail page images/Neon IoT Rover Technology Hub.png';
        }
        if (slug.includes('market') || title.includes('marketing') || title.includes('digital market') || slug.includes('salesforce') || slug.includes('finance') || slug.includes('banking') || slug.includes('stock') || slug.includes('sap')) {
            return 'assets/detail page images/Neon Digital Marketing Megaphone Icons.png';
        }
        if (slug.includes('cad') || slug.includes('catia') || slug.includes('engine') || slug.includes('mech') || slug.includes('hybrid') || slug.includes('aircraft')) {
            return 'assets/detail page images/Neon 3D Software Development Hub.png';
        }
        if (slug.includes('software') || slug.includes('java') || title.includes('software') || title.includes('java')) {
            return 'assets/detail page images/Neon 3D Software Development Hub.png';
        }
        return 'assets/detail page images/Neon Full-Stack Developer Workspace.png';
    }
    window.getDetailHeroImage = getDetailHeroImage;

    // ─── 2. DOM Population Helpers ───
    function renderHero(course) {
        // Page Title & Meta
        document.title = `Arox Tech - ${course.title}`;
        const pageTitleEl = document.getElementById('page-title');
        if (pageTitleEl) pageTitleEl.innerText = `Arox Tech - ${course.title}`;

        // Hero Title & Accent
        const heroTitle = document.getElementById('hero-title');
        if (heroTitle) {
            heroTitle.innerText = course.heroAccent || course.title;
        }

        // Hero Badge
        const heroBadge = document.getElementById('hero-badge');
        if (heroBadge) {
            heroBadge.innerText = course.badge || `${course.category.toUpperCase()} PROGRAM`;
        }

        // Hero Description
        const heroDesc = document.getElementById('hero-desc');
        if (heroDesc) {
            heroDesc.innerText = course.desc;
        }

        // Hero Features (6 Highlights)
        const heroFeaturesContainer = document.getElementById('hero-features-list');
        if (heroFeaturesContainer && course.heroFeatures && course.heroFeatures.length > 0) {
            heroFeaturesContainer.innerHTML = course.heroFeatures.map(feat => `
                <div class="feat">
                    <div class="feat-check"><i class="fa-solid fa-check"></i></div>
                    <span>${feat}</span>
                </div>
            `).join('');
        }

        // Apply links - preserves explicit Training vs Internship classification
        const detailUrlParams = new URLSearchParams(window.location.search);
        const detailFromParam = (detailUrlParams.get('from') || detailUrlParams.get('tab') || detailUrlParams.get('type') || '').toLowerCase();
        const resolvedDetailProgramType = (
            detailFromParam === 'internship' ||
            detailFromParam === 'internships' ||
            window.location.pathname.toLowerCase().includes('/internship') ||
            (detailFromParam !== 'training' && (String(course.category || '').toLowerCase().includes('internship') || Boolean(course.isInternship)))
        ) ? 'internship' : 'training';
        course._programType = resolvedDetailProgramType;
        const targetCourseParam = encodeURIComponent(course.title || course.slug || course.id);
        const applyUrl = `apply.html?course=${targetCourseParam}&from=${resolvedDetailProgramType}`;

        const applyLink = document.getElementById('apply-link');
        if (applyLink) {
            applyLink.href = applyUrl;
            applyLink.setAttribute('role', 'button');
            applyLink.addEventListener('click', (e) => {
                if (!e.ctrlKey && !e.metaKey && !e.shiftKey && e.button === 0 && typeof window.openStudentModal === 'function') {
                    e.preventDefault();
                    window.openStudentModal();
                }
            });
        }

        const downloadBtn = document.getElementById('download-syllabus-btn');
        if (downloadBtn) {
            const SYLLABUS_PDF_SLUGS = {
                'python-full-stack': 'python-full-stack-development',
                'java-full-stack': 'java-full-stack-development',
                'aws-cloud-computing': 'aws-cloud-computing',
                'devops': 'devops',
                'data-analytics-data-science': 'data-analytics-data-science',
                'generative-ai': 'generative-ai',
                'ai-ml': 'artificial-intelligence-machine-learning',
                'cyber-security': 'cyber-security',
                'selenium-testing': 'selenium-testing-java',
                'ui-ux-design': 'ui-ux-design',
                'vlsi-design': 'vlsi-design',
                'embedded-system': 'embedded-system',
                'iot': 'internet-of-things',
                'iot-robotics': 'iot-robotics',
                'hybrid-ev': 'hybrid-electric-vehicle',
                'nptel-aircraft': 'nptel-aircraft',
                'catia-english': 'catia-english',
                'ic-engine-design': 'ic-engine-design',
                'autocad': 'autocad',
                'car-design': 'car-design',
                'industrial-robotics': 'industrial-robotics-automation',
                'salesforce': 'salesforce',
                'investment-banking': 'investment-banking',
                'supply-chain': 'supply-chain-management',
                'sap-fico': 'sap-fico',
                'digital-marketing': 'digital-marketing',
                'power-bi': 'power-bi',
                'advanced-excel': 'advanced-excel',
                'stock-market': 'stock-market-full-stack-development',
                'business-analytics': 'business-analytics',
                'hr-finance': 'hr-finance',
                'python-dev': 'python-full-stack-development',
                'python-backend-microservices': 'python-full-stack-development',
                'java-fsd': 'java-full-stack-development',
                'cloud-aws': 'aws-cloud-computing',
                'devops-engineering': 'devops',
                'cloud-devops-engineering': 'devops',
                'data-science-and-ai': 'data-analytics-data-science',
                'data-science-ai-systems': 'data-analytics-data-science',
                'data-science-ai': 'data-analytics-data-science',
                'cyber-security-specialist': 'cyber-security',
                'cyber-security-pentesting': 'cyber-security',
                'ui-ux-designing': 'ui-ux-design',
                'ui-ux-product-design': 'ui-ux-design',
                'qa-automation-testing': 'selenium-testing-java',
                'embedded-systems-and-iot': 'embedded-system',
                'embedded-systems-iot': 'embedded-system',
                'software-development': 'software-development',
                'app-development': 'app-development',
                'cross-platform-mobile-dev': 'app-development',
                'full-stack-web-development': 'full-stack-web-development',
                'full-stack-web-engineering': 'full-stack-web-development',
                'mern-stack': 'mern-stack',
                'mern-stack-cloud-engineering': 'mern-stack',
                'full-stack-internship': 'full-stack-internship',
                'python-backend-internship': 'python-backend-internship',
                'ui-ux-design-internship': 'ui-ux-design-internship',
                'ai-agent-internship': 'ai-agent-internship',
                'cloud-devops-internship': 'cloud-devops-internship',
                'mobile-app-internship': 'mobile-app-internship'
            };
            const rawSlug = (course.slug || course.id || '').toLowerCase();
            const urlCourseParam = (new URLSearchParams(window.location.search).get('course') || '').toLowerCase();
            const pdfSlug = SYLLABUS_PDF_SLUGS[rawSlug] || SYLLABUS_PDF_SLUGS[urlCourseParam] || rawSlug;
            const pdfHref = `/syllabus/${pdfSlug}.pdf`;
            downloadBtn.href = pdfHref;
            downloadBtn.setAttribute('download', `${pdfSlug}.pdf`);
            downloadBtn.setAttribute('title', `Download ${course.title} Syllabus PDF`);
            if (!downloadBtn.dataset.authBound) {
                downloadBtn.dataset.authBound = '1';
                downloadBtn.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (typeof window.aroxHandleSyllabusDownload === 'function') {
                        window.aroxHandleSyllabusDownload(downloadBtn.getAttribute('href'), downloadBtn.getAttribute('download') || `${pdfSlug}.pdf`);
                    } else {
                        fetch('/api/auth/me', { credentials: 'include' })
                            .then((r) => (r.ok ? r.json() : null))
                            .then((d) => {
                                if (d && d.success && d.data) {
                                    const a = document.createElement('a');
                                    a.href = pdfHref;
                                    a.download = `${pdfSlug}.pdf`;
                                    document.body.appendChild(a);
                                    a.click();
                                    a.remove();
                                } else {
                                    const ret = encodeURIComponent(window.location.pathname + window.location.search);
                                    window.location.href = `/login.html?reason=syllabus&returnTo=${ret}`;
                                }
                            })
                            .catch(() => {
                                const ret = encodeURIComponent(window.location.pathname + window.location.search);
                                window.location.href = `/login.html?reason=syllabus&returnTo=${ret}`;
                            });
                    }
                });
            }
        }

        const ctaApplyLink = document.getElementById('cta-apply-link');
        if (ctaApplyLink) {
            ctaApplyLink.href = applyUrl;
            ctaApplyLink.setAttribute('role', 'button');
            ctaApplyLink.addEventListener('click', (e) => {
                if (!e.ctrlKey && !e.metaKey && !e.shiftKey && e.button === 0 && typeof window.openStudentModal === 'function') {
                    e.preventDefault();
                    window.openStudentModal();
                }
            });
        }

        // Hero Course Visual Graphic
        const heroCourseImg = document.getElementById('hero-course-image');
        if (heroCourseImg) {
            heroCourseImg.src = getDetailHeroImage(course);
            heroCourseImg.alt = `${course.title} Visual Graphic`;
            heroCourseImg.onerror = function () {
                this.onerror = null;
                this.src = 'assets/internships/3d_laptop_dark.png';
            };
        }

        // Back to Courses Link
        const backBtn = document.getElementById('back-to-courses-btn');
        if (backBtn) {
            const urlParams = new URLSearchParams(window.location.search);
            const fromParam = urlParams.get('from');
            const isInternship = fromParam === 'internship' || (course.category && course.category.toLowerCase().includes('internship'));
            const targetTab = isInternship ? 'internship' : 'training';
            let targetPage = 'courses.html';
            if (document.referrer && document.referrer.includes('training.html')) {
                targetPage = 'training.html';
            }
            backBtn.href = `${targetPage}?tab=${targetTab}&section=courses#hscrollSection`;
            backBtn.innerHTML = `<i class="fa-solid fa-arrow-left-long"></i> Back to ${isInternship ? 'Internships' : 'Courses'}`;
            const mobileBreadcrumb = document.querySelector('.mobile-breadcrumb-current');
            if (mobileBreadcrumb && isInternship) {
                mobileBreadcrumb.textContent = 'Internship';
            }
        }
    }

    // ─── 3. 3-Column Interactive Syllabus Engine ───
    function initInteractiveSyllabus(course) {
        const techContainer = document.getElementById('tech-stack-container');
        const curriculumContainer = document.getElementById('curriculum-container');
        const topicDetailPanel = document.getElementById('topic-detail-panel');

        if (!curriculumContainer || !topicDetailPanel) return;

        // Structured topic objects from course.topics or generated fallback
        const rawTopics = (course.topics && course.topics.length > 0) ? course.topics : (course.learnItems || []).map((item, idx) => ({
            title: item,
            tool: (course.techStack && course.techStack[idx % course.techStack.length]) || 'Technology',
            desc: `Master ${item} through practical labs, real-world case studies, and industry-aligned training modules.`
        }));

        const topics = rawTopics.map((topic, idx) => {
            const title = topic.title || `Module ${idx + 1}`;
            const tool = topic.tool || (course.techStack && course.techStack[idx % course.techStack.length]) || 'Technology';
            const desc = topic.desc || `Master ${title} through practical labs, real-world case studies, and industry-aligned training modules. Build key skills required by top engineering teams.`;
            const points = (Array.isArray(topic.points) && topic.points.length > 0) ? topic.points : [
                `Comprehensive coverage of ${title} core principles and concepts`,
                `Hands-on practical exercises and live interactive demonstrations`,
                `Industry standard design patterns and production best practices`,
                `Real-world troubleshooting, debugging and workflow integration`
            ];
            const practicalLab = topic.practicalLab || `Build and complete a hands-on project assignment focusing on ${title} implementation.`;
            return { title, tool, desc, points, practicalLab };
        });

        // 1. Render Tools in Column 1 (Static / Sticky)
        if (techContainer && course.techStack) {
            techContainer.innerHTML = '';
            course.techStack.forEach(techName => {
                const deviconSlug = (typeof deviconMap !== 'undefined' && deviconMap[techName]) || 'chrome/chrome-original.svg';
                const badge = document.createElement('div');
                badge.className = 'tech-badge-card';
                badge.setAttribute('data-tool', techName);
                badge.innerHTML = `
                    <img src="https://cdn.jsdelivr.net/gh/devicons/devicon/icons/${deviconSlug}" alt="${techName}" onerror="this.src='https://cdn.jsdelivr.net/gh/devicons/devicon/icons/chrome/chrome-original.svg'" />
                    <span>${techName}</span>
                `;
                badge.addEventListener('click', () => {
                    let topicIdx = topics.findIndex(t => t.tool && t.tool.toLowerCase() === techName.toLowerCase());
                    if (topicIdx === -1) {
                        topicIdx = topics.findIndex(t => 
                            (t.title && t.title.toLowerCase().includes(techName.toLowerCase())) ||
                            (t.desc && t.desc.toLowerCase().includes(techName.toLowerCase())) ||
                            (t.points && t.points.some(p => p.toLowerCase().includes(techName.toLowerCase())))
                        );
                    }
                    if (topicIdx === -1) {
                        const techIdx = course.techStack.indexOf(techName);
                        if (techIdx !== -1 && topics.length > 0) {
                            topicIdx = techIdx % topics.length;
                        }
                    }
                    if (topicIdx !== -1) {
                        activateTopic(topicIdx, techName);
                        if (window.innerWidth > 768) {
                            const targetItem = curriculumContainer.querySelector(`.topic-scroll-item[data-index="${topicIdx}"]`);
                            if (targetItem) {
                                targetItem.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            }
                        }
                    }
                });
                techContainer.appendChild(badge);
            });
        }

        // 2. Render Topics in Column 2 (Scroll-driven arrival sequence)
        curriculumContainer.innerHTML = '';
        topics.forEach((topic, index) => {
            const stepNum = String(index + 1).padStart(2, '0');
            const topicItem = document.createElement('div');
            topicItem.className = 'topic-scroll-item arrived';
            topicItem.setAttribute('data-index', index);
            topicItem.innerHTML = `
                <div class="topic-card-body">
                    <div class="topic-num-badge">${stepNum}</div>
                    <div class="topic-content-preview">
                        <h4 class="topic-title">${topic.title}</h4>
                    </div>
                </div>
            `;

            topicItem.addEventListener('click', () => {
                activateTopic(index);
            });

            curriculumContainer.appendChild(topicItem);
        });

        let currentActiveIndex = -1;
        let currentActiveTool = '';

        // Activate specific topic in Col 2, update Col 3 detail, and highlight Col 1 tool
        function activateTopic(index, specificTool) {
            if (index === currentActiveIndex && specificTool && specificTool.toLowerCase() === currentActiveTool.toLowerCase()) return;

            const topicItems = curriculumContainer.querySelectorAll('.topic-scroll-item');
            topicItems.forEach((item, idx) => {
                if (idx === index) {
                    item.classList.add('active-topic');
                    item.classList.add('arrived');
                } else {
                    item.classList.remove('active-topic');
                }
            });

            const activeTopic = topics[index];
            if (!activeTopic) return;

            const targetToolName = specificTool || activeTopic.tool;
            currentActiveTool = targetToolName || '';

            // Highlight matching tool in Col 1
            if (techContainer) {
                const toolCards = techContainer.querySelectorAll('.tech-badge-card');
                toolCards.forEach(card => {
                    const toolName = card.getAttribute('data-tool');
                    if (toolName && targetToolName && toolName.toLowerCase() === targetToolName.toLowerCase()) {
                        card.classList.add('active-tool');
                    } else {
                        card.classList.remove('active-tool');
                    }
                });
            }

            // Update Col 3 Detail Panel with smooth transition
            updateDetailPanel(activeTopic, index + 1, topics.length);
            currentActiveIndex = index;
        }

        function updateDetailPanel(topic, modNum, totalMods) {
            const renderHTML = `
                <div class="detail-transition-wrapper fade-out">
                    <div class="detail-header-badge">
                        <i class="fa-solid fa-sparkles"></i> Module ${modNum} of ${totalMods}
                    </div>
                    <h4 class="detail-main-title">${topic.title}</h4>
                    <p class="detail-desc">${topic.desc}</p>

                    <div class="detail-bullets-title">Key Takeaways:</div>
                    <ul class="detail-bullets-list">
                        ${topic.points.map(pt => `<li><i class="fa-solid fa-circle-check"></i> <span>${pt}</span></li>`).join('')}
                    </ul>

                    <div class="detail-lab-box">
                        <div class="detail-lab-header">
                            <i class="fa-solid fa-flask"></i> Hands-On Practical Lab
                        </div>
                        <div class="detail-lab-text">${topic.practicalLab}</div>
                    </div>
                </div>
            `;

            topicDetailPanel.innerHTML = renderHTML;
            const newWrap = topicDetailPanel.querySelector('.detail-transition-wrapper');
            
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    if (newWrap) {
                        newWrap.classList.remove('fade-out');
                        newWrap.classList.add('fade-in');
                    }
                });
            });
        }

        // Activate initial topic and highlight the first tech stack tool
        if (topics.length > 0) {
            const firstTool = (course.techStack && course.techStack.length > 0) ? course.techStack[0] : '';
            let initialIdx = 0;
            if (firstTool) {
                let matchedIdx = topics.findIndex(t => t.tool && t.tool.toLowerCase() === firstTool.toLowerCase());
                if (matchedIdx === -1) {
                    matchedIdx = topics.findIndex(t =>
                        (t.title && t.title.toLowerCase().includes(firstTool.toLowerCase())) ||
                        (t.desc && t.desc.toLowerCase().includes(firstTool.toLowerCase())) ||
                        (t.points && t.points.some(p => p.toLowerCase().includes(firstTool.toLowerCase())))
                    );
                }
                if (matchedIdx !== -1) {
                    initialIdx = matchedIdx;
                }
            }
            activateTopic(initialIdx, firstTool || undefined);
        }

        // 3. Scroll Observer: Topics arrive sequentially and remain in place (Desktop only; mobile changes only on click)
        if (window.innerWidth > 768) {
            const observerOptions = {
                root: null,
                rootMargin: '-10% 0px -25% 0px',
                threshold: 0.15
            };

            const topicObserver = new IntersectionObserver((entries) => {
                if (window.innerWidth <= 768) return;
                entries.forEach(entry => {
                    if (entry.isIntersecting) {
                        const item = entry.target;
                        const idx = parseInt(item.getAttribute('data-index'), 10);
                        item.classList.add('arrived');
                        activateTopic(idx);
                    }
                });
            }, observerOptions);

            const topicItems = curriculumContainer.querySelectorAll('.topic-scroll-item');
            topicItems.forEach(item => {
                topicObserver.observe(item);
            });
        }
    }

    // ─── 4. Real Time Projects Renderer ───
    function renderProjects(course) {
        const projectsContainer = document.getElementById('projects-container');
        if (!projectsContainer) return;

        const projects = course.projects || [
            {
                title: 'E-Commerce Marketplace',
                subtitle: 'Full Stack Web Platform',
                icon: 'fa-solid fa-cart-shopping',
                iconColor: '#5d4cf7',
                desc: 'End-to-end shopping platform with product filtering, dynamic cart state, Stripe checkout, and admin dashboard.',
                tags: ['React', 'Node.js', 'MongoDB', 'Stripe']
            },
            {
                title: 'Real-Time Team Chat',
                subtitle: 'WebSocket Application',
                icon: 'fa-solid fa-comment-dots',
                iconColor: '#10b981',
                desc: 'Instant messaging platform supporting channels, direct messages, read receipts, and file attachments.',
                tags: ['Socket.io', 'Express', 'React', 'Tailwind']
            },
            {
                title: 'SaaS Billing & Analytics',
                subtitle: 'Enterprise Dashboard',
                icon: 'fa-solid fa-chart-line',
                iconColor: '#3b82f6',
                desc: 'Subscription billing dashboard with interactive charts, invoice generation, and customer management.',
                tags: ['Next.js', 'TypeScript', 'Prisma', 'Chart.js']
            },
            {
                title: 'Interactive Portfolio Portal',
                subtitle: 'Creative Web Experience',
                icon: 'fa-solid fa-laptop-code',
                iconColor: '#f97316',
                desc: 'Dynamic interactive developer showcase featuring smooth GSAP animations, 3D elements, and contact handling.',
                tags: ['HTML5', 'GSAP', 'CSS3', 'JavaScript']
            }
        ];

        projectsContainer.innerHTML = projects.map(p => `
            <div class="project-card">
                <div class="project-card-header">
                    <div class="project-icon-wrapper" style="background: ${p.iconColor || '#5d4cf7'};">
                        <i class="${p.icon || 'fa-solid fa-code'}"></i>
                    </div>
                    <span class="project-type-tag">${p.subtitle || 'Live Project'}</span>
                </div>
                <h3 class="project-title">${p.title}</h3>
                <p class="project-subtitle">${p.subtitle}</p>
                <p class="project-desc">${p.desc}</p>
                <div class="project-tags-list">
                    ${(p.tags || []).map(t => `<span class="project-tag-pill">${t}</span>`).join('')}
                </div>
            </div>
        `).join('');
    }

    // ─── 5. Student Reviews Renderer ───
    function renderReviews(course) {
        const reviewsContainer = document.getElementById('reviews-container');
        if (!reviewsContainer) return;

        const reviews = course.reviews || [
            {
                name: 'Aravind K.',
                role: `${course.title} Trainee`,
                initials: 'AK',
                quote: 'The training gave me real-world experience and confidence to build live applications from scratch.',
                stars: 5
            },
            {
                name: 'Kaviya S.',
                role: 'Frontend Trainee',
                initials: 'KS',
                quote: 'Mentors here are super supportive and the hands-on projects helped me boost my placement skills.',
                stars: 5
            },
            {
                name: 'Vignesh R.',
                role: 'Backend Trainee',
                initials: 'VR',
                quote: 'Best training program I have ever joined. Learned a lot and improved my problem-solving skills.',
                stars: 5
            }
        ];

        const reviewCardsHTML = reviews.map(r => `
            <div class="review-card">
                <i class="fa-solid fa-quote-left quote"></i>
                <p class="review-text">${r.quote}</p>
                <div style="padding-bottom:0.5rem;">
                    <p class="reviewer-name">— ${r.name}</p>
                    <p class="reviewer-role">${r.role}</p>
                    <div class="review-stars">
                        ${Array.from({ length: r.stars || 5 }).map(() => '<i class="fa-solid fa-star"></i>').join('')}
                    </div>
                </div>
                <div class="reviewer-avatar-badge">${r.initials || 'AT'}</div>
            </div>
        `).join('');

        reviewsContainer.innerHTML = `
            <div class="reviews-marquee-track">${reviewCardsHTML}</div>
            <div class="reviews-marquee-track" aria-hidden="true">${reviewCardsHTML}</div>
        `;
    }

    // ─── 6. FAQs Renderer ───
    function renderFaqs(course) {
        const faqContainer = document.getElementById('faq-accordion');
        if (!faqContainer) return;

        const faqs = course.faqs || [
            {
                q: `What is the duration of the ${course.title} program?`,
                a: 'The training duration typically ranges from 10 to 14 weeks (approx. 3 months) to ensure comprehensive project development and practical mastery.'
            },
            {
                q: 'Is this training program completely online?',
                a: 'Yes, our training programs are fully remote with live mentor sessions, allowing you to learn from anywhere with flexible sprint hours.'
            },
            {
                q: 'Will I get an industry-recognized certificate after completion?',
                a: 'Absolutely. Upon successful completion of all curriculum modules and project reviews, you will receive a verified certificate from AROX Tech.'
            },
            {
                q: 'What are the eligibility criteria for enrolling?',
                a: 'Basic knowledge of computing concepts is helpful. The program is ideal for college students, recent graduates, and career changers.'
            },
            {
                q: 'Do you offer job placement assistance?',
                a: 'Yes! We conduct mock technical interviews, resume and portfolio optimization, and refer our top trainees to partner engineering teams.'
            }
        ];

        faqContainer.innerHTML = faqs.map((faq) => `
            <details class="faq-item">
                <summary>${faq.q} <span class="toggle">+</span></summary>
                <div class="faq-answer">${faq.a}</div>
            </details>
        `).join('');
    }

    // ─── 7. In-Page Student Application Modal Controller (4-Step Stepper) ───
    function initStudentApplicationModal(course) {
        const backdrop = document.getElementById('studentApplyBackdrop');
        const closeBtn = document.getElementById('closeStudentModalBtn');
        const cancelBtn = document.getElementById('form-btn-cancel');
        const doneBtn = document.getElementById('form-btn-done');
        const selectedCourseInput = document.getElementById('form-selected-course');

        if (!backdrop) return;

        let currentStepNum = 1;
        let validatedReferralCode = null;
        let validatedDiscount = 0;
        let isStreamlinedStudent = false;

        if (window.AroxEnrollForm) {
            window.AroxEnrollForm.initAcademicCascadingSelects();
        }

        function setStep(stepNum) {
            currentStepNum = stepNum;

            const stepViews = [
                document.getElementById('modal-view-form-step1'),
                document.getElementById('modal-view-form-step2'),
                document.getElementById('modal-view-form-step3'),
                document.getElementById('modal-view-form-step4'),
                document.getElementById('modal-view-success')
            ];

            stepViews.forEach(v => {
                if (v) v.classList.remove('active');
            });

            const stepperHeader = document.getElementById('modal-stepper-header');

            if (stepNum >= 1 && stepNum <= 4) {
                if (stepperHeader) stepperHeader.style.display = 'block';
                const activeView = document.getElementById(`modal-view-form-step${stepNum}`);
                if (activeView) activeView.classList.add('active');

                if (stepNum === 3) {
                    if (selectedCourseInput) {
                        selectedCourseInput.value = course.title || 'Selected Program';
                    }
                }

                if (stepNum === 4) {
                    buildPreviewSummary();
                }

                // Update Stepper Nodes and Lines
                for (let i = 1; i <= 4; i++) {
                    const node = document.getElementById(`mstep-node-${i}`);
                    const circle = document.getElementById(`mstep-circle-${i}`);
                    const lbl = document.getElementById(`mstep-lbl-${i}`);
                    const line = document.getElementById(`mstep-line-${i}`);
                    const displayNum = (circle && circle.dataset.displayNum) ? circle.dataset.displayNum : `${i}`;

                    if (i < stepNum) {
                        if (circle) { circle.style.background = '#16a34a'; circle.style.borderColor = '#16a34a'; circle.style.color = '#fff'; circle.textContent = '✓'; }
                        if (lbl) { lbl.style.color = 'var(--heading)'; }
                        if (line) { line.style.width = '100%'; }
                    } else if (i === stepNum) {
                        if (node) node.classList.add('active');
                        if (circle) { circle.style.background = '#0066ff'; circle.style.borderColor = '#0066ff'; circle.style.color = '#fff'; circle.textContent = displayNum; }
                        if (lbl) { lbl.style.color = 'var(--primary)'; }
                        if (line) { line.style.width = '0%'; }
                    } else {
                        if (node) node.classList.remove('active');
                        if (circle) { circle.style.background = ''; circle.style.borderColor = ''; circle.style.color = ''; circle.textContent = displayNum; }
                        if (lbl) { lbl.style.color = ''; }
                        if (line) { line.style.width = '0%'; }
                    }
                }
            } else if (stepNum === 5) {
                if (stepperHeader) stepperHeader.style.display = 'none';
                const successView = document.getElementById('modal-view-success');
                if (successView) successView.classList.add('active');
            }
        }

        function buildPreviewSummary() {
            const summaryBox = document.getElementById('modal-preview-summary');
            if (!summaryBox) return;

            const name = document.getElementById('form-name')?.value.trim() || '';
            const email = document.getElementById('form-email')?.value.trim() || '';
            const phone = document.getElementById('form-phone')?.value.trim() || '';
            const gender = document.getElementById('form-gender')?.value || '';
            const college = document.getElementById('form-college')?.value.trim() || '';
            const acad = window.AroxEnrollForm ? window.AroxEnrollForm.getAcademicValues() : {
                university: document.getElementById('form-university')?.value || '',
                degree: document.getElementById('form-degree')?.value || '',
                specialization: document.getElementById('form-spec')?.value.trim() || '',
                gradYear: document.getElementById('form-grad-year')?.value || ''
            };
            const courseTitle = course.title || 'Selected Program';
            const startDate = document.getElementById('form-start-date')?.value || '';
            const learningMode = document.getElementById('form-learning-mode')?.value || '';
            const duration = document.getElementById('form-duration')?.value || '';
            const expectedEnd = (window.AroxEnrollForm && startDate && duration)
                ? window.AroxEnrollForm.computeExpectedEndDateClient(startDate, duration, 'Mon-Sat')
                : '';

            const reqCheckboxes = document.querySelectorAll('input[name="req"]:checked');
            const reqs = Array.from(reqCheckboxes).map(c => c.value).join(', ') || 'None selected';

            summaryBox.innerHTML = `
                <div style="font-weight: 700; color: var(--primary, #0066ff); border-bottom: 1px solid var(--border); padding-bottom: 6px; margin-bottom: 10px; font-size: 0.9rem;">
                    ${courseTitle} <span style="font-size:0.72rem;font-weight:700;padding:2px 8px;border-radius:999px;background:rgba(0,102,255,0.1);margin-left:6px;">${(course._programType || 'training') === 'internship' ? 'Internship' : 'Training'}</span>
                </div>
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px 14px;">
                    <div><strong style="color:var(--heading);">Applicant:</strong> ${name}</div>
                    <div><strong style="color:var(--heading);">Email:</strong> ${email}</div>
                    <div><strong style="color:var(--heading);">Phone:</strong> ${phone}</div>
                    <div><strong style="color:var(--heading);">Gender:</strong> ${gender.toUpperCase()}</div>
                    <div><strong style="color:var(--heading);">College:</strong> ${college}</div>
                    <div><strong style="color:var(--heading);">University:</strong> ${acad.university}</div>
                    <div><strong style="color:var(--heading);">Degree &amp; Spec:</strong> ${acad.degree} in ${acad.specialization} (${acad.gradYear})</div>
                    <div><strong style="color:var(--heading);">Learning Mode:</strong> ${learningMode}</div>
                    <div><strong style="color:var(--heading);">Duration &amp; Start:</strong> ${duration} from ${startDate}${expectedEnd ? ` (Est. End: ${expectedEnd})` : ''}</div>
                </div>
                <div style="margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--border);">
                    <strong style="color:var(--heading);">Requirements:</strong> ${reqs}
                </div>
                ${validatedReferralCode ? `
                <div style="margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--border);">
                    <strong style="color:var(--heading);">Referral Applied:</strong> <span style="color:#16a34a;font-weight:700;">${validatedReferralCode} (${validatedDiscount}% Off)</span>
                </div>` : ''}
            `;
        }

        let detailLockActive = false;
        let detailLockedScrollY = 0;
        let detailLastTouchY = null;

        function findDetailModalScroller(target) {
            let el = target && target.nodeType === 1 ? target : null;
            while (el && el !== document.body && el !== document.documentElement) {
                if (el === backdrop) break;
                const oy = window.getComputedStyle(el).overflowY;
                if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && el.scrollHeight > el.clientHeight + 1) {
                    return el;
                }
                el = el.parentElement;
            }
            return null;
        }

        function isDetailModalOpen() {
            return backdrop.classList.contains('active') || backdrop.classList.contains('is-open');
        }

        function onDetailWheel(e) {
            if (!isDetailModalOpen()) { unlockDetailScroll(); return; }
            const scroller = findDetailModalScroller(e.target);
            if (!scroller) { e.preventDefault(); e.stopPropagation(); return; }
            const atTop = scroller.scrollTop <= 0;
            const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
            if ((e.deltaY < 0 && atTop) || (e.deltaY > 0 && atBottom)) {
                e.preventDefault();
            }
            e.stopPropagation();
        }

        function onDetailTouchStart(e) {
            if (e.touches && e.touches.length > 0) detailLastTouchY = e.touches[0].clientY;
        }

        function onDetailTouchMove(e) {
            if (!isDetailModalOpen()) { unlockDetailScroll(); return; }
            const scroller = findDetailModalScroller(e.target);
            if (!scroller) { e.preventDefault(); e.stopPropagation(); return; }
            if (e.touches && e.touches.length > 0) {
                const curY = e.touches[0].clientY;
                const deltaY = detailLastTouchY !== null ? (detailLastTouchY - curY) : 0;
                detailLastTouchY = curY;
                const atTop = scroller.scrollTop <= 0;
                const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
                if ((deltaY < 0 && atTop) || (deltaY > 0 && atBottom)) {
                    e.preventDefault();
                }
            }
            e.stopPropagation();
        }

        function onDetailKeyDown(e) {
            if (!isDetailModalOpen()) return;
            const tag = e.target && e.target.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
            if (['Space', 'PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown'].includes(e.code)) {
                const scroller = findDetailModalScroller(e.target);
                if (!scroller || e.code === 'Space') e.preventDefault();
            }
        }

        function onDetailScrollClamp() {
            if (!detailLockActive) return;
            if (!isDetailModalOpen()) { unlockDetailScroll(); return; }
            if (Math.abs(window.scrollY - detailLockedScrollY) > 1 || window.scrollX !== 0) {
                window.scrollTo({ top: detailLockedScrollY, left: 0, behavior: 'instant' });
            }
        }

        function lockDetailScroll() {
            if (detailLockActive) return;
            detailLockActive = true;
            detailLockedScrollY = window.scrollY;
            document.documentElement.style.overflow = 'hidden';
            document.body.style.overflow = 'hidden';
            window.addEventListener('wheel', onDetailWheel, { passive: false, capture: true });
            window.addEventListener('touchstart', onDetailTouchStart, { passive: true, capture: true });
            window.addEventListener('touchmove', onDetailTouchMove, { passive: false, capture: true });
            window.addEventListener('keydown', onDetailKeyDown, { passive: false, capture: true });
            window.addEventListener('scroll', onDetailScrollClamp, { passive: true, capture: true });
        }

        function unlockDetailScroll() {
            if (!detailLockActive) return;
            detailLockActive = false;
            detailLastTouchY = null;
            document.documentElement.style.overflow = '';
            document.body.style.overflow = '';
            window.removeEventListener('wheel', onDetailWheel, { capture: true });
            window.removeEventListener('touchstart', onDetailTouchStart, { capture: true });
            window.removeEventListener('touchmove', onDetailTouchMove, { capture: true });
            window.removeEventListener('keydown', onDetailKeyDown, { capture: true });
            window.removeEventListener('scroll', onDetailScrollClamp, { capture: true });
        }

        function openModal() {
            validatedReferralCode = null;
            validatedDiscount = 0;
            const refInp = document.getElementById('form-referral-code');
            if (refInp) { refInp.value = ''; refInp.readOnly = false; }
            const refStat = document.getElementById('referral-status-msg');
            if (refStat) { refStat.style.display = 'none'; refStat.textContent = ''; }
            const refBtn = document.getElementById('btn-validate-referral');
            if (refBtn) { refBtn.disabled = false; refBtn.textContent = 'Apply'; refBtn.style.background = ''; }

            if (window.AroxEnrollForm) {
                window.AroxEnrollForm.resetEnrollmentModalForm();
                if (typeof window.AroxEnrollForm.configureModalStepperForSession === 'function') {
                    window.AroxEnrollForm.configureModalStepperForSession(false, null);
                }
            }
            isStreamlinedStudent = false;
            if (selectedCourseInput) {
                selectedCourseInput.value = course.title || 'Selected Program';
            }
            const fullApplyLink = document.getElementById('detail-modal-full-apply');
            if (fullApplyLink) {
                const detParams = new URLSearchParams(window.location.search);
                const detFrom = (detParams.get('from') || detParams.get('tab') || detParams.get('type') || '').toLowerCase();
                const detType = course._programType || ((detFrom === 'internship' || detFrom === 'internships' || String(course.category || '').toLowerCase().includes('internship')) ? 'internship' : 'training');
                fullApplyLink.href = `apply.html?course=${encodeURIComponent(course.title || course.slug || course.id)}&from=${detType}`;
            }
            if (window.AroxEnrollForm && typeof window.AroxEnrollForm.initScheduleSelector === 'function') {
                window.AroxEnrollForm.initScheduleSelector();
            }
            setStep(1);
            backdrop.classList.add('is-open');
            backdrop.classList.add('active');
            backdrop.setAttribute('aria-hidden', 'false');
            lockDetailScroll();
            if (window.AroxEnrollForm) {
                const draft = window.AroxEnrollForm.consumePendingEnrollment();
                if (draft) window.AroxEnrollForm.applyDraftToModalForm(draft);
                window.AroxEnrollForm.prefillModalStudentSession({ courseSlug: course.slug || course.id || '' }).then((sessionUser) => {
                    const refInp = document.getElementById('form-referral-code');
                    const refBtn = document.getElementById('btn-validate-referral');
                    const acctRef = (sessionUser && (sessionUser._accountReferralCode || (sessionUser.student && sessionUser.student.referral_code)))
                        ? String(sessionUser._accountReferralCode || sessionUser.student.referral_code).trim().toUpperCase()
                        : '';
                    if (acctRef && refInp && refBtn && !validatedReferralCode) {
                        refInp.readOnly = false;
                        refInp.value = acctRef;
                        refBtn.click();
                    } else if (refInp && window.AroxEnrollForm && typeof window.AroxEnrollForm.initReferralAntiAutofill === 'function') {
                        window.AroxEnrollForm.initReferralAntiAutofill(refInp);
                    }
                    if (sessionUser && sessionUser._isProfileComplete) {
                        isStreamlinedStudent = true;
                        if (typeof window.AroxEnrollForm.configureModalStepperForSession === 'function') {
                            window.AroxEnrollForm.configureModalStepperForSession(true, sessionUser);
                        }
                        setStep(3);
                        const startInput = document.getElementById('form-start-date');
                        if (startInput) setTimeout(() => startInput.focus(), 60);
                    }
                });
            }
            const firstInput = document.getElementById('form-name');
            if (firstInput && !isStreamlinedStudent) setTimeout(() => firstInput.focus(), 80);
        }

        function closeModal() {
            backdrop.classList.remove('is-open');
            backdrop.classList.remove('active');
            backdrop.setAttribute('aria-hidden', 'true');
            unlockDetailScroll();
            validatedReferralCode = null;
            validatedDiscount = 0;
            const refInp = document.getElementById('form-referral-code');
            if (refInp) { refInp.value = ''; refInp.readOnly = false; }
            const refStat = document.getElementById('referral-status-msg');
            if (refStat) { refStat.style.display = 'none'; refStat.textContent = ''; }
            const refBtn = document.getElementById('btn-validate-referral');
            if (refBtn) { refBtn.disabled = false; refBtn.textContent = 'Apply'; refBtn.style.background = ''; }

            if (window.AroxEnrollForm) {
                window.AroxEnrollForm.resetEnrollmentModalForm();
            }
        }

        window.openStudentModal = openModal;
        window.closeStudentModal = closeModal;
        window.setStudentModalStep = setStep;

        if (closeBtn) closeBtn.addEventListener('click', closeModal);
        if (cancelBtn) cancelBtn.addEventListener('click', closeModal);
        if (doneBtn) doneBtn.addEventListener('click', closeModal);

        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop) closeModal();
        });

        window.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && (backdrop.classList.contains('is-open') || backdrop.classList.contains('active'))) {
                closeModal();
            }
        });

        // Step 1 -> Step 2
        const btnNextStep2 = document.getElementById('form-btn-next-step2');
        const step1Email = document.getElementById('form-email');
        const step1Error = document.getElementById('error-step1');
        const toggleModalPassGroup = (show) => {
            const grp = document.getElementById('modal-password-group');
            const inp = document.getElementById('form-password');
            const shouldShow = !!show && !(step1Email && step1Email.readOnly);
            if (grp) grp.style.display = shouldShow ? 'block' : 'none';
            if (!shouldShow && inp) inp.value = '';
        };

        const checkGuestEmail = async () => {
            if (!step1Email || step1Email.readOnly || step1Email.disabled) {
                toggleModalPassGroup(false);
                return false;
            }
            const value = step1Email.value.trim();
            if (!value || !step1Email.checkValidity() || !window.AroxEnrollForm || typeof window.AroxEnrollForm.checkExistingStudentEmail !== 'function') {
                toggleModalPassGroup(false);
                return false;
            }
            if (step1Email.dataset.aroxCheckedEmail === value.toLowerCase()) {
                const exists = step1Email.dataset.aroxEmailExists === '1';
                toggleModalPassGroup(!exists);
                return exists;
            }
            const result = await window.AroxEnrollForm.checkExistingStudentEmail(value);
            step1Email.dataset.aroxCheckedEmail = value.toLowerCase();
            step1Email.dataset.aroxEmailExists = result && result.exists ? '1' : '0';
            if (result && result.exists) {
                toggleModalPassGroup(false);
                window.AroxEnrollForm.savePendingEnrollment({ courseSlug: course.slug || course.id || '' });
                if (step1Error) step1Error.innerHTML = window.AroxEnrollForm.renderExistingEmailLoginHtml();
                return true;
            }
            if (step1Error && step1Error.querySelector('a')) step1Error.innerHTML = '';
            toggleModalPassGroup(true);
            return false;
        };

        if (step1Email) {
            let detEmailTimer = null;
            step1Email.addEventListener('blur', checkGuestEmail);
            step1Email.addEventListener('input', () => {
                delete step1Email.dataset.aroxCheckedEmail;
                delete step1Email.dataset.aroxEmailExists;
                toggleModalPassGroup(false);
                if (step1Error && step1Error.querySelector('a')) step1Error.innerHTML = '';
                clearTimeout(detEmailTimer);
                detEmailTimer = setTimeout(checkGuestEmail, 350);
            });
            step1Email.addEventListener('change', () => {
                delete step1Email.dataset.aroxCheckedEmail;
                delete step1Email.dataset.aroxEmailExists;
                if (step1Error && step1Error.querySelector('a')) step1Error.innerHTML = '';
                checkGuestEmail();
            });
        }

        if (btnNextStep2) {
            btnNextStep2.addEventListener('click', async () => {
                const name = document.getElementById('form-name');
                const email = document.getElementById('form-email');
                const phone = document.getElementById('form-phone');
                const gender = document.getElementById('form-gender');
                const passEl = document.getElementById('form-password');
                const err = document.getElementById('error-step1');

                if (!name || !name.value.trim()) { if (err) err.textContent = 'Please enter your full name.'; if (name) name.focus(); return; }
                if (!email || !email.value.trim() || !email.checkValidity()) { if (err) err.textContent = 'Please enter a valid email address.'; if (email) email.focus(); return; }
                if (await checkGuestEmail()) return;
                if (email && !email.readOnly) {
                    toggleModalPassGroup(true);
                    const pw = passEl ? passEl.value : '';
                    if (!pw || pw.trim().length < 6) {
                        if (err) err.textContent = 'Please create a password (minimum 6 characters) for your new account.';
                        if (passEl) passEl.focus();
                        return;
                    }
                }
                if (!phone || !phone.value.trim() || phone.value.trim().length < 10) { if (err) err.textContent = 'Please enter a valid 10-digit mobile number.'; if (phone) phone.focus(); return; }
                if (!gender || !gender.value) { if (err) err.textContent = 'Please select your gender.'; if (gender) gender.focus(); return; }

                if (err) err.textContent = '';
                setStep(2);
            });
        }

        // Step 2 Back -> Step 1
        const btnBackStep1 = document.getElementById('form-btn-back-step1');
        if (btnBackStep1) btnBackStep1.addEventListener('click', () => setStep(1));

        // Step 2 -> Step 3
        const btnNextStep3 = document.getElementById('form-btn-next-step3');
        if (btnNextStep3) {
            btnNextStep3.addEventListener('click', () => {
                const college = document.getElementById('form-college');
                const univSel = document.getElementById('form-university');
                const univOther = document.getElementById('form-university-other');
                const degreeSel = document.getElementById('form-degree');
                const degreeOther = document.getElementById('form-degree-other');
                const gradYear = document.getElementById('form-grad-year');
                const specSel = document.getElementById('form-spec');
                const specOther = document.getElementById('form-spec-other');
                const err = document.getElementById('error-step2');

                if (!college || !college.value.trim()) { if (err) err.textContent = 'Please enter your college name.'; if (college) college.focus(); return; }
                if (!univSel || !univSel.value) { if (err) err.textContent = 'Please select your university.'; if (univSel) univSel.focus(); return; }
                if (univSel.value === 'Other' && (!univOther || !univOther.value.trim())) { if (err) err.textContent = 'Please enter your university name.'; if (univOther) univOther.focus(); return; }
                if (!degreeSel || !degreeSel.value) { if (err) err.textContent = 'Please select your degree.'; if (degreeSel) degreeSel.focus(); return; }
                if (degreeSel.value === 'Other' && (!degreeOther || !degreeOther.value.trim())) { if (err) err.textContent = 'Please enter your degree.'; if (degreeOther) degreeOther.focus(); return; }
                if (!gradYear || !gradYear.value) { if (err) err.textContent = 'Please select your graduation year.'; if (gradYear) gradYear.focus(); return; }
                if (!specSel || !specSel.value) { if (err) err.textContent = 'Please select your specialization / department.'; if (specSel) specSel.focus(); return; }
                if (specSel.value === 'Other' && (!specOther || !specOther.value.trim())) { if (err) err.textContent = 'Please enter your specialization / department.'; if (specOther) specOther.focus(); return; }

                if (err) err.textContent = '';
                setStep(3);
            });
        }

        // Step 3 Back -> Step 2 (or close modal if streamlined logged-in student)
        const btnBackStep2 = document.getElementById('form-btn-back-step2');
        if (btnBackStep2) btnBackStep2.addEventListener('click', () => {
            if (isStreamlinedStudent) closeModal();
            else setStep(2);
        });

        // Step 3 -> Step 4
        const btnNextStep4 = document.getElementById('form-btn-next-step4');
        if (btnNextStep4) {
            btnNextStep4.addEventListener('click', () => {
                const startDate = document.getElementById('form-start-date');
                const learningMode = document.getElementById('form-learning-mode');
                const duration = document.getElementById('form-duration');
                const err = document.getElementById('error-step3');

                if (!startDate || !startDate.value) { if (err) err.textContent = 'Please select a preferred start date.'; if (startDate) startDate.focus(); return; }
                if (!learningMode || !learningMode.value) { if (err) err.textContent = 'Please select a learning mode.'; if (learningMode) learningMode.focus(); return; }
                if (!duration || !duration.value) { if (err) err.textContent = 'Please select a duration.'; if (duration) duration.focus(); return; }

                if (err) err.textContent = '';
                setStep(4);
            });
        }

        // Step 4 Back -> Step 3
        const btnBackStep3 = document.getElementById('form-btn-back-step3');
        if (btnBackStep3) btnBackStep3.addEventListener('click', () => setStep(3));

        // Referral Code Validation
        const btnValidateRef = document.getElementById('btn-validate-referral');
        if (btnValidateRef) {
            btnValidateRef.addEventListener('click', async () => {
                const input = document.getElementById('form-referral-code');
                const statusMsg = document.getElementById('referral-status-msg');
                if (validatedReferralCode && input && input.dataset.refApplied === '1') {
                    validatedReferralCode = null;
                    validatedDiscount = 0;
                    delete input.dataset.refApplied;
                    input.value = '';
                    if (window.AroxEnrollForm && typeof window.AroxEnrollForm.initReferralAntiAutofill === 'function') {
                        window.AroxEnrollForm.initReferralAntiAutofill(input);
                    } else {
                        input.readOnly = false;
                    }
                    if (statusMsg) {
                        statusMsg.style.display = 'none';
                        statusMsg.textContent = '';
                    }
                    btnValidateRef.disabled = false;
                    btnValidateRef.textContent = 'Apply';
                    btnValidateRef.style.background = '';
                    return;
                }
                const code = (input ? input.value : '').trim();
                if (!code) {
                    if (statusMsg) {
                        statusMsg.style.display = 'block';
                        statusMsg.style.color = '#ef4444';
                        statusMsg.textContent = 'Please enter a referral code to apply.';
                    }
                    validatedReferralCode = null;
                    validatedDiscount = 0;
                    return;
                }

                btnValidateRef.disabled = true;
                btnValidateRef.textContent = 'Checking...';

                try {
                    const res = await fetch('/api/referrals/validate/' + encodeURIComponent(code));
                    const data = await res.json();
                    if (statusMsg) statusMsg.style.display = 'block';

                    if (data.valid) {
                        validatedReferralCode = data.code;
                        validatedDiscount = data.discountPercent || 0;
                        if (input) {
                            input.value = data.code;
                            input.dataset.refApplied = '1';
                            input.readOnly = true;
                        }
                        if (statusMsg) {
                            statusMsg.style.color = '#16a34a';
                            statusMsg.textContent = `✓ Referral code "${data.code}" applied! ${data.discountPercent}% discount unlocked (${data.referrerName || 'Partner'}).`;
                        }
                        btnValidateRef.disabled = false;
                        btnValidateRef.textContent = 'Remove';
                        btnValidateRef.style.background = '#ef4444';
                    } else {
                        validatedReferralCode = null;
                        validatedDiscount = 0;
                        if (statusMsg) {
                            statusMsg.style.color = '#ef4444';
                            statusMsg.textContent = `✕ ${data.message || 'Invalid or expired referral code.'}`;
                        }
                        btnValidateRef.disabled = false;
                        btnValidateRef.textContent = 'Apply';
                        btnValidateRef.style.background = '';
                    }
                } catch (err) {
                    if (statusMsg) statusMsg.style.display = 'block';
                    validatedReferralCode = null;
                    validatedDiscount = 0;
                    if (statusMsg) {
                        statusMsg.style.color = '#ef4444';
                        statusMsg.textContent = '✕ Network error verifying referral code.';
                    }
                    btnValidateRef.disabled = false;
                    btnValidateRef.textContent = 'Apply';
                    btnValidateRef.style.background = '';
                }
            });
        }

        // Step 4 Submit -> Step 5
        const btnSubmit = document.getElementById('form-btn-submit');
        if (btnSubmit) {
            btnSubmit.addEventListener('click', async (e) => {
                const confirmCheck = document.getElementById('form-confirm-check');
                const err = document.getElementById('error-step4');

                if (confirmCheck && !confirmCheck.checked) {
                    if (err) err.textContent = 'Please check the box to confirm your details.';
                    return;
                }

                const btn = e.target;
                const origText = btn.innerHTML;
                btn.disabled = true;
                btn.innerHTML = 'Submitting...';
                if (err) err.textContent = '';

                const fullName = document.getElementById('form-name')?.value.trim() || '';
                const nameParts = fullName.split(/\s+/);
                const first = nameParts.shift() || '';
                const last = nameParts.join(' ');
                const selectedReqs = Array.from(document.querySelectorAll('input[name="req"]:checked')).map(c => c.value).filter(Boolean);
                const acad = window.AroxEnrollForm ? window.AroxEnrollForm.getAcademicValues() : {
                    university: document.getElementById('form-university')?.value || '',
                    degree: document.getElementById('form-degree')?.value || '',
                    specialization: document.getElementById('form-spec')?.value.trim() || '',
                    gradYear: document.getElementById('form-grad-year')?.value || ''
                };

                const payload = new FormData();
                payload.append('first_name', first);
                payload.append('last_name', last);
                payload.append('email', document.getElementById('form-email')?.value.trim() || '');
                const modalPassInput = document.getElementById('form-password');
                if (modalPassInput && !(document.getElementById('form-email')?.readOnly) && modalPassInput.value) {
                    payload.append('password', modalPassInput.value);
                }
                payload.append('phone', document.getElementById('form-phone')?.value.trim() || '');
                payload.append('gender', document.getElementById('form-gender')?.value || '');
                payload.append('college', document.getElementById('form-college')?.value.trim() || '');
                payload.append('university', acad.university);
                payload.append('degree', acad.degree);
                payload.append('department', acad.specialization);
                payload.append('graduation_year', acad.gradYear);
                payload.append('course', course.title || 'Course Enrollment');
                const detParamsSubmit = new URLSearchParams(window.location.search);
                const detFromSubmit = (detParamsSubmit.get('from') || detParamsSubmit.get('tab') || detParamsSubmit.get('type') || '').toLowerCase();
                const submitProgramType = course._programType || ((detFromSubmit === 'internship' || detFromSubmit === 'internships' || window.location.pathname.toLowerCase().includes('/internship') || String(course.category || '').toLowerCase().includes('internship')) ? 'internship' : 'training');
                payload.append('program_type', submitProgramType);
                payload.append('learning_mode', document.getElementById('form-learning-mode')?.value || '');
                payload.append('course_duration', document.getElementById('form-duration')?.value || '');
                payload.append('course_start_date', document.getElementById('form-start-date')?.value || '');
                if (selectedReqs.length) {
                    payload.append('requirements', selectedReqs.join(', '));
                }
                payload.append('referral_code', validatedReferralCode || (document.getElementById('form-referral-code') ? document.getElementById('form-referral-code').value.trim() : ''));

                const randomId = 'AROX-2026-' + Math.floor(10000 + Math.random() * 90000);
                const emailVal = document.getElementById('form-email')?.value.trim() || '';
                const learningModeVal = document.getElementById('form-learning-mode')?.value || '';
                const durationVal = document.getElementById('form-duration')?.value || '';

                const renderSuccess = (studentId, apiData) => {
                    const idEl = document.getElementById('success-app-id');
                    if (idEl) idEl.textContent = studentId;

                    const summaryBox = document.getElementById('success-summary-box');
                    if (summaryBox) {
                        if (window.AroxEnrollForm && typeof window.AroxEnrollForm.buildSuccessSummaryHtml === 'function') {
                            summaryBox.innerHTML = window.AroxEnrollForm.buildSuccessSummaryHtml({
                                studentId,
                                fullName,
                                email: emailVal,
                                programTitle: course.title,
                                learningMode: learningModeVal,
                                duration: durationVal,
                                referralCode: validatedReferralCode,
                                discountPercent: validatedDiscount,
                                apiData
                            });
                        } else {
                            summaryBox.innerHTML = `
                                <div><strong>Name:</strong> ${fullName}</div>
                                <div><strong>Email:</strong> ${emailVal}</div>
                                <div><strong>Program:</strong> ${course.title} (${learningModeVal}, ${durationVal})</div>
                                ${validatedReferralCode ? `<div><strong>Referral:</strong> <span style="color:#16a34a;font-weight:700;">${validatedReferralCode} (${validatedDiscount}% Off)</span></div>` : ''}
                                <div><strong>Status:</strong> Registration Received ✓</div>
                            `;
                        }
                    }
                    setStep(5);
                };

                try {
                    const response = await fetch('/api/registrations/apply', {
                        method: 'POST',
                        credentials: 'same-origin',
                        headers: { 'X-Role': 'student' },
                        body: payload
                    });
                    const data = await response.json();
                    if (!response.ok || !data || !data.success) {
                        if (data && data.code === 'LOGIN_REQUIRED_EXISTING_ACCOUNT' && window.AroxEnrollForm) {
                            window.AroxEnrollForm.savePendingEnrollment({ courseSlug: course.slug || course.id || '' });
                        }
                        if (err) {
                            err.innerHTML = window.AroxEnrollForm
                                ? window.AroxEnrollForm.renderApplyErrorHtml(data)
                                : ((data && data.message) || 'Could not submit application. Please check your details.');
                        }
                        return;
                    }
                    const apiData = data.data || {};
                    const studentId = apiData.studentId || '';
                    renderSuccess(studentId, apiData);
                } catch (error) {
                    if (err) {
                        err.textContent = 'Network error submitting application. Please try again.';
                    }
                } finally {
                    btn.disabled = false;
                    btn.innerHTML = origText;
                }
            });
        }

        // Also wire any elements with data-action="apply"
        document.querySelectorAll('[data-action="apply"]').forEach(el => {
            el.addEventListener('click', (e) => {
                e.preventDefault();
                openModal();
            });
        });

        // Resume application cleanly after returning from login
        try {
            if (new URLSearchParams(window.location.search).get('resumeApply') === '1') {
                setTimeout(() => openModal(), 150);
            }
        } catch (e) {}
    }

    // ─── 8. Main Initializer ───
    document.addEventListener('DOMContentLoaded', () => {
        const course = getSelectedCourse();
        if (!course) return;

        renderHero(course);
        initInteractiveSyllabus(course);
        renderProjects(course);
        renderReviews(course);
        renderFaqs(course);
        initStudentApplicationModal(course);
    });

})();

