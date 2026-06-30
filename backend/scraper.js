/**
 * scraper.js — Core Playwright scraping engine (v3 — robust Chrome session reuse)
 *
 * KEY FIX: When Chrome is already running with the user's profile, Playwright's
 * launchPersistentContext fails silently (opens a blank/home session).
 *
 * Solution: Use chromium.launch() with explicit --user-data-dir arg pointing
 * to a COPY of the Chrome profile's Cookies file, so we get real Facebook
 * cookies without needing Chrome to be closed.
 *
 * Alternative approach used here: launch chromium (not Chrome) with the
 * user-data-dir set to the real profile, which works even when Chrome is open
 * because Playwright's bundled Chromium uses a separate process.
 */

'use strict';

require('dotenv').config();

const { chromium } = require('playwright');
const path  = require('path');
const fs    = require('fs-extra');
const { logger, detectChromeUserDataDir, getChromeProfile, sleep } = require('./utils');
const { hasSession, SESSION_DIR } = require('./login');

// ─── Configurable Timeouts ────────────────────────────────────────────────────

const PAGE_LOAD_TIMEOUT = parseInt(process.env.PAGE_LOAD_TIMEOUT, 10) || 90000;
const SCROLL_DELAY      = parseInt(process.env.SCROLL_DELAY, 10)      || 2000;
const MAX_EXPAND_ROUNDS = parseInt(process.env.MAX_EXPAND_ROUNDS, 10) || 60;

// ─── Main Scrape Function ─────────────────────────────────────────────────────

async function scrape(url, onEvent) {
  const emit = (type, message, data = {}) => {
    const payload = { type, message, ...data };
    logger.info(`[scraper] ${message}`);
    if (typeof onEvent === 'function') onEvent(payload);
  };

  const tempProfileDir = path.join(__dirname, '..', 'logs', '_playwright_profile');

  emit('progress', 'Preparing browser session…');

  // Check if we have a saved session from login flow
  const sessionExists = await hasSession();

  if (sessionExists) {
    emit('progress', 'Saved Facebook session found — using it…');
    await fs.ensureDir(tempProfileDir);
  } else {
    // Fall back to copying from Chrome profile
    emit('progress', 'No saved session found — trying Chrome profile…');
    const chromeUserDataDir = detectChromeUserDataDir();
    const chromeProfile     = getChromeProfile();
    const chromeProfileDir  = path.join(chromeUserDataDir, chromeProfile);
    await prepareTempProfile(chromeProfileDir, tempProfileDir, emit);
  }

  let context;

  try {
    emit('progress', 'Launching browser with your Facebook session…');

    // Use launchPersistentContext with the TEMP profile copy
    // This works whether Chrome is open or not
    context = await chromium.launchPersistentContext(tempProfileDir, {
      headless: false,
      // Do NOT set channel:'chrome' — use Playwright's bundled Chromium
      // which can coexist with a running Chrome instance
      viewport: { width: 1400, height: 900 },
      locale: 'en-US',
      timezoneId: 'America/New_York',
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-notifications',
        '--disable-infobars',
        '--disable-dev-shm-usage',
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--start-maximized',
        '--disable-extensions-except=',
      ],
      ignoreDefaultArgs: ['--enable-automation', '--enable-blink-features=AutomationControlled'],
    });

    // If we have a saved session, inject cookies into context
    if (sessionExists) {
      try {
        const savedCookies = await fs.readJson(path.join(SESSION_DIR, 'cookies.json'));
        if (Array.isArray(savedCookies) && savedCookies.length > 0) {
          await context.addCookies(savedCookies);
          emit('progress', `Session cookies loaded (${savedCookies.length} cookies) ✓`);
        }
      } catch (e) {
        logger.warn(`Cookie load error: ${e.message}`);
      }
    }

    const page = await context.newPage();

    // Stealth: mask webdriver fingerprint
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      window.chrome = { runtime: {}, loadTimes: () => {}, csi: () => {} };
      Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
      Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
    });

    // ── Navigate to the post ──────────────────────────────────────────────────
    emit('progress', 'Navigating to Facebook post…');
    try {
      await page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: PAGE_LOAD_TIMEOUT,
      });
    } catch (navErr) {
      logger.warn(`Navigation warning: ${navErr.message}`);
    }

    // Log actual URL after redirect
    const finalUrl = page.url();
    logger.info(`Final URL: ${finalUrl}`);
    emit('progress', `Loaded: ${finalUrl.slice(0, 70)}…`);

    // Wait for React to hydrate
    emit('progress', 'Waiting for Facebook content to fully render…');
    await sleep(6000);

    // ── Dismiss cookie/login popups ───────────────────────────────────────────
    await dismissPopups(page, emit);
    await sleep(1000);

    // ── Check login state ─────────────────────────────────────────────────────
    await checkAndReportLoginState(page, emit);

    // ── Scroll to trigger lazy comment loading ────────────────────────────────
    emit('progress', 'Scrolling to trigger comment loading…');
    await slowInitialScroll(page, emit);

    // ── Expand all comments ───────────────────────────────────────────────────
    await expandAllComments(page, emit);

    // ── Save debug snapshot ───────────────────────────────────────────────────
    await saveSnapshot(page);

    // ── Extract comments ──────────────────────────────────────────────────────
    emit('progress', 'Extracting comments…');
    const comments = await extractComments(page, emit);

    emit('progress', `Done — extracted ${comments.length} comments.`, { count: comments.length });
    return comments;

  } finally {
    if (context) {
      try { await context.close(); } catch (_) {}
    }
    // Clean up temp profile after done
    try { await fs.remove(tempProfileDir); } catch (_) {}
  }
}

