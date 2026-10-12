// lib/receipt.js
// Shared helpers for the award-letter / receipt workflow: a short,
// human-typeable ID derived from the Mongo _id, and the PDF itself —
// laid out like a real institutional fee/scholarship receipt (ruled table,
// amount in words, signatory box) rather than a generic letter.
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');

const APP_NAME = 'MeritPath';

// Letterhead — configurable per deployment via .env, so each college/trust
// running this can print their own name/address/signatory instead of ours.
const INSTITUTE_NAME = process.env.INSTITUTE_NAME || 'MeritPath Educational Trust';
const INSTITUTE_ADDRESS_LINE1 = process.env.INSTITUTE_ADDRESS_LINE1 || '';
const INSTITUTE_ADDRESS_LINE2 = process.env.INSTITUTE_ADDRESS_LINE2 || '';
const INSTITUTE_CONTACT = process.env.INSTITUTE_CONTACT || '';
const SIGNATORY_NAME = process.env.SIGNATORY_NAME || 'Authorized Signatory';
const SIGNATORY_TITLE = process.env.SIGNATORY_TITLE || 'Scholarship Committee';
const SIGNATURE_IMAGE_PATH = path.join(__dirname, '..', 'public', 'assets', 'signature.png');

// Last 6 hex chars of the ObjectId, uppercased — short enough to read over
// a message or type into a confirmation box, long enough to not collide.
function getShortId(application) {
  return application._id.toString().slice(-6).toUpperCase();
}

function getReceiptNumber(application) {
  const base = application.decision && application.decision.decidedAt ? application.decision.decidedAt : new Date();
  const year = new Date(base).getFullYear();
  return `MP-${year}-${getShortId(application)}`;
}

// Indian academic years run roughly June–May, e.g. a decision in Sept 2026
// falls in "2026-2027" the way the reference receipt format expects.
function getAcademicYear(date) {
  const d = new Date(date);
  const y = d.getFullYear();
  return d.getMonth() >= 5 ? `${y}-${y + 1}` : `${y - 1}-${y}`;
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
  'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigitWords(n) {
  if (n < 20) return ONES[n];
  return TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : '');
}
function threeDigitWords(n) {
  const h = Math.floor(n / 100);
  const r = n % 100;
  let s = '';
  if (h) s += ONES[h] + ' Hundred' + (r ? ' ' : '');
  if (r) s += twoDigitWords(r);
  return s;
}

// Indian numbering (Crore/Lakh/Thousand), good up to ~99 crore — far beyond
// any realistic scholarship amount, but harmless to support.
function numberToIndianWords(num) {
  num = Math.round(Math.max(0, num));
  if (num === 0) return 'Zero';
  const crore = Math.floor(num / 10000000); num %= 10000000;
  const lakh = Math.floor(num / 100000); num %= 100000;
  const thousand = Math.floor(num / 1000); num %= 1000;
  const rest = num;

  const parts = [];
  if (crore) parts.push(threeDigitWords(crore) + ' Crore');
  if (lakh) parts.push(threeDigitWords(lakh) + ' Lakh');
  if (thousand) parts.push(threeDigitWords(thousand) + ' Thousand');
  if (rest) parts.push(threeDigitWords(rest));
  return parts.join(' ').trim();
}

/**
 * Streams a one-page scholarship receipt PDF straight to the HTTP response,
 * laid out like a real institutional fee receipt: letterhead, No./Date row,
 * a ruled particulars table, amount in words, and a signatory box.
 * Caller is responsible for having already checked application.receipt.issued.
 */
