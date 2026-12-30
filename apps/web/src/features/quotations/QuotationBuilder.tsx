'use client';

import type { CreateQuotationRequest, Quotation, QuotationItemInput, UpdateQuotationRequest, VendorQuotationRequest } from '@pm/types';
import { useEffect, useRef, useState } from 'react';
import { api, seg } from '@/lib/api';
import { addDays, basisPointsToInput, formatMoney, paiseToInput, parsePercentToBasisPoints, parseRupees, todayInIndia } from '@/lib/format';
import { useDebounced } from '@/lib/hooks';
import { useIdempotencyKey } from '@/lib/idempotency';
import { QUOTATION_ITEM_TYPE_LABEL, optionsOf } from '@/lib/labels';
import { lineTotal, parseQuantity, quantityFromNumber, quantityToInput, quoteTotals, type QuoteItemType, type QuoteLine } from '@/lib/quote-math';
import { Button } from '@/components/ui/Button';
import { MoneyField, SelectField, TextAreaField, TextField, textOrNull, useFields } from '@/components/ui/Field';
import { Form, FormMessage, fail, useSubmit } from '@/components/ui/Form';
import { QuotationTotals } from './Totals';
import styles from './Quotation.module.css';

const MAX_LINES = 50;
const QUANTITY_MESSAGE = 'Enter a quantity, for example 2 or 2.5.';
const QUANTITY_DECIMALS_MESSAGE = 'Use at most two decimal places.';
const TAX_MESSAGE = 'Enter a percentage from 0 to 100, for example 18.';

interface LineState {
  /** Stable identity for React while lines are added and removed. */
  key: number;
  item_type: QuoteItemType | '';
  description: string;
  quantity: string;
  unit: string;
  unit_price: string;
  tax_rate: string;
}

function emptyLine(key: number): LineState {
  return { key, item_type: '', description: '', quantity: '', unit: '', unit_price: '', tax_rate: '' };
}

function linesOf(quotation: Quotation | null): LineState[] {
  if (!quotation || quotation.items.length === 0) return [emptyLine(1)];
  return quotation.items.map((item, index) => {
    const thousandths = quantityFromNumber(item.quantity);
    return {
      key: index + 1,
      item_type: item.item_type,
      description: item.description,
      quantity: thousandths === null ? '' : quantityToInput(thousandths),
      unit: item.unit ?? '',
      unit_price: paiseToInput(item.unit_price_amount),
      tax_rate: item.tax_rate_bp > 0 ? basisPointsToInput(item.tax_rate_bp) : '',
    };
  });
}

/** Why a typed quantity cannot be used, or null when it can. An empty field is left to `required`. */
function quantityProblem(text: string): string | null {
  if (text.trim() === '') return null;
  const thousandths = parseQuantity(text);
  if (thousandths === null) return QUANTITY_MESSAGE;
  if (thousandths === 0) return 'Enter a quantity greater than zero.';
  // The API stores quantities to two decimal places.
  if (thousandths % 10 !== 0) return QUANTITY_DECIMALS_MESSAGE;
  return null;
}

function taxProblem(text: string): string | null {
  if (text.trim() === '') return null;
  return parsePercentToBasisPoints(text) === null ? TAX_MESSAGE : null;
}

type Intent = 'draft' | 'submit';

/**
 * Builds a quotation from line items. Totals are worked out as the vendor types, in integer paise
 * with the server's own formula, but only as a preview: the server computes the figures it keeps.
 *
 * "Save draft" stores the quotation without sending it; "Submit quotation" stores it and sends it.
 * `quotation` is the vendor's current draft to carry on editing, if there is one.
 */
