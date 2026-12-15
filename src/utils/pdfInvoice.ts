import { jsPDF } from 'jspdf';
import type { BusinessProfile, SaleInvoiceRecord } from '../types';
import { amountInWordsINR, formatDateIN, round2 } from './format';
import { calculateGstLine } from './gst';

export interface InvoiceHsnRow {
  hsnCode: string;
  gstRate: number;
  taxableValue: number;
  cgstRate: number;
  cgstAmount: number;
  sgstRate: number;
  sgstAmount: number;
  igstRate: number;
  igstAmount: number;
  totalTaxAmount: number;
}

export interface InvoiceSpareDisplayLine {
  label: string;
  hsnCode: string;
  quantity: number;
  gstRate: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
}

/**
 * Computes consistent customer-facing spares lines and multi-rate HSN breakdown rows
 * without ever exposing internal purchase costs or lot purchase GST classifications.
 */
export function buildInvoiceDisplayBreakdown(invoice: SaleInvoiceRecord): {
  spareLines: InvoiceSpareDisplayLine[];
  hsnRows: InvoiceHsnRow[];
  rateTaxRows: Array<{
    gstRate: number;
    cgstAmount: number;
    sgstAmount: number;
    igstAmount: number;
  }>;
} {
  const isTaxable = invoice.invoiceType === 'GST';
  const items = invoice.items || [];
  const itemsTaxable = round2(
    items.reduce((s, it) => s + (it.taxableAmount ?? it.lineTotal), 0)
  );
  const sparesTaxableBudget = round2(Math.max(0, invoice.taxableTotal - itemsTaxable));

  const spareLines: InvoiceSpareDisplayLine[] = [];
  const rawSpares =
    invoice.sparesParticulars && invoice.sparesParticulars.length > 0
      ? invoice.sparesParticulars
      : invoice.sparesCombinedAmount && invoice.sparesCombinedAmount > 0
      ? [
          {
            id: 'combined_spares',
            particular: 'EV Spares & Accessories',
            amount: invoice.sparesCombinedAmount,
            gstRate: 18,
            quantity: 1,
          },
        ]
      : [];

  if (rawSpares.length > 0 && sparesTaxableBudget > 0) {
    const rawSum = rawSpares.reduce((s, sp) => s + Number(sp.amount || 0), 0);
    // Determine whether amounts entered on spares were GST-inclusive based on exact budget match
    const isLikelyInclusive =
      isTaxable && rawSum > 0 && sparesTaxableBudget < round2(rawSum - 0.05);

    let remainingTaxable = sparesTaxableBudget;
    let remainingCgst = round2(
      Math.max(
        0,
        invoice.cgstTotal - items.reduce((s, it) => s + (it.cgstAmount || 0), 0)
      )
    );
    let remainingSgst = round2(
      Math.max(
        0,
        invoice.sgstTotal - items.reduce((s, it) => s + (it.sgstAmount || 0), 0)
      )
    );
    let remainingIgst = round2(
      Math.max(
        0,
        invoice.igstTotal - items.reduce((s, it) => s + (it.igstAmount || 0), 0)
      )
    );

    rawSpares.forEach((sp, idx) => {
      const rate = isTaxable ? sp.gstRate ?? 18 : 0;
      const isLast = idx === rawSpares.length - 1;
      const calc = calculateGstLine({
        unitAmount: Number(sp.amount || 0),
        quantity: 1,
        discount: 0,
        gstRate: rate,
        gstInclusive: isLikelyInclusive,
        isTaxable,
        isInterState: invoice.isInterState,
      });

      const taxable = isLast ? round2(Math.max(0, remainingTaxable)) : calc.taxableAmount;
      const cgst = isLast ? round2(Math.max(0, remainingCgst)) : calc.cgstAmount;
      const sgst = isLast ? round2(Math.max(0, remainingSgst)) : calc.sgstAmount;
      const igst = isLast ? round2(Math.max(0, remainingIgst)) : calc.igstAmount;

      remainingTaxable = round2(remainingTaxable - taxable);
      remainingCgst = round2(remainingCgst - cgst);
      remainingSgst = round2(remainingSgst - sgst);
      remainingIgst = round2(remainingIgst - igst);

      spareLines.push({
        label: sp.particular || 'EV Spares & Accessories',
        hsnCode: '8714',
        quantity: sp.quantity || 1,
        gstRate: rate,
        taxableAmount: taxable,
        cgstAmount: cgst,
        sgstAmount: sgst,
        igstAmount: igst,
      });
    });
  }

  // Group by HSN + GST Rate for HSN/SAC breakdown table
  const hsnMap = new Map<string, InvoiceHsnRow>();
  const rateMap = new Map<
    number,
    { gstRate: number; cgstAmount: number; sgstAmount: number; igstAmount: number }
  >();

  const accumulate = (
    hsn: string,
    rate: number,
    taxable: number,
    cgst: number,
    sgst: number,
    igst: number
  ) => {
    const cleanHsn = hsn || '87112099';
    const rKey = `${cleanHsn}::${rate}`;
    const existing = hsnMap.get(rKey) || {
      hsnCode: cleanHsn,
      gstRate: rate,
      taxableValue: 0,
      cgstRate: invoice.isInterState ? 0 : round2(rate / 2),
      cgstAmount: 0,
      sgstRate: invoice.isInterState ? 0 : round2(rate / 2),
      sgstAmount: 0,
      igstRate: invoice.isInterState ? rate : 0,
      igstAmount: 0,
      totalTaxAmount: 0,
    };
    existing.taxableValue = round2(existing.taxableValue + taxable);
    existing.cgstAmount = round2(existing.cgstAmount + cgst);
    existing.sgstAmount = round2(existing.sgstAmount + sgst);
    existing.igstAmount = round2(existing.igstAmount + igst);
    existing.totalTaxAmount = round2(
      existing.cgstAmount + existing.sgstAmount + existing.igstAmount
    );
    hsnMap.set(rKey, existing);

    if (isTaxable && rate > 0) {
      const rateEntry = rateMap.get(rate) || {
        gstRate: rate,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: 0,
      };
      rateEntry.cgstAmount = round2(rateEntry.cgstAmount + cgst);
      rateEntry.sgstAmount = round2(rateEntry.sgstAmount + sgst);
      rateEntry.igstAmount = round2(rateEntry.igstAmount + igst);
      rateMap.set(rate, rateEntry);
    }
  };

  for (const item of items) {
    accumulate(
      item.hsnCode || (item.itemType === 'vehicle' ? '87112099' : '8714'),
      isTaxable ? item.gstRate || 0 : 0,
      item.taxableAmount ?? item.lineTotal,
      item.cgstAmount || 0,
      item.sgstAmount || 0,
      item.igstAmount || 0
    );
  }
  for (const sp of spareLines) {
    accumulate(
      sp.hsnCode,
      sp.gstRate,
      sp.taxableAmount,
      sp.cgstAmount,
      sp.sgstAmount,
      sp.igstAmount
    );
  }

  return {
    spareLines,
    hsnRows: Array.from(hsnMap.values()),
    rateTaxRows: Array.from(rateMap.values()).sort((a, b) => a.gstRate - b.gstRate),
  };
}

