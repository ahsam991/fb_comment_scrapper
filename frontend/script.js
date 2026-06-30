/**
 * script.js — Frontend logic for FB Comment Scraper
 *
 * Handles:
 *  - URL input validation (client-side)
 *  - SSE stream consumption for real-time progress
 *  - Progress bar & status log updates
 *  - Download link rendering
 *  - All error states
 */

'use strict';

// ─── DOM References ───────────────────────────────────────────────────────────

const fbUrlInput      = document.getElementById('fb-url-input');
const clearBtn        = document.getElementById('clear-btn');
const scrapeBtn       = document.getElementById('scrape-btn');

const inputSection    = document.getElementById('input-section');
const errorSection    = document.getElementById('error-section');
const errorMessage    = document.getElementById('error-message');
const errorDismiss    = document.getElementById('error-dismiss');

const progressSection = document.getElementById('progress-section');
const progressBarFill = document.getElementById('progress-bar-fill');
const progressBarWrap = document.getElementById('progress-bar-wrap');
const progressPct     = document.getElementById('progress-pct');
const statusLog       = document.getElementById('status-log');
const commentCounter  = document.getElementById('comment-counter');
const counterValue    = document.getElementById('counter-value');

const resultSection   = document.getElementById('result-section');
const resultCount     = document.getElementById('result-count');
const downloadBtn     = document.getElementById('download-btn');
const newScrapeBtn    = document.getElementById('new-scrape-btn');

// Session UI Elements
const sessionDot       = document.getElementById('session-dot');
const sessionText      = document.getElementById('session-text');
const loginBtn         = document.getElementById('login-btn');
const logoutBtn        = document.getElementById('logout-btn');
const loginProgressWrap = document.getElementById('login-progress-wrap');
const loginStatusMsg   = document.getElementById('login-status-msg');

// ─── State ─────────────────────────────────────────────────────────────────

let currentEventSource = null;
let progressStage = 0;

// Approximate progress stages for smooth UX
const PROGRESS_STAGES = {
  start:      5,
  browser:    15,
  loaded:     30,
  expanding:  50,
  extracting: 80,
  csv:        90,
  done:       100,
};

// ─── Event Listeners ──────────────────────────────────────────────────────────

scrapeBtn.addEventListener('click', handleScrape);

fbUrlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') handleScrape();
});

fbUrlInput.addEventListener('input', () => {
  clearBtn.style.opacity = fbUrlInput.value ? '1' : '0';
  hideError();
});

clearBtn.addEventListener('click', () => {
  fbUrlInput.value = '';
  clearBtn.style.opacity = '0';
  fbUrlInput.focus();
  hideError();
});

errorDismiss.addEventListener('click', hideError);

newScrapeBtn.addEventListener('click', resetToInput);

// Session event listeners
loginBtn.addEventListener('click', handleFbLogin);
logoutBtn.addEventListener('click', handleFbLogout);

// Check session on startup
checkSessionStatus();


// ─── Main Handler ─────────────────────────────────────────────────────────────

async function handleScrape() {
  const url = fbUrlInput.value.trim();

  if (!url) {
    showError('Please paste a Facebook post URL first.');
    fbUrlInput.focus();
    return;
  }

  // Basic client-side URL check
  if (!isLikelyFacebookUrl(url)) {
    showError('Please enter a valid Facebook URL (facebook.com, m.facebook.com, or fb.watch).');
    return;
  }

  // Close any existing SSE stream
  closeEventSource();

  // Transition to progress view
  hideError();
  showProgress();
  setScrapeButtonLoading(true);
  resetProgress();

  addStatusEntry('Sending request to server…', true);
  setProgress(PROGRESS_STAGES.start);

  // ── Open SSE stream ─────────────────────────────────────────────────────
  try {
    // First, POST the URL to initiate the scrape (returns SSE stream)
    const response = await fetch('/scrape', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || `Server returned ${response.status}`);
    }

    // Stream SSE from the response body
    await consumeSSEStream(response);

  } catch (err) {
    if (err.name === 'AbortError') return; // User navigated away
    handleError(err.message || 'Connection to server failed. Is the server running?');
  }
}

// ─── SSE Stream Consumer ──────────────────────────────────────────────────────

