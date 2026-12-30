'use client';

import type { Expense, ExpenseCategory, Property } from '@pm/types';
import Link from 'next/link';
import { useState } from 'react';
import { formatDate, plural } from '@/lib/format';
import { EXPENSE_CATEGORY_LABEL, EXPENSE_STATUS, label, lookup, optionsOf } from '@/lib/labels';
import { useList } from '@/lib/query';
import { STAFF_ROLES } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { RoleGate } from '@/components/shell/AppShell';
import { ButtonLink } from '@/components/ui/Button';
import { Money } from '@/components/ui/Facts';
import { SelectField } from '@/components/ui/Field';
import { FilterBar } from '@/components/ui/Filters';
import { PageBody, PageHeader } from '@/components/ui/Page';
import { EmptyState, ListView } from '@/components/ui/States';
import { StatusBadge } from '@/components/ui/Status';
import { DataTable, type Column } from '@/components/ui/Table';

export default function ExpensesPage() {
  return (
    <RoleGate roles={STAFF_ROLES}>
      <Expenses />
    </RoleGate>
  );
}

const columns: Column<Expense>[] = [
  {
    key: 'no',
    header: 'Expense',
    cell: (expense) => (
      <Link href={routes.expense(expense.id)} className="strong">
        {expense.expense_no}
      </Link>
    ),
    nowrap: true,
  },
  { key: 'date', header: 'Date', cell: (expense) => formatDate(expense.expense_date), nowrap: true },
  {
    key: 'place',
    header: 'Property',
    cell: (expense) => expense.unit_label || expense.property_name,
    hideOnPhone: true,
  },
  { key: 'category', header: 'Category', cell: (expense) => label(EXPENSE_CATEGORY_LABEL, expense.category), hideOnPhone: true },
  { key: 'description', header: 'Description', cell: (expense) => <span className="prose">{expense.description}</span>, hideOnPhone: true },
  { key: 'vendor', header: 'Vendor', cell: (expense) => expense.vendor_name ?? <span className="muted">–</span>, hideOnPhone: true },
  { key: 'total', header: 'Total', align: 'right', cell: (expense) => <Money value={expense.total_amount} currency={expense.currency} /> },
  { key: 'status', header: 'Status', cell: (expense) => <StatusBadge info={lookup(EXPENSE_STATUS, expense.status)} /> },
];

/** Void and rejected expenses stay in the list for the record but are not money spent. */
function counts(expense: Expense): boolean {
  return expense.status !== 'VOID' && expense.status !== 'REJECTED';
}

function Expenses() {
  const [propertyId, setPropertyId] = useState('');
  const [category, setCategory] = useState<ExpenseCategory | ''>('');
  const properties = useList<Property>('/properties');
  const list = useList<Expense>('/expenses', { property_id: propertyId, category });
  const filtered = propertyId !== '' || category !== '';

  const addButton = (
    <ButtonLink href={routes.expenseNew} variant="primary">
      Record expense
    </ButtonLink>
  );

  return (
    <PageBody>
      <PageHeader title="Expenses" actions={addButton}>
        Money spent on your properties. Closed maintenance requests add their cost here automatically.
      </PageHeader>
      <FilterBar>
        <SelectField
          label="Property"
          name="property_id"
          value={propertyId}
          onChange={setPropertyId}
          options={properties.items.map((property) => ({ value: property.id, label: property.name }))}
          placeholder="All properties"
        />
        <SelectField label="Category" name="category" value={category} onChange={setCategory} options={optionsOf(EXPENSE_CATEGORY_LABEL)} placeholder="All categories" />
      </FilterBar>
      <ListView
        list={list}
        empty={
          filtered ? (
            <EmptyState title="No expenses match these filters">
              <p>Choose another property or category to see more.</p>
            </EmptyState>
          ) : (
            <EmptyState title="No expenses recorded yet" action={addButton}>
              <p>Record property tax, utilities, insurance and other costs here. Repairs done through a work order are added when the maintenance request is closed.</p>
            </EmptyState>
          )
        }
      >
        {(items) => {
          const counted = items.filter(counts);
          const total = counted.reduce((sum, expense) => sum + expense.total_amount, 0);
          const excluded = items.length - counted.length;
          // One currency per organization; the first row's is used for the total.
          const currency = items[0]?.currency ?? 'INR';
          return (
            <>
              <DataTable
                caption="Expenses"
                columns={columns}
                rows={items}
                rowKey={(expense) => expense.id}
                footer={['Total', null, null, null, null, null, <Money key="total" value={total} currency={currency} />, null]}
              />
              <p className="small muted">
                {plural(items.length, 'expense')} shown.{excluded > 0 ? ` The total leaves out ${plural(excluded, 'void or rejected expense')}.` : ''}
              </p>
            </>
          );
        }}
      </ListView>
    </PageBody>
  );
}
