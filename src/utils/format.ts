import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/**
 * Formats numbers using Indian numbering system (Lakhs / Crores): ₹1,25,000.00
 */
export function formatINR(amount: number, showDecimals = true): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const isNegative = safe < 0;
  const absVal = Math.abs(safe);
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: showDecimals ? 2 : 0,
  }).format(absVal);
  return `${isNegative ? '-' : ''}₹${formatted}`;
}

/**
 * Formats ISO date string or timestamp to Indian DD/MM/YYYY without UTC timezone drift on YYYY-MM-DD strings
 */
export function formatDateIN(input: string | number | Date | undefined | null): string {
  if (!input) return '—';
  if (typeof input === 'string') {
    const match = input.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
      return `${match[3]}/${match[2]}/${match[1]}`;
    }
  }
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return '—';
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  return `${day}/${month}/${year}`;
}

export function normalizeDateISO(input: string | undefined | null): string {
  if (!input) return '';
  const match = input.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : input.trim().slice(0, 10);
}

export function isDateInRange(
  dateStr: string | undefined | null,
  from?: string,
  to?: string
): boolean {
  const day = normalizeDateISO(dateStr);
  if (!day) return false;
  if (from && day < normalizeDateISO(from)) return false;
  if (to && day > normalizeDateISO(to)) return false;
  return true;
}

export function formatDateTimeIN(input: string | number | Date | undefined | null): string {
  if (!input) return '—';
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return '—';
  const datePart = formatDateIN(date);
  const hours = String(date.getHours()).padStart(2, '0');
  const mins = String(date.getMinutes()).padStart(2, '0');
  return `${datePart}, ${hours}:${mins}`;
}

export function sanitizeUserAccount<T extends object>(user: T): T {
  const safe = { ...user } as Record<string, unknown>;
  delete safe.issuedPassword;
  return safe as T;
}

export function todayISO(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function normalizeIdentifier(val: string): string {
  return val.trim().toUpperCase().replace(/\s+/g, '');
}

export function generateId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function downloadCSV(filename: string, headers: string[], rows: (string | number)[][]): void {
  const escapeCell = (cell: string | number): string => {
    const str = String(cell ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const csvContent = [
    headers.map(escapeCell).join(','),
    ...rows.map((r) => r.map(escapeCell).join(',')),
  ].join('\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function amountInWordsINR(num: number): string {
  const safe = Math.round(Number(num || 0) * 100) / 100;
  if (!safe || safe === 0) return 'INR Zero Only';

  const ones = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
    'Seventeen', 'Eighteen', 'Nineteen'
  ];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  function convertTwoDigits(n: number): string {
    if (n < 20) return ones[n];
    const rem = n % 10;
    return tens[Math.floor(n / 10)] + (rem ? ' ' + ones[rem] : '');
  }

  function convertThreeDigits(n: number): string {
    const h = Math.floor(n / 100);
    const rem = n % 100;
    if (h && rem) return ones[h] + ' Hundred ' + convertTwoDigits(rem);
    if (h) return ones[h] + ' Hundred';
    return convertTwoDigits(rem);
  }

  const integerPart = Math.floor(Math.abs(safe));
  const decimalPart = Math.round((Math.abs(safe) - integerPart) * 100);

  let n = integerPart;
  const parts: string[] = [];

  const crores = Math.floor(n / 10000000);
  n %= 10000000;
  const lakhs = Math.floor(n / 100000);
  n %= 100000;
  const thousands = Math.floor(n / 1000);
  n %= 1000;
  const hundreds = n;

  if (crores > 0) parts.push(convertThreeDigits(crores) + ' Crore');
  if (lakhs > 0) parts.push(convertTwoDigits(lakhs) + ' Lakh');
  if (thousands > 0) parts.push(convertTwoDigits(thousands) + ' Thousand');
  if (hundreds > 0) parts.push(convertThreeDigits(hundreds));

  let res = 'INR ' + (parts.join(' ') || 'Zero');
  if (decimalPart > 0) {
    res += ' and ' + convertTwoDigits(decimalPart) + ' paise';
  }
  res += ' Only';
  return res.replace(/\s+/g, ' ').trim();
}

export function toRtdbSafeIndexKey(val: string | undefined | null): string {
  return (val || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/[.#$/[\]]/g, '_');
}
