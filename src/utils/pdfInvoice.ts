import { jsPDF } from 'jspdf';
import type { BusinessProfile, SaleInvoiceRecord } from '../types';
import { formatDateIN, formatINR } from './format';

/**
 * Generates and downloads an authentic Indian GST / Non-GST Tax Invoice PDF
 * with Chassis, Motor, Battery numbers for EV bikes and HSN / CGST / SGST / IGST breakdown.
 */
export function downloadInvoicePDF(invoice: SaleInvoiceRecord, profile: BusinessProfile): void {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 40;
  let y = 44;

  // Brand Header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(23, 23, 23);
  doc.text(profile.businessName, margin, y);

  doc.setFontSize(12);
  doc.setTextColor(245, 124, 0);
  doc.text(
    invoice.invoiceType === 'GST' ? 'TAX INVOICE' : 'BILL OF SUPPLY (NON-GST)',
    pageWidth - margin,
    y,
    { align: 'right' }
  );

  y += 16;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(115, 115, 115);
  doc.text(profile.address, margin, y);
  y += 13;
  doc.text(`Phone: ${profile.mobile}  |  Email: ${profile.email}`, margin, y);
  y += 13;
  doc.text(
    `GSTIN: ${profile.gstin}  |  State: ${profile.state} (${profile.stateCode})`,
    margin,
    y
  );

  // Horizontal divider
  y += 14;
  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(1);
  doc.line(margin, y, pageWidth - margin, y);
  y += 18;

  // Customer & Invoice Metadata
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(23, 23, 23);
  doc.text('Billed To:', margin, y);
  doc.text('Invoice Details:', pageWidth - margin - 180, y);

  y += 14;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(invoice.customerName, margin, y);
  doc.text(`Invoice No: ${invoice.invoiceNumber}`, pageWidth - margin - 180, y);

  y += 13;
  doc.setTextColor(82, 82, 82);
  doc.text(`Mobile: ${invoice.customerMobile}`, margin, y);
  doc.text(`Date: ${formatDateIN(invoice.invoiceDate)}`, pageWidth - margin - 180, y);

  y += 13;
  doc.text(invoice.customerAddress.slice(0, 58), margin, y);
  doc.text(`Payment: ${invoice.paymentMethod} (${invoice.status})`, pageWidth - margin - 180, y);

  if (invoice.customerGstin) {
    y += 13;
    doc.text(`Customer GSTIN: ${invoice.customerGstin}`, margin, y);
  }

  y += 22;

  // Table Header
  doc.setFillColor(248, 250, 252);
  doc.rect(margin, y - 12, pageWidth - margin * 2, 22, 'F');
  doc.setDrawColor(229, 231, 235);
  doc.rect(margin, y - 12, pageWidth - margin * 2, 22, 'S');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(23, 23, 23);
  doc.text('#', margin + 6, y + 2);
  doc.text('Item & Specifications', margin + 24, y + 2);
  doc.text('HSN', margin + 245, y + 2);
  doc.text('Qty', margin + 300, y + 2, { align: 'right' });
  doc.text('Rate', margin + 365, y + 2, { align: 'right' });
  doc.text('GST', margin + 430, y + 2, { align: 'right' });
  doc.text('Amount', pageWidth - margin - 6, y + 2, { align: 'right' });

  y += 22;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);

  invoice.items.forEach((item, idx) => {
    doc.setTextColor(23, 23, 23);
    doc.text(String(idx + 1), margin + 6, y);
    doc.text(item.name.slice(0, 44), margin + 24, y);
    doc.text(item.hsnCode, margin + 245, y);
    doc.text(String(item.quantity), margin + 300, y, { align: 'right' });
    doc.text(formatINR(item.unitPrice).replace('₹', 'Rs.'), margin + 365, y, { align: 'right' });
    doc.text(
      invoice.invoiceType === 'GST' ? `${item.gstRate}%` : '0%',
      margin + 430,
      y,
      { align: 'right' }
    );
    doc.text(formatINR(item.lineTotal).replace('₹', 'Rs.'), pageWidth - margin - 6, y, {
      align: 'right',
    });

    if (item.itemType === 'vehicle') {
      y += 12;
      doc.setFontSize(7.5);
      doc.setTextColor(115, 115, 115);
      doc.text(
        `Chassis: ${item.skuOrChassis}  |  Motor: ${item.motorNumber || '-'}  |  Battery: ${item.batterySerialNumber || '-'}`,
        margin + 24,
        y
      );
      doc.setFontSize(8.5);
    } else {
      y += 11;
      doc.setFontSize(7.5);
      doc.setTextColor(115, 115, 115);
      doc.text(`SKU: ${item.skuOrChassis}`, margin + 24, y);
      doc.setFontSize(8.5);
    }

    y += 10;
    doc.setDrawColor(241, 245, 249);
    doc.line(margin, y - 4, pageWidth - margin, y - 4);
    y += 8;
  });

  // Totals Block
  y += 8;
  const summaryX = pageWidth - margin - 210;
  const valueX = pageWidth - margin - 6;

  const drawRow = (label: string, val: string, bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(bold ? 10.5 : 9);
    doc.setTextColor(bold ? 23 : 82, bold ? 23 : 82, bold ? 23 : 82);
    doc.text(label, summaryX, y);
    doc.text(val.replace('₹', 'Rs.'), valueX, y, { align: 'right' });
    y += bold ? 18 : 14;
  };

  drawRow('Taxable Value', formatINR(invoice.taxableTotal));
  if (invoice.discountTotal > 0) {
    drawRow('Discount', `-${formatINR(invoice.discountTotal)}`);
  }
  if (invoice.invoiceType === 'GST') {
    if (invoice.isInterState) {
      drawRow('IGST', formatINR(invoice.igstTotal));
    } else {
      drawRow('CGST', formatINR(invoice.cgstTotal));
      drawRow('SGST', formatINR(invoice.sgstTotal));
    }
  }
  doc.setDrawColor(229, 231, 235);
  doc.line(summaryX, y - 6, valueX, y - 6);
  y += 4;
  drawRow('Grand Total', formatINR(invoice.grandTotal), true);
  drawRow('Amount Paid', formatINR(invoice.paidTotal));
  drawRow('Balance Due', formatINR(invoice.balanceDue));

  // Footer
  y = Math.max(y + 40, 740);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(115, 115, 115);
  doc.text('Authorized Signatory', pageWidth - margin, y, { align: 'right' });
  doc.text('Thank you for choosing ' + profile.businessName + '.', margin, y);

  doc.save(`${invoice.invoiceNumber}.pdf`);
}
