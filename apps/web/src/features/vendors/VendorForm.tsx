'use client';

import type { CreateVendorRequest, MaintenanceCategory, UpdateVendorRequest, Vendor } from '@pm/types';
import { useState } from 'react';
import { api, seg } from '@/lib/api';
import { useIdempotencyKey } from '@/lib/idempotency';
import { MAINTENANCE_CATEGORY_LABEL, optionsOf } from '@/lib/labels';
import { Button } from '@/components/ui/Button';
import { TextAreaField, TextField, textOrNull, useFields } from '@/components/ui/Field';
import { Form, FormActions, SubmitButton, fail, useSubmit } from '@/components/ui/Form';
import { CheckboxGroup } from './CheckboxGroup';
import { gstinError } from './vendor-text';

/** "Indiranagar, Koramangala" or one per line -> a clean list without repeats. */
function parseAreas(text: string): string[] {
  const seen = new Set<string>();
  const areas: string[] = [];
  for (const part of text.split(/[\n,]/)) {
    const area = part.trim();
    const key = area.toLowerCase();
    if (area && !seen.has(key)) {
      seen.add(key);
      areas.push(area);
    }
  }
  return areas;
}

/** Adds a vendor, or edits one when `vendor` is given. The phone number is the sign-in and cannot be edited. */
export function VendorForm({ vendor, onSaved, onCancel }: { vendor?: Vendor; onSaved: (vendor: Vendor) => void; onCancel?: () => void }) {
  const idem = useIdempotencyKey();
  const [values, set] = useFields({
    business_name: vendor?.business_name ?? '',
    contact_name: vendor?.contact_name ?? '',
    phone: vendor?.phone ?? '',
    email: vendor?.email ?? '',
    gstin: vendor?.gstin ?? '',
    service_areas: (vendor?.service_areas ?? []).join('\n'),
  });
  const [categories, setCategories] = useState<MaintenanceCategory[]>(vendor?.categories ?? []);

  const form = useSubmit(async () => {
    if (categories.length === 0) fail({ categories: 'Choose at least one kind of work.' });
    const shared = {
      business_name: values.business_name.trim(),
      contact_name: values.contact_name.trim(),
      email: textOrNull(values.email),
      gstin: textOrNull(values.gstin.toUpperCase()),
      categories,
      service_areas: parseAreas(values.service_areas),
    };
    if (vendor) {
      const body: UpdateVendorRequest = shared;
      onSaved(await api.put<Vendor>(`/vendors/${seg(vendor.id)}`, body, { ifMatch: vendor.version }));
    } else {
      const body: CreateVendorRequest = { ...shared, phone: values.phone.trim() };
      const created = await api.post<Vendor>('/vendors', body, { idempotencyKey: idem.keyFor(body) });
      idem.reset();
      onSaved(created);
    }
  });

  return (
    <Form form={form}>
      <div className="form-wide">
        <div className="form-cols">
      <div className="grid-2">
        <TextField label="Business name" name="business_name" value={values.business_name} onChange={set('business_name')} required minLength={2} maxLength={160} autoFocus autoComplete="off" />
        <TextField label="Contact person" name="contact_name" value={values.contact_name} onChange={set('contact_name')} required minLength={2} maxLength={120} autoComplete="off" />
        {vendor ? (
          <TextField label="Mobile number" name="phone_display" value={values.phone} onChange={() => {}} readOnly hint="The vendor signs in with this number, so it cannot be changed here." />
        ) : (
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
            hint="Ten digits, or with the country code. The vendor signs in with this number."
          />
        )}
        <TextField label="Email" name="email" type="email" inputMode="email" value={values.email} onChange={set('email')} maxLength={160} autoComplete="off" />
        <TextField
          label="GSTIN"
          name="gstin"
          value={values.gstin}
          onChange={(text) => set('gstin')(text.toUpperCase())}
          maxLength={15}
          autoComplete="off"
          customError={gstinError(values.gstin)}
          hint="15 characters. Leave empty if the vendor is not registered for GST."
        />
      </div>
      <div className="stack-4">
      <CheckboxGroup
        legend="Kinds of work"
        name="categories"
        options={optionsOf(MAINTENANCE_CATEGORY_LABEL)}
        value={categories}
        onChange={setCategories}
        hint="Choose every kind of work this vendor takes on. Quotation requests are offered by category."
      />
      <TextAreaField
        label="Areas served"
        name="service_areas"
        value={values.service_areas}
        onChange={set('service_areas')}
        rows={3}
        maxLength={1000}
        hint="Localities or cities, one per line or separated by commas."
      />
      </div>
        </div>
      </div>
      <FormActions>
        <SubmitButton busyLabel="Saving…">{vendor ? 'Save changes' : 'Add vendor'}</SubmitButton>
        {onCancel ? <Button onClick={onCancel}>Cancel</Button> : null}
      </FormActions>
    </Form>
  );
}
