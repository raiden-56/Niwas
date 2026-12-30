import { PAYMENT_MODE_LABEL, label } from '@/lib/labels';

/**
 * How an expense was paid. The API stores this as free text; these codes match the ones used for
 * vendor payments on work orders, so both kinds of expense read the same way.
 */
export const EXPENSE_PAYMENT_MODES: { value: string; label: string }[] = [
  { value: 'CASH', label: 'Cash' },
  { value: 'BANK_TRANSFER', label: 'Bank transfer' },
  { value: 'CHEQUE', label: 'Cheque' },
  { value: 'UPI', label: 'UPI' },
  { value: 'CARD', label: 'Card' },
];

/** A stored payment mode in words. Unknown text is shown as readable words, not dropped. */
export function paymentModeText(mode: string | null | undefined): string | null {
  if (!mode) return null;
  return EXPENSE_PAYMENT_MODES.find((item) => item.value === mode.toUpperCase())?.label ?? label(PAYMENT_MODE_LABEL, mode);
}
