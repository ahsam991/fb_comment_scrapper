/**
 * utils.js — Shared utilities: URL validation, logging, filename generation, OS detection
 */

const fs = require('fs-extra');
const path = require('path');
const os = require('os');

// ─── Logging ──────────────────────────────────────────────────────────────────

const LOG_DIR = path.join(__dirname, '..', 'logs');
const LOG_FILE = path.join(LOG_DIR, 'app.log');

async function ensureLogDir() {
  await fs.ensureDir(LOG_DIR);
}

function formatLogLine(level, message) {
  const ts = new Date().toISOString();
  return `[${ts}] [${level.toUpperCase()}] ${message}`;
}

async function logger(message, level = 'info') {
  const line = formatLogLine(level, message);
  console.log(line);
  try {
    await ensureLogDir();
    await fs.appendFile(LOG_FILE, line + '\n', 'utf8');
  } catch (err) {
    console.error('Logger write error:', err.message);
  }
}

logger.info  = (msg) => logger(msg, 'info');
logger.warn  = (msg) => logger(msg, 'warn');
logger.error = (msg) => logger(msg, 'error');

// ─── URL Validation ───────────────────────────────────────────────────────────

const ALLOWED_HOSTS = [
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'web.facebook.com',
  'fb.watch',
  'www.fb.watch',
];

function validateFacebookUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { valid: false, reason: 'URL is required.' };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, reason: 'Invalid URL format. Please enter a complete URL starting with https://.' };
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { valid: false, reason: 'URL must use HTTP or HTTPS protocol.' };
  }

  const hostname = parsed.hostname.toLowerCase();
  const isAllowed = ALLOWED_HOSTS.some(
    (allowed) => hostname === allowed || hostname.endsWith('.' + allowed)
  );

  if (!isAllowed) {
    return {
      valid: false,
      reason: `Only Facebook URLs are allowed (facebook.com, m.facebook.com, fb.watch). Got: ${hostname}`,
    };
  }

  return { valid: true, url: parsed.href };
}

// ─── Filename Generation ──────────────────────────────────────────────────────

function generateTimestampedFilename() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const YYYY = now.getFullYear();
  const MM   = pad(now.getMonth() + 1);
  const DD   = pad(now.getDate());
  const HH   = pad(now.getHours());
  const mm   = pad(now.getMinutes());
  const SS   = pad(now.getSeconds());
  return `facebook_comments_${YYYY}${MM}${DD}_${HH}${mm}${SS}.csv`;
}

function sanitizeFilename(filename) {
  // Strip path traversal and dangerous characters
  return path.basename(filename).replace(/[^a-zA-Z0-9_\-\.]/g, '_');
}

// ─── Chrome Profile Detection ─────────────────────────────────────────────────

function detectChromeUserDataDir() {
  // Allow override from .env
  if (process.env.CHROME_USER_DATA_DIR && process.env.CHROME_USER_DATA_DIR.trim()) {
    return process.env.CHROME_USER_DATA_DIR.trim();
  }

  const platform = os.platform();

  if (platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'Google', 'Chrome', 'User Data');
  }

  if (platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome');
  }

  // Linux
  return path.join(os.homedir(), '.config', 'google-chrome');
}

function getChromeProfile() {
  return process.env.CHROME_PROFILE || 'Default';
}

// ─── Misc Helpers ─────────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function truncate(str, len = 80) {
  if (!str) return '';
  return str.length > len ? str.slice(0, len) + '…' : str;
}

module.exports = {
  logger,
  validateFacebookUrl,
  generateTimestampedFilename,
  sanitizeFilename,
  detectChromeUserDataDir,
  getChromeProfile,
  sleep,
  truncate,
};
