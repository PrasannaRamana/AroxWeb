/**
 * AROX ERP — Triangular Sync Client
 * Real-time triangular synchronization across Admin, Employee, and Student panels.
 */

(function () {
  'use strict';

  let lastEventTimestamp = Date.now();
  let eventSource = null;
  let pollInterval = null;
  let reconnectTimer = null;
  let reloadTimer = null;
  let isConnected = false;
  let isClosing = false;
  const processedEventIds = new Set();
  const MAX_EVENT_CACHE = 300;

  function closeSseConnection() {
    isClosing = true;
    isConnected = false;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (pollInterval) {
      clearInterval(pollInterval);
      pollInterval = null;
    }
    if (eventSource) {
      try { eventSource.close(); } catch (_) {}
      eventSource = null;
    }
  }

  // Toast Notification System (available only for explicit manual calls)
  function showSyncToast(message, type = 'info') {
    let container = document.getElementById('erp-sync-toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'erp-sync-toast-container';
      container.style.cssText = `
        position: fixed;
        bottom: 24px;
        right: 24px;
        z-index: 999999;
        display: flex;
        flex-direction: column;
        gap: 10px;
        pointer-events: none;
        max-width: 360px;
      `;
      document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    toast.style.cssText = `
      background: #0F172A;
      color: #F8FAFC;
      border: 1px solid rgba(59, 130, 246, 0.4);
      padding: 12px 18px;
      border-radius: 12px;
      font-size: 13px;
      font-weight: 500;
      box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.3), 0 0 15px rgba(59, 130, 246, 0.2);
      display: flex;
      align-items: center;
      gap: 10px;
      pointer-events: auto;
      transform: translateY(20px);
      opacity: 0;
      transition: all 0.3s cubic-bezier(0.16, 1, 0.3, 1);
      font-family: 'Montserrat', sans-serif;
    `;

    const icon = type === 'success' ? '✓' : (type === 'payment' ? '💳' : '⚡');
    toast.innerHTML = `
      <div style="width: 24px; height: 24px; border-radius: 50%; background: rgba(59, 130, 246, 0.2); color: #60A5FA; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 12px; flex-shrink: 0;">
        ${icon}
      </div>
      <div style="flex: 1; line-height: 1.4;">${message}</div>
    `;

    container.appendChild(toast);

    // Slide in
    requestAnimationFrame(() => {
      toast.style.transform = 'translateY(0)';
      toast.style.opacity = '1';
    });

    // Auto dismiss after 4.5 seconds
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(10px)';
      setTimeout(() => toast.remove(), 300);
    }, 4500);
  }

  // Handle Incoming Event
  function handleSyncEvent(event) {
    if (!event || !event.type) return;

    // Deduplicate across SSE frames, polling fallback, and reconnects
    if (event.id !== undefined && event.id !== null) {
      if (processedEventIds.has(event.id)) return;
      processedEventIds.add(event.id);
      if (processedEventIds.size > MAX_EVENT_CACHE) {
        const oldest = processedEventIds.values().next().value;
        processedEventIds.delete(oldest);
      }
    }

    // Update timestamp tracker
    if (event.timestamp) {
      lastEventTimestamp = Math.max(lastEventTimestamp, event.timestamp);
    }

    const type = String(event.type || '').trim();
    const lowerType = type.toLowerCase();
    const data = event.data || {};
    const currentPath = window.location.pathname;

    // Never push alert notifications or sync broadcasts for delete or login/logout actions
    if (!type || lowerType.endsWith(':deleted') || lowerType.includes('delete') || lowerType.includes('login') || lowerType.includes('logout') || data.deleted === true) {
      return;
    }

    // Dispatch lightweight notification ping to refresh header notification badge/dropdown silently
    if (type === 'notification:new') {
      document.dispatchEvent(new CustomEvent('erp:notification:new', { detail: data }));
      return;
    }

    // Dispatch custom DOM events for page-specific handlers
    document.dispatchEvent(new CustomEvent('erp:sync', { detail: event }));
    document.dispatchEvent(new CustomEvent(`erp:${type}`, { detail: data }));

    // Intelligent automated page updates based on context (without popping alert toasts)
    function reloadIfNotEditing(delay = 600) {
      if (window.AroxStudentOverviewSync && typeof window.AroxStudentOverviewSync.handlesEvent === 'function' && window.AroxStudentOverviewSync.handlesEvent(type)) {
        window.AroxStudentOverviewSync.refresh(type, data);
        return;
      }
      // Check if user is actively editing in a modal
      const isModalOpen = document.querySelector('[id*="Modal"][style*="flex"], [id*="Modal"][style*="block"], .modal.show, [aria-modal="true"]');
      if (!isModalOpen) {
        if (reloadTimer) clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => {
          reloadTimer = null;
          window.location.reload();
        }, delay);
      }
    }

    switch (type) {
      case 'registration:created':
        if (currentPath.includes('/internships') || currentPath.includes('/registrations') || currentPath.includes('/dashboard') || currentPath.includes('/leads') || currentPath.includes('/students')) {
          reloadIfNotEditing(600);
        }
        break;

      case 'payment:updated':
      case 'payment:verified':
      case 'payment:created':
      case 'payment:qr_updated':
      case 'fee:assigned':
        if (currentPath.includes('/payments') || currentPath.includes('/dashboard') || currentPath.includes('/courses') || currentPath.includes('/enrollments') || currentPath.includes('/internships') || currentPath.includes('/registrations') || currentPath.includes('/settings')) {
          reloadIfNotEditing(600);
        }
        break;

      case 'internship:updated':
      case 'internship:deleted':
      case 'registration:updated':
      case 'registration:deleted':
        if (currentPath.includes('/enrollments') || currentPath.includes('/internships') || currentPath.includes('/courses') || currentPath.includes('/payments') || currentPath.includes('/registrations') || currentPath.includes('/leads') || currentPath.includes('/dashboard')) {
          reloadIfNotEditing(600);
        }
        break;

      case 'batch:created':
      case 'batch:updated':
      case 'schedule_override:updated':
        if (currentPath.includes('/enrollments') || currentPath.includes('/internships') || currentPath.includes('/courses') || currentPath.includes('/payments') || currentPath.includes('/dashboard') || currentPath.includes('/attendance')) {
          reloadIfNotEditing(600);
        }
        break;

      case 'referral:used':
      case 'referral:created':
      case 'referral:updated':
      case 'referral:registered':
        if (currentPath.includes('/referrals') || currentPath.includes('/internships') || currentPath.includes('/students') || currentPath.includes('/dashboard')) {
          reloadIfNotEditing(600);
        }
        break;

      case 'attendance:marked':
        if (currentPath.includes('/attendance') || currentPath.includes('/dashboard') || currentPath.includes('/courses')) {
          reloadIfNotEditing(600);
        }
        break;

      case 'offline_class:updated':
      case 'course:updated':
      case 'mentor:assigned':
        if (currentPath.includes('/dashboard') || currentPath.includes('/courses') || currentPath.includes('/internships') || currentPath.includes('/attendance')) {
          reloadIfNotEditing(600);
        }
        break;

      case 'certificate:ready':
      case 'certificate:issued':
      case 'certificate:hold':
      case 'certificate:rejected':
        if (currentPath.includes('/generators/certificate') || currentPath.includes('/certificates') || currentPath.includes('/courses') || currentPath.includes('/dashboard')) {
          reloadIfNotEditing(600);
        }
        break;

      case 'lead:created':
      case 'lead:updated':
      case 'followup:created':
      case 'followup:completed':
        if (currentPath.includes('/leads') || currentPath.includes('/follow-ups') || currentPath.includes('/dashboard')) {
          reloadIfNotEditing(600);
        }
        break;

      case 'proof:uploaded':
      case 'proof:reviewed':
        if (currentPath.includes('/dashboard') || currentPath.includes('/tasks') || currentPath.includes('/reports')) {
          reloadIfNotEditing(600);
        }
        break;

      case 'review:created':
      case 'review:acknowledged':
      case 'review:replied':
        if (currentPath.includes('/reviews') || currentPath.includes('/dashboard')) {
          reloadIfNotEditing(600);
        }
        break;

      case 'client:updated':
      case 'client:created':
        if (currentPath.includes('/clients') || currentPath.includes('/leads') || currentPath.includes('/dashboard')) {
          reloadIfNotEditing(600);
        }
        break;

      case 'call_report:created':
      case 'call_report:updated':
        if (currentPath.includes('/call-reports') || currentPath.includes('/reports') || currentPath.includes('/performance') || currentPath.includes('/dashboard')) {
          reloadIfNotEditing(600);
        }
        break;

      case 'student:created':
      case 'student:updated':
        if (currentPath.includes('/students') || currentPath.includes('/internships') || currentPath.includes('/dashboard')) {
          reloadIfNotEditing(600);
        }
        break;

      case 'employee:created':
      case 'employee:updated':
        if (currentPath.includes('/employees') || currentPath.includes('/users') || currentPath.includes('/referrals') || currentPath.includes('/dashboard')) {
          reloadIfNotEditing(600);
        }
        break;

      case 'task:updated':
      case 'task:created':
        if (currentPath.includes('/tasks') || currentPath.includes('/dashboard')) {
          reloadIfNotEditing(600);
        }
        break;

      default:
        break;
    }
  }

  // Connect via Server-Sent Events (SSE)
  function startSseConnection() {
    if (document.prerendering) return;
    isClosing = false;
    if (eventSource && eventSource.readyState !== 2) return;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (window.EventSource) {
      try {
        eventSource = new EventSource('/api/sync/events');

        eventSource.onopen = function () {
          isConnected = true;
          if (pollInterval) {
            clearInterval(pollInterval);
            pollInterval = null;
          }
        };

        // Standard custom sync listeners
        const eventTypes = [
          'notification:new',
          'registration:created', 'registration:updated', 'registration:deleted',
          'payment:updated', 'payment:verified', 'payment:created', 'payment:qr_updated', 'fee:assigned',
          'internship:updated', 'internship:deleted',
          'referral:used', 'referral:created', 'referral:updated', 'referral:registered',
          'attendance:marked', 'offline_class:updated', 'course:updated', 'mentor:assigned',
          'batch:created', 'batch:updated', 'schedule_override:updated',
          'certificate:ready', 'certificate:issued', 'certificate:hold', 'certificate:rejected',
          'proof:uploaded', 'proof:reviewed', 'review:created', 'review:acknowledged', 'review:replied',
          'client:updated', 'client:created', 'lead:created', 'lead:updated', 'followup:created', 'followup:completed',
          'call_report:created', 'call_report:updated', 'student:created', 'student:updated',
          'employee:created', 'employee:updated',
          'task:updated', 'task:created'
        ];

        eventTypes.forEach(evtName => {
          eventSource.addEventListener(evtName, function (e) {
            try {
              const parsed = JSON.parse(e.data);
              handleSyncEvent(parsed);
            } catch (err) {}
          });
        });

        // Catch-all standard onmessage
        eventSource.onmessage = function (e) {
          try {
            const parsed = JSON.parse(e.data);
            handleSyncEvent(parsed);
          } catch (err) {}
        };

        eventSource.onerror = function () {
          isConnected = false;
          if (eventSource) {
            try { eventSource.close(); } catch (_) {}
            eventSource = null;
          }
          if (isClosing) return;
          // Start polling fallback if SSE drops
          startPollingFallback();
          // Attempt SSE reconnection in 15 seconds
          if (!reconnectTimer) {
            reconnectTimer = setTimeout(function () {
              reconnectTimer = null;
              if (!isClosing) startSseConnection();
            }, 15000);
          }
        };
      } catch (err) {
        startPollingFallback();
      }
    } else {
      startPollingFallback();
    }
  }

  // Fallback: 6-10s Polling Mechanism
  function startPollingFallback() {
    if (pollInterval) return;

    pollInterval = setInterval(async () => {
      if (document.hidden) return;
      try {
        const res = await fetch(`/api/sync/status?since=${lastEventTimestamp}`);
        if (!res.ok) return;
        const result = await res.json();
        if (result.success && Array.isArray(result.events)) {
          result.events.forEach(evt => handleSyncEvent(evt));
        }
      } catch (e) {
        // network silent retry
      }
    }, 6000);
  }

  // Public triangular sync broadcaster utility for forms
  window.AroxSync = {
    triggerEvent(type, data) {
      handleSyncEvent({ type, data, timestamp: Date.now() });
    },
    toast: showSyncToast,
    isConnected() {
      return Boolean(isConnected);
    },
    close: closeSseConnection,
    reconnect() {
      closeSseConnection();
      isClosing = false;
      startSseConnection();
    }
  };

  // Free HTTP/1.1 connection slots immediately before navigating or entering BFCache
  window.addEventListener('pagehide', closeSseConnection);
  window.addEventListener('beforeunload', closeSseConnection);
  window.addEventListener('pageshow', function (evt) {
    if (evt && evt.persisted) {
      isClosing = false;
      startSseConnection();
    }
  });

  function initWhenActive() {
    if (document.prerendering) {
      document.addEventListener('prerenderingchange', function () {
        isClosing = false;
        startSseConnection();
      }, { once: true });
      return;
    }
    startSseConnection();
  }

  // Auto-initiate sync client when document is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initWhenActive);
  } else {
    initWhenActive();
  }
})();
