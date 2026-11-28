import { jsPDF } from 'jspdf';
import type { BusinessProfile, SaleInvoiceRecord } from '../types';
import { amountInWordsINR, formatDateIN, formatINR } from './format';

/**
 * Generates and downloads an exact standard Indian GST Tax Invoice matching
 * official dealership Tally/Busy GST format with boxed layout, vertical column grid lines,
 * HSN/SAC tax breakdown, bank details, and declaration.
 */
export function downloadInvoicePDF(invoice: SaleInvoiceRecord, profile: BusinessProfile): void {
  const doc = new jsPDF({ unit: 'pt', format: 'a4', orientation: 'portrait' });
  const pageWidth = doc.internal.pageSize.getWidth(); // 595.28 pt
  const pageHeight = doc.internal.pageSize.getHeight(); // 841.89 pt
  const margin = 28;
  const contentWidth = pageWidth - margin * 2; // ~539.28 pt
  const leftX = margin;
  const rightX = leftX + contentWidth;
  const midX = leftX + 265; // ~293 pt

  doc.setLineWidth(0.65);
  doc.setDrawColor(30, 30, 30);
  doc.setTextColor(20, 20, 20);

  // 1. Centered Title
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.text('TAX INVOICE', pageWidth / 2, 26, { align: 'center' });

  // 2. Header Grid Box
  const headerTopY = 32;
  const headerHeight = 152;
  const headerBottomY = headerTopY + headerHeight;

  // Outer Header Box & Vertical Divider
  doc.rect(leftX, headerTopY, contentWidth, headerHeight);
  doc.line(midX, headerTopY, midX, headerBottomY);

  // --- LEFT COLUMN OF HEADER: Seller, Consignee, Buyer ---
  // Seller Block
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text(profile.businessName || 'Smart Motors', leftX + 4, headerTopY + 10);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.8);
  const sellerAddrLines = doc.splitTextToSize(profile.address || '', 255);
  let addrY = headerTopY + 18;
  for (const line of sellerAddrLines.slice(0, 3)) {
    doc.text(line, leftX + 4, addrY);
    addrY += 8;
  }
  doc.text(`GSTIN/UIN: ${profile.gstin || ''}`, leftX + 4, headerTopY + 42);
  doc.text(
    `State Name : ${profile.state || 'Maharashtra'}, Code : ${profile.stateCode || '27'}`,
    leftX + 4,
    headerTopY + 50
  );

  // Divider separating Seller and Consignee
  const consY = headerTopY + 54;
  doc.line(leftX, consY, midX, consY);

  // Consignee (Ship to)
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.text('Consignee (Ship to)', leftX + 4, consY + 8);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text(invoice.customerName || 'Customer', leftX + 4, consY + 17);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.8);
  const custGstin = invoice.customerGstin || '';
  const pan = custGstin ? custGstin.slice(2, 12) : '';
  let shipY = consY + 25;
  if (pan) {
    doc.text(`PAN- ${pan}`, leftX + 4, shipY);
    shipY += 7.5;
  }
  const custAddr = doc.splitTextToSize(invoice.customerAddress || '', 255);
  for (const line of custAddr.slice(0, 2)) {
    doc.text(line, leftX + 4, shipY);
    shipY += 7.5;
  }
  doc.text(`PHONE- ${invoice.customerMobile || ''}`, leftX + 4, shipY);
  shipY += 7.5;
  doc.text(
    `State Name     : ${profile.state || 'Maharashtra'}, Code : ${profile.stateCode || '27'}`,
    leftX + 4,
    shipY
  );

  // Divider separating Consignee and Buyer
  const buyerY = headerTopY + 103;
  doc.line(leftX, buyerY, midX, buyerY);

  // Buyer (Bill to)
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.text('Buyer (Bill to)', leftX + 4, buyerY + 8);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text(invoice.customerName || 'Customer', leftX + 4, buyerY + 17);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.8);
  let bY = buyerY + 25;
  if (pan) {
    doc.text(`PAN- ${pan}`, leftX + 4, bY);
    bY += 7.5;
  }
  for (const line of custAddr.slice(0, 2)) {
    doc.text(line, leftX + 4, bY);
    bY += 7.5;
  }
  doc.text(`PHONE- ${invoice.customerMobile || ''}`, leftX + 4, bY);
  bY += 7.5;
  doc.text(
    `State Name     : ${profile.state || 'Maharashtra'}, Code : ${profile.stateCode || '27'}`,
    leftX + 4,
    bY
  );

  // --- RIGHT COLUMN OF HEADER: 7 Structured Rows ---
  // Row 1: Invoice No. | e-Way Bill No. | Dated
  const r1H = 22;
  const r1Y = headerTopY;
  const colInvMid = midX + 90;
  const colDateMid = midX + 175;
  doc.line(colInvMid, r1Y, colInvMid, r1Y + r1H);
  doc.line(colDateMid, r1Y, colDateMid, r1Y + r1H);
  doc.line(midX, r1Y + r1H, rightX, r1Y + r1H);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text('Invoice No.', midX + 4, r1Y + 7);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.text(invoice.invoiceNumber, midX + 4, r1Y + 17);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text('e-Way Bill No.', colInvMid + 4, r1Y + 7);

  doc.text('Dated', colDateMid + 4, r1Y + 7);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.text(formatDateIN(invoice.invoiceDate), colDateMid + 4, r1Y + 17);

  // Row 2: Delivery Note | Mode/Terms of Payment
  const r2H = 19;
  const r2Y = r1Y + r1H;
  const colPayMid = midX + 138;
  doc.line(colPayMid, r2Y, colPayMid, r2Y + r2H);
  doc.line(midX, r2Y + r2H, rightX, r2Y + r2H);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text('Delivery Note', midX + 4, r2Y + 7);
  doc.text('Mode/Terms of Payment', colPayMid + 4, r2Y + 7);
  doc.setFont('helvetica', 'bold');
  doc.text(invoice.paymentMethod || 'Cash', colPayMid + 4, r2Y + 15);

  // Row 3: Reference No. & Date. | Other References
  const r3H = 25;
  const r3Y = r2Y + r2H;
  doc.line(colPayMid, r3Y, colPayMid, r3Y + r3H);
  doc.line(midX, r3Y + r3H, rightX, r3Y + r3H);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text('Reference No. & Date.', midX + 4, r3Y + 7);
  doc.text(invoice.operationId ? invoice.operationId.slice(0, 16) : '', midX + 4, r3Y + 16);

  doc.text('Other References', colPayMid + 4, r3Y + 7);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(5.5);
  doc.text('SERVICE COMPULSORY EVERY 3 MONTHS', colPayMid + 4, r3Y + 15);
  doc.text('TO MAINTAIN WARRANTY.', colPayMid + 4, r3Y + 22);

  // Row 4: Buyer's Order No. | Dated
  const r4H = 18;
  const r4Y = r3Y + r3H;
  doc.line(colPayMid, r4Y, colPayMid, r4Y + r4H);
  doc.line(midX, r4Y + r4H, rightX, r4Y + r4H);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text("Buyer's Order No.", midX + 4, r4Y + 7);
  doc.text('Dated', colPayMid + 4, r4Y + 7);

  // Row 5: Dispatch Doc No. | Delivery Note Date
  const r5H = 18;
  const r5Y = r4Y + r4H;
  doc.line(colPayMid, r5Y, colPayMid, r5Y + r5H);
  doc.line(midX, r5Y + r5H, rightX, r5Y + r5H);

  doc.text('Dispatch Doc No.', midX + 4, r5Y + 7);
  doc.text('Delivery Note Date', colPayMid + 4, r5Y + 7);

  // Row 6: Dispatched through | Destination
  const r6H = 18;
  const r6Y = r5Y + r5H;
  doc.line(colPayMid, r6Y, colPayMid, r6Y + r6H);
  doc.line(midX, r6Y + r6H, rightX, r6Y + r6H);

  doc.text('Dispatched through', midX + 4, r6Y + 7);
  doc.text('Destination', colPayMid + 4, r6Y + 7);
  doc.text(profile.state || 'Maharashtra', colPayMid + 4, r6Y + 15);

  // Row 7: Terms of Delivery
  const r7Y = r6Y + r6H;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text('Terms of Delivery', midX + 4, r7Y + 8);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(5.8);
  doc.text(
    '1 YEAR CHARGER, MOTOR, CONTROLLER WARRANTY. 2+1 YEARS BATTERY WARRANTY.',
    midX + 4,
    r7Y + 18
  );

  // 3. Main Items Table
  const tableTopY = headerBottomY;
  const col0 = leftX; // 28
  const col1 = col0 + 20; // 48: Sl No
  const col2 = col1 + 225; // 273: Description of Goods
  const col3 = col2 + 50; // 323: HSN/SAC
  const col4 = col3 + 45; // 368: Quantity
  const col5 = col4 + 75; // 443: Rate
  const col6 = col5 + 28; // 471: per
  const col7 = rightX; // 567: Amount

  // Table Header (height 17)
  const thH = 17;
  doc.rect(col0, tableTopY, contentWidth, thH);
  doc.line(col1, tableTopY, col1, tableTopY + thH);
  doc.line(col2, tableTopY, col2, tableTopY + thH);
  doc.line(col3, tableTopY, col3, tableTopY + thH);
  doc.line(col4, tableTopY, col4, tableTopY + thH);
  doc.line(col5, tableTopY, col5, tableTopY + thH);
  doc.line(col6, tableTopY, col6, tableTopY + thH);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.text('Sl', col0 + 4, tableTopY + 7);
  doc.text('No.', col0 + 3, tableTopY + 14);
  doc.text('Description of Goods', col1 + 4, tableTopY + 11);
  doc.text('HSN/SAC', col2 + 4, tableTopY + 11);
  doc.text('Quantity', col4 - 4, tableTopY + 11, { align: 'right' });
  doc.text('Rate', col5 - 4, tableTopY + 11, { align: 'right' });
  doc.text('per', col5 + 7, tableTopY + 11);
  doc.text('Amount', col7 - 4, tableTopY + 11, { align: 'right' });

  let curItemY = tableTopY + thH + 10;
  let totalQty = 0;

  invoice.items.forEach((item, idx) => {
    totalQty += item.quantity;
    const baseAmt = item.taxableAmount || item.lineTotal;

    // Item line
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.text(String(idx + 1), col0 + 4, curItemY);
    doc.text(item.name, col1 + 4, curItemY);
    doc.setFont('helvetica', 'normal');
    doc.text(item.hsnCode || '87112099', col2 + 4, curItemY);
    doc.setFont('helvetica', 'bold');
    doc.text(`${item.quantity} NOS`, col4 - 4, curItemY, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.text(
      item.unitPrice.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
      col5 - 4,
      curItemY,
      { align: 'right' }
    );
    doc.text('NOS', col5 + 7, curItemY);
    doc.setFont('helvetica', 'bold');
    doc.text(
      baseAmt.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
      col7 - 4,
      curItemY,
      { align: 'right' }
    );
    curItemY += 9.5;

    // Item specifications (Italic, size 6.5, indented, cleanly separated)
    doc.setFont('helvetica', 'oblique');
    doc.setFontSize(6.3);

    const specs: string[] = [];
    if (item.itemType === 'vehicle') {
      specs.push('ELECTRIC TWO WHEELER WITH BATTERY & CHARGER');
      if (item.skuOrChassis) specs.push(`CHASSIS NO.- ${item.skuOrChassis}`);
      if (item.motorNumber) specs.push(`MOTOR NO.- ${item.motorNumber}`);
      if (item.batterySerialNumber) specs.push(`BATTERY DETAILS- ${item.batterySerialNumber}`);
      specs.push('CHARGER DETAILS- 60V 10AH OEM CHARGER');
      specs.push('NON RTO VEHICLE SPEED LIMIT 25KM');
    } else if (item.skuOrChassis) {
      specs.push(`SKU / PART NO.- ${item.skuOrChassis}`);
    }

    for (const spec of specs) {
      doc.text(spec, col1 + 10, curItemY);
      curItemY += 8;
    }
    curItemY += 4;
  });

  // Taxes inside table
  curItemY += 6;
  const gstRate = invoice.items[0]?.gstRate || 5;

  if (invoice.invoiceType === 'GST') {
    if (!invoice.isInterState) {
      const halfRate = gstRate / 2;
      // CGST
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.text(`Outward CGST @ ${halfRate.toFixed(1)}%`, col2 - 8, curItemY, { align: 'right' });
      doc.setFont('helvetica', 'normal');
      doc.text(`${halfRate.toFixed(2)} %`, col5 - 4, curItemY, { align: 'right' });
      doc.text(
        invoice.cgstTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
        col7 - 4,
        curItemY,
        { align: 'right' }
      );
      curItemY += 9.5;

      // SGST
      doc.setFont('helvetica', 'bold');
      doc.text(`Outward SGST @ ${halfRate.toFixed(1)}%`, col2 - 8, curItemY, { align: 'right' });
      doc.setFont('helvetica', 'normal');
      doc.text(`${halfRate.toFixed(2)} %`, col5 - 4, curItemY, { align: 'right' });
      doc.text(
        invoice.sgstTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
        col7 - 4,
        curItemY,
        { align: 'right' }
      );
      curItemY += 9.5;
    } else {
      // IGST
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.text(`Outward IGST @ ${gstRate.toFixed(1)}%`, col2 - 8, curItemY, { align: 'right' });
      doc.setFont('helvetica', 'normal');
      doc.text(`${gstRate.toFixed(2)} %`, col5 - 4, curItemY, { align: 'right' });
      doc.text(
        invoice.igstTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
        col7 - 4,
        curItemY,
        { align: 'right' }
      );
      curItemY += 9.5;
    }
  }

  // Round-off or Misc Charges (if grandTotal differs from taxableTotal + taxTotal)
  const calcTotal = invoice.taxableTotal + (invoice.cgstTotal + invoice.sgstTotal + invoice.igstTotal);
  const diff = Math.round((invoice.grandTotal - calcTotal) * 100) / 100;
  if (Math.abs(diff) > 0.001) {
    doc.setFont('helvetica', 'bold');
    doc.text('Misc Charges', col2 - 8, curItemY, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.text(diff.toFixed(2), col7 - 4, curItemY, { align: 'right' });
    curItemY += 9.5;
  }

  // Ensure table reaches comfortable height (minimum 360pt)
  const minTableBottom = 360;
  const tableBottomY = Math.max(curItemY + 12, minTableBottom);
  const totalRowH = 16;
  const totalRowTop = tableBottomY - totalRowH;

  // Horizontal line separating items from Total Row
  doc.line(col0, totalRowTop, col7, totalRowTop);
  // Bottom line of table
  doc.line(col0, tableBottomY, col7, tableBottomY);

  // Total row labels
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.text('Total', col2 - 8, totalRowTop + 11, { align: 'right' });
  doc.text(`${totalQty} NOS`, col4 - 4, totalRowTop + 11, { align: 'right' });
  doc.text(
    `Rs. ${invoice.grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`,
    col7 - 4,
    totalRowTop + 11,
    { align: 'right' }
  );

  // Draw full vertical grid lines for Items Table
  doc.line(col0, tableTopY, col0, tableBottomY);
  doc.line(col1, tableTopY, col1, tableBottomY);
  doc.line(col2, tableTopY, col2, tableBottomY);
  doc.line(col3, tableTopY, col3, tableBottomY);
  doc.line(col4, tableTopY, col4, tableBottomY);
  doc.line(col5, tableTopY, col5, tableBottomY);
  doc.line(col6, tableTopY, col6, tableBottomY);
  doc.line(col7, tableTopY, col7, tableBottomY);

  // 4. Amount Chargeable in Words Row
  const wordsTopY = tableBottomY;
  const wordsH = 22;
  const wordsBottomY = wordsTopY + wordsH;
  doc.rect(col0, wordsTopY, contentWidth, wordsH);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text('Amount Chargeable (in words)', col0 + 4, wordsTopY + 8);
  doc.setFont('helvetica', 'oblique');
  doc.text('E. & O.E', col7 - 4, wordsTopY + 8, { align: 'right' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text(amountInWordsINR(invoice.grandTotal), col0 + 4, wordsTopY + 17);

  // 5. HSN/SAC Tax Breakdown Table
  const hsnTopY = wordsBottomY;
  const h0 = col0; // 28
  const h1 = h0 + 175; // 203: HSN/SAC
  const h2 = h1 + 90; // 293: Taxable Value
  const h3 = h2 + 45; // 338: CGST Rate
  const h4 = h3 + 55; // 393: CGST Amount
  const h5 = h4 + 45; // 438: SGST Rate
  const h6 = h5 + 55; // 493: SGST Amount
  const h7 = col7; // 567: Total Tax Amount

  const hsnH1 = 12;
  const hsnH2 = 10;
  const hsnHeaderH = hsnH1 + hsnH2;

  // Header Box
  doc.rect(h0, hsnTopY, contentWidth, hsnHeaderH);
  doc.line(h1, hsnTopY, h1, hsnTopY + hsnHeaderH);
  doc.line(h2, hsnTopY, h2, hsnTopY + hsnHeaderH);
  doc.line(h4, hsnTopY, h4, hsnTopY + hsnHeaderH);
  doc.line(h6, hsnTopY, h6, hsnTopY + hsnHeaderH);

  // Sub-headers horizontal divider
  doc.line(h2, hsnTopY + hsnH1, h6, hsnTopY + hsnH1);
  doc.line(h3, hsnTopY + hsnH1, h3, hsnTopY + hsnHeaderH);
  doc.line(h5, hsnTopY + hsnH1, h5, hsnTopY + hsnHeaderH);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text('HSN/SAC', h0 + 4, hsnTopY + 9);
  doc.text('Taxable Value', h2 - 4, hsnTopY + 9, { align: 'right' });
  doc.text('CGST', (h2 + h4) / 2, hsnTopY + 9, { align: 'center' });
  doc.text('SGST/UTGST', (h4 + h6) / 2, hsnTopY + 9, { align: 'center' });
  doc.text('Total Tax Amount', h7 - 4, hsnTopY + 9, { align: 'right' });

  doc.text('Rate', h3 - 4, hsnTopY + hsnH1 + 8, { align: 'right' });
  doc.text('Amount', h4 - 4, hsnTopY + hsnH1 + 8, { align: 'right' });
  doc.text('Rate', h5 - 4, hsnTopY + hsnH1 + 8, { align: 'right' });
  doc.text('Amount', h6 - 4, hsnTopY + hsnH1 + 8, { align: 'right' });

  // HSN Data Row
  const hsnRowH = 13;
  const hsnRowY = hsnTopY + hsnHeaderH;
  doc.rect(h0, hsnRowY, contentWidth, hsnRowH);
  doc.line(h1, hsnRowY, h1, hsnRowY + hsnRowH);
  doc.line(h2, hsnRowY, h2, hsnRowY + hsnRowH);
  doc.line(h3, hsnRowY, h3, hsnRowY + hsnRowH);
  doc.line(h4, hsnRowY, h4, hsnRowY + hsnRowH);
  doc.line(h5, hsnRowY, h5, hsnRowY + hsnRowH);
  doc.line(h6, hsnRowY, h6, hsnRowY + hsnRowH);

  const halfRate = (gstRate / 2).toFixed(2);
  const totalTax = invoice.cgstTotal + invoice.sgstTotal + invoice.igstTotal;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.text(invoice.items[0]?.hsnCode || '87112099', h0 + 4, hsnRowY + 9);
  doc.text(
    invoice.taxableTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
    h2 - 4,
    hsnRowY + 9,
    { align: 'right' }
  );
  doc.text(`${halfRate}%`, h3 - 4, hsnRowY + 9, { align: 'right' });
  doc.text(
    invoice.cgstTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
    h4 - 4,
    hsnRowY + 9,
    { align: 'right' }
  );
  doc.text(`${halfRate}%`, h5 - 4, hsnRowY + 9, { align: 'right' });
  doc.text(
    invoice.sgstTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
    h6 - 4,
    hsnRowY + 9,
    { align: 'right' }
  );
  doc.text(
    totalTax.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
    h7 - 4,
    hsnRowY + 9,
    { align: 'right' }
  );

  // HSN Total Row
  const hsnTotY = hsnRowY + hsnRowH;
  const hsnTotH = 13;
  doc.rect(h0, hsnTotY, contentWidth, hsnTotH);
  doc.line(h1, hsnTotY, h1, hsnTotY + hsnTotH);
  doc.line(h2, hsnTotY, h2, hsnTotY + hsnTotH);
  doc.line(h4, hsnTotY, h4, hsnTotY + hsnTotH);
  doc.line(h6, hsnTotY, h6, hsnTotY + hsnTotH);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.text('Total', h0 + 4, hsnTotY + 9);
  doc.text(
    invoice.taxableTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
    h2 - 4,
    hsnTotY + 9,
    { align: 'right' }
  );
  doc.text(
    invoice.cgstTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
    h4 - 4,
    hsnTotY + 9,
    { align: 'right' }
  );
  doc.text(
    invoice.sgstTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
    h6 - 4,
    hsnTotY + 9,
    { align: 'right' }
  );
  doc.text(
    totalTax.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
    h7 - 4,
    hsnTotY + 9,
    { align: 'right' }
  );

  // Tax Amount in words row
  const taxWordsY = hsnTotY + hsnTotH;
  const taxWordsH = 16;
  doc.rect(h0, taxWordsY, contentWidth, taxWordsH);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.text(`Tax Amount (in words) : ${amountInWordsINR(totalTax)}`, h0 + 4, taxWordsY + 11);

  // 6. Footer Box: Declaration & Bank Details
  const footerTopY = taxWordsY + taxWordsH;
  const footerH = 76;
  doc.rect(col0, footerTopY, contentWidth, footerH);
  doc.line(midX, footerTopY, midX, footerTopY + footerH);

  // Left side: Declaration
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.text('Declaration', col0 + 4, footerTopY + 9);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.3);
  doc.text(
    'We declare that this invoice shows the actual price of the goods',
    col0 + 4,
    footerTopY + 18
  );
  doc.text(
    'described and that all particulars are true and correct.',
    col0 + 4,
    footerTopY + 26
  );
  doc.text(
    'Accounts managed by J B Fin Solutions (Phone- 9422479508)',
    col0 + 4,
    footerTopY + 36
  );
  doc.text(
    '-Streamlining your financial growth',
    col0 + 4,
    footerTopY + 44
  );

  // Right side: Company Bank Details & Signatures
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.text("Company's Bank Details", midX + 4, footerTopY + 9);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text('Bank Name', midX + 4, footerTopY + 18);
  doc.text(': Axis Bank Limited', midX + 70, footerTopY + 18);

  doc.text('A/c No.', midX + 4, footerTopY + 26);
  doc.text(': 922020062715589', midX + 70, footerTopY + 26);

  doc.text('Branch & IFS Code', midX + 4, footerTopY + 34);
  doc.text(': ULHASNAGAR 4 NETAJI & UTIB0004255', midX + 70, footerTopY + 34);

  // Divider above signatory
  const signDividerY = footerTopY + 38;
  doc.line(midX, signDividerY, rightX, signDividerY);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.text(`for ${profile.businessName || 'Smart Motors'}`, rightX - 6, signDividerY + 9, {
    align: 'right',
  });

  // Signatory text at bottom of right box
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  const sigY = footerTopY + footerH - 5;
  doc.text('Prepared by', midX + 10, sigY);
  doc.text('Verified by', midX + 90, sigY);
  doc.text('Authorised Signatory', rightX - 6, sigY, { align: 'right' });

  // 7. Outside Footer Jurisdiction & Computer Generated Note
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text(
    `SUBJECT TO ${profile.state ? profile.state.toUpperCase() : 'MAHARASHTRA'} JURISDICTION`,
    pageWidth / 2,
    footerTopY + footerH + 11,
    { align: 'center' }
  );
  doc.text(
    'This is a Computer Generated Invoice',
    pageWidth / 2,
    footerTopY + footerH + 19,
    { align: 'center' }
  );

  doc.save(`${invoice.invoiceNumber}.pdf`);
}