async function consumeSSEStream(response) {
  const reader   = response.body.getReader();
  const decoder  = new TextDecoder('utf-8');
  let   buffer   = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      // SSE events are separated by "\n\n"
      const parts = buffer.split('\n\n');
      buffer = parts.pop(); // keep incomplete chunk

      for (const part of parts) {
        const line = part.trim();
        if (!line || line.startsWith(':')) continue; // heartbeat / comment

        if (line.startsWith('data:')) {
          const jsonStr = line.slice(5).trim();
          try {
            const event = JSON.parse(jsonStr);
            handleSSEEvent(event);
          } catch (_) {}
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

// ─── SSE Event Handler ────────────────────────────────────────────────────────

function handleSSEEvent(event) {
  const { type, message, count, totalComments, filename } = event;

  switch (type) {
    case 'progress': {
      addStatusEntry(message, true);
      advanceProgress(message);
      if (count !== undefined) updateCounter(count);
      break;
    }

    case 'count': {
      if (count !== undefined) updateCounter(count);
      addStatusEntry(message, true);
      break;
    }

    case 'done': {
      setProgress(100);
      addStatusEntry(message || `Done! ${totalComments} comments exported.`, true);
      if (totalComments !== undefined) updateCounter(totalComments);

      setTimeout(() => {
        showResult(totalComments || 0, filename);
        setScrapeButtonLoading(false);
      }, 600);
      break;
    }

    case 'error': {
      handleError(message || 'An unexpected error occurred.');
      break;
    }
  }
}

// ─── Progress Logic ───────────────────────────────────────────────────────────

function advanceProgress(message) {
  const msg = (message || '').toLowerCase();

  if (msg.includes('open') || msg.includes('browser') || msg.includes('launch')) {
    setProgress(Math.max(progressStage, PROGRESS_STAGES.browser));
  } else if (msg.includes('loaded') || msg.includes('loading') || msg.includes('facebook post')) {
    setProgress(Math.max(progressStage, PROGRESS_STAGES.loaded));
  } else if (msg.includes('expand') || msg.includes('clicking') || msg.includes('round')) {
    setProgress(Math.max(progressStage, PROGRESS_STAGES.expanding));
  } else if (msg.includes('extract') || msg.includes('collecti')) {
    setProgress(Math.max(progressStage, PROGRESS_STAGES.extracting));
  } else if (msg.includes('csv') || msg.includes('generating') || msg.includes('export')) {
    setProgress(Math.max(progressStage, PROGRESS_STAGES.csv));
  }
}

function setProgress(pct) {
  progressStage = pct;
  progressBarFill.style.width = pct + '%';
  progressPct.textContent = pct + '%';
  progressBarWrap.setAttribute('aria-valuenow', pct);
}

function resetProgress() {
  progressStage = 0;
  progressBarFill.style.width = '0%';
  progressPct.textContent = '0%';
  progressBarWrap.setAttribute('aria-valuenow', 0);
  statusLog.innerHTML = '';
  commentCounter.classList.add('hidden');
  counterValue.textContent = '0';
}

// ─── Status Log ───────────────────────────────────────────────────────────────

function addStatusEntry(message, isLatest = false) {
  // Remove "latest" class from previous entries
  statusLog.querySelectorAll('.status-entry.latest').forEach((el) => {
    el.classList.remove('latest');
  });

  const entry = document.createElement('div');
  entry.className = `status-entry${isLatest ? ' latest' : ''}`;

  const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  entry.innerHTML = `
    <div class="status-dot"></div>
    <span>${escapeHtml(message)}</span>
    <span class="status-time">${time}</span>
  `;

  // Prepend so newest is on top
  statusLog.insertBefore(entry, statusLog.firstChild);
}

// ─── Counter ──────────────────────────────────────────────────────────────────

function updateCounter(count) {
  counterValue.textContent = count.toLocaleString();
  commentCounter.classList.remove('hidden');
}

// ─── UI State Transitions ─────────────────────────────────────────────────────

function showProgress() {
  progressSection.classList.remove('hidden');
  resultSection.classList.add('hidden');
}

function showResult(count, filename) {
  resultSection.classList.remove('hidden');
  progressSection.classList.add('hidden');

  resultCount.textContent = (count || 0).toLocaleString();

  if (filename) {
    downloadBtn.href = `/download/${encodeURIComponent(filename)}`;
    downloadBtn.setAttribute('download', filename);
    downloadBtn.classList.remove('hidden');
  } else {
    downloadBtn.classList.add('hidden');
  }
}

function showError(msg) {
  errorMessage.textContent = msg;
  errorSection.classList.remove('hidden');
}

function hideError() {
  errorSection.classList.add('hidden');
}

function handleError(msg) {
  setScrapeButtonLoading(false);
  showError(msg);
  progressSection.classList.add('hidden');
  resultSection.classList.add('hidden');
}

function resetToInput() {
  resultSection.classList.add('hidden');
  progressSection.classList.add('hidden');
  hideError();
  fbUrlInput.value = '';
  clearBtn.style.opacity = '0';
  fbUrlInput.focus();
  closeEventSource();
}

function setScrapeButtonLoading(loading) {
  if (loading) {
    scrapeBtn.classList.add('loading');
    scrapeBtn.setAttribute('disabled', 'true');
    scrapeBtn.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18">
        <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
      </svg>
      Scraping…
    `;
  } else {
    scrapeBtn.classList.remove('loading');
    scrapeBtn.removeAttribute('disabled');
    scrapeBtn.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18">
        <polygon points="5 3 19 12 5 21 5 3"/>
      </svg>
      Start Scraping
    `;
  }
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function closeEventSource() {
  if (currentEventSource) {
    currentEventSource.close();
    currentEventSource = null;
  }
}

function isLikelyFacebookUrl(url) {
  try {
    const parsed = new URL(url);
    const host   = parsed.hostname.toLowerCase();
    return (
      host === 'facebook.com'   ||
      host === 'www.facebook.com' ||
      host === 'm.facebook.com' ||
      host === 'web.facebook.com' ||
      host === 'fb.watch'       ||
      host === 'www.fb.watch'
    );
  } catch {
    return false;
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// ─── Session Management Helpers ───────────────────────────────────────────────

async function checkSessionStatus() {
  try {
    const res  = await fetch('/api/session-status');
    const data = await res.json();
    if (data.loggedIn) {
      sessionDot.className = 'badge-dot dot-green';
      sessionText.textContent = 'Facebook session loaded (using saved cookies)';
      loginBtn.innerHTML = '🔑 Refresh Session';
      logoutBtn.classList.remove('hidden');
    } else {
      sessionDot.className = 'badge-dot dot-red';
      sessionText.textContent = 'No saved session (uses local Chrome profile)';
      loginBtn.innerHTML = '🔑 Login to Facebook';
      logoutBtn.classList.add('hidden');
    }
  } catch (err) {
    console.error('Failed to fetch session status:', err);
  }
}

async function handleFbLogin() {
  hideError();
  loginProgressWrap.classList.remove('hidden');
  loginBtn.setAttribute('disabled', 'true');
  logoutBtn.classList.add('hidden');
  loginStatusMsg.textContent = 'Opening browser window...';

  // Open SSE stream for login progress
  const loginEventSource = new EventSource('/api/login', { withCredentials: true });

  loginEventSource.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      if (data.type === 'progress') {
        loginStatusMsg.textContent = data.message;
      } else if (data.type === 'done') {
        loginStatusMsg.textContent = data.message;
        setTimeout(() => {
          loginProgressWrap.classList.add('hidden');
          loginBtn.removeAttribute('disabled');
          checkSessionStatus();
        }, 3000);
        loginEventSource.close();
      } else if (data.type === 'error') {
        showError(data.message);
        loginProgressWrap.classList.add('hidden');
        loginBtn.removeAttribute('disabled');
        checkSessionStatus();
        loginEventSource.close();
      }
    } catch (_) {}
  };

  loginEventSource.onerror = () => {
    showError('Lost connection to server during login.');
    loginProgressWrap.classList.add('hidden');
    loginBtn.removeAttribute('disabled');
    checkSessionStatus();
    loginEventSource.close();
  };
}

async function handleFbLogout() {
  if (!confirm('Are you sure you want to clear your saved session? You will revert to using your local Chrome profile.')) {
    return;
  }
  try {
    const res  = await fetch('/api/logout', { method: 'DELETE' });
    const data = await res.json();
    if (data.success) {
      checkSessionStatus();
    } else {
      showError(data.error || 'Failed to logout.');
    }
  } catch (err) {
    showError('Network error while logging out.');
  }
}

