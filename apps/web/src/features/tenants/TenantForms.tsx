'use client';

import type { CreateTenantRequest, Tenant, UpdateTenantRequest } from '@pm/types';
import { api, seg } from '@/lib/api';
import { useIdempotencyKey } from '@/lib/idempotency';
import { Button } from '@/components/ui/Button';
import { TextAreaField, TextField, textOrNull, useFields } from '@/components/ui/Field';
import { Form, FormActions, SubmitButton, useSubmit } from '@/components/ui/Form';

/** Adds a tenant. The API creates the sign-in for the phone number and the tenant starts as invited. */
export function NewTenantForm({ onCreated, onCancel }: { onCreated: (tenant: Tenant) => void; onCancel: () => void }) {
  const idem = useIdempotencyKey();
  const [values, set] = useFields({ full_name: '', phone: '', email: '' });

  const form = useSubmit(async () => {
    const body: CreateTenantRequest = {
      full_name: values.full_name.trim(),
      phone: values.phone.trim(),
      email: textOrNull(values.email),
    };
    const created = await api.post<Tenant>('/tenants', body, { idempotencyKey: idem.keyFor(body) });
    idem.reset();
    onCreated(created);
  });

  return (
    <Form form={form}>
      <div className="grid-3">
      <TextField label="Full name" name="full_name" value={values.full_name} onChange={set('full_name')} required minLength={2} maxLength={120} autoComplete="off" autoFocus />
      <TextField
        label="Mobile number"
        name="phone"
        type="tel"
        inputMode="tel"
        value={values.phone}
        onChange={set('phone')}
        required
        maxLength={20}
        autoComplete="off"
        hint="Ten digits, or with the country code. The tenant signs in with this number."
      />
      <TextField label="Email" name="email" type="email" inputMode="email" value={values.email} onChange={set('email')} maxLength={200} autoComplete="off" />
      </div>
      <FormActions>
        <SubmitButton busyLabel="Adding…">Add tenant</SubmitButton>
        <Button onClick={onCancel}>Cancel</Button>
      </FormActions>
    </Form>
  );
}

/** Edits the details staff may change. The phone number is the tenant's sign-in and is not edited here. */
export function EditTenantForm({ tenant, onSaved, onCancel }: { tenant: Tenant; onSaved: (tenant: Tenant) => void; onCancel: () => void }) {
  const [values, set] = useFields({
    full_name: tenant.full_name,
    email: tenant.email ?? '',
    employer_name: tenant.employer_name ?? '',
    emergency_contact_name: tenant.emergency_contact_name ?? '',
    emergency_contact_phone: tenant.emergency_contact_phone ?? '',
    permanent_address: tenant.permanent_address ?? '',
  });

  const form = useSubmit(async () => {
    const body: UpdateTenantRequest = {
      full_name: values.full_name.trim(),
      email: textOrNull(values.email),
      employer_name: textOrNull(values.employer_name),
      emergency_contact_name: textOrNull(values.emergency_contact_name),
      emergency_contact_phone: textOrNull(values.emergency_contact_phone),
      permanent_address: textOrNull(values.permanent_address),
    };
    onSaved(await api.put<Tenant>(`/tenants/${seg(tenant.id)}`, body, { ifMatch: tenant.version }));
  });

  return (
    <Form form={form}>
      <div className="form-wide">
        <div className="form-cols">
      <div className="grid-2">
        <TextField label="Full name" name="full_name" value={values.full_name} onChange={set('full_name')} required minLength={2} maxLength={120} autoComplete="off" autoFocus />
        <TextField label="Email" name="email" type="email" inputMode="email" value={values.email} onChange={set('email')} maxLength={200} autoComplete="off" />
        <TextField label="Employer or business" name="employer_name" value={values.employer_name} onChange={set('employer_name')} maxLength={160} autoComplete="off" />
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
        <SubmitButton busyLabel="Saving…">Save changes</SubmitButton>
        <Button onClick={onCancel}>Cancel</Button>
      </FormActions>
    </Form>
  );
}