function streamReceiptPDF(res, application) {
  const s = (application.decision && application.decision.scholarship) || {};
  const p = application.profileSnapshot || {};
  const shortId = getShortId(application);
  const receiptNumber = application.receipt.receiptNumber || getReceiptNumber(application);
  const issuedAt = application.receipt.issuedAt ? new Date(application.receipt.issuedAt) : new Date();
  const decidedAt = (application.decision && application.decision.decidedAt) ? new Date(application.decision.decidedAt) : issuedAt;
  const amount = s.annualAmount != null ? Number(s.annualAmount) : 0;

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${APP_NAME}-Receipt-${shortId}.pdf"`);

  const doc = new PDFDocument({ size: 'A4', margin: 0 });
  doc.pipe(res);

  const M = 45;
  const PAGE_W = doc.page.width; // 595.28
  const contentW = PAGE_W - 2 * M;

  // ---------- Letterhead ----------
  let y = 42;
  doc.fillColor('#111').font('Helvetica-Bold').fontSize(16.5)
    .text(INSTITUTE_NAME, M, y, { width: contentW, align: 'center' });
  y = doc.y + 3;

  if (INSTITUTE_ADDRESS_LINE1) {
    doc.fillColor('#444').font('Helvetica').fontSize(9)
      .text(INSTITUTE_ADDRESS_LINE1, M, y, { width: contentW, align: 'center' });
    y = doc.y + 1;
  }
  if (INSTITUTE_ADDRESS_LINE2) {
    doc.fillColor('#444').font('Helvetica').fontSize(9)
      .text(INSTITUTE_ADDRESS_LINE2, M, y, { width: contentW, align: 'center' });
    y = doc.y + 1;
  }
  if (INSTITUTE_CONTACT) {
    doc.fillColor('#444').font('Helvetica').fontSize(8.5)
      .text(INSTITUTE_CONTACT, M, y, { width: contentW, align: 'center' });
    y = doc.y + 1;
  }

  y += 8;
  doc.moveTo(M, y).lineTo(PAGE_W - M, y).lineWidth(1.6).strokeColor('#111').stroke();
  y += 3;
  doc.moveTo(M, y).lineTo(PAGE_W - M, y).lineWidth(0.7).strokeColor('#111').stroke();
  y += 16;

  // ---------- No. / RECEIPT / Date row ----------
  const dateStr = issuedAt.toLocaleDateString('en-GB'); // DD/MM/YYYY, matches the reference format
  doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#111')
    .text(`No. ${receiptNumber}`, M, y, { width: 180, align: 'left' });
  doc.font('Helvetica-Bold').fontSize(13)
    .text('SCHOLARSHIP RECEIPT', M, y - 1, { width: contentW, align: 'center' });
  doc.font('Helvetica-Bold').fontSize(10.5)
    .text(`Date: ${dateStr}`, PAGE_W - M - 180, y, { width: 180, align: 'right' });
  // underline the title
  const titleWidth = doc.widthOfString('SCHOLARSHIP RECEIPT');
  doc.moveTo(PAGE_W / 2 - titleWidth / 2, y + 14).lineTo(PAGE_W / 2 + titleWidth / 2, y + 14)
    .lineWidth(0.8).strokeColor('#111').stroke();
  y += 28;

  // ---------- Certify paragraph ----------
  const academicYear = getAcademicYear(decidedAt);
  const courseLine = [p.branch, p.year ? `${p.year} Year` : null].filter(Boolean).join(', ');
  doc.font('Helvetica').fontSize(10).fillColor('#111').text(
    `This is to certify that the scholarship below has been awarded to Mr./Ms. ${application.studentName || '—'}` +
    (courseLine ? ` for ${courseLine}` : '') +
    (p.university ? ` at ${p.university}` : '') +
    ` for the academic year ${academicYear}, under Application ID ${shortId}, as follows:`,
    M, y, { width: contentW, align: 'left', lineGap: 2 }
  );
  y = doc.y + 16;

  // ---------- Ruled table ----------
  const tableX = M;
  const tableW = contentW;
  const colSrW = 34, colAmountW = 95, colSignW = 110;
  const colParticularsW = tableW - colSrW - colAmountW - colSignW;
  const xSr = tableX, xPart = xSr + colSrW, xAmt = xPart + colParticularsW, xSign = xAmt + colAmountW, xEnd = xSign + colSignW;

  const headerRowH = 24;
  const subRowH = 54;
  const tableH = 230;
  const tableTop = y;
  const tableBottom = tableTop + tableH;
  const subRowTop = tableBottom - subRowH;

  doc.lineWidth(1.1).strokeColor('#111');
  doc.rect(tableX, tableTop, tableW, tableH).stroke();
  [xPart, xAmt, xSign].forEach((x) => {
    doc.moveTo(x, tableTop).lineTo(x, tableBottom).stroke();
  });
  doc.moveTo(tableX, tableTop + headerRowH).lineTo(xEnd, tableTop + headerRowH).lineWidth(0.9).stroke();
  doc.moveTo(tableX, subRowTop).lineTo(xSign, subRowTop).lineWidth(0.9).stroke();

  // Header labels
  const headerMidY = tableTop + headerRowH / 2 - 5;
  doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#111');
  doc.text('Sr.', xSr, headerMidY, { width: colSrW, align: 'center' });
  doc.text('PARTICULARS', xPart, headerMidY, { width: colParticularsW, align: 'center' });
  doc.text('Amount (Rs.)', xAmt, headerMidY, { width: colAmountW, align: 'center' });

  // Item row (near the top of the otherwise-open middle band, like a real receipt)
  const itemY = tableTop + headerRowH + 12;
  doc.font('Helvetica').fontSize(9.5).fillColor('#111');
  doc.text('1', xSr, itemY, { width: colSrW, align: 'center' });
  doc.font('Helvetica-Bold').text(`${s.tier || 'Scholarship'}`, xPart + 8, itemY, { width: colParticularsW - 16 });
  // List every program that contributed (Merit / Sports Excellence / Government Scheme)
  // instead of lumping all bonuses together, so the receipt itemizes exactly like
  // a real award letter would.
  const breakdownLine = Array.isArray(s.breakdown) && s.breakdown.length
    ? s.breakdown.map((b) => `${b.label} ${b.percent}%`).join('  +  ')
    : `${s.percent != null ? s.percent : '—'}% of maximum eligible amount`;
  doc.font('Helvetica').fontSize(8.7).fillColor('#444')
    .text(breakdownLine, xPart + 8, doc.y + 1, { width: colParticularsW - 16 });
  doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#111')
    .text(amount.toLocaleString('en-IN'), xAmt, itemY, { width: colAmountW - 10, align: 'right' });

  // Sub-row: amount in words + total
  const subMidY = subRowTop + subRowH / 2 - 6;
  doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#111')
    .text(`Rupees ${numberToIndianWords(amount)} Only`, xPart + 8, subMidY, { width: colParticularsW - 16 });
  doc.font('Helvetica-Bold').fontSize(10.5)
    .text(amount.toLocaleString('en-IN'), xAmt, subMidY, { width: colAmountW - 10, align: 'right' });

  // Signatory box (right-most column). Deliberately just "For {Title}" —
  // not the full institute name again — since a long legal college name
  // (very common; see e.g. "Vasantdada Patil Pratishthan's College of
  // Engineering and Visual Arts") would otherwise wrap and overflow this
  // narrow column, pushing the signature itself past the table border.
  const signCenterX = xSign + colSignW / 2;
  doc.font('Helvetica-Bold').fontSize(8).fillColor('#333')
    .text(`For ${SIGNATORY_TITLE}`, xSign + 5, subRowTop + 5, { width: colSignW - 10, align: 'center' });

  if (fs.existsSync(SIGNATURE_IMAGE_PATH)) {
    try {
      doc.image(SIGNATURE_IMAGE_PATH, signCenterX - 32, subRowTop + 14, { fit: [64, 26], align: 'center' });
    } catch (e) {
      // Corrupt/unreadable image — fall back silently to the blank signing line below.
    }
  }
  doc.moveTo(xSign + 12, tableBottom - 22).lineTo(xEnd - 12, tableBottom - 22).lineWidth(0.6).strokeColor('#999').stroke();
  doc.font('Helvetica').fontSize(7.3).fillColor('#555')
    .text(SIGNATORY_NAME, xSign + 5, tableBottom - 19, { width: colSignW - 10, align: 'center' });
  doc.font('Helvetica').fontSize(6.8).fillColor('#777')
    .text(SIGNATORY_TITLE, xSign + 5, tableBottom - 9, { width: colSignW - 10, align: 'center' });

  y = tableBottom + 14;

  // ---------- Footer disclaimer, matching the tone of a real receipt's N.B. ----------
  doc.font('Helvetica').fontSize(7.8).fillColor('#666').text(
    `N.B.: This receipt is computer-generated and is valid without a physical signature when verified using Receipt No. ${receiptNumber} / ` +
    `Application ID ${shortId} on the ${APP_NAME} portal. Preserve it carefully — it may be required for financial or verification purposes ` +
    `related to this scholarship.`,
    M, y, { width: contentW, align: 'left', lineGap: 2 }
  );

  doc.end();
}

module.exports = { getShortId, getReceiptNumber, getAcademicYear, numberToIndianWords, streamReceiptPDF };
