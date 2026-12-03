import { round2 } from './format';

export interface GstLineCalculation {
  enteredAmount: number;
  quantity: number;
  discount: number;
  gstRate: number;
  gstInclusive: boolean;
  taxableAmount: number;
  gstAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  finalAmount: number;
}

/**
 * Calculates GST breakup supporting both Inclusive and Exclusive modes:
 * - Inclusive: Taxable Value = Total Amount / (1 + GST Rate/100); GST Amount = Total Amount - Taxable Value
 * - Exclusive: GST Amount = Amount * (GST Rate/100); Final Amount = Amount + GST Amount
 */
export function calculateGstLine(params: {
  unitAmount: number;
  quantity: number;
  discount?: number;
  gstRate: number;
  gstInclusive?: boolean;
  isTaxable?: boolean;
  isInterState?: boolean;
}): GstLineCalculation {
  const qty = Math.max(0, Number(params.quantity || 0));
  const unitAmt = round2(Math.max(0, Number(params.unitAmount || 0)));
  const gross = round2(unitAmt * qty);
  const discount = round2(Math.min(gross, Math.max(0, Number(params.discount || 0))));
  const netEntered = round2(Math.max(0, gross - discount));
  const effectiveRate = params.isTaxable === false ? 0 : Math.max(0, Number(params.gstRate || 0));
  const gstInclusive = Boolean(params.gstInclusive);

  let taxableAmount = netEntered;
  let gstAmount = 0;
  let finalAmount = netEntered;

  if (effectiveRate > 0) {
    if (gstInclusive) {
      taxableAmount = round2(netEntered / (1 + effectiveRate / 100));
      gstAmount = round2(netEntered - taxableAmount);
      finalAmount = netEntered;
    } else {
      taxableAmount = netEntered;
      gstAmount = round2((taxableAmount * effectiveRate) / 100);
      finalAmount = round2(taxableAmount + gstAmount);
    }
  }

  const cgstAmount = params.isInterState ? 0 : round2(gstAmount / 2);
  const sgstAmount = params.isInterState ? 0 : round2(gstAmount - cgstAmount);
  const igstAmount = params.isInterState ? gstAmount : 0;

  return {
    enteredAmount: gross,
    quantity: qty,
    discount,
    gstRate: effectiveRate,
    gstInclusive,
    taxableAmount,
    gstAmount,
    cgstAmount,
    sgstAmount,
    igstAmount,
    finalAmount,
  };
}

export function maskAadhaar(raw?: string): string | undefined {
  if (!raw) return undefined;
  const digits = raw.replace(/\D/g, '');
  if (!digits) return undefined;
  if (digits.length <= 4) return 'XXXX-' + digits;
  return `XXXX-XXXX-${digits.slice(-4)}`;
}

export function maskPan(raw?: string): string | undefined {
  if (!raw) return undefined;
  const clean = raw.trim().toUpperCase();
  if (!clean) return undefined;
  if (clean.length < 6) return 'X'.repeat(clean.length);
  return `${clean.slice(0, 2)}XXXX${clean.slice(-4)}`;
}
