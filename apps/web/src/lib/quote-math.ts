/**
 * Quotation arithmetic in integer paise, the same way the server does it:
 *
 *   line total   = round(quantity x unit price)
 *   tax per line = round(line total x tax rate in basis points / 10000)
 *   total        = sum of line totals - discount + sum of tax
 *
 * Halves round up. A quantity is read from its typed text into whole thousandths, and every
 * product is taken with BigInt, so no step goes through a floating-point number. These figures
 * are a preview for the person typing; the server computes the amounts it stores.
 */

export type QuoteItemType = 'MATERIAL' | 'LABOUR' | 'OTHER';

/** Money above this (1,000 crore rupees, in paise) is refused by the API. */
export const MAX_MONEY_PAISE = 10_000_000_000_00;

function isWholeNonNegative(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function toSafeNumber(value: bigint): number | null {
  return value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null;
}

/**
 * A quantity as typed ("2", "2.5", "0.125") in whole thousandths (2000, 2500, 125).
 * Returns null when the text is not a non-negative number with at most three decimal places.
 */
export function parseQuantity(text: string): number | null {
  const match = /^(\d{1,9})(?:\.(\d{0,3}))?$/.exec(text.trim());
  if (!match) return null;
  const whole = Number.parseInt(match[1]!, 10);
  const fraction = Number.parseInt((match[2] ?? '').padEnd(3, '0') || '0', 10);
  const thousandths = whole * 1000 + fraction;
  return Number.isSafeInteger(thousandths) ? thousandths : null;
}

/** Thousandths as plain text for a quantity field: 2000 -> "2", 2500 -> "2.5", 125 -> "0.125". */
export function quantityToInput(thousandths: number): string {
  if (!isWholeNonNegative(thousandths)) return '';
  const whole = Math.floor(thousandths / 1000);
  const rest = thousandths % 1000;
  return rest === 0 ? String(whole) : `${whole}.${String(rest).padStart(3, '0').replace(/0+$/, '')}`;
}

/**
 * A quantity the API sent as a JSON number (for example 2.5) in whole thousandths.
 * The number is rounded to the nearest thousandth, which is exact for the two decimals the API stores.
 */
export function quantityFromNumber(quantity: number): number | null {
  if (!Number.isFinite(quantity) || quantity < 0) return null;
  const thousandths = Math.round(quantity * 1000);
  return Number.isSafeInteger(thousandths) ? thousandths : null;
}

/** round(quantity x unit price) in paise, or null when an input is not a whole number or the result is too large. */
export function lineTotal(qtyThousandths: number, unitPricePaise: number): number | null {
  if (!isWholeNonNegative(qtyThousandths) || !isWholeNonNegative(unitPricePaise)) return null;
  return toSafeNumber((BigInt(qtyThousandths) * BigInt(unitPricePaise) + 500n) / 1000n);
}

/** round(line total x rate / 10000) in paise, or null when an input is not a whole number. */
export function lineTax(lineTotalPaise: number, taxRateBp: number): number | null {
  if (!isWholeNonNegative(lineTotalPaise) || !isWholeNonNegative(taxRateBp)) return null;
  return toSafeNumber((BigInt(lineTotalPaise) * BigInt(taxRateBp) + 5000n) / 10000n);
}

export interface QuoteLine {
  itemType: QuoteItemType;
  /** Whole thousandths, from `parseQuantity`. Null while the field is empty or not valid. */
  qtyThousandths: number | null;
  /** Integer paise. Null while the field is empty or not valid. */
  unitPricePaise: number | null;
  /** Basis points: 1800 = 18%. Null while the field is not valid. */
  taxRateBp: number | null;
}

export interface QuoteTotals {
  /** The total of each line before tax, in the order given. Null for a line that cannot be worked out yet. */
  lineTotals: (number | null)[];
  material: number;
  labour: number;
  other: number;
  /** material + labour + other. */
  subtotal: number;
  discount: number;
  tax: number;
  /** subtotal - discount + tax. */
  total: number;
  /** False when a line was left out because a figure is missing or not valid. */
  complete: boolean;
  /** True when the discount is more than the amount before tax, which the API refuses. */
  discountTooLarge: boolean;
  /** True when a line or the total is above what the API accepts. */
  tooLarge: boolean;
}

/** Totals for the lines that can be worked out. Lines with a missing or invalid figure count as zero. */
export function quoteTotals(lines: readonly QuoteLine[], discountPaise: number | null): QuoteTotals {
  const sums: Record<QuoteItemType, bigint> = { MATERIAL: 0n, LABOUR: 0n, OTHER: 0n };
  let tax = 0n;
  let complete = true;
  let tooLarge = false;

  const lineTotals = lines.map((line) => {
    const amount = line.qtyThousandths === null || line.unitPricePaise === null ? null : lineTotal(line.qtyThousandths, line.unitPricePaise);
    const lineTaxAmount = amount === null || line.taxRateBp === null ? null : lineTax(amount, line.taxRateBp);
    if (amount === null || lineTaxAmount === null) {
      complete = false;
      return null;
    }
    if (amount > MAX_MONEY_PAISE) tooLarge = true;
    sums[line.itemType] += BigInt(amount);
    tax += BigInt(lineTaxAmount);
    return amount;
  });

  const discount = discountPaise !== null && isWholeNonNegative(discountPaise) ? discountPaise : 0;
  if (discountPaise !== null && !isWholeNonNegative(discountPaise)) complete = false;

  const subtotal = sums.MATERIAL + sums.LABOUR + sums.OTHER;
  const discountTooLarge = BigInt(discount) > subtotal;
  const total = subtotal - BigInt(discount) + tax;
  if (total > BigInt(MAX_MONEY_PAISE)) tooLarge = true;

  // Sums of safe integers can still pass the safe range in theory; cap so a figure is never silently wrong.
  const safe = (value: bigint): number => {
    const number = toSafeNumber(value < 0n ? 0n : value);
    if (number === null) {
      tooLarge = true;
      return Number.MAX_SAFE_INTEGER;
    }
    return number;
  };

  return {
    lineTotals,
    material: safe(sums.MATERIAL),
    labour: safe(sums.LABOUR),
    other: safe(sums.OTHER),
    subtotal: safe(subtotal),
    discount,
    tax: safe(tax),
    total: safe(total),
    complete,
    discountTooLarge,
    tooLarge,
  };
}
