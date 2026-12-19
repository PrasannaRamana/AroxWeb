/**
 * AROX ERP Shell Controller
 * - Desktop sidebar starts compact icon-only rail (unpinned, zero visible scrollbar)
 * - Hovering opens full sidebar with thin scrollbar; hover-off closes cleanly
 * - Clicking the top pin/layers button toggles sticky pin OR immediately collapses/hides when unpinned
 * - Mobile bottom navigation bar ("More" button opens drawer) + topbar profile dropdown
 */
(function () {
  if (typeof lucide !== 'undefined') {
    lucide.createIcons();
  }

  document.addEventListener('DOMContentLoaded', function () {
    // ── Light Theme Enforcement across All 3 ERP Panels ──────────────────────
    (function enforceLightTheme() {
      var root = document.documentElement;
      root.setAttribute('data-theme', 'light');
      root.classList.remove('theme-dark', 'dark');
      root.classList.add('theme-light');
      root.style.colorScheme = 'light';
      document.querySelectorAll('.erp-theme-toggle').forEach(function (btn) {
        btn.remove();
      });
    })();

    // ── Immediate Page Navigation: Prefetch + SSE Socket Release + Active Highlight ──
    (function initImmediateNavigation() {
      var prefetched = new Set();
      var currentNorm = window.location.pathname.replace(/\/+$/, '');

      function resolveInternalNavUrl(anchor) {
        if (!anchor || anchor.tagName !== 'A') return null;
        var rawHref = anchor.getAttribute('href') || '';
        if (!rawHref || rawHref.charAt(0) === '#' || rawHref.indexOf('javascript:') === 0) return null;
        if (anchor.hasAttribute('download')) return null;
        var target = (anchor.getAttribute('target') || '').trim().toLowerCase();
        if (target && target !== '_self') return null;
        var url;
        try {
          url = new URL(anchor.href, window.location.href);
        } catch (e) {
          return null;
        }
        if (url.origin !== window.location.origin) return null;
        var p = url.pathname;
        if (/^\/(api|logout)\b/i.test(p) || /\/logout$/i.test(p)) return null;
        return url;
      }

      function prefetchUrl(url) {
        if (!url) return;
        var key = url.pathname + url.search;
        if (url.pathname.replace(/\/+$/, '') === currentNorm && !url.search) return;
        if (prefetched.has(key) || prefetched.size > 40) return;
        prefetched.add(key);
        var link = document.createElement('link');
        link.rel = 'prefetch';
        link.as = 'document';
        link.href = key;
        document.head.appendChild(link);
      }

      document.addEventListener('pointerenter', function (e) {
        var anchor = e.target && e.target.closest ? e.target.closest('a[href]') : null;
        prefetchUrl(resolveInternalNavUrl(anchor));
      }, { capture: true, passive: true });

      document.addEventListener('focusin', function (e) {
        var anchor = e.target && e.target.closest ? e.target.closest('a[href]') : null;
        prefetchUrl(resolveInternalNavUrl(anchor));
      }, { passive: true });

      document.addEventListener('touchstart', function (e) {
        var anchor = e.target && e.target.closest ? e.target.closest('a[href]') : null;
        var url = resolveInternalNavUrl(anchor);
        if (url) prefetchUrl(url);
      }, { capture: true, passive: true });

      document.addEventListener('pointerdown', function (e) {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        var anchor = e.target && e.target.closest ? e.target.closest('a[href]') : null;
        var url = resolveInternalNavUrl(anchor);
        if (!url) return;
        // Free HTTP/1.1 SSE slot before the click event even completes
        if (window.AroxSync && typeof window.AroxSync.close === 'function') {
          window.AroxSync.close();
        }
        // Instant visual feedback on sidebar/bottom nav items
        if (anchor.classList.contains('erp-nav-item')) {
          document.querySelectorAll('.erp-sidebar-nav .erp-nav-item.active').forEach(function (el) { el.classList.remove('active'); });
          anchor.classList.add('active');
        } else if (anchor.classList.contains('erp-bottom-nav-item')) {
          document.querySelectorAll('.erp-bottom-nav .erp-bottom-nav-item.active').forEach(function (el) { el.classList.remove('active'); });
          anchor.classList.add('active');
        }
      }, { capture: true, passive: true });

      document.addEventListener('click', function (e) {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        var anchor = e.target && e.target.closest ? e.target.closest('a[href]') : null;
        var url = resolveInternalNavUrl(anchor);
        if (!url) return;
        if (window.AroxSync && typeof window.AroxSync.close === 'function') {
          window.AroxSync.close();
        }
      });
    })();

    // ── Windows Explorer-style Clickable Breadcrumbs ─────────────────────────
    (function initExplorerBreadcrumbs() {
      var bc = document.querySelector('.erp-breadcrumb[data-portal-root]');
      if (!bc) return;

      var portalRoot = bc.getAttribute('data-portal-root') || '/';
      var portalLabel = bc.getAttribute('data-portal-label') || 'Portal';
      var activePath = String(bc.getAttribute('data-active-path') || window.location.pathname || '').split('?')[0].replace(/\/+$/, '');
      var pageTitle = String(bc.getAttribute('data-page-title') || 'Overview').trim();

      var routeParents = [
        { match: /^\/student\/courses\/[^/]+/, parent: { label: 'My Courses', href: '/student/courses' } },
        { match: /^\/admin\/students\/[^/]+/, parent: { label: 'Students', href: '/admin/students' } },
        { match: /^\/admin\/registrations\/[^/]+/, parent: { label: 'Internships', href: '/admin/internships' } },
        { match: /^\/admin\/generators\/.+/, parent: { label: 'Credentials', href: null } },
        { match: /^\/employee\/follow-ups/, parent: { label: 'Leads', href: '/employee/leads' } }
      ];

      var crumbs = [{ label: portalLabel, href: portalRoot }];
      for (var i = 0; i < routeParents.length; i++) {
        if (routeParents[i].match.test(activePath)) {
          crumbs.push(routeParents[i].parent);
          break;
        }
      }

      var isDashboardRoot = activePath === portalRoot || /\/dashboard$/.test(activePath);
      var finalLabel = isDashboardRoot && /^dashboard$/i.test(pageTitle) ? 'Overview' : pageTitle;
      crumbs.push({ label: finalLabel, href: null, active: true });

      bc.innerHTML = '';
      crumbs.forEach(function (c, idx) {
        if (idx > 0) {
          var sep = document.createElement('span');
          sep.className = 'erp-breadcrumb-sep';
          sep.setAttribute('aria-hidden', 'true');
          sep.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>';
          bc.appendChild(sep);
        }
        if (c.href && !c.active) {
          var link = document.createElement('a');
          link.className = 'erp-breadcrumb-link';
          link.href = c.href;
          link.textContent = c.label;
          bc.appendChild(link);
        } else {
          var span = document.createElement('span');
          span.className = c.active ? 'erp-breadcrumb-active' : 'erp-breadcrumb-folder';
          span.textContent = c.label;
          if (c.active) span.setAttribute('aria-current', 'page');
          bc.appendChild(span);
        }
      });
    })();

    // ── Per-Role Isolated Logout Storage Cleanup & Website Door Animation ───
    function clearRoleLogoutStorage(form) {
      var roleInput = form.querySelector('input[name="role"]');
      var r = String((roleInput && roleInput.value) || '').toLowerCase().trim();
      try {
        if (r === 'admin' || r === 'super_admin') {
          localStorage.removeItem('arox_token_admin');
        } else if (['employee', 'trainer', 'staff'].indexOf(r) !== -1) {
          localStorage.removeItem('arox_token_employee');
        } else if (r === 'student') {
          localStorage.removeItem('arox_token_student');
        }
        var genericRole = String(localStorage.getItem('arox_role') || '').toLowerCase().trim();
        var matchesGeneric = !r
          || (r === 'student' && genericRole === 'student')
          || ((r === 'admin' || r === 'super_admin') && ['admin', 'super_admin'].indexOf(genericRole) !== -1)
          || (['employee', 'trainer', 'staff'].indexOf(r) !== -1 && ['employee', 'trainer', 'staff'].indexOf(genericRole) !== -1);
        if (matchesGeneric) {
          localStorage.removeItem('arox_user');
          localStorage.removeItem('arox_token');
          localStorage.removeItem('arox_role');
        }
      } catch (e) {}
    }

    document.querySelectorAll('form[action="/api/auth/logout"]').forEach(function (form) {
      var animBtn = form.querySelector('.arox-logout-btn');
      if (animBtn) {
        animBtn.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          if (animBtn.dataset.animating === '1') return;
          animBtn.dataset.animating = '1';
          var reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          if (reduced) {
            clearRoleLogoutStorage(form);
            HTMLFormElement.prototype.submit.call(form);
            return;
          }
          animBtn.classList.add('is-animating');
          setTimeout(function () {
            clearRoleLogoutStorage(form);
            HTMLFormElement.prototype.submit.call(form);
          }, 1820);
        });
      }
      form.addEventListener('submit', function () {
        clearRoleLogoutStorage(form);
      });
    });

    // ── Shared Async Button Loading Helper ───────────────────────────────────
    window.AroxUI = window.AroxUI || {};
    window.AroxUI.setButtonLoading = function (btn, isLoading, loadingText) {
      if (!btn) return;
      if (isLoading) {
        if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
        btn.disabled = true;
        btn.classList.add('is-loading');
        if (loadingText) btn.textContent = loadingText;
      } else {
        btn.disabled = false;
        btn.classList.remove('is-loading');
        if (btn.dataset.origHtml) {
          btn.innerHTML = btn.dataset.origHtml;
          delete btn.dataset.origHtml;
        }
      }
    };

    var layout = document.querySelector('.erp-layout');
    var sidebar = document.querySelector('.erp-sidebar');
    var toggleBtn = document.getElementById('sidebar-toggle-btn') || document.getElementById('employee-sidebar-toggle-btn') || document.querySelector('.sidebar-toggle-btn');
    var overlay = document.querySelector('.erp-sidebar-overlay');
    var pinKey = 'arox-sidebar-pinned';

    function isTabletSidebarMode() {
      var w = window.innerWidth;
      if (w <= 768) return false;
      if (w <= 1024) return true;
      if (typeof window.matchMedia === 'function') {
        if (window.matchMedia('(hover: none)').matches || window.matchMedia('(pointer: coarse)').matches) {
          return true;
        }
      }
      return false;
    }

    function syncPinState(pinned) {
      if (!sidebar) return;
      if (pinned) {
        sidebar.classList.add('sidebar-pinned');
        sidebar.classList.remove('collapsed', 'force-collapse');
        if (layout) layout.classList.add('sidebar-pinned');
      } else {
        sidebar.classList.remove('sidebar-pinned', 'collapsed', 'hover-open');
        if (layout) layout.classList.remove('sidebar-pinned', 'sidebar-hover-open');
      }

      if (toggleBtn) {
        toggleBtn.classList.toggle('is-pinned', pinned);
        toggleBtn.setAttribute('aria-pressed', pinned ? 'true' : 'false');
        toggleBtn.setAttribute('title', pinned ? 'Unpin & Hide Sidebar' : 'Pin Sidebar Open');
      }
    }

    // Apply persisted pin state (default: unpinned / hidden compact icon rail)
    if (window.innerWidth > 768) {
      var savedPin = localStorage.getItem(pinKey) === 'true';
      syncPinState(savedPin);
    }

    // Add accessible tooltips for collapsed icon rail items
    if (sidebar) {
      sidebar.querySelectorAll('.erp-nav-item').forEach(function (item) {
        var label = item.querySelector('span');
        if (label && label.textContent && !item.getAttribute('title')) {
          item.setAttribute('title', label.textContent.trim());
        }
      });

      // Desktop hover-to-open, hover-off-to-close (disabled in tablet view so only sidebar-toggle-btn expands/shrinks)
      sidebar.addEventListener('mouseenter', function () {
        if (isTabletSidebarMode()) return;
        if (window.innerWidth > 768 && !sidebar.classList.contains('sidebar-pinned') && !sidebar.classList.contains('force-collapse')) {
          sidebar.classList.add('hover-open');
          if (layout) layout.classList.add('sidebar-hover-open');
        }
      });

      sidebar.addEventListener('mouseleave', function () {
        sidebar.classList.remove('hover-open');
        sidebar.classList.remove('force-collapse');
        if (layout) layout.classList.remove('sidebar-hover-open');
      });

      // Ensure clicking inside erp-sidebar-nav on tablet never triggers hover expansion
      var sidebarNavEl = sidebar.querySelector('.erp-sidebar-nav');
      if (sidebarNavEl) {
        sidebarNavEl.addEventListener('click', function () {
          if (isTabletSidebarMode() && !sidebar.classList.contains('sidebar-pinned')) {
            sidebar.classList.remove('hover-open');
            if (layout) layout.classList.remove('sidebar-hover-open');
          }
        });
      }
    }

    function openMobileSidebar() {
      if (!sidebar) return;
      sidebar.classList.remove('collapsed');
      sidebar.classList.add('mobile-open');
      if (overlay) overlay.classList.add('active');
      if (window.AroxOverlayLock) window.AroxOverlayLock.lock('mobile-sidebar');
      else document.body.style.overflow = 'hidden';
    }

    function closeMobileSidebar() {
      if (!sidebar) return;
      sidebar.classList.remove('mobile-open');
      if (overlay) overlay.classList.remove('active');
      if (window.AroxOverlayLock) window.AroxOverlayLock.unlock('mobile-sidebar');
      else document.body.style.overflow = '';
    }

    if (toggleBtn && sidebar) {
      toggleBtn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (window.innerWidth <= 768) {
          closeMobileSidebar();
          return;
        }
        var wasPinned = sidebar.classList.contains('sidebar-pinned');
        var nextPinned = !wasPinned;
        localStorage.setItem(pinKey, nextPinned ? 'true' : 'false');

        if (!nextPinned) {
          // Immediately hide/collapse expanded sidebar when unpinned even while cursor stays over toggle
          sidebar.classList.remove('hover-open');
          sidebar.classList.add('force-collapse');
          if (layout) layout.classList.remove('sidebar-hover-open');
        }
        syncPinState(nextPinned);
      });
    }

    // Bottom navigation "More" expands smooth bottom sheet in Admin & Employee panels (falls back to mobile sidebar elsewhere)
    var bottomSheet = document.querySelector('.erp-bottom-nav.erp-bottom-nav-sheet');
    var bottomBackdrop = document.querySelector('.erp-bottom-nav-backdrop');
    var bottomToggleBtn = bottomSheet ? bottomSheet.querySelector('.erp-bottom-nav-toggle') : null;
    var bottomMoreMenu = bottomSheet ? bottomSheet.querySelector('.erp-bottom-nav-more') : null;
    var moreIconHtml = bottomToggleBtn && bottomToggleBtn.querySelector('.nav-pill-box')
      ? bottomToggleBtn.querySelector('.nav-pill-box').innerHTML
      : '';
    var lessIconHtml = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"/></svg>';

    if (bottomSheet) {
      bottomSheet.querySelectorAll('.erp-bottom-nav-more-grid .erp-bottom-nav-item').forEach(function (item, idx) {
        item.style.setProperty('--nav-idx', String(idx));
      });
    }

    function setBottomSheetExpanded(expanded) {
      if (!bottomSheet || !bottomToggleBtn) return;
      bottomSheet.classList.toggle('is-expanded', expanded);
      bottomToggleBtn.classList.toggle('is-less', expanded);
      bottomToggleBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      if (bottomMoreMenu) {
        bottomMoreMenu.setAttribute('aria-hidden', expanded ? 'false' : 'true');
      }
      if (bottomBackdrop) {
        bottomBackdrop.classList.toggle('active', expanded);
      }
      var pillBox = bottomToggleBtn.querySelector('.nav-pill-box');
      var labelEl = bottomToggleBtn.querySelector('span');
      if (pillBox) pillBox.innerHTML = expanded ? lessIconHtml : moreIconHtml;
      if (labelEl) labelEl.textContent = expanded ? 'Less' : 'More';
      if (window.AroxOverlayLock) {
        if (expanded) window.AroxOverlayLock.lock('bottom-sheet');
        else window.AroxOverlayLock.unlock('bottom-sheet');
      } else {
        document.body.style.overflow = expanded ? 'hidden' : '';
      }
    }

    document.querySelectorAll('[id$="-bottom-menu-btn"]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (bottomSheet && bottomSheet.contains(btn)) {
          document.querySelectorAll('.erp-profile-dropdown.open, .erp-notif-dropdown.open').forEach(function (d) {
            d.classList.remove('open');
          });
          setBottomSheetExpanded(!bottomSheet.classList.contains('is-expanded'));
          return;
        }
        openMobileSidebar();
      });
    });

    if (bottomBackdrop) {
      bottomBackdrop.addEventListener('click', function () {
        setBottomSheetExpanded(false);
      });
    }

    if (bottomMoreMenu) {
      bottomMoreMenu.querySelectorAll('a.erp-bottom-nav-item').forEach(function (item) {
        item.addEventListener('click', function () {
          setBottomSheetExpanded(false);
        });
      });
    }

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && bottomSheet && bottomSheet.classList.contains('is-expanded')) {
        setBottomSheetExpanded(false);
      }
    });

    if (overlay) {
      overlay.addEventListener('click', closeMobileSidebar);
    }

    if (sidebar) {
      sidebar.querySelectorAll('.erp-nav-item').forEach(function (item) {
        item.addEventListener('click', function () {
          if (window.innerWidth <= 768) closeMobileSidebar();
        });
      });
    }

    window.addEventListener('resize', function () {
      if (window.innerWidth > 768) {
        closeMobileSidebar();
        setBottomSheetExpanded(false);
        syncPinState(localStorage.getItem(pinKey) === 'true');
      }
    });

    // Topbar profile dropdown (desktop + mobile)
    document.querySelectorAll('.erp-profile-wrapper').forEach(function (wrapper) {
      var trigger = wrapper.querySelector('.erp-profile-trigger');
      var menu = wrapper.querySelector('.erp-profile-dropdown');
      if (!trigger || !menu) return;

      trigger.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        document.querySelectorAll('.erp-notif-dropdown.open').forEach(function (d) { d.classList.remove('open'); });
        var isOpen = menu.classList.toggle('open');
        trigger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      });
    });

    // Targeted Role/User Unwatched Notifications dropdown (/api/notifications)
    function formatNotifTime(ts) {
      if (!ts) return '';
      try {
        return new Date(ts).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
      } catch (e) {
        return '';
      }
    }

    function normalizeNotifRole(role) {
      var r = String(role || '').toLowerCase().trim();
      if (['admin', 'superadmin', 'super_admin', 'manager'].indexOf(r) !== -1) return 'admin';
      if (['employee', 'staff', 'trainer'].indexOf(r) !== -1) return 'employee';
      return r;
    }

    var NAV_ROUTE_ALIASES = {
      '/admin/users': '/admin/employees',
      '/admin/performance': '/admin/reports',
      '/admin/registrations': '/admin/internships',
      '/admin/certificates': '/admin/generators/certificate',
      '/admin/leads': '/admin/reports',
      '/admin/follow-ups': '/admin/reports',
      '/admin/followups': '/admin/reports',
      '/employee/leads/internships': '/employee/internships',
      '/employee/leads/clients': '/employee/clients',
      '/employee/follow-ups': '/employee/leads',
      '/employee/followups': '/employee/leads',
      '/employee/performance': '/employee/dashboard',
      '/employee/profile': '/employee/settings',
      '/student/profile': '/student/settings'
    };

    var NAV_PREFIX_BUCKETS = [
      '/admin/students',
      '/admin/employees',
      '/admin/internships',
      '/admin/registrations',
      '/admin/courses',
      '/admin/attendance',
      '/admin/tasks',
      '/admin/clients',
      '/admin/reports',
      '/admin/referrals',
      '/admin/reviews',
      '/admin/payments',
      '/admin/generators/certificate',
      '/admin/generators/offer-letter',
      '/admin/generators/attendance',
      '/admin/generators/project',
      '/admin/certificates',
      '/employee/dashboard',
      '/employee/students',
      '/employee/internships',
      '/employee/clients',
      '/employee/leads',
      '/employee/tasks',
      '/employee/call-reports',
      '/employee/contacts',
      '/employee/reviews',
      '/student/dashboard',
      '/student/courses',
      '/student/payments',
      '/student/attendance',
      '/student/reviews'
    ];

    function canonicalNavPath(rawUrl) {
      var clean = String(rawUrl || '').trim().split('?')[0].split('#')[0].replace(/\/+$/, '');
      if (!clean) return '';
      if (NAV_ROUTE_ALIASES[clean]) clean = NAV_ROUTE_ALIASES[clean];
      for (var i = 0; i < NAV_PREFIX_BUCKETS.length; i++) {
        var prefix = NAV_PREFIX_BUCKETS[i];
        if (clean === prefix || clean.indexOf(prefix + '/') === 0) {
          return NAV_ROUTE_ALIASES[prefix] || prefix;
        }
      }
      return NAV_ROUTE_ALIASES[clean] || clean;
    }

    function computePageCounts(items) {
      var counts = {};
      (items || []).forEach(function (n) {
        var key = canonicalNavPath(n && n.target_url);
        if (key) counts[key] = (counts[key] || 0) + 1;
      });
      return counts;
    }

    function updateNavBadges(pageCounts, panelRole) {
      var counts = pageCounts || {};
      var panelPrefix = panelRole ? ('/' + panelRole + '/') : '';
      document.querySelectorAll('.erp-sidebar-nav a.erp-nav-item[href]').forEach(function (link) {
        var href = link.getAttribute('href') || '';
        var bucket = canonicalNavPath(href);
        if (panelPrefix && bucket.indexOf(panelPrefix) !== 0) return;
        var count = Math.max(0, Number(counts[bucket] || 0));
        var badge = link.querySelector('.erp-nav-badge');
        if (count > 0) {
          if (!badge) {
            badge = document.createElement('span');
            badge.className = 'erp-nav-badge';
            link.appendChild(badge);
          }
          badge.textContent = count > 99 ? '99+' : String(count);
          badge.setAttribute('aria-label', count + ' unread notifications');
          badge.style.display = 'inline-flex';
        } else if (badge) {
          badge.remove();
        }
      });

      document.querySelectorAll('.erp-bottom-nav a.erp-bottom-nav-item[href]').forEach(function (link) {
        var href = link.getAttribute('href') || '';
        var bucket = canonicalNavPath(href);
        var count = Math.max(0, Number(counts[bucket] || 0));
        var pillBox = link.querySelector('.nav-pill-box') || link;
        var badge = pillBox.querySelector('.erp-mobile-nav-badge');
        if (count > 0) {
          if (!badge) {
            badge = document.createElement('span');
            badge.className = 'erp-mobile-nav-badge';
            pillBox.appendChild(badge);
          }
          badge.textContent = count > 99 ? '99+' : String(count);
          badge.style.display = 'inline-flex';
        } else if (badge) {
          badge.remove();
        }
      });
    }

    document.querySelectorAll('.erp-notif-wrapper').forEach(function (wrapper) {
      var trigger = wrapper.querySelector('.erp-notif-trigger');
      var dot = wrapper.querySelector('.erp-notif-dot');
      var menu = wrapper.querySelector('.erp-notif-dropdown');
      var listEl = wrapper.querySelector('.erp-notif-list');
      var statusEl = wrapper.querySelector('.erp-notif-status');
      var markAllBtn = wrapper.querySelector('.erp-notif-mark-all');
      if (!trigger || !menu || !listEl) return;

      var panelUserId = wrapper.getAttribute('data-user-id') || '';
      var panelRole = normalizeNotifRole(wrapper.getAttribute('data-user-role') || '');
      var currentNotifications = [];
      var currentPageCounts = {};
      var didAckCurrentPage = false;
      var openedPageBucket = canonicalNavPath(window.location.pathname);
      var visitedStoreKey = 'arox_visited_page_notifs_' + panelRole + '_' + (panelUserId || 'u');

      function loadVisitedNotifIds() {
        try {
          var raw = localStorage.getItem(visitedStoreKey);
          var arr = raw ? JSON.parse(raw) : [];
          if (Array.isArray(arr)) return new Set(arr.map(String));
        } catch (e) {}
        return new Set();
      }

      function saveVisitedNotifIds(set) {
        try {
          var arr = Array.from(set).slice(-300);
          localStorage.setItem(visitedStoreKey, JSON.stringify(arr));
        } catch (e) {}
      }

      function acknowledgeVisitedPageBucket(items, bucket) {
        if (!bucket || !Array.isArray(items) || items.length === 0) return;
        var visitedSet = loadVisitedNotifIds();
        var changed = false;
        items.forEach(function (n) {
          if (n && n.id !== undefined && canonicalNavPath(n.target_url) === bucket) {
            var key = String(n.id);
            if (!visitedSet.has(key)) {
              visitedSet.add(key);
              changed = true;
            }
          }
        });
        if (changed) saveVisitedNotifIds(visitedSet);
      }

      function computeVisiblePageCounts(items, serverPageCounts) {
        var visitedSet = loadVisitedNotifIds();
        if (Array.isArray(items) && items.length > 0) {
          var counts = {};
          items.forEach(function (n) {
            if (!n) return;
            if (n.id !== undefined && visitedSet.has(String(n.id))) return;
            var key = canonicalNavPath(n.target_url);
            if (key) counts[key] = (counts[key] || 0) + 1;
          });
          return counts;
        }
        return (serverPageCounts && typeof serverPageCounts === 'object') ? serverPageCounts : {};
      }

      function updateBadge(count, pageCounts) {
        var unread = Math.max(0, Number(count) || 0);
        if (dot) {
          if (unread > 0) {
            dot.textContent = unread > 99 ? '99+' : String(unread);
            dot.style.display = 'inline-flex';
          } else {
            dot.textContent = '';
            dot.style.display = 'none';
          }
        }
        if (statusEl) {
          statusEl.textContent = unread > 0 ? (unread + ' Unwatched') : 'All caught up';
          statusEl.classList.toggle('has-unread', unread > 0);
        }
        if (markAllBtn) {
          markAllBtn.style.display = unread > 0 ? 'inline-flex' : 'none';
        }
        if (pageCounts) {
          currentPageCounts = pageCounts;
        }
        updateNavBadges(currentPageCounts, panelRole);
      }

      async function markWatchedAndNavigate(notif) {
        currentNotifications = currentNotifications.filter(function (n) { return n.id !== notif.id; });
        var nextCounts = computeVisiblePageCounts(currentNotifications);
        updateBadge(currentNotifications.length, nextCounts);
        renderList(currentNotifications);

        var target = (notif.target_url && typeof notif.target_url === 'string' && notif.target_url.charAt(0) === '/')
          ? notif.target_url
          : '';
        try {
          await Promise.race([
            fetch('/api/notifications/' + encodeURIComponent(notif.id) + '/read', {
              method: 'POST',
              keepalive: true
            }).catch(function () {}),
            new Promise(function (resolve) { setTimeout(resolve, 250); })
          ]);
        } catch (e) {}

        if (!target) return;
        menu.classList.remove('open');
        trigger.setAttribute('aria-expanded', 'false');
        if (window.AroxSync && typeof window.AroxSync.close === 'function') {
          window.AroxSync.close();
        }
        window.location.href = target;
      }

      function renderList(items) {
        currentNotifications = Array.isArray(items) ? items.slice() : [];
        if (currentNotifications.length === 0) {
          listEl.innerHTML = '<div class="erp-notif-empty">No unwatched notifications.</div>';
          return;
        }
        listEl.innerHTML = '';
        currentNotifications.forEach(function (notif) {
          var item = document.createElement('button');
          item.type = 'button';
          item.className = 'erp-notif-item';

          if (notif.title) {
            var titleDiv = document.createElement('div');
            titleDiv.className = 'erp-notif-title';
            titleDiv.textContent = notif.title;
            item.appendChild(titleDiv);
          }

          var msgDiv = document.createElement('div');
          msgDiv.className = 'erp-notif-msg';
          msgDiv.textContent = notif.message || 'New update available';
          item.appendChild(msgDiv);

          var metaParts = [];
          if (notif.actor_name) metaParts.push(notif.actor_name);
          var t = formatNotifTime(notif.created_at);
          if (t) metaParts.push(t);
          if (metaParts.length > 0) {
            var metaDiv = document.createElement('div');
            metaDiv.className = 'erp-notif-meta';
            metaDiv.textContent = metaParts.join(' · ');
            item.appendChild(metaDiv);
          }

          item.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            markWatchedAndNavigate(notif);
          });

          listEl.appendChild(item);
        });
      }

      function applyNotificationPayload(data, shouldRenderList, ackCurrentPage) {
        var items = Array.isArray(data.notifications) ? data.notifications : [];
        if (ackCurrentPage && !didAckCurrentPage && openedPageBucket) {
          didAckCurrentPage = true;
          acknowledgeVisitedPageBucket(items, openedPageBucket);
        }
        var unread = typeof data.unreadCount === 'number' ? data.unreadCount : items.length;
        var pageCounts = computeVisiblePageCounts(items, data.pageCounts);
        updateBadge(unread, pageCounts);
        if (shouldRenderList || menu.classList.contains('open')) {
          renderList(items);
        }
      }

      function loadUnwatchedNotifications(shouldRenderList, ackCurrentPage) {
        return fetch('/api/notifications')
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (!data || !data.success) return;
            applyNotificationPayload(data, shouldRenderList, ackCurrentPage);
          })
          .catch(function () {
            if (menu.classList.contains('open') && currentNotifications.length === 0) {
              listEl.innerHTML = '<div class="erp-notif-empty">Unable to load notifications right now.</div>';
            }
          });
      }

      trigger.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        document.querySelectorAll('.erp-profile-dropdown.open').forEach(function (d) { d.classList.remove('open'); });
        var isOpen = menu.classList.toggle('open');
        trigger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        if (isOpen) {
          loadUnwatchedNotifications(true, false);
        }
      });

      if (markAllBtn) {
        markAllBtn.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          fetch('/api/notifications/read-all', { method: 'POST', keepalive: true })
            .then(function () {
              try { localStorage.removeItem(visitedStoreKey); } catch (err) {}
              currentNotifications = [];
              updateBadge(0, {});
              renderList([]);
            })
            .catch(function () {});
        });
      }

      document.addEventListener('erp:notification:new', function (evt) {
        var detail = (evt && evt.detail) || {};
        if (detail.recipientUserId && panelUserId && String(detail.recipientUserId) !== String(panelUserId)) {
          return;
        }
        if (detail.recipientRole && panelRole && normalizeNotifRole(detail.recipientRole) !== panelRole) {
          return;
        }
        loadUnwatchedNotifications(true, false);
      });

      if (document.prerendering) {
        document.addEventListener('prerenderingchange', function () {
          loadUnwatchedNotifications(true, true);
        }, { once: true });
      } else {
        loadUnwatchedNotifications(true, true);
      }
      setInterval(function () {
        if (document.hidden) return;
        if (window.AroxSync && typeof window.AroxSync.isConnected === 'function' && window.AroxSync.isConnected()) {
          return;
        }
        loadUnwatchedNotifications(false);
      }, 15000);
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden && !(window.AroxSync && typeof window.AroxSync.isConnected === 'function' && window.AroxSync.isConnected())) {
          loadUnwatchedNotifications(false);
        }
      });
    });

    document.addEventListener('click', function (e) {
      if (document.querySelector('.arox-logout-btn[data-animating="1"]')) return;
      document.querySelectorAll('.erp-profile-wrapper').forEach(function (wrapper) {
        if (!wrapper.contains(e.target)) {
          var menu = wrapper.querySelector('.erp-profile-dropdown');
          var trigger = wrapper.querySelector('.erp-profile-trigger');
          if (menu) menu.classList.remove('open');
          if (trigger) trigger.setAttribute('aria-expanded', 'false');
        }
      });
      document.querySelectorAll('.erp-notif-wrapper').forEach(function (wrapper) {
        if (!wrapper.contains(e.target)) {
          var nMenu = wrapper.querySelector('.erp-notif-dropdown');
          var nTrigger = wrapper.querySelector('.erp-notif-trigger');
          if (nMenu) nMenu.classList.remove('open');
          if (nTrigger) nTrigger.setAttribute('aria-expanded', 'false');
        }
      });
    });
    // Global Overlay / Modal Lock: prevents background scrolling and background page interaction while any overlay is open
    (function setupGlobalModalLock() {
      var openModals = new Set();
      var scrollLockKeys = new Set();
      var isRefreshing = false;
      var scrollEventsBound = false;
      var lockedScrollY = 0;
      var prevBodyPaddingRight = '';
      var lastTouchY = null;
      var OVERLAY_SELECTOR = '[id*="Modal"], [id*="modal"], [id*="Overlay"], [id*="Backdrop"], .erp-overlay-modal, .modal-overlay, .erp-modal-overlay, .modal-backdrop, [role="dialog"][aria-modal="true"]';

      function getActiveOverlayRoot(target) {
        if (!target || target.nodeType !== 1) return null;
        return target.closest('.erp-overlay-modal, .catalogue-selects-drawer.sheet-open, .erp-sidebar.mobile-open, .erp-bottom-nav.is-expanded');
      }

      function findScrollableInOverlay(target) {
        var overlayRoot = getActiveOverlayRoot(target);
        if (!overlayRoot) return null;
        var el = target && target.nodeType === 1 ? target : null;
        while (el && el !== document.body && el !== document.documentElement) {
          var cs = window.getComputedStyle(el);
          var oy = cs.overflowY;
          if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && el.scrollHeight > el.clientHeight + 1) {
            return el;
          }
          if (el === overlayRoot) break;
          el = el.parentElement;
        }
        return null;
      }

      function findHorizScrollableInOverlay(target) {
        var overlayRoot = getActiveOverlayRoot(target);
        if (!overlayRoot) return null;
        var el = target && target.nodeType === 1 ? target : null;
        while (el && el !== document.body && el !== document.documentElement) {
          var cs = window.getComputedStyle(el);
          var ox = cs.overflowX;
          if ((ox === 'auto' || ox === 'scroll' || ox === 'overlay') && el.scrollWidth > el.clientWidth + 1) {
            return el;
          }
          if (el === overlayRoot) break;
          el = el.parentElement;
        }
        return null;
      }

      function isAnyOverlayLocked() {
        return openModals.size > 0 || scrollLockKeys.size > 0;
      }

      function onOverlayWheel(e) {
        if (!isAnyOverlayLocked()) {
          syncBodyLock();
          return;
        }
        if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
          var hScroller = findHorizScrollableInOverlay(e.target);
          if (hScroller) {
            var atLeft = hScroller.scrollLeft <= 0;
            var atRight = hScroller.scrollLeft + hScroller.clientWidth >= hScroller.scrollWidth - 1;
            if ((e.deltaX < 0 && atLeft) || (e.deltaX > 0 && atRight)) {
              e.preventDefault();
            }
            e.stopPropagation();
            return;
          }
        }
        var scroller = findScrollableInOverlay(e.target);
        if (!scroller) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        var atTop = scroller.scrollTop <= 0;
        var atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
        if ((e.deltaY < 0 && atTop) || (e.deltaY > 0 && atBottom)) {
          e.preventDefault();
        }
        e.stopPropagation();
      }

      function onOverlayTouchStart(e) {
        if (e.touches && e.touches.length > 0) {
          lastTouchY = e.touches[0].clientY;
        }
      }

      function onOverlayTouchMove(e) {
        if (!isAnyOverlayLocked()) {
          syncBodyLock();
          return;
        }
        var scroller = findScrollableInOverlay(e.target);
        if (!scroller) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (e.touches && e.touches.length > 0) {
          var curY = e.touches[0].clientY;
          var deltaY = lastTouchY !== null ? (lastTouchY - curY) : 0;
          lastTouchY = curY;
          var atTop = scroller.scrollTop <= 0;
          var atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
          if ((deltaY < 0 && atTop) || (deltaY > 0 && atBottom)) {
            e.preventDefault();
          }
        }
        e.stopPropagation();
      }

      function onOverlayKeyDown(e) {
        if (!isAnyOverlayLocked()) return;
        var target = e.target;
        var tag = target && target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (target && target.isContentEditable)) return;
        if (e.code === 'Space' || e.code === 'PageUp' || e.code === 'PageDown' || e.code === 'Home' || e.code === 'End' || e.code === 'ArrowUp' || e.code === 'ArrowDown') {
          var activeTarget = getActiveOverlayRoot(document.activeElement) ? document.activeElement : target;
          var scroller = findScrollableInOverlay(activeTarget);
          if (!scroller || e.code === 'Space') {
            e.preventDefault();
          }
        }
      }

      function onOverlayScrollClamp() {
        if (!isAnyOverlayLocked()) return;
        if (Math.abs((window.scrollY || window.pageYOffset || 0) - lockedScrollY) > 1 || (window.scrollX || 0) !== 0) {
          window.scrollTo({ top: lockedScrollY, left: 0, behavior: 'instant' });
          document.documentElement.scrollTop = lockedScrollY;
          document.body.scrollTop = lockedScrollY;
        }
      }

      function bindGlobalScrollGuards(enable) {
        if (enable && !scrollEventsBound) {
          scrollEventsBound = true;
          lockedScrollY = window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0;
          var scrollbarWidth = Math.max(0, window.innerWidth - document.documentElement.clientWidth);
          prevBodyPaddingRight = document.body.style.paddingRight || '';
          if (scrollbarWidth > 0) {
            document.body.style.paddingRight = scrollbarWidth + 'px';
          }
          window.addEventListener('wheel', onOverlayWheel, { passive: false, capture: true });
          window.addEventListener('touchstart', onOverlayTouchStart, { passive: true, capture: true });
          window.addEventListener('touchmove', onOverlayTouchMove, { passive: false, capture: true });
          window.addEventListener('keydown', onOverlayKeyDown, { passive: false, capture: true });
          window.addEventListener('scroll', onOverlayScrollClamp, { passive: true, capture: true });
        } else if (!enable && scrollEventsBound) {
          scrollEventsBound = false;
          lastTouchY = null;
          document.body.style.paddingRight = prevBodyPaddingRight;
          window.removeEventListener('wheel', onOverlayWheel, { capture: true });
          window.removeEventListener('touchstart', onOverlayTouchStart, { capture: true });
          window.removeEventListener('touchmove', onOverlayTouchMove, { capture: true });
          window.removeEventListener('keydown', onOverlayKeyDown, { capture: true });
          window.removeEventListener('scroll', onOverlayScrollClamp, { capture: true });
        }
      }

      function syncBodyLock() {
        var layoutEl = document.querySelector('.erp-layout');
        var hasModal = openModals.size > 0;
        var hasScrollLock = hasModal || scrollLockKeys.size > 0;
        bindGlobalScrollGuards(hasScrollLock);
        if (document.documentElement.classList.contains('erp-modal-open') !== hasModal) {
          document.documentElement.classList.toggle('erp-modal-open', hasModal);
        }
        if (document.body.classList.contains('erp-modal-open') !== hasModal) {
          document.body.classList.toggle('erp-modal-open', hasModal);
        }
        if (document.documentElement.classList.contains('erp-scroll-locked') !== hasScrollLock) {
          document.documentElement.classList.toggle('erp-scroll-locked', hasScrollLock);
        }
        if (document.body.classList.contains('erp-scroll-locked') !== hasScrollLock) {
          document.body.classList.toggle('erp-scroll-locked', hasScrollLock);
        }
        if (layoutEl) {
          var hasInert = layoutEl.hasAttribute('inert');
          if (hasModal && !hasInert) layoutEl.setAttribute('inert', '');
          else if (!hasModal && hasInert) layoutEl.removeAttribute('inert');
        }
      }

      function isOverlayBackdrop(el) {
        if (!el || el.nodeType !== 1) return false;
        if (el.dataset && el.dataset.aroxOverlayIgnore === '1') return false;
        if (el.id === 'aroxExcelToastContainer' || el.classList.contains('erp-toast') || el.classList.contains('sync-status-capsule')) return false;
        if (el.dataset && el.dataset.aroxOverlayBound === '1') return true;
        var tag = el.tagName;
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON' || tag === 'A' || tag === 'SPAN' || tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4' || tag === 'P' || tag === 'FORM') {
          return false;
        }
        // Ignore nested wrapper divs/controls inside another modal (e.g. #proofModalActions)
        if (el.parentElement && el.parentElement.closest(OVERLAY_SELECTOR)) {
          return false;
        }
        if (el.classList.contains('erp-overlay-modal') || el.classList.contains('modal-overlay') || el.classList.contains('erp-modal-overlay') || el.classList.contains('modal-backdrop')) {
          return true;
        }
        if (el.style && el.style.position === 'fixed') return true;
        if (typeof window.getComputedStyle === 'function' && window.getComputedStyle(el).position === 'fixed') return true;
        return false;
      }

      function attachOverlay(modalEl) {
        if (!modalEl || modalEl.dataset.aroxOverlayBound) return;
        modalEl.dataset.aroxOverlayBound = '1';
        modalEl.classList.add('erp-overlay-modal');
        // Move overlay directly under document.body so disabling pointer-events/inert on .erp-layout never blocks the modal
        if (modalEl.parentNode !== document.body) {
          document.body.appendChild(modalEl);
        }
      }

      window.AroxOverlayLock = {
        open: function (modalEl) {
          if (modalEl) {
            attachOverlay(modalEl);
            openModals.add(modalEl);
          }
          syncBodyLock();
        },
        close: function (modalEl) {
          if (modalEl) {
            openModals.delete(modalEl);
          } else {
            openModals.clear();
          }
          syncBodyLock();
        },
        lock: function (key) {
          if (key) scrollLockKeys.add(String(key));
          syncBodyLock();
        },
        unlock: function (key) {
          if (key) scrollLockKeys.delete(String(key));
          else scrollLockKeys.clear();
          syncBodyLock();
        }
      };

      function refreshOverlayStates() {
        if (isRefreshing) return;
        isRefreshing = true;
        try {
          openModals.forEach(function (el) {
            if (!document.body.contains(el)) openModals.delete(el);
          });
          document.querySelectorAll(OVERLAY_SELECTOR).forEach(function (el) {
            if (!isOverlayBackdrop(el)) {
              openModals.delete(el);
              return;
            }
            var styleDisplay = (el.style && el.style.display) ? el.style.display.toLowerCase() : '';
            var computedDisplay = (typeof window.getComputedStyle === 'function') ? window.getComputedStyle(el).display : styleDisplay;
            var ariaHidden = el.getAttribute('aria-hidden');
            var isVisible = computedDisplay !== 'none' && ariaHidden !== 'true' && (
              styleDisplay === 'flex' ||
              styleDisplay === 'block' ||
              styleDisplay === 'grid' ||
              el.classList.contains('show') ||
              el.classList.contains('open') ||
              el.classList.contains('active') ||
              el.classList.contains('is-open')
            );
            if (isVisible) {
              attachOverlay(el);
              openModals.add(el);
            } else {
              openModals.delete(el);
            }
          });
          syncBodyLock();
          if (typeof enhancePasswordInputs === 'function') enhancePasswordInputs();
        } finally {
          isRefreshing = false;
        }
      }

      var obs = new MutationObserver(refreshOverlayStates);
      obs.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class', 'aria-hidden']
      });
      refreshOverlayStates();
    })();

    // Password visibility toggle utility across all ERP settings & auth modals
    window.toggleErpPasswordVisibility = function (inputOrId, btn) {
      var input = typeof inputOrId === 'string' ? document.getElementById(inputOrId) : inputOrId;
      if (!input) return;
      var showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      if (btn) {
        btn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
        btn.setAttribute('title', showing ? 'Show password' : 'Hide password');
        btn.innerHTML = showing
          ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>'
          : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>';
      }
    };

    function enhancePasswordInputs() {
      document.querySelectorAll('input[type="password"]').forEach(function (input) {
        if (input.dataset.pwEnhanced) return;
        if (input.closest('.erp-pw-wrapper') || (input.nextElementSibling && input.nextElementSibling.classList && input.nextElementSibling.classList.contains('erp-pw-toggle'))) {
          input.dataset.pwEnhanced = '1';
          return;
        }
        input.dataset.pwEnhanced = '1';
        var wrap = document.createElement('div');
        wrap.className = 'erp-pw-wrapper';
        wrap.style.cssText = 'position:relative;display:flex;align-items:center;width:100%;';
        input.parentNode.insertBefore(wrap, input);
        wrap.appendChild(input);
        input.style.paddingRight = '38px';
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'erp-pw-toggle';
        btn.setAttribute('aria-label', 'Show password');
        btn.setAttribute('title', 'Show password');
        btn.style.cssText = 'position:absolute;right:10px;top:50%;transform:translateY(-50%);background:transparent;border:none;color:#64748B;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:4px;line-height:1;';
        btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
        btn.addEventListener('click', function () {
          window.toggleErpPasswordVisibility(input, btn);
        });
        wrap.appendChild(btn);
      });
    }
    enhancePasswordInputs();

    // Shared Admin Password Reset modal (used on Admin Users, Employees, Students views)
    window.openAdminResetPasswordModal = function (endpoint, targetName, targetEmail) {
      var modal = document.getElementById('aroxAdminResetPasswordModal');
      if (!modal) {
        modal = document.createElement('div');
        modal.id = 'aroxAdminResetPasswordModal';
        modal.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(15,23,42,0.55);z-index:99999;align-items:center;justify-content:center;padding:16px;';
        modal.innerHTML =
          '<div style="background:#FFFFFF;border-radius:12px;width:100%;max-width:440px;padding:24px;box-shadow:0 20px 30px -8px rgba(15,23,42,0.25);">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">' +
              '<h3 style="margin:0;font-size:18px;font-weight:750;color:#0F172A;">Reset Account Password</h3>' +
              '<button type="button" id="aroxResetModalCloseBtn" style="border:none;background:transparent;font-size:20px;cursor:pointer;color:#64748B;">&times;</button>' +
            '</div>' +
            '<form id="aroxAdminResetPassForm">' +
              '<div style="margin-bottom:12px;">' +
                '<input type="password" id="aroxResetNewPassInput" minlength="6" placeholder="New Password" aria-label="New Password" class="erp-input" style="font-size:13px;width:100%;">' +
              '</div>' +
              '<div id="aroxResetResultBox" style="display:none;padding:12px;background:#EFF6FF;border:1px dashed #93C5FD;border-radius:8px;margin-bottom:12px;font-size:12.5px;color:#0F172A;"></div>' +
              '<div style="display:flex;justify-content:flex-end;gap:10px;">' +
                '<button type="button" id="aroxResetCancelBtn" class="erp-btn erp-btn-secondary" style="padding:8px 14px;border:1px solid #CBD5E1;color:#0F172A;cursor:pointer;">Close</button>' +
                '<button type="submit" id="aroxResetSubmitBtn" class="erp-btn erp-btn-primary" style="padding:8px 18px;border-radius:6px;font-weight:600;cursor:pointer;">Reset Password</button>' +
              '</div>' +
            '</form>' +
          '</div>';
        document.body.appendChild(modal);
        modal.querySelector('#aroxResetModalCloseBtn').onclick = function () { modal.style.display = 'none'; };
        modal.querySelector('#aroxResetCancelBtn').onclick = function () { modal.style.display = 'none'; };
        modal.querySelector('#aroxAdminResetPassForm').addEventListener('submit', async function (ev) {
          ev.preventDefault();
          var ep = modal.dataset.endpoint;
          if (!ep) return;
          var btn = modal.querySelector('#aroxResetSubmitBtn');
          var rBox = modal.querySelector('#aroxResetResultBox');
          var val = modal.querySelector('#aroxResetNewPassInput').value;
          btn.disabled = true;
          try {
            var res = await fetch(ep, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Role': 'admin' },
              body: JSON.stringify(val ? { new_password: val } : {})
            });
            var data = await res.json();
            if (!res.ok || !data.success) throw new Error(data.message || data.error || 'Failed to reset password');
            rBox.style.display = 'block';
            rBox.innerHTML = data.temporaryPassword
              ? '<div><strong>Password Reset Done.</strong> New temporary password:</div><div style="font-family:monospace;font-size:17px;font-weight:800;margin-top:6px;color:#0052CC;">' + data.temporaryPassword + '</div>'
              : '<div style="color:#166534;font-weight:600;">' + (data.message || 'Password updated.') + '</div>';
          } catch (err) {
            rBox.style.display = 'block';
            rBox.innerHTML = '<div style="color:#DC2626;font-weight:600;">' + err.message + '</div>';
            btn.disabled = false;
          }
        });
      }
      modal.dataset.endpoint = endpoint || '';
      modal.querySelector('#aroxResetNewPassInput').value = '';
      var rBoxEl = modal.querySelector('#aroxResetResultBox');
      rBoxEl.style.display = 'none';
      rBoxEl.innerHTML = '';
      modal.querySelector('#aroxResetSubmitBtn').disabled = false;
      modal.style.display = 'flex';
      enhancePasswordInputs();
    };

    // ── Ensure ERP tables (including task cards) support clean horizontal scrolling without floating bars ──
    function initTableHorizontalScrollBars() {
      var mainEl = document.querySelector('.erp-main') || document.body;

      function ensureScrollHost(table) {
        if (!table || table.closest('.certificate-sheet, .erp-doc-sheet')) return null;
        var host = table.closest('.erp-table-container, .erp-table-responsive, .catalogue-table-wrap, .erp-table-scroll-host');
        if (!host) {
          var parent = table.parentElement;
          if (!parent) return null;
          if (parent.classList.contains('erp-card')) {
            host = document.createElement('div');
            host.className = 'erp-table-scroll-host';
            parent.insertBefore(host, table);
            host.appendChild(table);
          } else {
            host = parent;
            host.classList.add('erp-table-scroll-host');
          }
        }
        return host;
      }

      function scanTables() {
        document.querySelectorAll('.erp-table-hscroll-bar').forEach(function (staleBar) {
          staleBar.remove();
        });
        mainEl.querySelectorAll('table').forEach(function (tbl) {
          ensureScrollHost(tbl);
        });
      }

      scanTables();
      window.refreshTableScrollBars = function () { scanTables(); };

      if (typeof MutationObserver !== 'undefined') {
        var pendingScan = false;
        var mo = new MutationObserver(function () {
          if (pendingScan) return;
          pendingScan = true;
          requestAnimationFrame(function () {
            pendingScan = false;
            scanTables();
          });
        });
        mo.observe(mainEl, { childList: true, subtree: true });
      }
    }
    initTableHorizontalScrollBars();

    function initErpTenDigitPhoneInputs() {
      var phoneSelector = [
        'input[type="tel"]',
        'input[name="phone"]',
        'input[name="whatsapp"]',
        'input[name="whatsapp_no"]',
        'input[id*="Phone" i]',
        'input[id*="phone" i]',
        'input[id*="mobile" i]'
      ].join(',');

      function clampPhoneValue(el) {
        if (!el || el.readOnly || el.disabled || el.id === 'phoneCode') return;
        var raw = String(el.value || '');
        var cleaned = raw.replace(/^\+?91[\s-]*/, '');
        var digits = cleaned.replace(/\D/g, '').slice(0, 10);
        if (raw !== digits) el.value = digits;
      }

      function bindPhoneInput(el) {
        if (!el || el.tagName !== 'INPUT' || el.id === 'phoneCode') return;
        el.setAttribute('maxlength', '10');
        el.setAttribute('inputmode', 'numeric');
        el.setAttribute('pattern', '[0-9]{10}');
        clampPhoneValue(el);
        if (el.dataset.aroxPhone10Bound) return;
        el.dataset.aroxPhone10Bound = '1';
        el.addEventListener('input', function () {
          var raw = String(el.value || '');
          var digits = raw.replace(/\D/g, '').slice(0, 10);
          if (raw !== digits) el.value = digits;
        });
        el.addEventListener('paste', function () {
          setTimeout(function () { clampPhoneValue(el); }, 0);
        });
      }

      function scanPhoneInputs() {
        document.querySelectorAll(phoneSelector).forEach(bindPhoneInput);
      }

      scanPhoneInputs();
      if (typeof MutationObserver !== 'undefined') {
        var phoneMo = new MutationObserver(function () { scanPhoneInputs(); });
        phoneMo.observe(document.body, { childList: true, subtree: true });
      }
    }
    initErpTenDigitPhoneInputs();
  });
})();
