'use client';

import type { Payment, PaymentStatus } from '@pm/types';
import { useState } from 'react';
import { useMe } from '@/lib/auth';
import { PAYMENT_STATUS, optionsOf } from '@/lib/labels';
import { useList } from '@/lib/query';
import { isStaff } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { RENT_ROLES, StaffPaymentsTable, TenantPaymentRows } from '@/features/rent/payments';
import { RoleGate } from '@/components/shell/AppShell';
import { ButtonLink } from '@/components/ui/Button';
import { SelectField } from '@/components/ui/Field';
import { FilterBar } from '@/components/ui/Filters';
import { PageBody, PageHeader } from '@/components/ui/Page';
import { EmptyState, ListView } from '@/components/ui/States';

export default function PaymentsPage() {
  return (
    <RoleGate roles={RENT_ROLES}>
      <Payments />
    </RoleGate>
  );
}

function Payments() {
  const me = useMe();
  const staff = isStaff(me.role);
  const [status, setStatus] = useState<PaymentStatus | ''>('');
  const list = useList<Payment>('/payments/history', { status });

  return (
    <PageBody>
      <PageHeader title="Payments">{staff ? 'Every rent payment, online and offline. Open a payment for its receipt.' : 'Every payment you have made. Receipts are available for payments that were received.'}</PageHeader>
      <FilterBar>
        <SelectField label="Status" name="status" value={status} onChange={setStatus} options={optionsOf(PAYMENT_STATUS)} placeholder="All statuses" />
      </FilterBar>
      <ListView
        list={list}
        empty={
          status !== '' ? (
            <EmptyState title="No payments have this status">
              <p>Choose another status to see more.</p>
            </EmptyState>
          ) : staff ? (
            <EmptyState title="No payments yet" action={<ButtonLink href={routes.invoices}>Go to rent invoices</ButtonLink>}>
              <p>Payments appear here when a tenant pays online, or when you record cash, a bank transfer or a cheque against an invoice.</p>
            </EmptyState>
          ) : (
            <EmptyState title="No payments yet" action={<ButtonLink href={routes.invoices}>Go to rent</ButtonLink>}>
              <p>When you pay a rent invoice, the payment and its receipt will be listed here.</p>
            </EmptyState>
          )
        }
      >
        {(items) => (staff ? <StaffPaymentsTable payments={items} caption="Payments" showParty /> : <TenantPaymentRows payments={items} listLabel="Your payments" />)}
      </ListView>
    </PageBody>
  );
}
