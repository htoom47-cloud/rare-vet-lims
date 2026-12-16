/**
 * Official customer statement PDF and Excel.
 * Shared by accounting, Kahilan, and the client portal.
 * Amounts are already on the statement view; this file only draws them.
 */
const PDFDocument = require('pdfkit');
const env = require('../config/env');
const { registerPdfFonts, drawEn, arLine } = require('./pdf-arabic');
const { getBrandLogoBuffer } = require('./pdf-logo');

const BROWN = '#5B3A29';
const GOLD = '#C9A86A';
const INK = '#6B5344';
const CREAM = '#F7F5F2';
const LINE = '#E8E0D8';

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const LEFT = 36;
const WIDTH = 523;
const COLUMNS = [
  { key: 'date', en: 'Date', ar: 'التاريخ', w: 78 },
  { key: 'description', en: 'Description', ar: 'البيان', w: 175 },
  { key: 'samples', en: 'Samples', ar: 'العينات', w: 42 },
  { key: 'debit', en: 'Debit', ar: 'مدين', w: 74 },
  { key: 'credit', en: 'Credit', ar: 'دائن', w: 74 },
  { key: 'balance', en: 'Balance', ar: 'الرصيد', w: 80 },
];

const sar = (value) => Number(value || 0).toFixed(2);
const sideAr = (side) => (side === 'credit' ? 'له' : side === 'due' ? 'عليه' : 'مسدد');

const displayName = (view, customerName) => {
  const arabic = view.customer?.name_ar || '';
  const english = view.customer?.name || '';
  return customerName || arabic || english || 'عميل';
};

const drawArabic = (doc, text, x, y, width, { size = 8, bold = false, color = INK, align = 'right' } = {}) => {
  const shaped = arLine(text);
  if (!shaped) return;
  doc.font(bold ? 'ArB' : 'Ar').fontSize(size).fillColor(color);
  doc.text(shaped, x, y, { width, align, lineBreak: false, ellipsis: true });
};

const en = (doc, text, x, y, width, { size = 8, bold = false, color = INK, align = 'left' } = {}) => {
  drawEn(doc, text, x, y, { size, bold, color, width, align, fromTop: true });
};

const box = (doc, x, y, w, h, fill) => {
  doc.save();
  doc.rect(x, y, w, h).fill(fill);
  doc.rect(x, y, w, h).lineWidth(0.4).strokeColor(LINE).stroke();
  doc.restore();
};

