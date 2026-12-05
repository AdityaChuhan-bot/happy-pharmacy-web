import type { AccountType, InvoiceItemInput, LedgerDirection } from './types';

export interface ComputedInvoiceLine {
  description: string;
  hsn_code: string;
  quantity_milli: number;
  unit: string;
  rate_paise: number;
  discount_bps: number;
  gst_rate_bps: number;
  gross_paise: number;
  discount_paise: number;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  igst_paise: number;
  line_total_paise: number;
}

export interface ComputedInvoiceTotals {
  lines: ComputedInvoiceLine[];
  subtotal_paise: number;
  discount_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  igst_paise: number;
  exact_total_paise: number;
  round_off_paise: number;
  grand_total_paise: number;
}

/**
 * Convert decimal rupees input (e.g. 125.5 or "125.50") to exact integer paise.
 */
export function rupeesToPaise(rupees: number | string): number {
  const num = typeof rupees === 'string' ? Number(rupees.trim()) : rupees;
  if (!Number.isFinite(num)) {
    throw new Error('Invalid monetary amount');
  }
  return Math.round(num * 100);
}

/**
 * Format integer paise using Indian numbering system (e.g. ₹1,24,500.50).
 */
export function formatRupees(paise: number, options?: { showSign?: boolean; omitSymbol?: boolean }): string {
  const safePaise = Math.round(paise || 0);
  const isNeg = safePaise < 0;
  const absRupees = Math.abs(safePaise) / 100;
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(absRupees);
  const symbol = options?.omitSymbol ? '' : '₹';
  if (isNeg) return `-${symbol}${formatted}`;
  if (options?.showSign && safePaise > 0) return `+${symbol}${formatted}`;
  return `${symbol}${formatted}`;
}

/**
 * Compute signed balance delta in paise for a ledger entry.
 * Customer: DR (invoice / debit given) increases receivable (+); CR (payment received) decreases (-).
 * Supplier: CR (purchase credit taken) increases payable (+); DR (payment made to supplier) decreases (-).
 */
export function computeSignedBalanceDelta(
  accountType: AccountType,
  direction: LedgerDirection,
  amountPaise: number,
): number {
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    throw new Error('Ledger amount must be a positive integer in paise');
  }
  if (accountType === 'CUSTOMER') {
    return direction === 'DR' ? amountPaise : -amountPaise;
  }
  // SUPPLIER
  return direction === 'CR' ? amountPaise : -amountPaise;
}

/**
 * Calculate GST invoice lines and totals purely in integer paise.
 */
