/**
 * login.js — Facebook login session manager.
 *
 * Opens a visible browser window so the user can log into Facebook manually.
 * Saves the session (Cookies + Local Storage) to a persistent `session/`
 * directory so subsequent scrapes reuse it — no Chrome required, no re-login.
 */

'use strict';

require('dotenv').config();

const { chromium } = require('playwright');
const path  = require('path');
const fs    = require('fs-extra');
const { logger, sleep } = require('./utils');

const SESSION_DIR = path.join(__dirname, '..', 'session');
const FB_HOME     = 'https://www.facebook.com/';
const FB_LOGIN    = 'https://www.facebook.com/login/';

// ─── Session Check ────────────────────────────────────────────────────────────

/**
 * Returns true if a saved session exists and appears valid (has cookies file).
 */
async function hasSession() {
  const cookiesFile = path.join(SESSION_DIR, 'cookies.json');
  return fs.pathExists(cookiesFile);
}

/**
 * Load saved cookies from session/ into a Playwright browser context.
 */
async function loadSession(context) {
  const cookiesFile = path.join(SESSION_DIR, 'cookies.json');
  if (await fs.pathExists(cookiesFile)) {
    const cookies = await fs.readJson(cookiesFile);
    if (Array.isArray(cookies) && cookies.length > 0) {
      await context.addCookies(cookies);
      logger.info(`Session loaded — ${cookies.length} cookies restored.`);
      return true;
    }
  }
  return false;
}

/**
 * Save cookies from a Playwright browser context to session/.
 */
async function saveSession(context) {
  await fs.ensureDir(SESSION_DIR);
  const cookies = await context.cookies();
  const fbCookies = cookies.filter(c =>
    c.domain && (c.domain.includes('facebook.com') || c.domain.includes('fbcdn.net'))
  );
  await fs.writeJson(path.join(SESSION_DIR, 'cookies.json'), fbCookies, { spaces: 2 });
  logger.info(`Session saved — ${fbCookies.length} Facebook cookies stored.`);
}

/**
 * Delete saved session (logout).
 */
async function clearSession() {
  await fs.remove(SESSION_DIR);
  logger.info('Session cleared.');
}

// ─── Login Flow ───────────────────────────────────────────────────────────────

/**
 * Open a visible browser window, navigate to Facebook login, and wait for the
 * user to log in. Streams progress via onEvent callback (same pattern as scraper).
 * On successful login, saves cookies to session/ for future scrapes.
 *
 * @param {Function} onEvent — progress callback
 */
async function loginWithBrowser(onEvent) {
  const emit = (type, message, data = {}) => {
    logger.info(`[login] ${message}`);
    if (typeof onEvent === 'function') onEvent({ type, message, ...data });
  };

  emit('progress', 'Opening browser for Facebook login…');

  // Use a temp dir for this login session
  const tempDir = path.join(__dirname, '..', 'logs', '_login_profile');
  await fs.ensureDir(tempDir);

  // If we already have a saved session, pre-load it into the temp dir
  const cookiesFile = path.join(SESSION_DIR, 'cookies.json');
  let context;

  try {
    context = await chromium.launchPersistentContext(tempDir, {
      headless: false,
      viewport: { width: 1200, height: 750 },
      locale: 'en-US',
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-notifications',
        '--disable-infobars',
        '--start-maximized',
      ],
      ignoreDefaultArgs: ['--enable-automation'],
    });

    const page = await context.newPage();

    // Mask webdriver
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      window.chrome = { runtime: {} };
    });

    // If existing session cookies, load them first
    if (await fs.pathExists(cookiesFile)) {
      try {
        const savedCookies = await fs.readJson(cookiesFile);
        if (savedCookies.length > 0) {
          await context.addCookies(savedCookies);
          emit('progress', 'Existing session detected — checking if still valid…');
        }
      } catch (_) {}
    }

    emit('progress', 'Opening Facebook — please log in if prompted…');
    await page.goto(FB_HOME, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(3000);

    const currentUrl = page.url();

    // If already logged in (not on login page)
    if (!currentUrl.includes('/login') && !currentUrl.includes('checkpoint')) {
      emit('progress', 'Already logged in! Saving session…');
      await saveSession(context);
      emit('done', 'You are already logged into Facebook. Session saved!');
      return;
    }

    // Navigate to login page if needed
    if (!currentUrl.includes('/login')) {
      await page.goto(FB_LOGIN, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await sleep(2000);
    }

    emit('progress', '📋 A browser window has opened. Please enter your Facebook credentials and click Log In.');
    emit('progress', 'Waiting for you to complete login… (you have up to 3 minutes)');

    // Wait for the user to log in — detect when URL moves away from login/checkpoint
    const LOGIN_WAIT_MS  = 3 * 60 * 1000; // 3 minutes
    const POLL_INTERVAL  = 1500;
    const start = Date.now();
    let loggedIn = false;

    while (Date.now() - start < LOGIN_WAIT_MS) {
      await sleep(POLL_INTERVAL);

      const url = page.url();
      const hasLoginForm = await page.locator('input[name="email"]').isVisible({ timeout: 500 }).catch(() => false);

      // Success: user is on feed or profile page
      if (
        !url.includes('/login')     &&
        !url.includes('checkpoint') &&
        !url.includes('/recover')   &&
        !hasLoginForm
      ) {
        loggedIn = true;
        break;
      }

      // Still on checkpoint/2FA — let user handle it
      if (url.includes('checkpoint')) {
        emit('progress', '🔐 Two-factor authentication required — please complete it in the browser.');
      }
    }

    if (!loggedIn) {
      throw new Error('Login timed out. Please try again and log in within 3 minutes.');
    }

    emit('progress', 'Login detected! Saving your session…');
    await sleep(2000); // Let FB set all cookies

    await saveSession(context);

    emit('done', 'Successfully logged into Facebook! Your session is saved — you can now scrape any public post without logging in again.');
    logger.info('Facebook login complete — session saved to session/');

  } finally {
    if (context) {
      try { await context.close(); } catch (_) {}
    }
    try { await fs.remove(tempDir); } catch (_) {}
  }
}

module.exports = { hasSession, loadSession, saveSession, clearSession, loginWithBrowser, SESSION_DIR };
