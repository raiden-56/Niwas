'use client';

import type { Lease, LeaseEndRequest, LeaseNoticeRequest } from '@pm/types';
import { api, seg } from '@/lib/api';
import { addDays, todayInIndia } from '@/lib/format';
import type { ButtonVariant } from '@/components/ui/Button';
import { TextAreaField, TextField, useFields } from '@/components/ui/Field';
import { Form, FormActions, SubmitButton, fail, useSubmit } from '@/components/ui/Form';

/** Records that notice was given and when the tenant moves out. */
export function NoticeForm({ lease, onDone }: { lease: Lease; onDone: (lease: Lease) => void }) {
  const [values, set] = useFields(() => {
    const today = todayInIndia();
    return { notice_given_on: lease.notice_given_on ?? today, move_out_date: lease.move_out_date ?? addDays(today, lease.notice_period_days) };
  });

  const form = useSubmit(async () => {
    if (values.move_out_date < values.notice_given_on) fail({ move_out_date: 'The move-out date cannot be before the day notice was given.' });
    const body: LeaseNoticeRequest = { notice_given_on: values.notice_given_on, move_out_date: values.move_out_date };
    onDone(await api.post<Lease>(`/leases/${seg(lease.id)}/notice`, body));
  });

  return (
    <Form form={form}>
      <p className="muted">The lease moves into its notice period. Rent continues to be billed until the move-out date.</p>
      <TextField label="Notice given on" name="notice_given_on" type="date" value={values.notice_given_on} onChange={set('notice_given_on')} required />
      <TextField
        label="Move-out date"
        name="move_out_date"
        type="date"
        value={values.move_out_date}
        onChange={set('move_out_date')}
        required
        min={values.notice_given_on || undefined}
        hint={`The lease asks for ${lease.notice_period_days} days of notice.`}
      />
      <FormActions>
        <SubmitButton busyLabel="Saving…">Record notice</SubmitButton>
      </FormActions>
    </Form>
  );
}

/** Ends or terminates a lease: a written reason and, optionally, the date it ended. */
export function EndLeaseForm({
  lease,
  path,
  intro,
  submitLabel,
  variant = 'primary',
  onDone,
}: {
  lease: Lease;
  /** `end` or `terminate`. */
  path: 'end' | 'terminate';
  intro: string;
  submitLabel: string;
  variant?: ButtonVariant;
  onDone: (lease: Lease) => void;
}) {
  const [values, set] = useFields({ reason: '', end_date: lease.move_out_date ?? '' });

  const form = useSubmit(async () => {
    const body: LeaseEndRequest = { reason: values.reason.trim() };
    if (values.end_date) body.end_date = values.end_date;
    onDone(await api.post<Lease>(`/leases/${seg(lease.id)}/${path}`, body));
  });

  return (
    <Form form={form}>
      <p className="muted">{intro}</p>
      <TextAreaField label="Reason" name="reason" value={values.reason} onChange={set('reason')} required minLength={3} maxLength={500} rows={3} hint="Kept with the lease and in the audit log." />
      <TextField label="End date" name="end_date" type="date" value={values.end_date} onChange={set('end_date')} hint="Leave empty for today." />
      <FormActions>
        <SubmitButton variant={variant} busyLabel="Saving…">
          {submitLabel}
        </SubmitButton>
      </FormActions>
    </Form>
  );
}