export interface InvoiceDocumentMeta {
  isDraft: boolean;
  isCancelledOrReturned: boolean;
  showOfficialTaxSummary: boolean;
  title: string;
  draftBannerText?: string;
  footerGeneratedNote: string;
  paymentSummaryLabel: string;
}

export function getInvoiceDocumentMeta(invoice: SaleInvoiceRecord): InvoiceDocumentMeta {
  const isDraft = invoice.status === 'Draft';
  const isGst = invoice.invoiceType === 'GST';
  const isCancelledOrReturned = invoice.status === 'Cancelled' || invoice.status === 'Returned';
  return {
    isDraft,
    isCancelledOrReturned,
    showOfficialTaxSummary: isGst && !isDraft,
    title: isDraft
      ? 'DRAFT — NOT A TAX INVOICE'
      : invoice.customBillTypeName
      ? `${invoice.customBillTypeName.toUpperCase()} — ${isGst ? 'TAX INVOICE' : 'BILL OF SUPPLY'}`
      : isGst
      ? 'TAX INVOICE'
      : 'BILL OF SUPPLY',
    draftBannerText: isDraft
      ? 'PROVISIONAL DRAFT ONLY — NOT A TAX INVOICE. FINAL TAX DETAILS APPLY ONLY AFTER FINALIZATION.'
      : isCancelledOrReturned
      ? `${invoice.status.toUpperCase()} INVOICE`
      : undefined,
    footerGeneratedNote: isDraft
      ? 'Draft Preview Only — Not a Tax Invoice'
      : 'This is a Computer Generated Invoice',
    paymentSummaryLabel: isDraft
      ? `${invoice.paymentMethod || 'Pending'} (Draft — Uncollected)`
      : invoice.paymentMethod || 'Cash',
  };
}

/**
 * Builds the jsPDF document for a GST Tax Invoice / Bill of Supply / Draft Estimate.
 * Drafts are branded visibly as "DRAFT — NOT A TAX INVOICE" with official tax breakdown withheld until finalization.
 * Strictly omits customer Aadhaar and PAN numbers by default.
 */
