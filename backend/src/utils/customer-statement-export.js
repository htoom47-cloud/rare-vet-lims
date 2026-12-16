/**
 * PDF and Excel for a statement view already built from getCustomerStatement.
 * Does not calculate what the customer owes.
 */
const PDFDocument = require('pdfkit');
const { registerPdfFonts, arLine, drawEn } = require('./pdf-arabic');

const drawArabic = (doc, text, x, y, width, { size = 8, bold = false, color = '#4A3728' } = {}) => {
  const shaped = arLine(text);
  if (!shaped) return;
  doc.font(bold ? 'ArB' : 'Ar').fontSize(size).fillColor(color);
  doc.text(shaped, x, y, { width, align: 'right', lineBreak: false, ellipsis: true });
};

const sar = (value) => Number(value || 0).toFixed(2);

const renderStatementPdf = (view, { customerName = '' } = {}) => new Promise((resolve, reject) => {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 32 });
  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  doc.on('end', () => resolve(Buffer.concat(chunks)));
  doc.on('error', reject);
  registerPdfFonts(doc);

  const left = 32;
  const width = 778;
  drawArabic(doc, 'كشف حساب', left, 36, width, { size: 16, bold: true, color: '#5B3A29' });
  drawArabic(doc, customerName || 'عميل', left, 58, width, { size: 12, color: '#5B3A29' });
  if (view.period?.label) {
    drawArabic(doc, view.period.label, left, 76, width, { size: 9, color: '#6b5344' });
  }

  const summary = view.summary || {};
  const summaryLine = [
    `الفواتير ${sar(summary.total_invoiced)}`,
    `المدفوعات ${sar(summary.total_paid)}`,
    `الإشعارات ${sar(summary.total_credited)}`,
    `المستحق ${sar(summary.balance_due)}`,
    `الرصيد الدائن ${sar(summary.store_credit_balance)}`,
  ].join('   ');
  drawArabic(doc, summaryLine, left, 96, width, { size: 8, color: '#4A3728' });

  const columns = [
    { key: 'date', label: 'التاريخ', w: 78, numeric: false },
    { key: 'doc', label: 'رقم المستند', w: 120, numeric: false },
    { key: 'description', label: 'وصف العملية', w: 250, numeric: false },
    { key: 'debit', label: 'المدين', w: 90, numeric: true },
    { key: 'credit', label: 'الدائن', w: 90, numeric: true },
    { key: 'balance', label: 'الرصيد', w: 100, numeric: true },
  ];
  let y = 124;
  const drawHeader = () => {
    let x = left;
    doc.save();
    doc.rect(left, y - 4, width, 18).fill('#5B3A29');
    doc.restore();
    for (const column of columns) {
      drawArabic(doc, column.label, x, y, column.w - 4, { size: 8, bold: true, color: '#F7F5F2' });
      x += column.w;
    }
    y += 20;
  };
  drawHeader();

  for (const row of view.rows || []) {
    if (y > 540) {
      doc.addPage({ size: 'A4', layout: 'landscape', margin: 32 });
      y = 40;
      drawHeader();
    }
    let x = left;
    for (const column of columns) {
      const raw = row[column.key];
      const text = column.numeric ? (Number(raw) ? sar(raw) : '') : String(raw || '');
      if (column.numeric) drawEn(doc, text, x, y, { size: 8, width: column.w - 4, align: 'right', color: '#4A3728' });
      else drawArabic(doc, text, x, y, column.w - 4, { size: 8, color: '#4A3728' });
      x += column.w;
    }
    y += 16;
  }

  doc.end();
});

const xml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

const cell = (value, type) => `<Cell><Data ss:Type="${type}">${xml(value)}</Data></Cell>`;

const renderStatementExcel = (view, { customerName = '' } = {}) => {
  const summary = view.summary || {};
  const header = ['التاريخ', 'رقم المستند', 'وصف العملية', 'المدين', 'الدائن', 'الرصيد']
    .map((label) => cell(label, 'String'))
    .join('');
  const body = (view.rows || []).map((row) => `<Row>
    ${cell(row.date, 'String')}
    ${cell(row.doc, 'String')}
    ${cell(row.description, 'String')}
    ${cell(sar(row.debit), 'Number')}
    ${cell(sar(row.credit), 'Number')}
    ${cell(sar(row.balance), 'Number')}
  </Row>`).join('');
  const info = `<Row>${cell(customerName, 'String')}</Row>
    <Row>${cell(`الفواتير ${sar(summary.total_invoiced)}`, 'String')}</Row>
    <Row>${cell(`المدفوعات ${sar(summary.total_paid)}`, 'String')}</Row>
    <Row>${cell(`الإشعارات ${sar(summary.total_credited)}`, 'String')}</Row>
    <Row>${cell(`المستحق ${sar(summary.balance_due)}`, 'String')}</Row>
    <Row>${cell(`الرصيد الدائن ${sar(summary.store_credit_balance)}`, 'String')}</Row>
    <Row></Row>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
<Worksheet ss:Name="Statement"><Table>
${info}
<Row>${header}</Row>
${body}
</Table></Worksheet></Workbook>`;
  return Buffer.from(workbook, 'utf8');
};

module.exports = {
  renderStatementPdf,
  renderStatementExcel,
};