export function QuotationBuilder({
  request,
  quotation,
  onSaved,
}: {
  request: VendorQuotationRequest;
  quotation: Quotation | null;
  onSaved: (outcome: Intent) => Promise<void> | void;
}) {
  const draft = quotation && quotation.status === 'DRAFT' ? quotation : null;
  const currency = quotation?.currency ?? 'INR';
  const today = todayInIndia();
  const idem = useIdempotencyKey();

  // The draft this form writes to. Set from the server's answers, so a second save updates the first.
  const saved = useRef<{ id: string; version: number } | null>(draft ? { id: draft.id, version: draft.version } : null);
  useEffect(() => {
    if (!draft) return;
    const current = saved.current;
    if (!current || (current.id === draft.id && draft.version > current.version)) saved.current = { id: draft.id, version: draft.version };
  }, [draft]);

  const [lines, setLines] = useState<LineState[]>(() => linesOf(draft));
  const nextKey = useRef(lines.length + 1);
  const [terms, setTerm] = useFields({
    discount: draft && draft.discount_amount > 0 ? paiseToInput(draft.discount_amount) : '',
    estimated_days: draft ? String(draft.estimated_days) : '',
    warranty_days: draft?.warranty_days ? String(draft.warranty_days) : '',
    valid_until: draft && draft.valid_until >= today ? draft.valid_until : addDays(today, 15),
    notes: draft?.notes ?? '',
  });

  const intentRef = useRef<Intent>('draft');
  const [intent, setIntent] = useState<Intent>('draft');
  function choose(next: Intent) {
    intentRef.current = next;
    setIntent(next);
  }

  // ----- Lines -----------------------------------------------------------------------------------

  const listRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<{ index: number; target: 'title' | 'first-field' } | null>(null);

  // After a line is added or removed, put focus where the person's attention now is.
  useEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    pendingFocus.current = null;
    const line = listRef.current?.querySelector<HTMLElement>(`[data-line="${pending.index}"]`);
    const target = line?.querySelector<HTMLElement>(pending.target === 'title' ? '[data-line-title]' : 'select');
    (target ?? addButtonRef.current)?.focus();
  }, [lines.length]);

  function patchLine(index: number, change: Partial<LineState>) {
    setLines((previous) => previous.map((line, position) => (position === index ? { ...line, ...change } : line)));
  }

  function addLine() {
    if (lines.length >= MAX_LINES) return;
    pendingFocus.current = { index: lines.length, target: 'first-field' };
    setLines((previous) => [...previous, emptyLine(nextKey.current++)]);
  }

  function removeLine(index: number) {
    if (lines.length <= 1) return;
    // Messages are tied to line positions; after a removal they would sit under the wrong line.
    form.clear();
    pendingFocus.current = { index: Math.min(index, lines.length - 2), target: 'title' };
    setLines((previous) => previous.filter((_, position) => position !== index));
  }

  // ----- Live totals -----------------------------------------------------------------------------

  const figures = lines.map((line) => ({
    qty: line.quantity.trim() === '' ? null : parseQuantity(line.quantity),
    price: line.unit_price.trim() === '' ? null : parseRupees(line.unit_price),
    rate: line.tax_rate.trim() === '' ? 0 : parsePercentToBasisPoints(line.tax_rate),
  }));
  const quoteLines: QuoteLine[] = lines.map((line, index) => ({
    itemType: line.item_type === '' ? 'OTHER' : line.item_type,
    // A line with no type yet cannot be placed under material, labour or other, so it waits.
    qtyThousandths: line.item_type === '' ? null : figures[index]!.qty,
    unitPricePaise: figures[index]!.price,
    taxRateBp: figures[index]!.rate,
  }));
  const discountPaise = terms.discount.trim() === '' ? 0 : parseRupees(terms.discount);
  const totals = quoteTotals(quoteLines, discountPaise);
  const announcedTotal = useDebounced(totals.total, 800);

  // ----- Saving ----------------------------------------------------------------------------------

  /** Reads the form into the API's shape. Stops the submit with inline messages when something is not usable. */
  function readFields(): UpdateQuotationRequest & { items: QuotationItemInput[]; estimated_days: number; valid_until: string } {
    const errors: Record<string, string> = {};
    const items: QuotationItemInput[] = [];

    lines.forEach((line, index) => {
      const at = (field: string) => `items.${index}.${field}`;
      if (line.item_type === '') errors[at('item_type')] = 'Choose material, labour or other.';
      if (line.description.trim().length < 2) errors[at('description')] = 'Say what this line is for.';

      const quantity = parseQuantity(line.quantity);
      const quantityError = line.quantity.trim() === '' ? QUANTITY_MESSAGE : quantityProblem(line.quantity);
      if (quantityError) errors[at('quantity')] = quantityError;

      const price = line.unit_price.trim() === '' ? null : parseRupees(line.unit_price);
      if (price === null) errors[at('unit_price_amount')] = 'Enter the price for one unit in rupees, for example 450 or 450.50.';

      const rate = line.tax_rate.trim() === '' ? 0 : parsePercentToBasisPoints(line.tax_rate);
      if (rate === null) errors[at('tax_rate_bp')] = TAX_MESSAGE;

      if (line.item_type !== '' && quantity !== null && price !== null && rate !== null) {
        items.push({
          item_type: line.item_type,
          description: line.description.trim(),
          // Whole thousandths back to the JSON number the API takes (two decimals at most, checked above).
          quantity: quantity / 1000,
          unit: textOrNull(line.unit),
          unit_price_amount: price,
          tax_rate_bp: rate,
        });
      }
    });

    const discount = terms.discount.trim() === '' ? 0 : parseRupees(terms.discount);
    if (discount === null) errors.discount_amount = 'Enter the discount in rupees, for example 500.';
    else if (totals.complete && discount > totals.subtotal) errors.discount_amount = 'The discount cannot be more than the amount before tax.';

    const days = /^\d{1,3}$/.test(terms.estimated_days.trim()) ? Number.parseInt(terms.estimated_days.trim(), 10) : null;
    if (days === null || days < 1 || days > 365) errors.estimated_days = 'Enter the number of days, from 1 to 365.';

    let warranty: number | null = null;
    if (terms.warranty_days.trim() !== '') {
      warranty = /^\d{1,4}$/.test(terms.warranty_days.trim()) ? Number.parseInt(terms.warranty_days.trim(), 10) : null;
      if (warranty === null || warranty > 3650) errors.warranty_days = 'Enter the warranty in days, up to 3650, or leave it empty.';
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(terms.valid_until)) errors.valid_until = 'Choose the last day this quotation holds.';
    else if (terms.valid_until < today) errors.valid_until = 'Choose today or a later date.';

    if (Object.keys(errors).length > 0) fail(errors);

    return {
      items,
      discount_amount: discount ?? 0,
      estimated_days: days as number,
      warranty_days: warranty,
      valid_until: terms.valid_until,
      notes: textOrNull(terms.notes),
    };
  }

  const form = useSubmit(async () => {
    const fields = readFields();
    const existing = saved.current;
    let stored: Quotation;
    if (existing) {
      stored = await api.put<Quotation>(`/quotations/${seg(existing.id)}`, fields, { ifMatch: existing.version });
    } else {
      const body: CreateQuotationRequest = { quotation_request_id: request.id, ...fields };
      stored = await api.post<Quotation>('/quotations', body, { idempotencyKey: idem.keyFor(body) });
      idem.reset();
    }
    // From here on the draft exists: if sending it fails, the next attempt updates it instead of creating another.
    saved.current = { id: stored.id, version: stored.version };

    if (intentRef.current === 'submit') {
      await api.post<Quotation>(`/quotations/${seg(stored.id)}/submit`);
      await onSaved('submit');
    } else {
      await onSaved('draft');
    }
  });

  return (
    <Form form={form}>
      <div ref={listRef} className={styles.lines}>
        {lines.map((line, index) => {
          const amount = figures[index]!.qty !== null && figures[index]!.price !== null ? lineTotal(figures[index]!.qty!, figures[index]!.price!) : null;
          return (
            <fieldset key={line.key} className={styles.line} data-line={index}>
              <legend className="visually-hidden">Line {index + 1}</legend>
              <div className={styles.lineHead}>
                <span className={styles.lineTitle} tabIndex={-1} data-line-title>
                  Line {index + 1}
                </span>
                {lines.length > 1 ? (
                  <Button variant="quiet" size="sm" onClick={() => removeLine(index)}>
                    Remove<span className="visually-hidden"> line {index + 1}</span>
                  </Button>
                ) : null}
              </div>
              <div className={styles.lineBody}>
                <SelectField
                  label="Type"
                  name={`items.${index}.item_type`}
                  value={line.item_type}
                  onChange={(value) => patchLine(index, { item_type: value })}
                  options={optionsOf(QUOTATION_ITEM_TYPE_LABEL)}
                  required
                />
                <TextField
                  label="Description"
                  name={`items.${index}.description`}
                  value={line.description}
                  onChange={(value) => patchLine(index, { description: value })}
                  required
                  minLength={2}
                  maxLength={300}
                  autoComplete="off"
                />
                <div className={styles.pair}>
                  <TextField
                    label="Quantity"
                    name={`items.${index}.quantity`}
                    value={line.quantity}
                    onChange={(value) => patchLine(index, { quantity: value })}
                    required
                    inputMode="decimal"
                    autoComplete="off"
                    maxLength={12}
                    customError={quantityProblem(line.quantity)}
                  />
                  <TextField
                    label="Unit"
                    name={`items.${index}.unit`}
                    value={line.unit}
                    onChange={(value) => patchLine(index, { unit: value })}
                    maxLength={20}
                    autoComplete="off"
                    placeholder="nos, m, hours"
                  />
                </div>
                <div className={styles.pair}>
                  <MoneyField label="Price per unit" name={`items.${index}.unit_price_amount`} value={line.unit_price} onChange={(value) => patchLine(index, { unit_price: value })} required />
                  <TextField
                    label="Tax rate"
                    name={`items.${index}.tax_rate_bp`}
                    value={line.tax_rate}
                    onChange={(value) => patchLine(index, { tax_rate: value })}
                    inputMode="decimal"
                    autoComplete="off"
                    maxLength={6}
                    suffix="%"
                    customError={taxProblem(line.tax_rate)}
                  />
                </div>
                <p className={styles.lineTotal}>
                  <span>Line total before tax</span>
                  <span className={styles.lineTotalValue}>{formatMoney(amount, currency)}</span>
                </p>
              </div>
            </fieldset>
          );
        })}
      </div>

      <div>
        <Button ref={addButtonRef} onClick={addLine} disabled={lines.length >= MAX_LINES}>
          Add another line
        </Button>
      </div>

      <div className={styles.terms}>
        <MoneyField label="Discount" name="discount_amount" value={terms.discount} onChange={setTerm('discount')} hint="Taken off the amount before tax." />
        <TextField
          label="Days to complete"
          name="estimated_days"
          value={terms.estimated_days}
          onChange={setTerm('estimated_days')}
          required
          inputMode="numeric"
          pattern="[0-9]{1,3}"
          maxLength={3}
          autoComplete="off"
          suffix="days"
          hint="From the day you start."
        />
        <TextField
          label="Warranty"
          name="warranty_days"
          value={terms.warranty_days}
          onChange={setTerm('warranty_days')}
          inputMode="numeric"
          pattern="[0-9]{1,4}"
          maxLength={4}
          autoComplete="off"
          suffix="days"
          hint="Leave empty if you offer none."
        />
        <TextField label="Valid until" name="valid_until" type="date" value={terms.valid_until} onChange={setTerm('valid_until')} required min={today} hint="The last day this price holds." />
        <TextAreaField
          label="Notes"
          name="notes"
          value={terms.notes}
          onChange={setTerm('notes')}
          maxLength={2000}
          rows={3}
          hint="Anything the manager should know: brands, exclusions, access you need."
          className={styles.termsWide}
        />
      </div>

      <QuotationTotals title="Totals so far" currency={currency} figures={totals}>
        {totals.discountTooLarge ? <p className={styles.totalsWarning}>The discount is more than the amount before tax.</p> : null}
        {totals.tooLarge ? <p className={styles.totalsWarning}>This is more than a quotation can hold. Check the quantities and prices.</p> : null}
        <p className={styles.totalsNote}>
          {totals.complete ? 'Worked out as you type.' : 'Worked out as you type. Lines with a missing type, quantity or price are left out until they are filled in.'} The figures the server works out when you
          save are the final ones.
        </p>
        <p className="visually-hidden" role="status" aria-live="polite">
          Total so far {formatMoney(announcedTotal, currency)}
        </p>
      </QuotationTotals>

      <FormMessage />
      <div className={styles.submitRow}>
        <Button type="submit" variant="secondary" busy={form.busy && intent === 'draft'} busyLabel="Saving…" disabled={form.busy} onClick={() => choose('draft')}>
          Save draft
        </Button>
        <Button type="submit" variant="primary" busy={form.busy && intent === 'submit'} busyLabel="Submitting…" disabled={form.busy} onClick={() => choose('submit')}>
          Submit quotation
        </Button>
      </div>
    </Form>
  );
}