export function buildInvoicePdfDocument(invoice: SaleInvoiceRecord, profile: BusinessProfile): jsPDF {
  const doc = new jsPDF({ unit: 'pt', format: 'a4', orientation: 'portrait' });
  const pageWidth = doc.internal.pageSize.getWidth(); // 595.28 pt
  const pageHeight = doc.internal.pageSize.getHeight(); // 841.89 pt
  const margin = 28;
  const contentWidth = pageWidth - margin * 2; // ~539.28 pt
  const leftX = margin;
  const rightX = leftX + contentWidth;
  const midX = leftX + 265;

  const isGst = invoice.invoiceType === 'GST';
  const isOwnerSeries = invoice.invoiceSeries === 'OWNER_NON_GST';
  const docMeta = getInvoiceDocumentMeta(invoice);
  const sellerTitle = isOwnerSeries
    ? profile.proprietorName || profile.businessName || 'Proprietor'
    : profile.businessName || 'Smart Motors';

  const { spareLines, hsnRows, rateTaxRows } = buildInvoiceDisplayBreakdown(invoice);

  doc.setLineWidth(0.65);
  doc.setDrawColor(30, 30, 30);
  doc.setTextColor(20, 20, 20);

  // 1. Centered Title (+ prominent Draft notice if not finalized)
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  if (docMeta.isDraft) {
    doc.setTextColor(180, 60, 0);
  }
  doc.text(docMeta.title, pageWidth / 2, 22, { align: 'center' });
  if (docMeta.draftBannerText) {
    doc.setFontSize(6.4);
    doc.text(docMeta.draftBannerText, pageWidth / 2, 30, { align: 'center' });
  }
  doc.setTextColor(20, 20, 20);

  // 2. Header Grid Box
  const headerTopY = docMeta.draftBannerText ? 36 : 32;
  const headerHeight = 152;
  const headerBottomY = headerTopY + headerHeight;

  doc.rect(leftX, headerTopY, contentWidth, headerHeight);
  doc.line(midX, headerTopY, midX, headerBottomY);

  // --- LEFT COLUMN: Seller, Consignee, Buyer ---
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text(sellerTitle, leftX + 4, headerTopY + 10);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.6);
  const sellerAddrLines = doc.splitTextToSize(profile.address || '', 255);
  let addrY = headerTopY + 18;
  for (const line of sellerAddrLines.slice(0, 3)) {
    doc.text(line, leftX + 4, addrY);
    addrY += 7.5;
  }
  if (docMeta.showOfficialTaxSummary && profile.gstin) {
    doc.text(
      `GSTIN/UIN: ${profile.gstin}${profile.mobile ? ` · Phone: ${profile.mobile}` : ''}`,
      leftX + 4,
      headerTopY + 42
    );
  } else {
    doc.text(`Phone: ${profile.mobile || ''}`, leftX + 4, headerTopY + 42);
  }
  doc.text(
    `State Name : ${profile.state || 'Maharashtra'}, Code : ${profile.stateCode || '27'}`,
    leftX + 4,
    headerTopY + 50
  );

  // Consignee (Ship to)
  const consY = headerTopY + 54;
  doc.line(leftX, consY, midX, consY);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.8);
  doc.text('Consignee (Ship to)', leftX + 4, consY + 8);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.8);
  doc.text(invoice.customerName || 'Customer', leftX + 4, consY + 17);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  let shipY = consY + 25;
  if (docMeta.showOfficialTaxSummary && invoice.customerGstin) {
    doc.text(`GSTIN/UIN: ${invoice.customerGstin}`, leftX + 4, shipY);
    shipY += 7.2;
  }
  const custAddr = doc.splitTextToSize(invoice.customerAddress || '', 255);
  for (const line of custAddr.slice(0, 2)) {
    doc.text(line, leftX + 4, shipY);
    shipY += 7.2;
  }
  doc.text(`PHONE- ${invoice.customerMobile || ''}`, leftX + 4, shipY);
  shipY += 7.2;
  if (!invoice.customerGstin) {
    doc.text(
      `State Name : ${profile.state || 'Maharashtra'}, Code : ${profile.stateCode || '27'}`,
      leftX + 4,
      shipY
    );
  }

  // Buyer (Bill to)
  const buyerY = headerTopY + 103;
  doc.line(leftX, buyerY, midX, buyerY);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.8);
  doc.text('Buyer (Bill to)', leftX + 4, buyerY + 8);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.8);
  doc.text(invoice.customerName || 'Customer', leftX + 4, buyerY + 17);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  let bY = buyerY + 25;
  if (invoice.customerGstin) {
    doc.text(`GSTIN/UIN: ${invoice.customerGstin}`, leftX + 4, bY);
    bY += 7.2;
  }
  for (const line of custAddr.slice(0, 2)) {
    doc.text(line, leftX + 4, bY);
    bY += 7.2;
  }
  doc.text(`PHONE- ${invoice.customerMobile || ''}`, leftX + 4, bY);
  bY += 7.2;
  if (!invoice.customerGstin) {
    doc.text(
      `State Name : ${profile.state || 'Maharashtra'}, Code : ${profile.stateCode || '27'}`,
      leftX + 4,
      bY
    );
  }

  // --- RIGHT COLUMN OF HEADER: 7 Structured Rows ---
  const r1H = 22;
  const r1Y = headerTopY;
  const colInvMid = midX + 95;
  const colDateMid = midX + 180;
  doc.line(colInvMid, r1Y, colInvMid, r1Y + r1H);
  doc.line(colDateMid, r1Y, colDateMid, r1Y + r1H);
  doc.line(midX, r1Y + r1H, rightX, r1Y + r1H);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.3);
  doc.text('Invoice No.', midX + 4, r1Y + 7);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.2);
  doc.text(invoice.invoiceNumber, midX + 4, r1Y + 17);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.3);
  doc.text('e-Way Bill No.', colInvMid + 4, r1Y + 7);
  doc.text('Dated', colDateMid + 4, r1Y + 7);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.2);
  doc.text(formatDateIN(invoice.invoiceDate), colDateMid + 4, r1Y + 17);

  const r2H = 19;
  const r2Y = r1Y + r1H;
  const colPayMid = midX + 138;
  doc.line(colPayMid, r2Y, colPayMid, r2Y + r2H);
  doc.line(midX, r2Y + r2H, rightX, r2Y + r2H);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.3);
  doc.text('Delivery Note', midX + 4, r2Y + 7);
  const delNoteVal =
    invoice.deliveryNote ||
    (invoice.transactionType === 'DEALER_APPROVAL' ? 'Dealer / Approval' : '');
  if (delNoteVal) {
    doc.setFont('helvetica', 'bold');
    doc.text(delNoteVal.slice(0, 26), midX + 4, r2Y + 15);
  }
  doc.setFont('helvetica', 'normal');
  doc.text('Mode/Terms of Payment', colPayMid + 4, r2Y + 7);
  doc.setFont('helvetica', 'bold');
  doc.text(docMeta.paymentSummaryLabel, colPayMid + 4, r2Y + 15);

  const r3H = 25;
  const r3Y = r2Y + r2H;
  doc.line(colPayMid, r3Y, colPayMid, r3Y + r3H);
  doc.line(midX, r3Y + r3H, rightX, r3Y + r3H);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.3);
  doc.text('Reference No. & Date.', midX + 4, r3Y + 7);
  doc.text(invoice.operationId ? invoice.operationId.slice(0, 16) : '', midX + 4, r3Y + 16);

  doc.text('Other References', colPayMid + 4, r3Y + 7);

  const r4H = 18;
  const r4Y = r3Y + r3H;
  doc.line(colPayMid, r4Y, colPayMid, r4Y + r4H);
  doc.line(midX, r4Y + r4H, rightX, r4Y + r4H);
  doc.setFontSize(6.3);
  doc.text("Buyer's Order No.", midX + 4, r4Y + 7);
  doc.text('Dated', colPayMid + 4, r4Y + 7);

  const r5H = 18;
  const r5Y = r4Y + r4H;
  doc.line(colPayMid, r5Y, colPayMid, r5Y + r5H);
  doc.line(midX, r5Y + r5H, rightX, r5Y + r5H);
  doc.text('Dispatch Doc No.', midX + 4, r5Y + 7);
  doc.text('Delivery Note Date', colPayMid + 4, r5Y + 7);
  if (invoice.deliveryNoteDate) {
    doc.setFont('helvetica', 'bold');
    doc.text(formatDateIN(invoice.deliveryNoteDate), colPayMid + 4, r5Y + 15);
    doc.setFont('helvetica', 'normal');
  }

  const r6H = 18;
  const r6Y = r5Y + r5H;
  doc.line(colPayMid, r6Y, colPayMid, r6Y + r6H);
  doc.line(midX, r6Y + r6H, rightX, r6Y + r6H);
  doc.text('Dispatched through', midX + 4, r6Y + 7);
  doc.text('Destination', colPayMid + 4, r6Y + 7);
  doc.text(profile.state || 'Maharashtra', colPayMid + 4, r6Y + 15);

  const r7Y = r6Y + r6H;
  doc.setFontSize(6.3);
  doc.text('Terms of Delivery', midX + 4, r7Y + 8);
  doc.setFontSize(5.6);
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
  const descMaxWidth = col2 - col1 - 12;

  const drawItemsHeader = (y: number) => {
    const thH = 17;
    doc.rect(col0, y, contentWidth, thH);
    doc.line(col1, y, col1, y + thH);
    doc.line(col2, y, col2, y + thH);
    doc.line(col3, y, col3, y + thH);
    doc.line(col4, y, col4, y + thH);
    doc.line(col5, y, col5, y + thH);
    doc.line(col6, y, col6, y + thH);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.text('Sl', col0 + 4, y + 7);
    doc.text('No.', col0 + 3, y + 14);
    doc.text('Description of Goods', col1 + 4, y + 11);
    doc.text('HSN/SAC', col2 + 4, y + 11);
    doc.text('Quantity', col4 - 4, y + 11, { align: 'right' });
    doc.text('Rate', col5 - 4, y + 11, { align: 'right' });
    doc.text('per', col5 + 7, y + 11);
    doc.text('Amount', col7 - 4, y + 11, { align: 'right' });
    return y + thH;
  };

  let segTableTop = tableTopY;
  let curItemY = drawItemsHeader(tableTopY) + 11;
  let totalQty = 0;

  const ensureTableSpace = (neededH: number) => {
    if (curItemY + neededH > pageHeight - 190) {
      const segBottom = curItemY + 4;
      doc.line(col0, segBottom, col7, segBottom);
      doc.line(col0, segTableTop, col0, segBottom);
      doc.line(col1, segTableTop, col1, segBottom);
      doc.line(col2, segTableTop, col2, segBottom);
      doc.line(col3, segTableTop, col3, segBottom);
      doc.line(col4, segTableTop, col4, segBottom);
      doc.line(col5, segTableTop, col5, segBottom);
      doc.line(col6, segTableTop, col6, segBottom);
      doc.line(col7, segTableTop, col7, segBottom);
      doc.addPage();
      segTableTop = margin;
      curItemY = drawItemsHeader(margin) + 11;
    }
  };

  let slNo = 0;

  (invoice.items || []).forEach((item) => {
    slNo += 1;
    totalQty += item.quantity;
    const baseAmt = item.taxableAmount ?? item.lineTotal;
    const displayUnitRate = item.quantity > 0 ? round2(baseAmt / item.quantity) : baseAmt;
    const nameLines = doc.splitTextToSize(item.name || 'EV Item', descMaxWidth);

    const specs: string[] = [];
    if (item.itemType === 'vehicle') {
      specs.push(
        item.batterySerialNumber && item.chargerSerialNumber
          ? 'ELECTRIC TWO WHEELER WITH BATTERY & CHARGER'
          : 'ELECTRIC TWO WHEELER'
      );
      if (item.skuOrChassis) specs.push(`CHASSIS NO.- ${item.skuOrChassis}`);
      if (item.motorNumber) specs.push(`MOTOR NO.- ${item.motorNumber}`);
      if (item.controllerNumber) specs.push(`CONTROLLER NO.- ${item.controllerNumber}`);
      if (item.batterySerialNumber) specs.push(`BATTERY NO.- ${item.batterySerialNumber}`);
      if (item.chargerSerialNumber) specs.push(`CHARGER NO.- ${item.chargerSerialNumber}`);
    } else if (item.skuOrChassis) {
      specs.push(`SKU / PART NO.- ${item.skuOrChassis}`);
    }

    ensureTableSpace(nameLines.length * 9 + specs.length * 8 + 12);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.4);
    doc.text(String(slNo), col0 + 4, curItemY);
    doc.text(nameLines, col1 + 4, curItemY);
    doc.setFont('helvetica', 'normal');
    doc.text(
      item.hsnCode || (item.itemType === 'vehicle' ? '87112099' : '8714'),
      col2 + 4,
      curItemY
    );
    doc.setFont('helvetica', 'bold');
    doc.text(`${item.quantity} NOS`, col4 - 4, curItemY, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.text(
      displayUnitRate.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
      col5 - 4,
      curItemY,
      { align: 'right' }
    );
    doc.text('NOS', col5 + 7, curItemY);
    doc.setFont('helvetica', 'bold');
    doc.text(baseAmt.toLocaleString('en-IN', { minimumFractionDigits: 2 }), col7 - 4, curItemY, {
      align: 'right',
    });

    curItemY += Math.max(1, nameLines.length) * 9;

    doc.setFont('helvetica', 'oblique');
    doc.setFontSize(6.2);
    for (const spec of specs) {
      const wrapped = doc.splitTextToSize(spec, descMaxWidth - 6);
      doc.text(wrapped, col1 + 10, curItemY);
      curItemY += wrapped.length * 7.8;
    }
    curItemY += 3;
  });

  // Customer-facing EV Spares / Accessories Particulars (Combined or Itemized)
  spareLines.forEach((sp) => {
    slNo += 1;
    totalQty += sp.quantity;
    const spUnitRate = sp.quantity > 0 ? round2(sp.taxableAmount / sp.quantity) : sp.taxableAmount;
    const labelLines = doc.splitTextToSize(sp.label, descMaxWidth);
    ensureTableSpace(labelLines.length * 9 + 8);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.4);
    doc.text(String(slNo), col0 + 4, curItemY);
    doc.text(labelLines, col1 + 4, curItemY);
    doc.setFont('helvetica', 'normal');
    doc.text(sp.hsnCode, col2 + 4, curItemY);
    doc.setFont('helvetica', 'bold');
    doc.text(`${sp.quantity} NOS`, col4 - 4, curItemY, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.text(
      spUnitRate.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
      col5 - 4,
      curItemY,
      { align: 'right' }
    );
    doc.text('NOS', col5 + 7, curItemY);
    doc.setFont('helvetica', 'bold');
    doc.text(
      sp.taxableAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
      col7 - 4,
      curItemY,
      { align: 'right' }
    );
    curItemY += Math.max(1, labelLines.length) * 9 + 3;
  });

  // Additional Particulars / Remarks Section inside Description column
  const additionalLines = (invoice.additionalParticulars || [])
    .map((l) => l.trim())
    .filter(Boolean);
  if (additionalLines.length > 0) {
    ensureTableSpace(additionalLines.length * 8.5 + 14);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.6);
    doc.text('Additional Particulars / Remarks:', col1 + 4, curItemY);
    curItemY += 8.5;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.3);
    additionalLines.forEach((line, i) => {
      const wrapped = doc.splitTextToSize(`${i + 1}. ${line}`, descMaxWidth - 4);
      ensureTableSpace(wrapped.length * 8 + 4);
      doc.text(wrapped, col1 + 6, curItemY);
      curItemY += wrapped.length * 8;
    });
    curItemY += 4;
  }

  // In-table GST rows (multi-rate support — shown only after invoice finalization)
  if (docMeta.showOfficialTaxSummary && rateTaxRows.length > 0) {
    curItemY += 4;
    for (const rRow of rateTaxRows) {
      if (!invoice.isInterState) {
        const halfRate = rRow.gstRate / 2;
        ensureTableSpace(20);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.3);
        doc.text(`Outward CGST @ ${halfRate.toFixed(1)}%`, col2 - 8, curItemY, { align: 'right' });
        doc.setFont('helvetica', 'normal');
        doc.text(`${halfRate.toFixed(2)} %`, col5 - 4, curItemY, { align: 'right' });
        doc.text(
          rRow.cgstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
          col7 - 4,
          curItemY,
          { align: 'right' }
        );
        curItemY += 9.5;

        doc.setFont('helvetica', 'bold');
        doc.text(`Outward SGST @ ${halfRate.toFixed(1)}%`, col2 - 8, curItemY, { align: 'right' });
        doc.setFont('helvetica', 'normal');
        doc.text(`${halfRate.toFixed(2)} %`, col5 - 4, curItemY, { align: 'right' });
        doc.text(
          rRow.sgstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
          col7 - 4,
          curItemY,
          { align: 'right' }
        );
        curItemY += 9.5;
      } else {
        ensureTableSpace(12);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.3);
        doc.text(`Outward IGST @ ${rRow.gstRate.toFixed(1)}%`, col2 - 8, curItemY, {
          align: 'right',
        });
        doc.setFont('helvetica', 'normal');
        doc.text(`${rRow.gstRate.toFixed(2)} %`, col5 - 4, curItemY, { align: 'right' });
        doc.text(
          rRow.igstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
          col7 - 4,
          curItemY,
          { align: 'right' }
        );
        curItemY += 9.5;
      }
    }
  }

  // Round-off difference if any
  const totalTax = round2(invoice.cgstTotal + invoice.sgstTotal + invoice.igstTotal);
  const calcTotal = round2(invoice.taxableTotal + totalTax);
  const diff = round2(invoice.grandTotal - calcTotal);
  if (Math.abs(diff) > 0.009) {
    ensureTableSpace(12);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.text('Round Off', col2 - 8, curItemY, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.text(diff.toFixed(2), col7 - 4, curItemY, { align: 'right' });
    curItemY += 9.5;
  }

  // Table Bottom & Total Row
  const footerSummaryNeeded = (isGst ? 190 : 120) + hsnRows.length * 13;
  if (curItemY + footerSummaryNeeded > pageHeight - 28 && segTableTop > tableTopY) {
    // Keep total on current page, push footer if necessary
  }

  const minTableBottom = segTableTop === tableTopY ? 360 : segTableTop + 120;
  const tableBottomY = Math.max(curItemY + 12, minTableBottom);
  const totalRowH = 16;
  const totalRowTop = tableBottomY - totalRowH;

  doc.line(col0, totalRowTop, col7, totalRowTop);
  doc.line(col0, tableBottomY, col7, tableBottomY);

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

  doc.line(col0, segTableTop, col0, tableBottomY);
  doc.line(col1, segTableTop, col1, tableBottomY);
  doc.line(col2, segTableTop, col2, tableBottomY);
  doc.line(col3, segTableTop, col3, tableBottomY);
  doc.line(col4, segTableTop, col4, tableBottomY);
  doc.line(col5, segTableTop, col5, tableBottomY);
  doc.line(col6, segTableTop, col6, tableBottomY);
  doc.line(col7, segTableTop, col7, tableBottomY);

  let cursorY = tableBottomY;
  if (cursorY + footerSummaryNeeded > pageHeight - 25) {
    doc.addPage();
    cursorY = margin;
  }

  // 4. Amount Chargeable in Words
  const wordsTopY = cursorY;
  const wordsH = 22;
  doc.rect(col0, wordsTopY, contentWidth, wordsH);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text('Amount Chargeable (in words)', col0 + 4, wordsTopY + 8);
  doc.setFont('helvetica', 'oblique');
  doc.text('E. & O.E', col7 - 4, wordsTopY + 8, { align: 'right' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.8);
  doc.text(amountInWordsINR(invoice.grandTotal), col0 + 4, wordsTopY + 17);

  cursorY = wordsTopY + wordsH;

  // 5. Multi-Rate HSN/SAC Tax Breakdown Table (only for finalized GST invoices)
  if (docMeta.showOfficialTaxSummary && hsnRows.length > 0) {
    const hsnTopY = cursorY;
    const h0 = col0;
    const h1 = h0 + 175;
    const h2 = h1 + 90;
    const h3 = h2 + 45;
    const h4 = h3 + 55;
    const h5 = h4 + 45;
    const h6 = h5 + 55;
    const h7 = col7;

    const hsnH1 = 12;
    const hsnH2 = 10;
    const hsnHeaderH = hsnH1 + hsnH2;

    doc.rect(h0, hsnTopY, contentWidth, hsnHeaderH);
    doc.line(h1, hsnTopY, h1, hsnTopY + hsnHeaderH);
    doc.line(h2, hsnTopY, h2, hsnTopY + hsnHeaderH);
    doc.line(h4, hsnTopY, h4, hsnTopY + hsnHeaderH);
    doc.line(h6, hsnTopY, h6, hsnTopY + hsnHeaderH);

    doc.line(h2, hsnTopY + hsnH1, h6, hsnTopY + hsnH1);
    doc.line(h3, hsnTopY + hsnH1, h3, hsnTopY + hsnHeaderH);
    doc.line(h5, hsnTopY + hsnH1, h5, hsnTopY + hsnHeaderH);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.4);
    doc.text('HSN/SAC', h0 + 4, hsnTopY + 9);
    doc.text('Taxable Value', h2 - 4, hsnTopY + 9, { align: 'right' });
    if (!invoice.isInterState) {
      doc.text('CGST', (h2 + h4) / 2, hsnTopY + 9, { align: 'center' });
      doc.text('SGST/UTGST', (h4 + h6) / 2, hsnTopY + 9, { align: 'center' });
    } else {
      doc.text('IGST', (h2 + h4) / 2, hsnTopY + 9, { align: 'center' });
      doc.text('Cess', (h4 + h6) / 2, hsnTopY + 9, { align: 'center' });
    }
    doc.text('Total Tax Amount', h7 - 4, hsnTopY + 9, { align: 'right' });

    doc.text('Rate', h3 - 4, hsnTopY + hsnH1 + 8, { align: 'right' });
    doc.text('Amount', h4 - 4, hsnTopY + hsnH1 + 8, { align: 'right' });
    doc.text('Rate', h5 - 4, hsnTopY + hsnH1 + 8, { align: 'right' });
    doc.text('Amount', h6 - 4, hsnTopY + hsnH1 + 8, { align: 'right' });

    let rowY = hsnTopY + hsnHeaderH;
    const hsnRowH = 13;

    for (const row of hsnRows) {
      doc.rect(h0, rowY, contentWidth, hsnRowH);
      doc.line(h1, rowY, h1, rowY + hsnRowH);
      doc.line(h2, rowY, h2, rowY + hsnRowH);
      doc.line(h3, rowY, h3, rowY + hsnRowH);
      doc.line(h4, rowY, h4, rowY + hsnRowH);
      doc.line(h5, rowY, h5, rowY + hsnRowH);
      doc.line(h6, rowY, h6, rowY + hsnRowH);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.8);
      doc.text(row.hsnCode, h0 + 4, rowY + 9);
      doc.text(
        row.taxableValue.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
        h2 - 4,
        rowY + 9,
        { align: 'right' }
      );
      if (!invoice.isInterState) {
        doc.text(`${row.cgstRate.toFixed(2)}%`, h3 - 4, rowY + 9, { align: 'right' });
        doc.text(
          row.cgstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
          h4 - 4,
          rowY + 9,
          { align: 'right' }
        );
        doc.text(`${row.sgstRate.toFixed(2)}%`, h5 - 4, rowY + 9, { align: 'right' });
        doc.text(
          row.sgstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
          h6 - 4,
          rowY + 9,
          { align: 'right' }
        );
      } else {
        doc.text(`${row.igstRate.toFixed(2)}%`, h3 - 4, rowY + 9, { align: 'right' });
        doc.text(
          row.igstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
          h4 - 4,
          rowY + 9,
          { align: 'right' }
        );
        doc.text('0.00%', h5 - 4, rowY + 9, { align: 'right' });
        doc.text('0.00', h6 - 4, rowY + 9, { align: 'right' });
      }
      doc.text(
        row.totalTaxAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
        h7 - 4,
        rowY + 9,
        { align: 'right' }
      );
      rowY += hsnRowH;
    }

    // HSN Total Row
    const hsnTotH = 13;
    doc.rect(h0, rowY, contentWidth, hsnTotH);
    doc.line(h1, rowY, h1, rowY + hsnTotH);
    doc.line(h2, rowY, h2, rowY + hsnTotH);
    doc.line(h4, rowY, h4, rowY + hsnTotH);
    doc.line(h6, rowY, h6, rowY + hsnTotH);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.text('Total', h0 + 4, rowY + 9);
    doc.text(
      invoice.taxableTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
      h2 - 4,
      rowY + 9,
      { align: 'right' }
    );
    doc.text(
      (invoice.isInterState ? invoice.igstTotal : invoice.cgstTotal).toLocaleString('en-IN', {
        minimumFractionDigits: 2,
      }),
      h4 - 4,
      rowY + 9,
      { align: 'right' }
    );
    doc.text(
      (invoice.isInterState ? 0 : invoice.sgstTotal).toLocaleString('en-IN', {
        minimumFractionDigits: 2,
      }),
      h6 - 4,
      rowY + 9,
      { align: 'right' }
    );
    doc.text(
      totalTax.toLocaleString('en-IN', { minimumFractionDigits: 2 }),
      h7 - 4,
      rowY + 9,
      { align: 'right' }
    );

    const taxWordsY = rowY + hsnTotH;
    const taxWordsH = 16;
    doc.rect(h0, taxWordsY, contentWidth, taxWordsH);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.text(`Tax Amount (in words) : ${amountInWordsINR(totalTax)}`, h0 + 4, taxWordsY + 11);
    cursorY = taxWordsY + taxWordsH;
  }

  // 6. Footer Box: Declaration & Bank Details
  const footerTopY = cursorY;
  const footerH = 76;
  doc.rect(col0, footerTopY, contentWidth, footerH);
  doc.line(midX, footerTopY, midX, footerTopY + footerH);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.text('Declaration', col0 + 4, footerTopY + 9);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.3);
  const declText =
    profile.invoiceDeclaration?.trim() ||
    'We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.';
  const declLines = doc.splitTextToSize(declText, midX - col0 - 10);
  doc.text(declLines.slice(0, 3), col0 + 4, footerTopY + 18);
  if (profile.invoiceFooterNote?.trim()) {
    const noteLines = doc.splitTextToSize(profile.invoiceFooterNote.trim(), midX - col0 - 10);
    doc.text(noteLines.slice(0, 2), col0 + 4, footerTopY + 42);
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.text("Company's Bank Details", midX + 4, footerTopY + 9);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.4);
  if (profile.bankName || profile.bankAccountNumber || profile.bankBranchIfsc) {
    if (profile.bankName) {
      doc.text('Bank Name', midX + 4, footerTopY + 18);
      doc.text(`: ${profile.bankName}`, midX + 70, footerTopY + 18);
    }
    if (profile.bankAccountNumber) {
      doc.text('A/c No.', midX + 4, footerTopY + 26);
      doc.text(`: ${profile.bankAccountNumber}`, midX + 70, footerTopY + 26);
    }
    if (profile.bankBranchIfsc) {
      doc.text('Branch & IFS Code', midX + 4, footerTopY + 34);
      doc.text(`: ${profile.bankBranchIfsc}`, midX + 70, footerTopY + 34);
    }
  }

  const signDividerY = footerTopY + 38;
  doc.line(midX, signDividerY, rightX, signDividerY);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.text(`for ${sellerTitle}`, rightX - 6, signDividerY + 9, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  const sigY = footerTopY + footerH - 5;
  doc.text('Prepared by', midX + 10, sigY);
  doc.text('Verified by', midX + 90, sigY);
  doc.text('Authorised Signatory', rightX - 6, sigY, { align: 'right' });

  // 7. Outside Jurisdiction & Computer Generated Note
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.text(
    `SUBJECT TO ${profile.state ? profile.state.toUpperCase() : 'MAHARASHTRA'} JURISDICTION`,
    pageWidth / 2,
    footerTopY + footerH + 11,
    { align: 'center' }
  );
  doc.text(docMeta.footerGeneratedNote, pageWidth / 2, footerTopY + footerH + 19, {
    align: 'center',
  });

  if (docMeta.isDraft) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(180, 60, 0);
    doc.text('DRAFT — NOT A TAX INVOICE', leftX, 22);
    doc.setTextColor(20, 20, 20);
  }

  return doc;
}

export function downloadInvoicePDF(invoice: SaleInvoiceRecord, profile: BusinessProfile): void {
  const doc = buildInvoicePdfDocument(invoice, profile);
  doc.save(`${invoice.invoiceNumber.replace(/[/\\?%*:|"<>]/g, '-')}.pdf`);
}
