'use client';

import type { IdType, SubmitApplicationRequest, Tenant } from '@pm/types';
import { api, seg } from '@/lib/api';
import { useIdempotencyKey } from '@/lib/idempotency';
import { ID_TYPE_LABEL, optionsOf } from '@/lib/labels';
import { SelectField, TextAreaField, TextField, textOrNull, useFields } from '@/components/ui/Field';
import { Form, FormActions, SubmitButton, useSubmit } from '@/components/ui/Form';
import { Notice } from '@/components/ui/Status';

/**
 * The tenant's application: identity document type and its last four characters, employer,
 * emergency contact and permanent address. Used by the tenant on their home page and by staff
 * filling it in on a tenant's behalf. Submitting moves the tenant to verification.
 */
export function ApplicationForm({ tenant, onSubmitted, forSelf }: { tenant: Tenant; onSubmitted: (tenant: Tenant) => void; forSelf: boolean }) {
  const idem = useIdempotencyKey();
  const [values, set] = useFields({
    id_type: (tenant.id_type ?? '') as IdType | '',
    id_last4: tenant.id_last4 ?? '',
    employer_name: tenant.employer_name ?? '',
    emergency_contact_name: tenant.emergency_contact_name ?? '',
    emergency_contact_phone: tenant.emergency_contact_phone ?? '',
    permanent_address: tenant.permanent_address ?? '',
  });

  const form = useSubmit(async () => {
    const body: SubmitApplicationRequest = {
      id_type: values.id_type as IdType,
      id_last4: values.id_last4.trim().toUpperCase(),
      employer_name: textOrNull(values.employer_name),
      emergency_contact_name: textOrNull(values.emergency_contact_name),
      emergency_contact_phone: textOrNull(values.emergency_contact_phone),
      permanent_address: textOrNull(values.permanent_address),
    };
    const updated = await api.post<Tenant>(`/tenants/${seg(tenant.id)}/submit-application`, body, { idempotencyKey: idem.keyFor(body) });
    idem.reset();
    onSubmitted(updated);
  });

  return (
    <Form form={form}>
      <Notice tone="info" role="note" title="Only the last four characters of the identity document are collected">
        <p>
          {forSelf ? 'Do not enter your full Aadhaar, PAN or passport number anywhere.' : 'Do not enter the full Aadhaar, PAN or passport number anywhere.'} The last four characters are enough for the manager to match the
          document they are shown in person.
        </p>
      </Notice>
      <div className="form-wide">
        <div className="form-cols">
      <div className="grid-2">
        <SelectField label="Identity document" name="id_type" value={values.id_type} onChange={set('id_type')} options={optionsOf(ID_TYPE_LABEL)} required />
        <TextField
          label="Last four characters of the document"
          name="id_last4"
          value={values.id_last4}
          onChange={set('id_last4')}
          required
          minLength={4}
          maxLength={4}
          pattern="[A-Za-z0-9]{4}"
          autoComplete="off"
          hint="Four letters or digits. Nothing more is stored."
        />
        <TextField label="Employer or business" name="employer_name" value={values.employer_name} onChange={set('employer_name')} maxLength={160} autoComplete="organization" />
      </div>
      <div className="grid-2">
        <TextField label="Emergency contact name" name="emergency_contact_name" value={values.emergency_contact_name} onChange={set('emergency_contact_name')} maxLength={120} autoComplete="off" />
        <TextField
          label="Emergency contact mobile number"
          name="emergency_contact_phone"
          type="tel"
          inputMode="tel"
          value={values.emergency_contact_phone}
          onChange={set('emergency_contact_phone')}
          maxLength={20}
          autoComplete="off"
        />
        <TextAreaField label="Permanent address" name="permanent_address" value={values.permanent_address} onChange={set('permanent_address')} maxLength={500} rows={3} className="span-all" />
      </div>
        </div>
      </div>
      <FormActions>
        <SubmitButton busyLabel="Submitting…">Submit application</SubmitButton>
      </FormActions>
    </Form>
  );
}
