/**
 * csvExporter.js — Exports comment records to a UTF-8 CSV file using csv-writer.
 * Handles proper escaping of commas, quotes, emojis, and multiline text.
 */

const { createObjectCsvWriter } = require('csv-writer');
const path = require('path');
const fs = require('fs-extra');
const { logger } = require('./utils');

const DOWNLOADS_DIR = path.join(__dirname, '..', 'downloads');

/**
 * Export an array of comment objects to a CSV file.
 *
 * @param {Array<{time: string, username: string, comment: string, profileUrl: string}>} comments
 * @param {string} filename  — e.g. "facebook_comments_20260630_125600.csv"
 * @returns {Promise<string>} absolute path to the generated file
 */
async function exportToCsv(comments, filename) {
  await fs.ensureDir(DOWNLOADS_DIR);

  const filePath = path.join(DOWNLOADS_DIR, filename);

  // Write UTF-8 BOM so Excel opens it correctly
  await fs.writeFile(filePath, '\uFEFF', { encoding: 'utf8' });

  const csvWriter = createObjectCsvWriter({
    path: filePath,
    header: [
      { id: 'time',       title: 'Time' },
      { id: 'username',   title: 'Username' },
      { id: 'comment',    title: 'Comment' },
      { id: 'profileUrl', title: 'Profile URL' },
    ],
    append: true,   // append after BOM
    encoding: 'utf8',
  });

  // Sanitize records — ensure every field is a clean string
  const records = comments.map((c) => ({
    time:       cleanField(c.time),
    username:   cleanField(c.username),
    comment:    cleanField(c.comment),
    profileUrl: cleanField(c.profileUrl),
  }));

  await csvWriter.writeRecords(records);

  const stats = await fs.stat(filePath);
  await logger.info(`CSV exported: ${filename} (${records.length} records, ${(stats.size / 1024).toFixed(1)} KB)`);

  return filePath;
}

/**
 * Normalize a field value:
 * - Convert null/undefined to empty string
 * - Trim whitespace
 * - Collapse internal newlines to a space (CSV-safe)
 */
function cleanField(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .trim()
    .replace(/\r\n/g, ' ')
    .replace(/\n/g, ' ')
    .replace(/\r/g, ' ');
}

module.exports = { exportToCsv, DOWNLOADS_DIR };
