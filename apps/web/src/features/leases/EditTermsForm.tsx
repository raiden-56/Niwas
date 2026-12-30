'use client';

import type { Lease } from '@pm/types';
import { api, seg } from '@/lib/api';
import { useFields } from '@/components/ui/Field';
import { Form, FormActions, SubmitButton, useSubmit } from '@/components/ui/Form';
import { TermsFields, readTerms, termsOf, type TermsValues } from './terms';

/** Changes the terms of a lease that is still a draft. The unit and tenant are fixed once created. */
export function EditTermsForm({ lease, onSaved }: { lease: Lease; onSaved: (lease: Lease) => Promise<void> | void }) {
  const [values, set] = useFields<TermsValues>(() => termsOf(lease));
  const form = useSubmit(async () => {
    const saved = await api.put<Lease>(`/leases/${seg(lease.id)}`, readTerms(values), { ifMatch: lease.version });
    await onSaved(saved);
  });
  return (
    <Form form={form}>
      <TermsFields values={values} set={set} />
      <FormActions>
        <SubmitButton busyLabel="Saving…">Save terms</SubmitButton>
      </FormActions>
    </Form>
  );
}
