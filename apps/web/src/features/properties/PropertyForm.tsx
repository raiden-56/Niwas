'use client';

import type { CreatePropertyRequest, Property, PropertyType } from '@pm/types';
import { api, seg } from '@/lib/api';
import { useIdempotencyKey } from '@/lib/idempotency';
import { INDIA_STATES } from '@/lib/india';
import { PROPERTY_TYPE_LABEL, optionsOf } from '@/lib/labels';
import { Button } from '@/components/ui/Button';
import { SelectField, TextField, textOrNull, useFields } from '@/components/ui/Field';
import { Form, FormActions, SubmitButton, useSubmit } from '@/components/ui/Form';

/** Creates a property, or edits one when `property` is given. */
export function PropertyForm({ property, onSaved, onCancel }: { property?: Property; onSaved: (property: Property) => void; onCancel?: () => void }) {
  const idem = useIdempotencyKey();
  const [values, set] = useFields({
    name: property?.name ?? '',
    type: (property?.type ?? '') as PropertyType | '',
    address_line1: property?.address_line1 ?? '',
    address_line2: property?.address_line2 ?? '',
    locality: property?.locality ?? '',
    city: property?.city ?? '',
    state_code: property?.state_code ?? '',
    postal_code: property?.postal_code ?? '',
  });

  const form = useSubmit(async () => {
    const body: CreatePropertyRequest = {
      name: values.name.trim(),
      type: values.type as PropertyType,
      address_line1: values.address_line1.trim(),
      address_line2: textOrNull(values.address_line2),
      locality: textOrNull(values.locality),
      city: values.city.trim(),
      state_code: values.state_code,
      postal_code: values.postal_code.trim(),
    };
    if (property) {
      onSaved(await api.put<Property>(`/properties/${seg(property.id)}`, body, { ifMatch: property.version }));
    } else {
      const created = await api.post<Property>('/properties', body, { idempotencyKey: idem.keyFor(body) });
      idem.reset();
      onSaved(created);
    }
  });

  return (
    <Form form={form}>
      <div className="form-wide">
        <div className="form-cols">
      <div className="grid-2">
        <TextField label="Property name" name="name" value={values.name} onChange={set('name')} required minLength={2} maxLength={160} autoFocus />
        <SelectField label="Type" name="type" value={values.type} onChange={set('type')} options={optionsOf(PROPERTY_TYPE_LABEL)} required />
        <TextField
          label="Address line 1"
          name="address_line1"
          value={values.address_line1}
          onChange={set('address_line1')}
          required
          minLength={3}
          maxLength={200}
          autoComplete="off"
          className="span-all"
        />
        <TextField label="Address line 2" name="address_line2" value={values.address_line2} onChange={set('address_line2')} maxLength={200} autoComplete="off" className="span-all" />
      </div>
      <div className="grid-2">
        <TextField label="Locality" name="locality" value={values.locality} onChange={set('locality')} maxLength={120} autoComplete="off" />
        <TextField label="City" name="city" value={values.city} onChange={set('city')} required minLength={2} maxLength={80} autoComplete="off" />
        <SelectField label="State or union territory" name="state_code" value={values.state_code} onChange={set('state_code')} options={INDIA_STATES} required />
        <TextField
          label="PIN code"
          name="postal_code"
          value={values.postal_code}
          onChange={set('postal_code')}
          required
          inputMode="numeric"
          pattern="[0-9]{6}"
          maxLength={6}
          hint="Six digits."
          autoComplete="off"
        />
      </div>
        </div>
      </div>
      <FormActions>
        <SubmitButton busyLabel="Saving…">{property ? 'Save changes' : 'Add property'}</SubmitButton>
        {onCancel ? <Button onClick={onCancel}>Cancel</Button> : null}
      </FormActions>
    </Form>
  );
}
