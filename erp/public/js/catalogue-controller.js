/**
 * AROX ERP — Universal Catalogue Controller
 * Provides seamless instant client-side filtering, multi-criteria filtering,
 * smart sorting, and Apple + Google Material 3 List vs Kanban (Grid) view switching.
 */

(function () {
  'use strict';

  function initCatalogue(toolbar) {
    const catalogueId = toolbar.getAttribute('data-catalogue') || 'default';
    const listView = document.querySelector(`.catalogue-list-view[data-catalogue="${catalogueId}"]`) || document.querySelector('.catalogue-list-view');
    const kanbanView = document.querySelector(`.catalogue-kanban-view[data-catalogue="${catalogueId}"]`) || document.querySelector('.catalogue-kanban-view');

    const searchInput = toolbar.querySelector('.catalogue-search-input');
    const filterSelects = Array.from(toolbar.querySelectorAll('.catalogue-select[data-filter]:not([data-filter="sort"])'));
    const sortSelect = toolbar.querySelector('.catalogue-select[data-filter="sort"]');
    const resetBtn = toolbar.querySelector('.catalogue-reset-btn');

    const listBtn = toolbar.querySelector('.view-btn[data-view="list"]');
    const kanbanBtn = toolbar.querySelector('.view-btn[data-view="kanban"]');

    // 1. View Switching Logic with localStorage persistence
    const defaultView = toolbar.getAttribute('data-default-view') || 'list';
    const savedView = localStorage.getItem('arox_view_' + catalogueId) || defaultView;
    setView(savedView);

    if (listBtn) {
      listBtn.addEventListener('click', () => setView('list'));
    }
    if (kanbanBtn) {
      kanbanBtn.addEventListener('click', () => setView('kanban'));
    }

    function setView(viewMode) {
      localStorage.setItem('arox_view_' + catalogueId, viewMode);
      if (viewMode === 'kanban') {
        if (listView) {
          listView.classList.remove('active');
          listView.style.display = 'none';
        }
        if (kanbanView) {
          kanbanView.classList.add('active');
          kanbanView.style.display = 'grid';
        }
        if (kanbanBtn) kanbanBtn.classList.add('active');
        if (listBtn) listBtn.classList.remove('active');
      } else {
        if (kanbanView) {
          kanbanView.classList.remove('active');
          kanbanView.style.display = 'none';
        }
        if (listView) {
          listView.classList.add('active');
          listView.style.display = 'block';
        }
        if (listBtn) listBtn.classList.add('active');
        if (kanbanBtn) kanbanBtn.classList.remove('active');
      }
      if (window.lucide) {
        try { window.lucide.createIcons(); } catch (e) {}
      }
    }

    // 2. Universal Live Filtering Logic
    function applyFilters() {
      const query = (searchInput ? searchInput.value : '').toLowerCase().trim();

      // Gather all active select filters
      const activeFilters = filterSelects.map(sel => ({
        attr: sel.getAttribute('data-filter'),
        value: sel.value.toLowerCase().trim(),
        exact: sel.getAttribute('data-match') === 'exact'
      })).filter(f => f.value && f.value !== 'all');

      let listVisible = 0;
      let listTotal = 0;

      // Filter Table Rows
      if (listView) {
        const rows = listView.querySelectorAll('tbody tr:not(.empty-state-row)');
        listTotal = rows.length;

        rows.forEach(row => {
          const text = (row.getAttribute('data-search') || row.innerText || '').toLowerCase();
          const matchesQuery = !query || text.includes(query);

          const matchesAllSelects = activeFilters.every(f => {
            const attrVal = (
              row.getAttribute('data-' + f.attr) ||
              (f.attr === 'category' ? row.getAttribute('data-department') : '') ||
              ''
            ).toLowerCase().trim();
            if (f.exact) {
              return attrVal === f.value || attrVal.split('|').some(t => t.trim() === f.value);
            }
            return attrVal === f.value || attrVal.includes(f.value);
          });

          if (matchesQuery && matchesAllSelects) {
            row.style.display = '';
            listVisible++;
          } else {
            row.style.display = 'none';
          }
        });

        const emptyRow = listView.querySelector('.empty-state-row');
        if (emptyRow) {
          emptyRow.style.display = listVisible === 0 ? '' : 'none';
        }
      }

      // Filter Kanban Cards
      let kanbanVisible = 0;
      let kanbanTotal = 0;
      if (kanbanView) {
        const cards = kanbanView.querySelectorAll('.kanban-item-card:not(.kanban-empty-state)');
        kanbanTotal = cards.length;

        cards.forEach(card => {
          const text = (card.getAttribute('data-search') || card.innerText || '').toLowerCase();
          const matchesQuery = !query || text.includes(query);

          const matchesAllSelects = activeFilters.every(f => {
            const attrVal = (
              card.getAttribute('data-' + f.attr) ||
              (f.attr === 'category' ? card.getAttribute('data-department') : '') ||
              ''
            ).toLowerCase().trim();
            if (f.exact) {
              return attrVal === f.value || attrVal.split('|').some(t => t.trim() === f.value);
            }
            return attrVal === f.value || attrVal.includes(f.value);
          });

          if (matchesQuery && matchesAllSelects) {
            card.style.display = 'flex';
            kanbanVisible++;
          } else {
            card.style.display = 'none';
          }
        });

        const emptyCard = kanbanView.querySelector('.kanban-empty-state');
        if (emptyCard) {
          emptyCard.style.display = kanbanVisible === 0 ? 'block' : 'none';
        }
      }
    }

    // 3. Smart Multi-Type Sorting Helper
    function applySorting(criterion) {
      if (!criterion) return;

      const compareFn = (a, b) => {
        const baseKey = criterion.replace(/_(desc|asc)$/, '');
        const getAttrVal = (el) => {
          let v = el.getAttribute('data-' + criterion);
          if (v === null || v === '') v = el.getAttribute('data-' + baseKey);
          if ((v === null || v === '') && criterion === 'oldest') v = el.getAttribute('data-newest');
          if ((v === null || v === '') && criterion.startsWith('attendance')) v = el.getAttribute('data-percent');
          if ((v === null || v === '') && criterion === 'title') v = el.getAttribute('data-name');
          if ((v === null || v === '') && baseKey === 'name') v = el.getAttribute('data-title');
          if (v === null || v === '') v = el.getAttribute('data-sort') || el.innerText || '';
          return String(v).trim().toLowerCase();
        };

        const aVal = getAttrVal(a);
        const bVal = getAttrVal(b);

        if (criterion === 'due_date') {
          const aTime = aVal && aVal !== 'none' ? Date.parse(aVal) : Number.MAX_SAFE_INTEGER;
          const bTime = bVal && bVal !== 'none' ? Date.parse(bVal) : Number.MAX_SAFE_INTEGER;
          if (!isNaN(aTime) && !isNaN(bTime)) return aTime - bTime;
        }

        if (criterion === 'priority') {
          const pRank = { high: 1, urgent: 0, medium: 2, med: 2, low: 3 };
          if (aVal in pRank || bVal in pRank) {
            return (pRank[aVal] ?? 9) - (pRank[bVal] ?? 9);
          }
        }

        const isNumericCriterion = (
          criterion === 'newest' ||
          criterion === 'oldest' ||
          criterion.includes('amount') ||
          criterion.includes('price') ||
          criterion.includes('fee') ||
          criterion.includes('days') ||
          criterion.includes('duration') ||
          criterion.includes('student') ||
          criterion.includes('rating') ||
          criterion.includes('percent') ||
          criterion.includes('attendance') ||
          criterion.includes('enrolled') ||
          criterion.includes('paid') ||
          criterion.includes('balance') ||
          criterion.includes('discount') ||
          criterion.includes('redeemed')
        );

        const aNum = parseFloat(aVal.replace(/[^0-9.-]/g, ''));
        const bNum = parseFloat(bVal.replace(/[^0-9.-]/g, ''));
        const isNumeric = isNumericCriterion && !isNaN(aNum) && !isNaN(bNum);

        if (criterion.includes('desc') || criterion === 'newest' || criterion.includes('high')) {
          if (isNumeric) return bNum - aNum;
          return bVal.localeCompare(aVal);
        } else {
          if (isNumeric) return aNum - bNum;
          return aVal.localeCompare(bVal);
        }
      };

      if (listView) {
        const tbody = listView.querySelector('tbody');
        if (tbody) {
          const rows = Array.from(tbody.querySelectorAll('tr:not(.empty-state-row)'));
          rows.sort(compareFn);
          rows.forEach(r => tbody.appendChild(r));
        }
      }

      if (kanbanView) {
        const cards = Array.from(kanbanView.querySelectorAll('.kanban-item-card:not(.kanban-empty-state)'));
        cards.sort(compareFn);
        cards.forEach(c => kanbanView.appendChild(c));
      }
    }

    // Attach Event Listeners
    if (searchInput) {
      searchInput.addEventListener('input', applyFilters);
    }

    filterSelects.forEach(sel => {
      sel.addEventListener('change', applyFilters);
    });

    if (sortSelect) {
      sortSelect.addEventListener('change', () => {
        applySorting(sortSelect.value);
        applyFilters();
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        if (searchInput) searchInput.value = '';
        filterSelects.forEach(sel => { sel.value = 'all'; });
        if (sortSelect) {
          sortSelect.selectedIndex = 0;
          applySorting(sortSelect.value);
        }
        applyFilters();
      });
    }

    // Responsive Desktop "More Filters" Popover (>3 selects) + Mobile Filter Bottom Sheet
    (function setupResponsiveFilters() {
      const filtersGroup = toolbar.querySelector('.catalogue-filters-group');
      if (!filtersGroup || filtersGroup.dataset.responsiveFiltersInit) return;
      filtersGroup.dataset.responsiveFiltersInit = '1';

      if (resetBtn) {
        resetBtn.style.display = 'none';
      }

      const selects = Array.from(filtersGroup.querySelectorAll('.catalogue-select'));
      if (selects.length === 0) return;
      const searchWrap = toolbar.querySelector('.catalogue-search-wrap');
      const PRIMARY_LIMIT = 3;

      // Mobile Bottom Sheet Drawer
      const drawer = document.createElement('div');
      drawer.className = 'catalogue-selects-drawer';

      const sheetHeader = document.createElement('div');
      sheetHeader.className = 'catalogue-sheet-header';
      sheetHeader.innerHTML = '<span>Filters &amp; Sort</span><button type="button" class="catalogue-sheet-close" aria-label="Close filters">&times;</button>';
      drawer.appendChild(sheetHeader);

      const selectsHost = document.createElement('div');
      selectsHost.className = 'catalogue-selects-list';

      const firstSelect = selects[0];
      filtersGroup.insertBefore(drawer, firstSelect);

      const wrappedItems = selects.map((sel, index) => {
        const wrap = document.createElement('div');
        wrap.className = 'catalogue-select-item';
        const lbl = document.createElement('label');
        lbl.className = 'catalogue-mobile-field-label';
        lbl.textContent = (sel.getAttribute('title') || sel.getAttribute('data-filter') || 'Filter').replace(/_/g, ' ');
        wrap.appendChild(lbl);
        wrap.appendChild(sel);
        return { wrap, sel, index };
      });

      // Desktop inline primary container + Overlay More Filters popover across Mobile, Tablet & Desktop
      const primaryHost = document.createElement('div');
      primaryHost.className = 'catalogue-primary-filters';
      filtersGroup.insertBefore(primaryHost, drawer);

      const moreWrap = document.createElement('div');
      moreWrap.className = 'catalogue-more-wrap';

      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'catalogue-more-btn';
      moreBtn.setAttribute('aria-expanded', 'false');
      moreBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg><span>More Filters</span><span class="catalogue-more-badge" style="display:none;">0</span>';

      const moreBadge = moreBtn.querySelector('.catalogue-more-badge');

      const popoverBackdrop = document.createElement('div');
      popoverBackdrop.className = 'catalogue-popover-backdrop';
      document.body.appendChild(popoverBackdrop);

      const morePopover = document.createElement('div');
      morePopover.className = 'catalogue-more-popover';
      morePopover.innerHTML =
        '<div class="catalogue-more-header">' +
          '<span>Filters &amp; Sort</span>' +
          '<div class="catalogue-more-actions">' +
            '<button type="button" class="catalogue-more-clear">Reset</button>' +
            '<button type="button" class="catalogue-more-close" aria-label="Close filters">&times;</button>' +
          '</div>' +
        '</div>';

      const moreList = document.createElement('div');
      moreList.className = 'catalogue-more-list';
      morePopover.appendChild(moreList);

      const moreDoneBtn = document.createElement('button');
      moreDoneBtn.type = 'button';
      moreDoneBtn.className = 'catalogue-more-done';
      moreDoneBtn.textContent = 'Apply Filters';
      morePopover.appendChild(moreDoneBtn);

      document.body.appendChild(morePopover);
      moreWrap.appendChild(moreBtn);
      filtersGroup.insertBefore(moreWrap, drawer);

      const getInlineLimit = () => {
        const w = window.innerWidth;
        if (w <= 768) return 0;
        if (w <= 1024) return 1;
        return PRIMARY_LIMIT;
      };

      const positionPopover = () => {
        if (!morePopover.classList.contains('open')) return;
        const rect = moreBtn.getBoundingClientRect();
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const popW = Math.min(320, vw - 24);
        morePopover.style.width = popW + 'px';

        let left = vw <= 540 ? Math.round((vw - popW) / 2) : Math.round(rect.right - popW);
        left = Math.max(12, Math.min(left, vw - popW - 12));
        morePopover.style.left = left + 'px';

        const popH = Math.min(morePopover.scrollHeight || 280, vh - 100);
        let top = Math.round(rect.bottom + 8);
        if (top + popH > vh - 16) {
          const aboveTop = Math.round(rect.top - popH - 8);
          top = aboveTop >= 12 ? aboveTop : Math.max(12, vh - popH - 16);
        }
        morePopover.style.top = top + 'px';
      };

      const closeMorePopover = () => {
        morePopover.classList.remove('open');
        popoverBackdrop.classList.remove('open');
        moreBtn.setAttribute('aria-expanded', 'false');
      };

      const openMorePopover = () => {
        document.querySelectorAll('.catalogue-more-popover.open').forEach((p) => {
          if (p !== morePopover) p.classList.remove('open');
        });
        document.querySelectorAll('.catalogue-popover-backdrop.open').forEach((b) => {
          if (b !== popoverBackdrop) b.classList.remove('open');
        });
        document.querySelectorAll('.catalogue-more-btn[aria-expanded="true"]').forEach((b) => {
          if (b !== moreBtn) b.setAttribute('aria-expanded', 'false');
        });
        document.querySelectorAll('.erp-profile-dropdown.open, .erp-notif-dropdown.open').forEach((d) => d.classList.remove('open'));
        popoverBackdrop.classList.add('open');
        morePopover.classList.add('open');
        moreBtn.setAttribute('aria-expanded', 'true');
        positionPopover();
      };

      moreBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (morePopover.classList.contains('open')) {
          closeMorePopover();
        } else {
          openMorePopover();
        }
      });

      popoverBackdrop.addEventListener('click', closeMorePopover);
      morePopover.querySelector('.catalogue-more-close').addEventListener('click', closeMorePopover);
      moreDoneBtn.addEventListener('click', closeMorePopover);

      morePopover.querySelector('.catalogue-more-clear').addEventListener('click', () => {
        const inlineLimit = getInlineLimit();
        wrappedItems.slice(inlineLimit).forEach(({ sel }) => {
          sel.selectedIndex = 0;
        });
        if (sortSelect && wrappedItems.findIndex(w => w.sel === sortSelect) >= inlineLimit) {
          applySorting(sortSelect.value);
        }
        applyFilters();
        updateBadge();
      });

      document.addEventListener('click', (e) => {
        if (!morePopover.classList.contains('open')) return;
        if (moreWrap.contains(e.target) || morePopover.contains(e.target)) return;
        closeMorePopover();
      });

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && morePopover.classList.contains('open')) {
          closeMorePopover();
        }
      });

      drawer.appendChild(selectsHost);

      const sheetFooter = document.createElement('div');
      sheetFooter.className = 'catalogue-sheet-footer';
      sheetFooter.innerHTML = '<button type="button" class="catalogue-sheet-clear">Clear Filters</button><button type="button" class="catalogue-sheet-apply">Done</button>';
      drawer.appendChild(sheetFooter);

      // Legacy fallback button (hidden when single-line More Filters popover handles mobile/tablet)
      const mobileBtn = document.createElement('button');
      mobileBtn.type = 'button';
      mobileBtn.className = 'catalogue-mobile-filter-btn';
      mobileBtn.style.display = 'none';
      mobileBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg><span>Filters</span><span class="catalogue-active-filter-badge" style="display:none;">0</span>';

      if (searchWrap && searchWrap.parentNode === filtersGroup) {
        searchWrap.insertAdjacentElement('afterend', mobileBtn);
      } else {
        filtersGroup.insertBefore(mobileBtn, primaryHost);
      }

      const backdrop = document.createElement('div');
      backdrop.className = 'catalogue-sheet-backdrop';
      document.body.appendChild(backdrop);

      const closeSheet = () => {
        drawer.classList.remove('sheet-open');
        backdrop.classList.remove('sheet-open');
        if (window.AroxOverlayLock) window.AroxOverlayLock.unlock('filter-sheet');
        else document.body.style.overflow = '';
      };
      const openSheet = () => {
        drawer.classList.add('sheet-open');
        backdrop.classList.add('sheet-open');
        if (window.AroxOverlayLock) window.AroxOverlayLock.lock('filter-sheet');
        else document.body.style.overflow = 'hidden';
      };

      const distributeControls = () => {
        closeSheet();
        const inlineLimit = getInlineLimit();
        const hasExtra = wrappedItems.length > inlineLimit;
        moreWrap.style.display = hasExtra ? 'inline-flex' : 'none';
        if (!hasExtra) closeMorePopover();
        wrappedItems.forEach(({ wrap, index }) => {
          if (index < inlineLimit) {
            primaryHost.appendChild(wrap);
          } else {
            moreList.appendChild(wrap);
          }
        });
        positionPopover();
      };

      const countActive = (items) => {
        let active = 0;
        items.forEach(({ sel }) => {
          const isSort = sel.getAttribute('data-filter') === 'sort';
          if (isSort) {
            if (sel.selectedIndex > 0) active++;
          } else {
            const val = (sel.value || '').toLowerCase();
            if (val && val !== 'all') active++;
          }
        });
        return active;
      };

      const updateBadge = () => {
        const inlineLimit = getInlineLimit();
        const activeAll = countActive(wrappedItems);
        const badge = mobileBtn.querySelector('.catalogue-active-filter-badge');
        if (badge) {
          badge.textContent = String(activeAll);
          badge.style.display = activeAll > 0 ? 'inline-flex' : 'none';
        }
        const activeExtra = countActive(wrappedItems.slice(inlineLimit));
        moreBadge.textContent = String(activeExtra);
        moreBadge.style.display = activeExtra > 0 ? 'inline-flex' : 'none';
      };

      distributeControls();
      window.addEventListener('resize', () => {
        distributeControls();
        updateBadge();
      });

      mobileBtn.addEventListener('click', openSheet);
      backdrop.addEventListener('click', closeSheet);
      sheetHeader.querySelector('.catalogue-sheet-close').addEventListener('click', closeSheet);
      sheetFooter.querySelector('.catalogue-sheet-apply').addEventListener('click', closeSheet);
      sheetFooter.querySelector('.catalogue-sheet-clear').addEventListener('click', () => {
        if (searchInput) searchInput.value = '';
        selects.forEach(s => { s.selectedIndex = 0; });
        if (sortSelect) applySorting(sortSelect.value);
        applyFilters();
        updateBadge();
        closeSheet();
      });
      selects.forEach(s => s.addEventListener('change', updateBadge));
      updateBadge();
    })();

    // Initial run
    applyFilters();
  }

  // Auto-initialize all catalogue toolbars on DOM load
  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.catalogue-toolbar').forEach(initCatalogue);
  });
})();
