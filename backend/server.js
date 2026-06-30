/**
 * server.js — Express application entry point.
 *
 * Serves the frontend as static files, mounts API routes,
 * and provides global error handling.
 */

'use strict';

require('dotenv').config();

const express  = require('express');
const cors     = require('cors');
const path     = require('path');
const fs       = require('fs-extra');
const { logger } = require('./utils');
const routes   = require('./routes');

const app  = express();
const PORT = parseInt(process.env.PORT, 10) || 3000;

// ─── Ensure required directories exist ───────────────────────────────────────
(async () => {
  await fs.ensureDir(path.join(__dirname, '..', 'downloads'));
  await fs.ensureDir(path.join(__dirname, '..', 'logs'));
})();

// ─── Middleware ───────────────────────────────────────────────────────────────

app.use(cors({
  origin: [`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`],
  methods: ['GET', 'POST'],
}));

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// Serve frontend static files
app.use(express.static(path.join(__dirname, '..', 'frontend')));

// ─── API Routes ───────────────────────────────────────────────────────────────

app.use('/api', routes);

// Legacy non-prefixed routes for convenience
app.use('/', routes);

// ─── SPA Fallback ─────────────────────────────────────────────────────────────

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'frontend', 'index.html'));
});

// ─── Global Error Handler ─────────────────────────────────────────────────────

app.use((err, req, res, _next) => {
  logger.error(`Unhandled error: ${err.message}`);
  res.status(500).json({
    success: false,
    error: 'An internal server error occurred.',
  });
});

// ─── Start ────────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  logger.info('─────────────────────────────────────────────');
  logger.info(`  Facebook Comment Scraper — Server Started`);
  logger.info(`  URL: http://localhost:${PORT}`);
  logger.info('─────────────────────────────────────────────');
});

module.exports = app;