// ─── Profile Setup ────────────────────────────────────────────────────────────

/**
 * Copy only the essential Chrome files needed for session reuse:
 * Cookies, Local Storage, and Preferences.
 * This avoids locking conflicts with a running Chrome instance.
 */
async function prepareTempProfile(sourcedir, destDir, emit) {
  await fs.ensureDir(destDir);

  // Files that contain session cookies and storage
  const filesToCopy = [
    'Cookies',
    'Cookies-journal',
    'Local State',
    'Preferences',
    'Secure Preferences',
  ];

  // Directories for web storage (localStorage/sessionStorage)
  const dirsToCopy = [
    'Local Storage',
    'Session Storage',
    'IndexedDB',
    'databases',
  ];

  let copied = 0;
  for (const file of filesToCopy) {
    const src = path.join(sourcedir, file);
    const dst = path.join(destDir, file);
    if (await fs.pathExists(src)) {
      try {
        await fs.copy(src, dst, { overwrite: true });
        copied++;
      } catch (e) {
        logger.warn(`Could not copy ${file}: ${e.message}`);
      }
    }
  }

  for (const dir of dirsToCopy) {
    const src = path.join(sourcedir, dir);
    const dst = path.join(destDir, dir);
    if (await fs.pathExists(src)) {
      try {
        await fs.copy(src, dst, { overwrite: true });
        copied++;
      } catch (e) {
        logger.warn(`Could not copy dir ${dir}: ${e.message}`);
      }
    }
  }

  emit('progress', `Session data prepared (copied ${copied} profile items).`);
  logger.info(`Temp profile ready at ${destDir}`);
}

// ─── Login State Reporting ────────────────────────────────────────────────────

async function checkAndReportLoginState(page, emit) {
  try {
    const url = page.url();
    if (url.includes('/login') || url.includes('checkpoint')) {
      emit('progress', '⚠️ Facebook is showing a login page. Your session may have expired — please log into Facebook in Chrome and try again.');
      return;
    }
    // Check for login form
    const hasLoginForm = await page.locator('input[name="email"]').isVisible({ timeout: 2000 }).catch(() => false);
    if (hasLoginForm) {
      emit('progress', '⚠️ Facebook login form detected — session not loaded. Please make sure you are logged into Facebook in Chrome.');
      return;
    }
    emit('progress', 'Session loaded — proceeding with scrape.');
  } catch (_) {}
}