export function calculateInvoiceTotals(
  items: InvoiceItemInput[],
  isInterstate: boolean,
  applyRoundOff = true,
): ComputedInvoiceTotals {
  if (!items || items.length === 0) {
    throw new Error('Invoice must include at least one line item');
  }

  let subtotalPaise = 0;
  let totalDiscountPaise = 0;
  let totalCgstPaise = 0;
  let totalSgstPaise = 0;
  let totalIgstPaise = 0;
  let exactTotalPaise = 0;

  const lines: ComputedInvoiceLine[] = items.map((item) => {
    const qtyMilli = Math.round(item.quantity * 1000);
    if (qtyMilli <= 0) {
      throw new Error(`Quantity must be greater than zero for "${item.description}"`);
    }
    if (!Number.isInteger(item.rate_paise) || item.rate_paise < 0) {
      throw new Error(`Invalid rate for "${item.description}"`);
    }
    const discountBps = Math.max(0, Math.min(10000, Math.round(item.discount_bps || 0)));
    const gstRateBps = Math.max(0, Math.min(2800, Math.round(item.gst_rate_bps || 0)));

    const grossPaise = Math.round((qtyMilli * item.rate_paise) / 1000);
    const discountPaise = Math.round((grossPaise * discountBps) / 10000);
    const taxablePaise = grossPaise - discountPaise;

    const totalTaxPaise = Math.round((taxablePaise * gstRateBps) / 10000);
    let cgstPaise = 0;
    let sgstPaise = 0;
    let igstPaise = 0;

    if (isInterstate) {
      igstPaise = totalTaxPaise;
    } else {
      cgstPaise = Math.floor(totalTaxPaise / 2);
      sgstPaise = totalTaxPaise - cgstPaise;
    }

    const lineTotalPaise = taxablePaise + cgstPaise + sgstPaise + igstPaise;

    subtotalPaise += grossPaise;
    totalDiscountPaise += discountPaise;
    totalCgstPaise += cgstPaise;
    totalSgstPaise += sgstPaise;
    totalIgstPaise += igstPaise;
    exactTotalPaise += lineTotalPaise;

    return {
      description: item.description.trim(),
      hsn_code: (item.hsn_code || '3004').trim(),
      quantity_milli: qtyMilli,
      unit: (item.unit || 'Nos').trim(),
      rate_paise: item.rate_paise,
      discount_bps: discountBps,
      gst_rate_bps: gstRateBps,
      gross_paise: grossPaise,
      discount_paise: discountPaise,
      taxable_paise: taxablePaise,
      cgst_paise: cgstPaise,
      sgst_paise: sgstPaise,
      igst_paise: igstPaise,
      line_total_paise: lineTotalPaise,
    };
  });

  const roundedGrandTotal = applyRoundOff
    ? Math.round(exactTotalPaise / 100) * 100
    : exactTotalPaise;
  const roundOffPaise = roundedGrandTotal - exactTotalPaise;

  return {
    lines,
    subtotal_paise: subtotalPaise,
    discount_paise: totalDiscountPaise,
    cgst_paise: totalCgstPaise,
    sgst_paise: totalSgstPaise,
    igst_paise: totalIgstPaise,
    exact_total_paise: exactTotalPaise,
    round_off_paise: roundOffPaise,
    grand_total_paise: roundedGrandTotal,
  };
}

/**
 * Determine Indian financial year label (e.g., "2026-27") for an ISO date string (YYYY-MM-DD).
 */
export function getFinancialYear(isoDate: string, fyStartMonth = 4): string {
  const parts = isoDate.split('-').map(Number);
  const year = parts[0] || new Date().getFullYear();
  const month = parts[1] || new Date().getMonth() + 1;
  const startYear = month >= fyStartMonth ? year : year - 1;
  const endShort = String((startYear + 1) % 100).padStart(2, '0');
  return `${startYear}-${endShort}`;
}

export function formatInvoiceNumber(prefix: string, financialYear: string, sequence: number): string {
  const cleanPrefix = (prefix || 'HP').replace(/\/+$/, '').trim();
  const padded = String(sequence).padStart(4, '0');
  return `${cleanPrefix}/${financialYear}/${padded}`;
}

const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
  'Seventeen', 'Eighteen', 'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigitsToWords(n: number): string {
  if (n < 20) return ONES[n];
  const ten = Math.floor(n / 10);
  const one = n % 10;
  return one ? `${TENS[ten]} ${ONES[one]}` : TENS[ten];
}

function integerToIndianWords(n: number): string {
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const hundred = Math.floor((n % 1000) / 100);
  const rem = n % 100;

  if (crore > 0) parts.push(`${integerToIndianWords(crore)} Crore`);
  if (lakh > 0) parts.push(`${twoDigitsToWords(lakh)} Lakh`);
  if (thousand > 0) parts.push(`${twoDigitsToWords(thousand)} Thousand`);
  if (hundred > 0) parts.push(`${ONES[hundred]} Hundred`);
  if (rem > 0) parts.push(twoDigitsToWords(rem));
  return parts.join(' ');
}

export function amountInIndianWords(paise: number): string {
  const absPaise = Math.abs(Math.round(paise || 0));
  const rupees = Math.floor(absPaise / 100);
  const remPaise = absPaise % 100;
  const rupeeWords = `Rupees ${integerToIndianWords(rupees)}`;
  if (remPaise === 0) return `${rupeeWords} Only`;
  return `${rupeeWords} and ${twoDigitsToWords(remPaise)} Paise Only`;
}
