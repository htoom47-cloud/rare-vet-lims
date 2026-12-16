const { query, getClient } = require('../config/database');
const { persistLocalFile, createReadStream } = require('../config/storage');
const { AppError } = require('../middleware/errorHandler');
const { uuidv4 } = require('../utils/uuid');
const { logBillingAudit } = require('../utils/billing-audit');
const { getDailyFullSummary } = require('./accounting.service');
const { generateClosingPDF } = require('../utils/closing-pdf');
const { labDay } = require('../utils/accounting-time');
const env = require('../config/env');
const path = require('path');

const isDayClosed = async (date, client) => {
  const day = date || labDay();
  const q = client ? client.query.bind(client) : query;
  const result = await q(
    `SELECT id, status FROM daily_closings WHERE closing_date = $1::date AND status = 'closed'`,
    [day]
  );
  return !!result.rows[0];
};

const assertDayOpen = async (date, client) => {
  if (await isDayClosed(date, client)) {
    throw new AppError('This day is closed. Contact a manager to reopen.', 403, 'DAY_CLOSED');
  }
};

const getClosing = async (date) => {
  const day = date || labDay();
  const result = await query(
    `SELECT dc.*, u.full_name AS closed_by_name, ru.full_name AS reopened_by_name
     FROM daily_closings dc
     LEFT JOIN users u ON dc.closed_by = u.id
     LEFT JOIN users ru ON dc.reopened_by = ru.id
     WHERE dc.closing_date = $1::date
     ORDER BY dc.created_at DESC LIMIT 1`,
    [day]
  );
  const summary = await getDailyFullSummary(day);
  return { closing: result.rows[0] || null, summary, is_closed: await isDayClosed(day) };
};

const listClosings = async (limit = 30) => {
  const result = await query(
    `SELECT dc.*, u.full_name AS closed_by_name
     FROM daily_closings dc
     LEFT JOIN users u ON dc.closed_by = u.id
     ORDER BY dc.closing_date DESC
     LIMIT $1`,
    [limit]
  );
  return result.rows;
};

const persistClosingPdf = async (summary, closingNumber) => {
  const pdfDir = path.join(env.storage.path, 'closings');
  const pdf = await generateClosingPDF(summary, closingNumber, pdfDir);
  return persistLocalFile(pdf.filePath, 'closings', pdf.filename);
};

const closeDay = async (date, userId, req) => {
  const day = date || labDay();
  const client = await getClient();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`lims-closing:${day}`]);
    const existing = await client.query(
      `SELECT id FROM daily_closings WHERE closing_date = $1::date AND status = 'closed' FOR UPDATE`,
      [day]
    );
    if (existing.rows[0]) throw new AppError('Day already closed', 409, 'ALREADY_CLOSED');

    const summary = await getDailyFullSummary(day, client);
    const countResult = await client.query(
      'SELECT COUNT(*) FROM daily_closings WHERE closing_date = $1::date',
      [day]
    );
    const closingNumber = `CLOSING-${day.replace(/-/g, '')}-${String(Number(countResult.rows[0].count) + 1).padStart(3, '0')}`;
    const id = uuidv4();
    const saved = await persistClosingPdf(summary, closingNumber);

    const result = await client.query(
      `INSERT INTO daily_closings (id, closing_number, closing_date, totals, status, closed_by, closed_at, pdf_url)
       VALUES ($1, $2, $3::date, $4, 'closed', $5, NOW(), $6) RETURNING *`,
      [id, closingNumber, day, JSON.stringify(summary), userId, saved.url]
    );

    await logBillingAudit({
      userId,
      action: 'close_day',
      entityType: 'daily_closing',
      entityId: id,
      newValues: { closing_number: closingNumber, date: day, totals: summary },
      req,
      client,
    });

    await client.query('COMMIT');
    return result.rows[0];
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
};

const reopenDay = async (date, userId, req) => {
  const day = date || labDay();
  const client = await getClient();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`lims-closing:${day}`]);
    const existing = await client.query(
      `SELECT * FROM daily_closings
       WHERE closing_date = $1::date AND status = 'closed'
       ORDER BY created_at DESC
       FOR UPDATE`,
      [day]
    );
    if (!existing.rows[0]) throw new AppError('No closed day found for this date', 404, 'NOT_FOUND');

    const result = await client.query(
      `UPDATE daily_closings
       SET status = 'reopened', reopened_by = $1, reopened_at = NOW()
       WHERE closing_date = $2::date AND status = 'closed'
       RETURNING *`,
      [userId, day]
    );

    await logBillingAudit({
      userId,
      action: 'reopen_day',
      entityType: 'daily_closing',
      entityId: existing.rows[0].id,
      oldValues: {
        status: 'closed',
        closing_number: existing.rows[0].closing_number,
        reopened_rows: result.rowCount,
      },
      newValues: { status: 'reopened', date: day },
      req,
      client,
    });

    await client.query('COMMIT');
    return result.rows[0];
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
};

const openClosingStream = async (row) => {
  if (row.pdf_url) {
    try {
      return { stream: await createReadStream(row.pdf_url), filename: row.pdf_url.split('/').pop() };
    } catch {
      /* regenerate from the stored snapshot */
    }
  }
  const summary = typeof row.totals === 'string' ? JSON.parse(row.totals) : (row.totals || {});
  const saved = await persistClosingPdf(summary, row.closing_number);
  await query('UPDATE daily_closings SET pdf_url = $1 WHERE id = $2', [saved.url, row.id]);
  return { stream: await createReadStream(saved.url), filename: saved.filename };
};

const serveClosingPdf = async (id, res) => {
  const result = await query('SELECT * FROM daily_closings WHERE id = $1', [id]);
  if (!result.rows[0]) throw new AppError('Closing PDF not found', 404, 'NOT_FOUND');
  const { stream, filename } = await openClosingStream(result.rows[0]);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  await new Promise((resolve, reject) => {
    stream.on('error', reject);
    stream.on('end', resolve);
    stream.pipe(res);
  });
};

module.exports = {
  isDayClosed,
  assertDayOpen,
  getClosing,
  listClosings,
  closeDay,
  reopenDay,
  serveClosingPdf,
};
