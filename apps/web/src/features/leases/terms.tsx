'use client';

import type { CreateLeaseRequest, LateFeeType, Lease } from '@pm/types';
import { basisPointsToInput, formatBasisPoints, formatMoney, paiseToInput, parsePercentToBasisPoints } from '@/lib/format';
import { LATE_FEE_TYPE_LABEL, optionsOf } from '@/lib/labels';
import { CheckboxField, FieldGroup, MoneyField, SelectField, TextField, requiredPaise, rupeesToPaise, wholeNumber } from '@/components/ui/Field';
import { fail } from '@/components/ui/Form';

/**
 * The terms of a lease as form text. Shared by "create lease" and "edit terms" so both screens
 * ask for, check and send the terms in exactly the same way.
 */
export interface TermsValues extends Record<string, string | boolean> {
  start_date: string;
  end_date: string;
  rent: string;
  maintenance_charge: string;
  security_deposit: string;
  rent_due_day: string;
  grace_days: string;
  late_fee_type: LateFeeType | '';
  /** Rupees for a flat or per-day fee, a percentage for a percentage fee. */
  late_fee_value: string;
  late_fee_cap: string;
  partial_payment_allowed: boolean;
  min_partial: string;
  notice_period_days: string;
}

export type LeaseTerms = Omit<CreateLeaseRequest, 'unit_id' | 'tenant_id'>;

export function emptyTerms(): TermsValues {
  return {
    start_date: '',
    end_date: '',
    rent: '',
    maintenance_charge: '',
    security_deposit: '',
    rent_due_day: '5',
    grace_days: '',
    late_fee_type: 'NONE',
    late_fee_value: '',
    late_fee_cap: '',
    partial_payment_allowed: false,
    min_partial: '',
    notice_period_days: '30',
  };
}

export function termsOf(lease: Lease): TermsValues {
  return {
    start_date: lease.start_date,
    end_date: lease.end_date,
    rent: paiseToInput(lease.rent_amount),
    maintenance_charge: lease.maintenance_charge_amount ? paiseToInput(lease.maintenance_charge_amount) : '',
    security_deposit: lease.security_deposit_amount ? paiseToInput(lease.security_deposit_amount) : '',
    rent_due_day: String(lease.rent_due_day),
    grace_days: String(lease.grace_days),
    late_fee_type: lease.late_fee_type,
    late_fee_value: lease.late_fee_type === 'NONE' ? '' : lease.late_fee_type === 'PERCENT' ? basisPointsToInput(lease.late_fee_value) : paiseToInput(lease.late_fee_value),
    late_fee_cap: lease.late_fee_cap_amount === null ? '' : paiseToInput(lease.late_fee_cap_amount),
    partial_payment_allowed: lease.partial_payment_allowed,
    min_partial: lease.min_partial_amount === null ? '' : paiseToInput(lease.min_partial_amount),
    notice_period_days: String(lease.notice_period_days),
  };
}

/**
 * Converts the form text into the request body. Amounts become integer paise and a percentage
 * late fee becomes basis points. A bad value stops the submit with a message under its field.
 */
export function readTerms(values: TermsValues): LeaseTerms {
  if (values.end_date <= values.start_date) fail({ end_date: 'The end date must be after the start date.' });

  const rent = requiredPaise('rent_amount', values.rent, { min: 1, minMessage: 'The rent must be more than zero.' });
  const type: LateFeeType = values.late_fee_type === '' ? 'NONE' : values.late_fee_type;

  let lateFeeValue = 0;
  if (type === 'FLAT' || type === 'PER_DAY') {
    lateFeeValue = requiredPaise('late_fee_value', values.late_fee_value, { min: 1, minMessage: 'Enter the late fee.' });
  } else if (type === 'PERCENT') {
    const basisPoints = parsePercentToBasisPoints(values.late_fee_value);
    if (basisPoints === null || basisPoints === 0) fail({ late_fee_value: 'Enter a percentage between 0.01 and 100, for example 2 or 1.5.' });
    lateFeeValue = basisPoints;
  }

  let minPartial: number | null = null;
  if (values.partial_payment_allowed) {
    minPartial = rupeesToPaise('min_partial_amount', values.min_partial, {
      min: 1,
      minMessage: 'Enter an amount above zero, or leave this empty for no minimum.',
      max: rent,
      maxMessage: 'The minimum part payment cannot be more than the rent.',
    });
  }

  const graceDays = wholeNumber('grace_days', values.grace_days, { min: 0, max: 30 });
  const noticeDays = wholeNumber('notice_period_days', values.notice_period_days, { min: 0, max: 365 });

  const terms: LeaseTerms = {
    start_date: values.start_date,
    end_date: values.end_date,
    rent_amount: rent,
    maintenance_charge_amount: rupeesToPaise('maintenance_charge_amount', values.maintenance_charge) ?? 0,
    security_deposit_amount: rupeesToPaise('security_deposit_amount', values.security_deposit) ?? 0,
    rent_due_day: wholeNumber('rent_due_day', values.rent_due_day, { required: true, min: 1, max: 28 }) as number,
    late_fee_type: type,
    late_fee_value: lateFeeValue,
    late_fee_cap_amount: type === 'NONE' ? null : rupeesToPaise('late_fee_cap_amount', values.late_fee_cap),
    partial_payment_allowed: values.partial_payment_allowed,
    min_partial_amount: minPartial,
  };
  // Left empty, these two fall back to the organization's defaults on the server.
  if (graceDays !== null) terms.grace_days = graceDays;
  if (noticeDays !== null) terms.notice_period_days = noticeDays;
  return terms;
}

