'use client';

import type { Expense } from '@pm/types';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { api, seg } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { formatDate, formatInstantDate } from '@/lib/format';
import { EXPENSE_CATEGORY_LABEL, EXPENSE_STATUS, PAID_BY_LABEL, label, lookup } from '@/lib/labels';
import { useRecord } from '@/lib/query';
import { STAFF_ROLES, isOwnerLike } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { paymentModeText } from '@/features/expenses/expense-text';
import { RoleGate } from '@/components/shell/AppShell';
import { ActionPanel, ReasonForm, type PanelAction } from '@/components/ui/ActionPanel';
import { Facts, Money } from '@/components/ui/Facts';
import { FileOpenButton } from '@/components/ui/Files';
import { PageBody, PageHeader, Section } from '@/components/ui/Page';
import { QueryView } from '@/components/ui/States';
import { LiveMessage, StatusBadge } from '@/components/ui/Status';
import { TableFrame, tableStyles } from '@/components/ui/Table';

export default function ExpensePage() {
  const { id } = useParams<{ id: string }>();
  return (
    <RoleGate roles={STAFF_ROLES}>
      <ExpenseDetail id={id} />
    </RoleGate>
  );
}

function ExpenseDetail({ id }: { id: string }) {
  const query = useRecord<Expense>(`/expenses/${seg(id)}`);
  return <QueryView query={query}>{(expense) => <ExpenseView expense={expense} onChange={query.setData} />}</QueryView>;
}

function ExpenseView({ expense, onChange }: { expense: Expense; onChange: (expense: Expense) => void }) {
  const me = useMe();
  const [message, setMessage] = useState<string | null>(null);
  const canVoid = isOwnerLike(me.role) && expense.status !== 'VOID';

  const actions: PanelAction[] = canVoid
    ? [
        {
          key: 'void',
          label: 'Void this expense',
          variant: 'danger',
          render: (done) => (
            <ReasonForm
              intro="A void expense stays on record with your reason, but no longer counts towards what was spent. This cannot be undone."
              label="Reason for voiding"
              submitLabel="Void expense"
              variant="danger"
              onSubmit={async (reason) => {
                onChange(await api.post<Expense>(`/expenses/${seg(expense.id)}/void`, { reason }));
                setMessage('The expense was voided.');
                done();
              }}
            />
          ),
        },
      ]
    : [];

  return (
    <PageBody>
      <PageHeader
        title={label(EXPENSE_CATEGORY_LABEL, expense.category)}
        eyebrow={expense.expense_no}
        back={{ href: routes.expenses, label: 'Expenses' }}
        meta={<StatusBadge info={lookup(EXPENSE_STATUS, expense.status)} />}
      >
        <span className="prose">{expense.description}</span>
      </PageHeader>
      <LiveMessage message={message} />

      <div className="split">
        {isOwnerLike(me.role) ? <div className="split-side"><ActionPanel actions={actions} empty="This expense is void. Nothing more can be done to it." /></div> : null}
        <div className="stack-6">
          <Section title="Amount">
            <TableFrame label="Amount">
              <table className={tableStyles.table}>
                <tbody>
                  <tr>
                    <th scope="row">Amount before tax</th>
                    <td className={tableStyles.right}>
                      <Money value={expense.amount} currency={expense.currency} />
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">Tax</th>
                    <td className={tableStyles.right}>
                      <Money value={expense.tax_amount} currency={expense.currency} />
                    </td>
                  </tr>
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row">Total</th>
                    <td className={tableStyles.right}>
                      <Money value={expense.total_amount} currency={expense.currency} />
                    </td>
                  </tr>
                </tfoot>
              </table>
            </TableFrame>
          </Section>

          <Section title="Details">
            <Facts
              items={[
                { label: 'Date of expense', value: formatDate(expense.expense_date) },
                { label: 'Category', value: label(EXPENSE_CATEGORY_LABEL, expense.category) },
                { label: 'Property', value: <Link href={routes.property(expense.property_id)}>{expense.property_name}</Link> },
                { label: 'Unit', value: expense.unit_label ?? 'Whole property' },
                {
                  label: 'Vendor',
                  value: expense.vendor_id && expense.vendor_name ? <Link href={routes.vendor(expense.vendor_id)}>{expense.vendor_name}</Link> : expense.vendor_name,
                },
                expense.work_order_id ? { label: 'Work order', value: <Link href={routes.workOrder(expense.work_order_id)}>Open the work order</Link> } : null,
                { label: 'Recorded on', value: formatInstantDate(expense.created_at) },
              ]}
            />
          </Section>

          <Section title="Payment">
            <Facts
              items={[
                { label: 'Paid by', value: expense.paid_by ? label(PAID_BY_LABEL, expense.paid_by) : null },
                { label: 'How it was paid', value: paymentModeText(expense.payment_mode) },
                { label: 'Payment reference', value: expense.payment_reference ? <span className="mono">{expense.payment_reference}</span> : null },
                {
                  label: 'Bill or receipt',
                  value: expense.receipt_file_id ? <FileOpenButton fileId={expense.receipt_file_id}>Open the bill or receipt</FileOpenButton> : 'None attached',
                },
              ]}
            />
          </Section>
        </div>

      </div>
    </PageBody>
  );
}
