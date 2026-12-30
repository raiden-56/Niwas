'use client';

import type { CreateUnitRequest, Furnishing, Unit, UnitType, UpdateUnitRequest } from '@pm/types';
import { api, seg } from '@/lib/api';
import { paiseToInput } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { FURNISHING_LABEL, OCCUPANCY_STATUS, UNIT_TYPE_LABEL, lookup, optionsOf } from '@/lib/labels';
import { Button } from '@/components/ui/Button';
import { MoneyField, SelectField, TextField, rupeesToPaise, useFields, wholeNumber } from '@/components/ui/Field';
import { Form, FormActions, SubmitButton, fail, useSubmit } from '@/components/ui/Form';

type ManualOccupancy = 'VACANT' | 'UNDER_MAINTENANCE' | 'INACTIVE';
const MANUAL: readonly ManualOccupancy[] = ['VACANT', 'UNDER_MAINTENANCE', 'INACTIVE'];

/** Adds a unit to a property, or edits one when `unit` is given. */
export function UnitForm({ propertyId, unit, onSaved, onCancel }: { propertyId: string; unit?: Unit; onSaved: (unit: Unit) => void; onCancel: () => void }) {
  const idem = useIdempotencyKey();
  // Occupancy follows the lease. It can only be set by hand between these three states.
  const manual = unit ? (MANUAL as readonly string[]).includes(unit.occupancy_status) : false;
  const [values, set] = useFields({
    unit_number: unit?.unit_number ?? '',
    type: (unit?.type ?? '') as UnitType | '',
    floor_level: unit?.floor_level?.toString() ?? '',
    bedrooms: unit?.bedrooms?.toString() ?? '',
    bathrooms: unit?.bathrooms?.toString() ?? '',
    carpet_area_sqft: unit?.carpet_area_sqft?.toString() ?? '',
    furnishing: (unit?.furnishing ?? '') as Furnishing | '',
    expected_rent: paiseToInput(unit?.expected_rent_amount),
    occupancy_status: (manual ? unit!.occupancy_status : '') as ManualOccupancy | '',
  });

  const form = useSubmit(async () => {
    const area = values.carpet_area_sqft.trim();
    if (area !== '' && !(Number(area) > 0)) fail({ carpet_area_sqft: 'Enter the area as a number greater than zero.' });
    const body: CreateUnitRequest = {
      unit_number: values.unit_number.trim(),
      type: values.type as UnitType,
      floor_level: wholeNumber('floor_level', values.floor_level, { min: -5, max: 200 }),
      bedrooms: wholeNumber('bedrooms', values.bedrooms, { min: 0, max: 20 }),
      bathrooms: wholeNumber('bathrooms', values.bathrooms, { min: 0, max: 20 }),
      carpet_area_sqft: area === '' ? null : Number(area),
      furnishing: values.furnishing === '' ? null : values.furnishing,
      expected_rent_amount: rupeesToPaise('expected_rent_amount', values.expected_rent),
    };
    if (unit) {
      const update: UpdateUnitRequest = { ...body };
      if (manual && values.occupancy_status !== '' && values.occupancy_status !== unit.occupancy_status) update.occupancy_status = values.occupancy_status;
      onSaved(await api.put<Unit>(`/units/${seg(unit.id)}`, update, { ifMatch: unit.version }));
    } else {
      const created = await api.post<Unit>(`/properties/${seg(propertyId)}/units`, body, { idempotencyKey: idem.keyFor(body) });
      idem.reset();
      onSaved(created);
    }
  });

  return (
    <Form form={form}>
      <div className="grid-3">
        <TextField label="Unit number" name="unit_number" value={values.unit_number} onChange={set('unit_number')} required maxLength={20} autoFocus hint="For example 3B or 201." />
        <SelectField label="Type" name="type" value={values.type} onChange={set('type')} options={optionsOf(UNIT_TYPE_LABEL)} required />
        <SelectField label="Furnishing" name="furnishing" value={values.furnishing} onChange={set('furnishing')} options={optionsOf(FURNISHING_LABEL)} placeholder="Not recorded" />
        <TextField label="Floor" name="floor_level" value={values.floor_level} onChange={set('floor_level')} inputMode="numeric" hint="0 for ground floor." />
        <TextField label="Bedrooms" name="bedrooms" value={values.bedrooms} onChange={set('bedrooms')} inputMode="numeric" />
        <TextField label="Bathrooms" name="bathrooms" value={values.bathrooms} onChange={set('bathrooms')} inputMode="numeric" />
        <TextField label="Carpet area" name="carpet_area_sqft" value={values.carpet_area_sqft} onChange={set('carpet_area_sqft')} inputMode="decimal" suffix="sq ft" />
        <MoneyField label="Expected monthly rent" name="expected_rent_amount" value={values.expected_rent} onChange={set('expected_rent')} />
        {unit ? (
          manual ? (
            <SelectField
              label="Occupancy"
              name="occupancy_status"
              value={values.occupancy_status}
              onChange={set('occupancy_status')}
              options={MANUAL.map((value) => ({ value, label: lookup(OCCUPANCY_STATUS, value).label }))}
              required
            />
          ) : (
            <TextField
              label="Occupancy"
              name="occupancy_status_display"
              value={lookup(OCCUPANCY_STATUS, unit.occupancy_status).label}
              onChange={() => {}}
              readOnly
              hint="Set by the unit's lease."
            />
          )
        ) : null}
      </div>
      <FormActions>
        <SubmitButton busyLabel="Saving…">{unit ? 'Save unit' : 'Add unit'}</SubmitButton>
        <Button onClick={onCancel}>Cancel</Button>
      </FormActions>
    </Form>
  );
}