const renderStatementPdf = async (view, { customerName = '' } = {}) => {
  const logo = await getBrandLogoBuffer(BROWN);
  const doc = new PDFDocument({ size: 'A4', margin: 12 });
  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  const done = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  registerPdfFonts(doc);

  const name = displayName(view, customerName);
  const summary = view.summary || {};
  const lab = env.lab || {};
  let y = 22;

  const paintHeader = () => {
    if (logo) doc.image(logo, (PAGE_W - 58) / 2, y, { width: 58, height: 58 });
    en(doc, lab.name || 'AL NAWADER VETERINARY CARE CENTER', LEFT, y + 10, 210, { size: 7, bold: true, color: BROWN });
    en(doc, lab.subtitle || 'Veterinary Medical & Research Laboratory', LEFT, y + 24, 210, { size: 6, color: INK });
    drawArabic(doc, lab.nameAr || 'مركز رعاية النوادر البيطري', PAGE_W - LEFT - 210, y + 8, 210, { size: 9, bold: true, color: BROWN });
    drawArabic(doc, lab.subtitleAr || 'للتحاليل البيطرية والبحثية', PAGE_W - LEFT - 210, y + 24, 210, { size: 8, color: INK });
    y += 66;
    doc.moveTo(LEFT, y).lineTo(LEFT + WIDTH, y).lineWidth(1.5).strokeColor(GOLD).stroke();
    y += 8;

    doc.save();
    doc.rect(LEFT, y, WIDTH, 22).fill(BROWN);
    doc.restore();
    en(doc, 'ACCOUNT STATEMENT', LEFT + 8, y + 6, 230, { size: 9, bold: true, color: CREAM });
    drawArabic(doc, 'كشف حساب', LEFT + WIDTH - 160, y + 4, 148, { size: 10, bold: true, color: CREAM });
    y += 28;

    box(doc, LEFT, y, WIDTH, 54, CREAM);
    const meta = [
      ['Statement No:', view.statement_no || '', 'رقم الكشف'],
      ['Date:', view.issued_on || '', 'تاريخ الإصدار'],
      ['Period:', view.period_label || '', 'الفترة'],
    ];
    meta.forEach((row, index) => {
      const rowY = y + 6 + (index * 16);
      en(doc, row[0], LEFT + 8, rowY, 78, { size: 8, bold: true, color: BROWN });
      en(doc, row[1], LEFT + 88, rowY, 150, { size: 8, color: INK });
      en(doc, row[1], LEFT + WIDTH - 230, rowY, 110, { size: 8, color: INK, align: 'right' });
      drawArabic(doc, row[2], LEFT + WIDTH - 112, rowY, 100, { size: 8, bold: true, color: BROWN });
    });
    y += 60;

    box(doc, LEFT, y, WIDTH, 40, CREAM);
    en(doc, 'Customer:', LEFT + 8, y + 6, 62, { size: 8, bold: true, color: BROWN });
    drawArabic(doc, name, LEFT + 72, y + 5, 200, { size: 9, bold: true, color: BROWN, align: 'left' });
    drawArabic(doc, 'العميل', LEFT + WIDTH - 80, y + 6, 68, { size: 8, bold: true, color: BROWN });
    en(doc, 'Mobile:', LEFT + 8, y + 22, 62, { size: 8, bold: true, color: BROWN });
    en(doc, view.customer?.mobile || '', LEFT + 72, y + 22, 160, { size: 8, color: INK });
    drawArabic(doc, 'الجوال', LEFT + WIDTH - 80, y + 22, 68, { size: 8, bold: true, color: BROWN });
    y += 48;
  };

  const paintColumns = () => {
    doc.save();
    doc.rect(LEFT, y, WIDTH, 28).fill(BROWN);
    doc.restore();
    let x = LEFT;
    for (const column of COLUMNS) {
      en(doc, column.en, x, y + 3, column.w, { size: 7, bold: true, color: CREAM, align: 'center' });
      drawArabic(doc, column.ar, x, y + 14, column.w, { size: 7, bold: true, color: CREAM, align: 'center' });
      x += column.w;
    }
    y += 28;
  };

  const paintFooter = () => {
    const foot = 768;
    doc.moveTo(LEFT, foot).lineTo(LEFT + WIDTH, foot).lineWidth(0.6).strokeColor(GOLD).stroke();
    en(doc, `VAT No: ${lab.vatNumber || ''}`, LEFT, foot + 6, 250, { size: 7, color: INK });
    drawArabic(doc, 'الرقم الضريبي:', LEFT + WIDTH - 92, foot + 6, 92, { size: 7, color: INK });
    en(doc, String(lab.vatNumber || ''), LEFT + 260, foot + 6, WIDTH - 260 - 96, { size: 7, color: INK, align: 'right' });
    en(doc, `${lab.phone || ''}  |  ${lab.email || ''}`, LEFT, foot + 18, 320, { size: 7, color: INK });
    en(doc, lab.address || 'Kingdom of Saudi Arabia', LEFT, foot + 30, 250, { size: 7, color: INK });
    drawArabic(doc, 'المملكة العربية السعودية', LEFT + 260, foot + 30, WIDTH - 260, { size: 7, color: INK });
  };

  const paintSummary = (top) => {
    const lines = [
      ['Samples', String(summary.samples || 0), 'عدد العينات'],
    ];
    if (summary.rate != null) lines.push(['Rate / sample', `${sar(summary.rate)} SAR`, 'سعر العينة']);
    lines.push(
      ['Charges', `${sar(summary.charges)} SAR`, 'قيمة الفحوصات'],
      ['Payments', `${sar(summary.receipts)} SAR`, 'المدفوعات'],
      ['Balance', `${sar(Math.abs(summary.closing || 0))} SAR`, `الرصيد ${sideAr(summary.side)}`],
    );
    const boxW = 286;
    const boxX = LEFT + WIDTH - boxW;
    lines.forEach((line, index) => {
      const rowY = top + (index * 16);
      if (index === lines.length - 1) {
        doc.save();
        doc.rect(boxX, rowY, boxW, 16).fill(CREAM);
        doc.restore();
      }
      doc.rect(boxX, rowY, boxW, 16).lineWidth(0.3).strokeColor(LINE).stroke();
      en(doc, line[0], boxX + 6, rowY + 3, 78, { size: 8, bold: true, color: BROWN });
      drawArabic(doc, line[2], boxX + 86, rowY + 3, 78, { size: 7, color: BROWN });
      en(doc, line[1], boxX + 166, rowY + 3, 112, { size: 8, bold: true, color: BROWN, align: 'right' });
    });
  };

  paintHeader();
  paintColumns();

  (view.rows || []).forEach((row, index) => {
    const rowH = String(row.date || '').includes(':') ? 20 : 16;
    if (y + rowH > 750) {
      paintFooter();
      doc.addPage({ size: 'A4', margin: LEFT });
      y = 22;
      paintHeader();
      paintColumns();
    }
    if (index % 2 === 1) {
      doc.save();
      doc.rect(LEFT, y, WIDTH, rowH).fill('#FBF9F6');
      doc.restore();
    }
    const cells = {
      date: row.date || '',
      description: row.description || '',
      samples: row.samples === '' || row.samples == null ? '' : String(row.samples),
      debit: Number(row.debit) ? sar(row.debit) : '',
      credit: Number(row.credit) ? sar(row.credit) : '',
    };
    let x = LEFT;
    for (const column of COLUMNS) {
      if (column.key === 'balance') {
        const sideW = 30;
        en(doc, sar(Math.abs(row.balance || 0)), x + 2, y + 3, column.w - sideW - 4, {
          size: 7,
          color: INK,
          align: 'right',
        });
        drawArabic(doc, sideAr(row.side), x + column.w - sideW - 2, y + 3, sideW, {
          size: 7,
          color: INK,
          align: 'right',
        });
      } else if (column.key === 'description') {
        drawArabic(doc, cells.description, x + 2, y + 3, column.w - 4, {
          size: 7,
          color: INK,
          align: 'right',
        });
      } else {
        en(doc, cells[column.key], x + 2, y + 3, column.w - 4, { size: 7, color: INK, align: 'center' });
      }
      x += column.w;
    }
    y += rowH;
  });

  y += 12;
  const summaryHeight = (summary.rate == null ? 4 : 5) * 16;
  if (y + summaryHeight > 750) {
    paintFooter();
    doc.addPage({ size: 'A4', margin: LEFT });
    y = 28;
  }
  paintSummary(y);
  paintFooter();
  doc.end();
  return done;
};

