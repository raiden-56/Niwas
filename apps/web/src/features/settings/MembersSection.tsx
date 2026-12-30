'use client';

import type { InviteMemberRequest, Member, Role } from '@pm/types';
import { useState } from 'react';
import { api } from '@/lib/api';
import { formatInstantDate } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { MEMBER_STATUS, ROLE_LABEL, label, lookup, optionsOf } from '@/lib/labels';
import { useList } from '@/lib/query';
import { Button } from '@/components/ui/Button';
import { RadioGroupField, SelectField, TextField, useFields } from '@/components/ui/Field';
import { FilterBar } from '@/components/ui/Filters';
import { Form, FormActions, SubmitButton, fail, useSubmit } from '@/components/ui/Form';
import { Card, Section } from '@/components/ui/Page';
import { EmptyState, ListView } from '@/components/ui/States';
import { LiveMessage, StatusBadge } from '@/components/ui/Status';
import { DataTable, type Column } from '@/components/ui/Table';

const columns: Column<Member>[] = [
  { key: 'name', header: 'Name', cell: (member) => <span className="strong">{member.full_name}</span> },
  { key: 'phone', header: 'Mobile', cell: (member) => (member.phone ? <span className="num">{member.phone}</span> : '–'), hideOnPhone: true },
  { key: 'role', header: 'Role', cell: (member) => label(ROLE_LABEL, member.role) },
  { key: 'status', header: 'Status', cell: (member) => <StatusBadge info={lookup(MEMBER_STATUS, member.status)} /> },
  { key: 'joined', header: 'Joined', cell: (member) => (member.joined_at ? formatInstantDate(member.joined_at) : 'Not yet'), hideOnPhone: true, nowrap: true },
];

type InviteRole = 'PROPERTY_MANAGER' | 'ADMIN';

/** Everyone with a sign-in to this organization, and the form to invite a manager or administrator. */
export function MembersSection() {
  const [role, setRole] = useState<Role | ''>('');
  const members = useList<Member>('/members', { role });
  const [inviting, setInviting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  return (
    <Section
      title="Members"
      description="Owners, administrators and property managers are invited here. Tenants and vendors get their sign-in when they are added on their own screens."
      actions={
        inviting ? null : (
          <Button size="sm" variant="primary" onClick={() => setInviting(true)}>
            Invite a member
          </Button>
        )
      }
    >
      <div className="stack-4">
        <LiveMessage message={message} />
        {inviting ? (
          <Card title="Invite a manager or administrator">
            <InviteForm
              onCancel={() => setInviting(false)}
              onInvited={(member) => {
                if (role === '' || role === member.role) {
                  members.setItems((items) => (items.some((item) => item.user_id === member.user_id) ? items.map((item) => (item.user_id === member.user_id ? member : item)) : [...items, member]));
                }
                setInviting(false);
                setMessage(`${member.full_name} was invited as ${label(ROLE_LABEL, member.role).toLowerCase()}. They can sign in with their mobile number.`);
              }}
            />
          </Card>
        ) : null}
        <FilterBar label="Member filters">
          <SelectField label="Role" name="role" value={role} onChange={setRole} options={optionsOf(ROLE_LABEL)} placeholder="All roles" />
        </FilterBar>
        <ListView
          list={members}
          empty={
            <EmptyState title={role === '' ? 'No members yet' : 'No members with this role'}>
              <p>{role === '' ? 'Invite a property manager to share the day-to-day work.' : 'Choose another role, or invite someone with the button above.'}</p>
            </EmptyState>
          }
        >
          {(items) => <DataTable caption="Members of this organization" columns={columns} rows={items} rowKey={(member) => `${member.user_id}:${member.role}`} />}
        </ListView>
      </div>
    </Section>
  );
}

function InviteForm({ onInvited, onCancel }: { onInvited: (member: Member) => void; onCancel: () => void }) {
  const idem = useIdempotencyKey();
  const [values, set] = useFields({ full_name: '', phone: '' });
  const [role, setRole] = useState<InviteRole | ''>('');

  const form = useSubmit(async () => {
    if (role === '') fail({ role: 'Choose a role.' });
    const body: InviteMemberRequest = { full_name: values.full_name.trim(), phone: values.phone.trim(), role };
    const member = await api.post<Member>('/invitations', body, { idempotencyKey: idem.keyFor(body) });
    idem.reset();
    onInvited(member);
  });

  return (
    <Form form={form}>
      <div className="grid-2">
        <TextField label="Full name" name="full_name" value={values.full_name} onChange={set('full_name')} required minLength={2} maxLength={120} autoFocus autoComplete="off" />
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
          hint="Ten digits, or with the country code. They sign in with this number."
        />
      </div>
      <RadioGroupField
        legend="Role"
        name="role"
        value={role}
        onChange={setRole}
        options={[
          { value: 'PROPERTY_MANAGER', label: ROLE_LABEL.PROPERTY_MANAGER, description: 'Runs the properties assigned to them: tenants, leases, rent and maintenance. Cannot change settings, void invoices or refund.' },
          { value: 'ADMIN', label: ROLE_LABEL.ADMIN, description: 'Can do everything the owner can, across every property, including these settings.' },
        ]}
      />
      <FormActions>
        <SubmitButton busyLabel="Inviting…">Send invitation</SubmitButton>
        <Button onClick={onCancel}>Cancel</Button>
      </FormActions>
    </Form>
  );
}
