'use client';

import type { Organization, Priority, UpdateOrganizationRequest } from '@pm/types';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { paiseToInput } from '@/lib/format';
import { ORGANIZATION_TYPE_LABEL, PRIORITY, label, lookup } from '@/lib/labels';
import { setUser } from '@/lib/session';
import { gstinError } from '@/features/vendors/vendor-text';
import { FieldGroup, MoneyField, TextField, requiredPaise, textOrNull, useFields, wholeNumber } from '@/components/ui/Field';
import { Form, FormActions, SubmitButton, useSubmit } from '@/components/ui/Form';
import { LiveMessage } from '@/components/ui/Status';

const PRIORITIES: Priority[] = ['P1', 'P2', 'P3', 'P4'];

/** A whole number that must be filled in; `wholeNumber` with `required` never returns null. */
function requiredWhole(name: string, text: string, min: number, max: number): number {
  return wholeNumber(name, text, { required: true, min, max }) as number;
}

/**
 * The organization's name, GSTIN and working rules. Amounts are typed in rupees and sent as paise.
 * Every field is named with its path in the API body, so the API's own errors appear under it.
 */
export function OrganizationForm({ organization, onSaved }: { organization: Organization; onSaved: (organization: Organization) => void }) {
  const { user } = useAuth();
  const settings = organization.settings;
  const [saved, setSaved] = useState<string | null>(null);
  const [values, set] = useFields({
    name: organization.name,
    gstin: organization.gstin ?? '',
    managerLimit: paiseToInput(settings.manager_approval_limit_amount),
    directLimit: paiseToInput(settings.direct_assign_limit_amount),
    emergencyLimit: paiseToInput(settings.emergency_spend_limit_amount),
    quotationMin: String(settings.quotation_min_count),
    verificationHours: String(settings.tenant_verification_hours),
    leadDays: String(settings.invoice_lead_days),
    graceDays: String(settings.default_grace_days),
    slaP1: String(settings.sla_resolve_hours?.P1 ?? ''),
    slaP2: String(settings.sla_resolve_hours?.P2 ?? ''),
    slaP3: String(settings.sla_resolve_hours?.P3 ?? ''),
    slaP4: String(settings.sla_resolve_hours?.P4 ?? ''),
  });

  const sla: Record<Priority, string> = { P1: values.slaP1, P2: values.slaP2, P3: values.slaP3, P4: values.slaP4 };
  const setSla: Record<Priority, (value: string) => void> = { P1: set('slaP1'), P2: set('slaP2'), P3: set('slaP3'), P4: set('slaP4') };

  const form = useSubmit(async () => {
    setSaved(null);
    const body: UpdateOrganizationRequest = {
      name: values.name.trim(),
      gstin: textOrNull(values.gstin.toUpperCase()),
      settings: {
        manager_approval_limit_amount: requiredPaise('settings.manager_approval_limit_amount', values.managerLimit),
        direct_assign_limit_amount: requiredPaise('settings.direct_assign_limit_amount', values.directLimit),
        emergency_spend_limit_amount: requiredPaise('settings.emergency_spend_limit_amount', values.emergencyLimit),
        quotation_min_count: requiredWhole('settings.quotation_min_count', values.quotationMin, 1, 5),
        tenant_verification_hours: requiredWhole('settings.tenant_verification_hours', values.verificationHours, 1, 720),
        invoice_lead_days: requiredWhole('settings.invoice_lead_days', values.leadDays, 0, 15),
        default_grace_days: requiredWhole('settings.default_grace_days', values.graceDays, 0, 30),
        sla_resolve_hours: {
          P1: requiredWhole('settings.sla_resolve_hours.P1', sla.P1, 1, 2160),
          P2: requiredWhole('settings.sla_resolve_hours.P2', sla.P2, 1, 2160),
          P3: requiredWhole('settings.sla_resolve_hours.P3', sla.P3, 1, 2160),
          P4: requiredWhole('settings.sla_resolve_hours.P4', sla.P4, 1, 2160),
        },
      },
    };
    const updated = await api.put<Organization>('/organization', body, { ifMatch: organization.version });
    onSaved(updated);
    // The name is shown in the sidebar and the user menu; keep the signed-in profile in step.
    if (user && user.organization.id === updated.id && user.organization.name !== updated.name) {
      setUser({
        ...user,
        organization: { ...user.organization, name: updated.name },
        memberships: user.memberships.map((membership) => (membership.organization_id === updated.id ? { ...membership, organization_name: updated.name } : membership)),
      });
    }
    setSaved('The settings were saved.');
  });

  return (
    <Form form={form}>
      <FieldGroup legend="Organization">
        <div className="grid-2">
          <TextField label="Organization name" name="name" value={values.name} onChange={set('name')} required minLength={2} maxLength={160} autoComplete="organization" hint="Shown on invoices and receipts." />
          <TextField
            label="GSTIN"
            name="gstin"
            value={values.gstin}
            onChange={(text) => set('gstin')(text.toUpperCase())}
            maxLength={15}
            autoComplete="off"
            customError={gstinError(values.gstin)}
            hint="15 characters. Leave empty if the organization is not registered for GST."
          />
          <TextField label="Type" name="type_display" value={label(ORGANIZATION_TYPE_LABEL, organization.type)} onChange={() => {}} readOnly />
          <TextField label="Currency and time zone" name="locale_display" value={`${organization.currency}, ${organization.timezone}`} onChange={() => {}} readOnly />
        </div>
      </FieldGroup>

      <FieldGroup legend="Approval and spending limits" hint="These decide who has to approve maintenance spending. Amounts are in rupees.">
        <div className="grid-3">
          <MoneyField
            label="Manager approval limit"
            name="settings.manager_approval_limit_amount"
            value={values.managerLimit}
            onChange={set('managerLimit')}
            required
            hint="A property manager can approve a quotation up to this total on their own. Anything higher waits for the owner or an administrator."
          />
          <MoneyField
            label="Direct assignment limit"
            name="settings.direct_assign_limit_amount"
            value={values.directLimit}
            onChange={set('directLimit')}
            required
            hint="A vendor can be given a job without quotations when the estimated cost is at or below this."
          />
          <MoneyField
            label="Emergency spending limit"
            name="settings.emergency_spend_limit_amount"
            value={values.emergencyLimit}
            onChange={set('emergencyLimit')}
            required
            hint="Used instead of the direct assignment limit when a request is marked as an emergency."
          />
        </div>
      </FieldGroup>

      <FieldGroup legend="Maintenance">
        <div className="grid-2">
          <TextField
            label="Quotations needed"
            name="settings.quotation_min_count"
            value={values.quotationMin}
            onChange={set('quotationMin')}
            required
            inputMode="numeric"
            suffix="quotations"
            hint="How many quotations must come in before one can be sent for approval. Between 1 and 5."
          />
          <TextField
            label="Time for the tenant to confirm work"
            name="settings.tenant_verification_hours"
            value={values.verificationHours}
            onChange={set('verificationHours')}
            required
            inputMode="numeric"
            suffix="hours"
            hint="After completed work has waited this long without an answer, it is confirmed automatically. Between 1 and 720."
          />
        </div>
      </FieldGroup>

      <FieldGroup legend="Time allowed to resolve a request" hint="Counted from when a request is given its priority. A request that runs past this is marked as late. Between 1 and 2,160 hours.">
        <div className="grid-2">
          {PRIORITIES.map((priority) => (
            <TextField
              key={priority}
              label={lookup(PRIORITY, priority).label}
              name={`settings.sla_resolve_hours.${priority}`}
              value={sla[priority]}
              onChange={setSla[priority]}
              required
              inputMode="numeric"
              suffix="hours"
            />
          ))}
        </div>
      </FieldGroup>

      <FieldGroup legend="Rent">
        <div className="grid-2">
          <TextField
            label="Issue invoices ahead of the due date by"
            name="settings.invoice_lead_days"
            value={values.leadDays}
            onChange={set('leadDays')}
            required
            inputMode="numeric"
            suffix="days"
            hint="A rent invoice is issued this many days before it is due. Between 0 and 15."
          />
          <TextField
            label="Usual grace period"
            name="settings.default_grace_days"
            value={values.graceDays}
            onChange={set('graceDays')}
            required
            inputMode="numeric"
            suffix="days"
            hint="Days after the due date before rent counts as late, suggested for new leases. Between 0 and 30."
          />
        </div>
      </FieldGroup>

      <LiveMessage message={saved} />
      <FormActions>
        <SubmitButton busyLabel="Saving…">Save settings</SubmitButton>
      </FormActions>
    </Form>
  );
}