/** A lease's late fee in a sentence: "2% of the unpaid amount, up to ₹1,000.00". */
export function describeLateFee(lease: Pick<Lease, 'late_fee_type' | 'late_fee_value' | 'late_fee_cap_amount' | 'currency'>): string {
  let text: string;
  switch (lease.late_fee_type) {
    case 'NONE':
      return 'No late fee';
    case 'FLAT':
      text = `${formatMoney(lease.late_fee_value, lease.currency)} once the grace period ends`;
      break;
    case 'PER_DAY':
      text = `${formatMoney(lease.late_fee_value, lease.currency)} for each day late`;
      break;
    case 'PERCENT':
      text = `${formatBasisPoints(lease.late_fee_value)} of the unpaid amount`;
      break;
    default:
      return 'Not set';
  }
  return lease.late_fee_cap_amount !== null ? `${text}, up to ${formatMoney(lease.late_fee_cap_amount, lease.currency)}` : text;
}

type Setter = <K extends keyof TermsValues>(key: K) => (value: TermsValues[K]) => void;

/** The fields for a lease's terms. `set` is the setter from `useFields`. */
export function TermsFields({ values, set }: { values: TermsValues; set: Setter }) {
  const feeType = values.late_fee_type === '' ? 'NONE' : values.late_fee_type;
  return (
    <>
      <FieldGroup legend="Period">
        <div className="grid-2">
          <TextField label="Start date" name="start_date" type="date" value={values.start_date} onChange={set('start_date')} required />
          <TextField label="End date" name="end_date" type="date" value={values.end_date} onChange={set('end_date')} required min={values.start_date || undefined} />
        </div>
      </FieldGroup>

      <FieldGroup legend="Rent and deposit">
        <div className="grid-2">
          <MoneyField label="Monthly rent" name="rent_amount" value={values.rent} onChange={set('rent')} required />
          <MoneyField label="Monthly maintenance charge" name="maintenance_charge_amount" value={values.maintenance_charge} onChange={set('maintenance_charge')} hint="Billed with the rent each month." />
          <MoneyField label="Security deposit" name="security_deposit_amount" value={values.security_deposit} onChange={set('security_deposit')} />
          <TextField
            label="Rent due day"
            name="rent_due_day"
            value={values.rent_due_day}
            onChange={set('rent_due_day')}
            required
            inputMode="numeric"
            pattern="[0-9]{1,2}"
            maxLength={2}
            hint="Day of the month, 1 to 28."
          />
        </div>
      </FieldGroup>

      <FieldGroup legend="Late payment">
        <div className="grid-2">
          <TextField
            label="Grace days"
            name="grace_days"
            value={values.grace_days}
            onChange={set('grace_days')}
            inputMode="numeric"
            maxLength={2}
            suffix="days"
            hint="Days after the due date before rent counts as late. Leave empty to use the organization's default."
          />
          <SelectField label="Late fee" name="late_fee_type" value={values.late_fee_type} onChange={set('late_fee_type')} options={optionsOf(LATE_FEE_TYPE_LABEL)} required />
          {feeType === 'FLAT' || feeType === 'PER_DAY' ? (
            <MoneyField
              label={feeType === 'FLAT' ? 'Late fee amount' : 'Late fee per day'}
              name="late_fee_value"
              value={values.late_fee_value}
              onChange={set('late_fee_value')}
              required
            />
          ) : null}
          {feeType === 'PERCENT' ? (
            <TextField
              label="Late fee percentage"
              name="late_fee_value"
              value={values.late_fee_value}
              onChange={set('late_fee_value')}
              required
              inputMode="decimal"
              maxLength={6}
              suffix="%"
              hint="Of the unpaid amount, for example 2 or 1.5."
            />
          ) : null}
          {feeType !== 'NONE' ? (
            <MoneyField label="Late fee cap" name="late_fee_cap_amount" value={values.late_fee_cap} onChange={set('late_fee_cap')} hint="The most that can be charged on one invoice. Leave empty for no cap." />
          ) : null}
        </div>
      </FieldGroup>

      <FieldGroup legend="Part payments and notice">
        <CheckboxField
          label="Allow part payments"
          name="partial_payment_allowed"
          checked={values.partial_payment_allowed}
          onChange={set('partial_payment_allowed')}
          hint="When off, the tenant can only pay an invoice's full balance online."
        />
        <div className="grid-2">
          {values.partial_payment_allowed ? (
            <MoneyField label="Smallest part payment" name="min_partial_amount" value={values.min_partial} onChange={set('min_partial')} hint="Leave empty for no minimum." />
          ) : null}
          <TextField
            label="Notice period"
            name="notice_period_days"
            value={values.notice_period_days}
            onChange={set('notice_period_days')}
            inputMode="numeric"
            maxLength={3}
            suffix="days"
            hint="Leave empty for the default of 30 days."
          />
        </div>
      </FieldGroup>
    </>
  );
}
