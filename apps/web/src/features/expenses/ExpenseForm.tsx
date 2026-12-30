'use client';

import type { CreateExpenseRequest, Expense, ExpenseCategory, FileRef, Property, Unit, Vendor } from '@pm/types';
import { useState } from 'react';
import { api, errorMessage, seg } from '@/lib/api';
import { formatMoney, parseRupees, todayInIndia } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { EXPENSE_CATEGORY_LABEL, PAID_BY_LABEL, optionsOf } from '@/lib/labels';
import { useList } from '@/lib/query';
import { routes } from '@/lib/routes';
import { Button, ButtonLink } from '@/components/ui/Button';
import { MoneyField, SelectField, TextAreaField, TextField, requiredPaise, rupeesToPaise, textOrNull, useFields } from '@/components/ui/Field';
import { FileUploader } from '@/components/ui/Files';
import { Form, FormActions, SubmitButton, useSubmit } from '@/components/ui/Form';
import { EmptyState, ErrorState, Loading } from '@/components/ui/States';
import { EXPENSE_PAYMENT_MODES } from './expense-text';
import styles from './ExpenseForm.module.css';

type PaidBy = 'OWNER' | 'MANAGER' | 'ORGANIZATION';

/** Records money spent on a property: a tax bill, a utility, a repair paid outside a work order. */
export function ExpenseForm({ onSaved, onCancel }: { onSaved: (expense: Expense) => void; onCancel: () => void }) {
  const idem = useIdempotencyKey();
  const properties = useList<Property>('/properties');
  const vendors = useList<Vendor>('/vendors');
  const [values, set] = useFields({
    property_id: '',
    unit_id: '',
    category: '' as ExpenseCategory | '',
    vendor_id: '',
    description: '',
    expense_date: todayInIndia(),
    amount: '',
    tax_amount: '',
    paid_by: '' as PaidBy | '',
    payment_mode: '',
    payment_reference: '',
  });
  const [receipt, setReceipt] = useState<FileRef[]>([]);
  const units = useList<Unit>(values.property_id ? `/properties/${seg(values.property_id)}/units` : null);

  const form = useSubmit(async () => {
    const body: CreateExpenseRequest = {
      property_id: values.property_id,
      unit_id: values.unit_id || null,
      category: values.category as ExpenseCategory,
      vendor_id: values.vendor_id || null,
      description: values.description.trim(),
      expense_date: values.expense_date,
      amount: requiredPaise('amount', values.amount, { min: 1, minMessage: 'Enter an amount greater than zero.' }),
      tax_amount: rupeesToPaise('tax_amount', values.tax_amount) ?? 0,
      paid_by: values.paid_by || null,
      payment_mode: values.payment_mode || null,
      payment_reference: textOrNull(values.payment_reference),
      receipt_file_id: receipt[0]?.id ?? null,
    };
    const created = await api.post<Expense>('/expenses', body, { idempotencyKey: idem.keyFor(body) });
    idem.reset();
    onSaved(created);
  });

  if (properties.loading) return <Loading />;
  if (properties.error && properties.items.length === 0) return <ErrorState error={properties.error} onRetry={() => void properties.reload()} />;
  if (properties.items.length === 0) {
    return (
      <EmptyState title="Add a property first" action={<ButtonLink href={routes.properties}>Go to properties</ButtonLink>}>
        <p>Every expense belongs to a property. Once a property exists you can record expenses against it.</p>
      </EmptyState>
    );
  }

  const amount = parseRupees(values.amount);
  const tax = values.tax_amount.trim() === '' ? 0 : parseRupees(values.tax_amount);
  const total = amount !== null && tax !== null ? amount + tax : null;

  return (
    <Form form={form}>
      <div className="form-wide">
        <div className="form-cols">
      <div className="stack-4">
      <div className="grid-2">
        <SelectField
          label="Property"
          name="property_id"
          value={values.property_id}
          onChange={(value) => {
            set('property_id')(value);
            set('unit_id')('');
          }}
          options={properties.items.map((property) => ({ value: property.id, label: property.name }))}
          required
          autoFocus
        />
        <SelectField
          label="Unit"
          name="unit_id"
          value={values.unit_id}
          onChange={set('unit_id')}
          options={units.items.map((unit) => ({ value: unit.id, label: `Unit ${unit.unit_number}` }))}
          placeholder={values.property_id ? (units.loading ? 'Loading units…' : 'Whole property') : 'Choose a property first'}
          disabled={!values.property_id || units.loading}
          hint="Leave as whole property unless the expense is for one unit."
        />
        <SelectField label="Category" name="category" value={values.category} onChange={set('category')} options={optionsOf(EXPENSE_CATEGORY_LABEL)} required />
        <SelectField
          label="Vendor"
          name="vendor_id"
          value={values.vendor_id}
          onChange={set('vendor_id')}
          options={vendors.items.map((vendor) => ({ value: vendor.id, label: vendor.business_name }))}
          placeholder={vendors.loading ? 'Loading vendors…' : 'No vendor'}
          disabled={vendors.loading}
        />
        <TextAreaField
          label="What was it for"
          name="description"
          value={values.description}
          onChange={set('description')}
          required
          rows={2}
          maxLength={500}
          className="span-all"
          hint="For example: property tax for the second half of the year."
        />
      </div>

      <FileUploader
        label="Bill or receipt"
        name="receipt_file_id"
        purpose="DOCUMENT"
        value={receipt}
        onChange={setReceipt}
        single
        hint="A photo or PDF of the bill. It can be opened later from the expense."
      />
      </div>

      <div className="stack-4">
      <div className="grid-3">
        <TextField label="Date of expense" name="expense_date" type="date" value={values.expense_date} onChange={set('expense_date')} required max={todayInIndia()} />
        <MoneyField label="Amount before tax" name="amount" value={values.amount} onChange={set('amount')} required />
        <MoneyField label="Tax" name="tax_amount" value={values.tax_amount} onChange={set('tax_amount')} hint="GST or other tax on the bill, if any." />
      </div>

      <p className={styles.total} role="status">
        <span>Total</span>
        <span className="num strong">{total === null ? '–' : formatMoney(total)}</span>
      </p>

      <div className="grid-2">
        <SelectField label="Paid by" name="paid_by" value={values.paid_by} onChange={set('paid_by')} options={optionsOf(PAID_BY_LABEL)} placeholder="Not recorded" />
        <SelectField label="How it was paid" name="payment_mode" value={values.payment_mode} onChange={set('payment_mode')} options={EXPENSE_PAYMENT_MODES} placeholder="Not recorded" />
        <TextField
          label="Payment reference"
          name="payment_reference"
          value={values.payment_reference}
          onChange={set('payment_reference')}
          maxLength={120}
          autoComplete="off"
          hint="Bank reference, cheque number or receipt number."
          className="span-all"
        />
      </div>
      </div>
        </div>
      </div>

      {vendors.error ? (
        <p className="small muted" role="status">
          The vendor list could not be loaded ({errorMessage(vendors.error)}). You can still record the expense without a vendor.
        </p>
      ) : null}

      <FormActions>
        <SubmitButton busyLabel="Saving…">Record expense</SubmitButton>
        <Button onClick={onCancel}>Cancel</Button>
      </FormActions>
    </Form>
  );
}
