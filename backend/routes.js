/**
 * routes.js — Express route definitions.
 *
 * POST /scrape          — Validates URL, runs scraper, streams progress via SSE
 * GET  /download/:fn    — Securely serves generated CSV files
 * GET  /session-status  — Check if a saved Facebook session exists
 * POST /login           — Open browser for Facebook login, save session (SSE)
 * DELETE /logout        — Clear saved session
 */

'use strict';

const express  = require('express');
const path     = require('path');
const fs       = require('fs-extra');
const { v4: uuidv4 } = require('uuid');

const { validateFacebookUrl, generateTimestampedFilename, sanitizeFilename, logger } = require('./utils');
const { scrape }        = require('./scraper');
const { exportToCsv, DOWNLOADS_DIR } = require('./csvExporter');
const { hasSession, clearSession, loginWithBrowser } = require('./login');

const router = express.Router();

// ─── In-memory job store (simple for single-user tool) ───────────────────────
// Maps jobId -> { status, filename, totalComments, error }
const jobs = new Map();

// ─── POST /scrape ─────────────────────────────────────────────────────────────

/**
 * Accepts a Facebook URL, validates it, then streams Server-Sent Events (SSE)
 * with real-time progress until the scrape is complete.
 *
 * SSE event types:
 *   { type: 'progress', message: '...' }
 *   { type: 'count',    message: '...', count: N }
 *   { type: 'done',     message: '...', totalComments: N, filename: '...' }
 *   { type: 'error',    message: '...' }
 */
router.post('/scrape', async (req, res) => {
  const { url } = req.body || {};

  // ── Validate ──────────────────────────────────────────────────────────────
  const validation = validateFacebookUrl(url);
  if (!validation.valid) {
    return res.status(400).json({ success: false, error: validation.reason });
  }

  const jobId = uuidv4();
  logger.info(`New scrape job ${jobId} for URL: ${url}`);

  // ── Set up SSE stream ─────────────────────────────────────────────────────
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // Disable nginx buffering if present
  res.flushHeaders();

  const sendEvent = (data) => {
    try {
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    } catch (_) {}
  };

  // Heartbeat to keep connection alive during long scrapes
  const heartbeat = setInterval(() => {
    try { res.write(': heartbeat\n\n'); } catch (_) {}
  }, 15000);

  const cleanup = () => clearInterval(heartbeat);

  // ── Run Scrape ────────────────────────────────────────────────────────────
  try {
    sendEvent({ type: 'progress', message: 'Starting scrape job…' });

    const comments = await scrape(validation.url, (event) => {
      sendEvent(event);
    });

    if (comments.length === 0) {
      cleanup();
      sendEvent({
        type: 'error',
        message:
          'No comments found. Possible reasons:\n' +
          '1. The post is private or restricted\n' +
          '2. Comments are disabled\n' +
          '3. You are not logged into Facebook in Chrome\n' +
          '4. Facebook blocked the scrape\n\n' +
          'Check logs/last_page_snapshot.html (saved automatically) to inspect what the browser saw.',
      });
      return res.end();
    }

    // ── Export CSV ────────────────────────────────────────────────────────
    sendEvent({ type: 'progress', message: 'Generating CSV file…' });

    const filename = generateTimestampedFilename();
    await exportToCsv(comments, filename);

    jobs.set(jobId, { status: 'done', filename, totalComments: comments.length });

    sendEvent({
      type: 'done',
      message: `Done! Exported ${comments.length} comments.`,
      totalComments: comments.length,
      filename,
    });

    logger.info(`Job ${jobId} complete — ${comments.length} comments → ${filename}`);

  } catch (err) {
    logger.error(`Job ${jobId} failed: ${err.message}`);
    jobs.set(jobId, { status: 'error', error: err.message });

    const friendly = friendlyError(err);
    sendEvent({ type: 'error', message: friendly });
  } finally {
    cleanup();
    res.end();
  }
});

// ─── GET /download/:filename ──────────────────────────────────────────────────

router.get('/download/:filename', async (req, res) => {
  const raw      = req.params.filename;
  const filename = sanitizeFilename(raw);

  if (!filename.endsWith('.csv')) {
    return res.status(400).json({ success: false, error: 'Invalid file type.' });
  }

  const filePath = path.join(DOWNLOADS_DIR, filename);

  try {
    const exists = await fs.pathExists(filePath);
    if (!exists) {
      return res.status(404).json({ success: false, error: 'File not found.' });
    }

    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.sendFile(filePath);

    logger.info(`Served download: ${filename}`);
  } catch (err) {
    logger.error(`Download error: ${err.message}`);
    res.status(500).json({ success: false, error: 'Could not serve file.' });
  }
});

// ─── GET /status/:jobId (polling fallback) ────────────────────────────────────

router.get('/status/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) {
    return res.status(404).json({ success: false, error: 'Job not found.' });
  }
  res.json({ success: true, ...job });
});

// ─── GET /session-status ─────────────────────────────────────────────────────

router.get('/session-status', async (req, res) => {
  const active = await hasSession();
  res.json({ success: true, loggedIn: active });
});

// ─── POST /login — Open browser for FB login, stream SSE progress ─────────────

router.post('/login', async (req, res) => {
  // Set up SSE
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const send = (data) => {
    try { res.write(`data: ${JSON.stringify(data)}\n\n`); } catch (_) {}
  };

  const heartbeat = setInterval(() => {
    try { res.write(': heartbeat\n\n'); } catch (_) {}
  }, 10000);

  try {
    await loginWithBrowser((event) => send(event));
  } catch (err) {
    logger.error(`Login error: ${err.message}`);
    send({ type: 'error', message: err.message || 'Login failed. Please try again.' });
  } finally {
    clearInterval(heartbeat);
    res.end();
  }
});

// ─── DELETE /logout — Clear saved session ────────────────────────────────────

router.delete('/logout', async (req, res) => {
  try {
    await clearSession();
    res.json({ success: true, message: 'Session cleared. You are now logged out.' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── Error Humanizer ──────────────────────────────────────────────────────────

function friendlyError(err) {
  const msg = (err.message || '').toLowerCase();

  if (msg.includes('timeout'))
    return 'The page took too long to load. Facebook may be slow or the URL may be invalid.';

  if (msg.includes('net::err') || msg.includes('network'))
    return 'Network error — please check your internet connection.';

  if (msg.includes('chrome') || msg.includes('executable') || msg.includes('launchpersistentcontext') || msg.includes('existing browser session'))
    return 'Could not open browser. Please close Google Chrome completely and try again, or use the Login button to create a saved session.';

  if (msg.includes('profile') || msg.includes('user data'))
    return 'Chrome profile not found. Use the Login button to create a saved session instead.';

  if (msg.includes('login') || msg.includes('not logged'))
    return 'Not logged into Facebook. Please click the Login to Facebook button first.';

  if (msg.includes('private') || msg.includes('permission'))
    return 'This post appears to be private or restricted.';

  if (msg.includes('csv') || msg.includes('export'))
    return 'Failed to generate the CSV file. Please check disk space and permissions.';

  return `An unexpected error occurred: ${err.message}`;
}

module.exports = router;
