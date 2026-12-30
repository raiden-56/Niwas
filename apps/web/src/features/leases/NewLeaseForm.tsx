'use client';

import type { CreateLeaseRequest, Lease, Tenant, Unit } from '@pm/types';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { paiseToInput, todayInIndia } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { UNIT_TYPE_LABEL, label } from '@/lib/labels';
import { Button } from '@/components/ui/Button';
import { FieldGroup, SelectField, useFields } from '@/components/ui/Field';
import { Form, FormActions, SubmitButton, useSubmit } from '@/components/ui/Form';
import { Notice } from '@/components/ui/Status';
import { TermsFields, emptyTerms, readTerms, type TermsValues } from './terms';

export interface NewLeaseFormProps {
  /** Units that are vacant now. */
  units: Unit[];
  /** Tenants whose application is approved. */
  tenants: Tenant[];
  presetUnitId: string | null;
  presetTenantId: string | null;
  onCreated: (lease: Lease) => void;
  onCancel: () => void;
}

/** Joins an approved tenant to a vacant unit and sets the terms. The lease is created as a draft. */
export function NewLeaseForm({ units, tenants, presetUnitId, presetTenantId, onCreated, onCancel }: NewLeaseFormProps) {
  const idem = useIdempotencyKey();
  const presetUnit = units.find((unit) => unit.id === presetUnitId) ?? null;
  const presetTenant = tenants.find((tenant) => tenant.id === presetTenantId) ?? null;

  const [unitId, setUnitId] = useState(presetUnit?.id ?? '');
  const [tenantId, setTenantId] = useState(presetTenant?.id ?? '');
  const [values, set] = useFields<TermsValues>(() => ({ ...emptyTerms(), start_date: todayInIndia() }));

  // The rent follows the chosen unit's expected rent until the person types their own figure.
  const suggestedRent = useRef('');
  const rent = values.rent;
  const setRent = set('rent');
  useEffect(() => {
    const unit = units.find((candidate) => candidate.id === unitId);
    const suggestion = unit?.expected_rent_amount ? paiseToInput(unit.expected_rent_amount) : '';
    if (rent.trim() === '' || rent === suggestedRent.current) {
      if (suggestion !== rent) setRent(suggestion);
      suggestedRent.current = suggestion;
    }
    // Only a change of unit should move the rent, not each keystroke in the rent field.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unitId, units]);

  const form = useSubmit(async () => {
    const body: CreateLeaseRequest = { unit_id: unitId, tenant_id: tenantId, ...readTerms(values) };
    const created = await api.post<Lease>('/leases', body, { idempotencyKey: idem.keyFor(body) });
    idem.reset();
    onCreated(created);
  });

  const unitOptions = units.map((unit) => ({ value: unit.id, label: `${unit.property_name} / ${unit.unit_number} (${label(UNIT_TYPE_LABEL, unit.type)})` }));
  const tenantOptions = tenants.map((tenant) => ({ value: tenant.id, label: `${tenant.full_name} (${tenant.reference_no})` }));

  return (
    <Form form={form}>
      {presetTenantId && !presetTenant ? (
        <Notice tone="warn" role="note">
          The tenant you came from is not in the list because their application is not approved yet. Approve it first, or choose another tenant.
        </Notice>
      ) : null}
      {presetUnitId && !presetUnit ? (
        <Notice tone="warn" role="note">
          The unit you came from is not in the list because it is not vacant. Choose another unit.
        </Notice>
      ) : null}

      <div className="form-wide">
        <div className="form-cols">
      <FieldGroup legend="Who and where">
        <div className="grid-2">
          <SelectField label="Tenant" name="tenant_id" value={tenantId} onChange={setTenantId} options={tenantOptions} required hint="Only tenants with an approved application are listed." />
          <SelectField label="Unit" name="unit_id" value={unitId} onChange={setUnitId} options={unitOptions} required hint="Only vacant units are listed." />
        </div>
      </FieldGroup>

      <TermsFields values={values} set={set} />
        </div>
      </div>

      <FormActions>
        <SubmitButton busyLabel="Creating…">Create draft lease</SubmitButton>
        <Button onClick={onCancel}>Cancel</Button>
      </FormActions>
    </Form>
  );
}
