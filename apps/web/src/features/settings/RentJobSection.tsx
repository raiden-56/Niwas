'use client';

import type { RentCycleRequest, RentCycleResult } from '@pm/types';
import { useState } from 'react';
import { api } from '@/lib/api';
import { formatDate, formatNumber } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { Facts } from '@/components/ui/Facts';
import { TextField } from '@/components/ui/Field';
import { Form, FormActions, SubmitButton, useSubmit } from '@/components/ui/Form';
import { Section } from '@/components/ui/Page';
import { Notice } from '@/components/ui/Status';

/**
 * Runs the daily rent job on demand: issues invoices that have come due, marks unpaid ones
 * overdue, applies late fees, sends reminders and expires leases past their end date.
 */
export function RentJobSection() {
  const idem = useIdempotencyKey();
  const [asOf, setAsOf] = useState('');
  const [result, setResult] = useState<RentCycleResult | null>(null);

  const form = useSubmit(async () => {
    setResult(null);
    // `as_of` is only sent when filled in: production refuses it.
    const body: RentCycleRequest = asOf ? { as_of: asOf } : {};
    const outcome = await api.post<RentCycleResult>('/admin/jobs/rent-cycle', body, { idempotencyKey: idem.keyFor(body) });
    idem.reset();
    setResult(outcome);
  });

  return (
    <Section title="Rent job" description="The rent job runs by itself every day. Run it now if you do not want to wait, for example right after activating a lease.">
      <div className="stack-4 narrow">
        <Form form={form}>
          <TextField
            label="As of date"
            name="as_of"
            type="date"
            value={asOf}
            onChange={setAsOf}
            hint="Accepted outside production only, for trying out what happens on a later date. Leave empty to run for today."
          />
          <FormActions>
            <SubmitButton variant="secondary" busyLabel="Running…">
              Run the daily rent job now
            </SubmitButton>
          </FormActions>
        </Form>
        <div role="status" aria-live="polite">
          {result ? (
            <Notice tone="ok" title={`The rent job ran as of ${formatDate(result.as_of)}`}>
              <Facts
                columns={2}
                items={[
                  { label: 'Invoices issued', value: formatNumber(result.invoices_issued) },
                  { label: 'Invoices marked overdue', value: formatNumber(result.marked_overdue) },
                  { label: 'Late fees applied', value: formatNumber(result.late_fees_applied) },
                  { label: 'Reminders sent', value: formatNumber(result.reminders_sent) },
                  { label: 'Leases expired', value: formatNumber(result.leases_expired) },
                ]}
              />
            </Notice>
          ) : null}
        </div>
      </div>
    </Section>
  );
}