const xml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

const cell = (value, type) => `<Cell><Data ss:Type="${type}">${xml(value)}</Data></Cell>`;

const renderStatementExcel = (view, { customerName = '' } = {}) => {
  const summary = view.summary || {};
  const header = ['التاريخ', 'البيان', 'عدد العينات', 'المدين', 'الدائن', 'الرصيد', 'له / عليه']
    .map((label) => cell(label, 'String'))
    .join('');
  const body = (view.rows || []).map((row) => `<Row>
    ${cell(row.date, 'String')}
    ${cell(row.description, 'String')}
    ${cell(row.samples === '' || row.samples == null ? '' : row.samples, Number(row.samples) ? 'Number' : 'String')}
    ${cell(sar(row.debit), 'Number')}
    ${cell(sar(row.credit), 'Number')}
    ${cell(sar(Math.abs(row.balance || 0)), 'Number')}
    ${cell(sideAr(row.side), 'String')}
  </Row>`).join('');
  const info = `<Row>${cell(displayName(view, customerName), 'String')}</Row>
    <Row>${cell(view.statement_no || '', 'String')}</Row>
    <Row>${cell(view.period_label || '', 'String')}</Row>
    <Row>${cell(`عدد العينات ${summary.samples || 0}`, 'String')}</Row>
    <Row>${cell(`قيمة الفحوصات ${sar(summary.charges)}`, 'String')}</Row>
    <Row>${cell(`المدفوعات المستلمة ${sar(summary.receipts)}`, 'String')}</Row>
    <Row>${cell(`الرصيد ${sar(Math.abs(summary.closing || 0))} ${sideAr(summary.side)}`, 'String')}</Row>
    <Row>${cell(`المستحق الرسمي ${sar(summary.balance_due)}`, 'String')}</Row>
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
