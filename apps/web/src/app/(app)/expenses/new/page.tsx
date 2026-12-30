'use client';

import { useRouter } from 'next/navigation';
import { STAFF_ROLES } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { ExpenseForm } from '@/features/expenses/ExpenseForm';
import { RoleGate } from '@/components/shell/AppShell';
import { Card, PageBody, PageHeader } from '@/components/ui/Page';

export default function NewExpensePage() {
  const router = useRouter();
  return (
    <RoleGate roles={STAFF_ROLES}>
      <PageBody>
        <PageHeader title="Record expense" back={{ href: routes.expenses, label: 'Expenses' }}>
          For money spent outside a work order, such as property tax, utilities or insurance. Closing a maintenance request records its own expense.
        </PageHeader>
        <Card>
          <ExpenseForm onSaved={(expense) => router.replace(routes.expense(expense.id))} onCancel={() => router.push(routes.expenses)} />
        </Card>
      </PageBody>
    </RoleGate>
  );
}