// ─── Popup Dismissal ──────────────────────────────────────────────────────────

async function dismissPopups(page, emit) {
  const selectors = [
    '[data-cookiebanner="accept_button"]',
    'button[title="Allow all cookies"]',
    'button:has-text("Allow all cookies")',
    'button:has-text("Accept all")',
    'button:has-text("Accept cookies")',
    '[aria-label="Close"]',
    '[aria-label="Dismiss"]',
    'div[aria-label="Decline optional cookies"]',
  ];
  for (const sel of selectors) {
    try {
      const el = page.locator(sel).first();
      if (await el.isVisible({ timeout: 1000 })) {
        await el.click({ timeout: 2000 });
        await sleep(500);
        emit('progress', 'Dismissed popup.');
      }
    } catch (_) {}
  }
}

// ─── Slow Initial Scroll ──────────────────────────────────────────────────────

async function slowInitialScroll(page, emit) {
  try {
    // Scroll in chunks to trigger lazy comment loading
    for (let i = 1; i <= 6; i++) {
      await page.evaluate((fraction) => {
        window.scrollTo({ top: document.body.scrollHeight * fraction, behavior: 'smooth' });
      }, i / 6);
      await sleep(1200);
    }
    await sleep(2000);

    // Try to find and scroll to the comments section
    await page.evaluate(() => {
      const targets = [
        document.querySelector('[aria-label="Leave a comment"]'),
        document.querySelector('[placeholder*="comment" i]'),
        document.querySelector('div[role="feed"]'),
        document.querySelector('[data-testid="UFI2CommentsList/root_depth_0"]'),
      ].filter(Boolean);

      if (targets.length > 0) {
        targets[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
    await sleep(2000);
    emit('progress', 'Page scrolled — comments should be visible in the browser.');
  } catch (e) {
    logger.warn(`Scroll error: ${e.message}`);
  }
}

// ─── Comment Expansion ────────────────────────────────────────────────────────

async function expandAllComments(page, emit) {
  let round = 0;
  let totalClicked = 0;
  let zeroRounds = 0;

  while (round < MAX_EXPAND_ROUNDS && zeroRounds < 3) {
    round++;

    // Scroll to bottom first to load more
    await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }));
    await sleep(1500);

    const clicked = await clickExpandButtons(page);
    if (clicked > 0) {
      totalClicked += clicked;
      zeroRounds = 0;
      emit('progress', `Expanding comments… round ${round}, ${totalClicked} total clicks`);
      await sleep(1200);
    } else {
      zeroRounds++;
    }
  }
  emit('progress', `Expansion done — ${totalClicked} expand buttons clicked over ${round} rounds.`);
}

async function clickExpandButtons(page) {
  let clicked = 0;

  try {
    const allButtons = await page.locator('[role="button"]').all();
    for (const btn of allButtons) {
      try {
        if (!(await btn.isVisible({ timeout: 400 }))) continue;
        const text = ((await btn.textContent({ timeout: 400 })) || '').trim();
        if (!text) continue;

        const isExpand =
          /view\s+\d*\s*more\s+comment/i.test(text) ||
          /view\s+previous/i.test(text)              ||
          /view\s+\d*\s*more\s+repl/i.test(text)    ||
          /see\s+more\s+comment/i.test(text)         ||
          /see\s+more\s+repl/i.test(text)            ||
          /\d+\s+comment/i.test(text)                ||
          /\d+\s+repl/i.test(text)                   ||
          /load\s+more/i.test(text)                  ||
          (/see\s+more/i.test(text) && text.length < 30);

        if (isExpand) {
          await btn.scrollIntoViewIfNeeded({ timeout: 2000 });
          await sleep(200);
          await btn.click({ timeout: 4000 });
          clicked++;
          await sleep(500);
        }
      } catch (_) {}
    }
  } catch (_) {}

  return clicked;
}

// ─── Debug Snapshot ───────────────────────────────────────────────────────────

async function saveSnapshot(page) {
  try {
    const debugFile = path.join(__dirname, '..', 'logs', 'last_page_snapshot.html');
    await fs.ensureDir(path.dirname(debugFile));
    const html = await page.content();
    await fs.writeFile(debugFile, html, 'utf8');
    logger.info(`Snapshot saved (${(html.length / 1024).toFixed(0)} KB) — role=article count in snapshot: ${(html.match(/role="article"/g) || []).length}`);
  } catch (e) {
    logger.warn(`Snapshot save failed: ${e.message}`);
  }
}

// ─── Comment Extraction ───────────────────────────────────────────────────────

async function extractComments(page, emit) {
  const result = await page.evaluate(() => {
    const seen    = new Set();
    const results = [];

    function addComment(obj) {
      const username = (obj.username || '').trim();
      const comment  = (obj.comment  || '').trim();
      if (!comment || comment.length < 2) return;
      const key = `${username}::${comment.slice(0, 100)}`;
      if (seen.has(key)) return;
      seen.add(key);
      results.push({ username, comment, time: (obj.time || '').trim(), profileUrl: (obj.profileUrl || '').trim() });
    }

    function getText(el) {
      return el ? (el.innerText || el.textContent || '').trim() : '';
    }

    function getProfileUrl(el) {
      if (!el) return '';
      const anchors = el.querySelectorAll('a[href]');
      for (const a of anchors) {
        const href = a.href || '';
        if (!href || href.includes('javascript:') || href.includes('#')) continue;
        try {
          const u = new URL(href);
          if (!['facebook.com', 'www.facebook.com'].includes(u.hostname)) continue;
          if (u.pathname === '/profile.php') {
            return `https://www.facebook.com/profile.php?id=${u.searchParams.get('id')}`;
          }
          const p = u.pathname.replace(/\/$/, '');
          if (p && p !== '' && !p.includes('/posts/') && !p.includes('/photos/') && !p.includes('/videos/')) {
            return `https://www.facebook.com${p}`;
          }
        } catch (_) {}
      }
      return '';
    }

    function getTime(el) {
      if (!el) return '';
      // abbr with utime (old FB)
      const abbr = el.querySelector('abbr[data-utime]');
      if (abbr) return abbr.getAttribute('title') || abbr.getAttribute('data-tooltip-content') || getText(abbr);
      // a with aria-label containing time info
      for (const a of el.querySelectorAll('a[aria-label]')) {
        const label = a.getAttribute('aria-label') || '';
        if (/\d/.test(label) && /(minute|hour|day|week|month|year|ago|yesterday|just now|january|february|march|april|may|june|july|august|september|october|november|december)/i.test(label)) {
          return label;
        }
      }
      // time element
      const timeEl = el.querySelector('time');
      if (timeEl) return timeEl.getAttribute('datetime') || getText(timeEl);
      // short relative time spans (e.g. "2h", "5m", "Just now")
      for (const span of el.querySelectorAll('span, a')) {
        const t = getText(span);
        if (/^(\d+[smhdw]|just now|yesterday|\d+\s+(second|minute|hour|day|week|month|year)s?\s+ago)$/i.test(t)) return t;
      }
      return '';
    }

    // ── STRATEGY A: role="article" (primary — new FB layout) ─────────────────
    const articles = document.querySelectorAll('[role="article"]');
    articles.forEach((article) => {
      // Get the largest text block — that's usually the comment body
      const textDivs = Array.from(article.querySelectorAll('div[dir="auto"], span[dir="auto"]'));
      const texts = textDivs.map(el => getText(el)).filter(t => t.length > 1);
      if (texts.length === 0) return;

      // Sort by length; longest is usually the comment
      texts.sort((a, b) => b.length - a.length);
      const commentText = texts[0];

      // Username: first meaningful anchor text
      let username = '';
      for (const a of article.querySelectorAll('a[role="link"], a[href]')) {
        const t = getText(a);
        if (t && t.length > 0 && t.length < 100 && !/^\d+$/.test(t) && !/^(Like|Reply|Share|See more|More)$/i.test(t)) {
          username = t;
          break;
        }
      }

      addComment({ username, comment: commentText, time: getTime(article), profileUrl: getProfileUrl(article) });
    });

    // ── STRATEGY B: ul > li comment items ────────────────────────────────────
    document.querySelectorAll('ul > li').forEach((li) => {
      const textDivs = Array.from(li.querySelectorAll('div[dir="auto"], span[dir="auto"]'));
      const texts = textDivs.map(el => getText(el)).filter(t => t.length > 1);
      if (!texts.length) return;
      texts.sort((a, b) => b.length - a.length);

      let username = '';
      for (const a of li.querySelectorAll('a')) {
        const t = getText(a);
        if (t && t.length > 0 && t.length < 100) { username = t; break; }
      }
      addComment({ username, comment: texts[0], time: getTime(li), profileUrl: getProfileUrl(li) });
    });

    // ── STRATEGY C: aria-label "Comment by" or "Reply by" ────────────────────
    document.querySelectorAll('[aria-label]').forEach((el) => {
      const label = el.getAttribute('aria-label') || '';
      if (!/^(comment|reply)\s+by\b/i.test(label)) return;
      const username = label.replace(/^(comment|reply)\s+by\s+/i, '').split(',')[0].trim();
      const textDivs = Array.from(el.querySelectorAll('div[dir="auto"], span[dir="auto"]'));
      const texts = textDivs.map(e => getText(e)).filter(t => t.length > 1);
      texts.sort((a, b) => b.length - a.length);
      if (!texts.length) return;
      addComment({ username, comment: texts[0], time: getTime(el), profileUrl: getProfileUrl(el) });
    });

    // ── STRATEGY D: Generic fallback — any div[dir="auto"] near a profile link ─
    if (results.length === 0) {
      const textBlocks = document.querySelectorAll('div[dir="auto"]');
      textBlocks.forEach((block) => {
        const text = getText(block);
        if (!text || text.length < 3 || text.length > 2000) return;
        // Walk up 5 levels to find a container with a profile link
        let container = block.parentElement;
        for (let depth = 0; depth < 5 && container; depth++) {
          const links = Array.from(container.querySelectorAll('a[href*="facebook.com"], a[href^="/"]'));
          if (links.length > 0) {
            let username = '';
            for (const a of links) {
              const t = getText(a);
              if (t && t.length > 0 && t.length < 100) { username = t; break; }
            }
            addComment({ username, comment: text, time: getTime(container), profileUrl: getProfileUrl(container) });
            break;
          }
          container = container.parentElement;
        }
      });
    }

    return {
      comments: results,
      debug: {
        articleCount:   articles.length,
        dirAutoCount:   document.querySelectorAll('div[dir="auto"]').length,
        totalStrategies: results.length,
        pageTitle:      document.title,
        pageUrl:        window.location.href,
      },
    };
  });

  logger.info(`Extraction: articles=${result.debug.articleCount}, dir=auto=${result.debug.dirAutoCount}, found=${result.comments.length}, page="${result.debug.pageTitle}", url=${result.debug.pageUrl}`);
  emit('progress', `Extracted ${result.comments.length} comments. (${result.debug.articleCount} articles, ${result.debug.dirAutoCount} text blocks found on page)`);

  return result.comments.filter(c => c.comment && c.comment.length > 0);
}

module.exports = { scrape };
