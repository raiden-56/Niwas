'use client';

import type { ApprovalItem, OwnerDashboard as OwnerDashboardData } from '@pm/types';
import Link from 'next/link';
import { useMe } from '@/lib/auth';
import { formatMoney, formatNumber, plural, timeAgo } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { PRIORITY, lookup } from '@/lib/labels';
import { useRecord } from '@/lib/query';
import { routes } from '@/lib/routes';
import { StaffPaymentsTable } from '@/features/rent/payments';
import { ButtonLink } from '@/components/ui/Button';
import { RowList, type RowItem } from '@/components/ui/Facts';
import { PageBody, PageHeader, Section } from '@/components/ui/Page';
import { EmptyState, QueryView } from '@/components/ui/States';
import { StatusBadge } from '@/components/ui/Status';
import { CollectionChart } from './CollectionChart';
import { DashboardTop, Glance, Hero, HeroFacts, HeroFigure, Meter } from './Panels';
import styles from './dashboard.module.css';

/**
 * The owner's (and administrator's) landing page: this month's rent, what is overdue, what is
 * waiting for a decision, how collection has gone month by month, and the latest payments.
 */
export function OwnerDashboard() {
  const me = useMe();
  const query = useRecord<OwnerDashboardData>('/dashboards/owner', { refreshMs: 60_000 });
  return (
    <PageBody>
      <PageHeader title="Dashboard">{me.organization.name}</PageHeader>
      <QueryView query={query}>{(dashboard) => <OwnerDashboardView dashboard={dashboard} />}</QueryView>
    </PageBody>
  );
}

/** "Just now" -> "just now", for use inside a sentence. */
function sentence(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function OwnerDashboardView({ dashboard }: { dashboard: OwnerDashboardData }) {
  const now = useNow();
  const currency = dashboard.currency;
  const billed = dashboard.rent_billed_amount;
  const collected = dashboard.rent_collected_amount;
  // The share of this month's billed rent that is in, as a whole percentage. It only reads 100% when all of it is in.
  const share = billed > 0 ? Math.min(collected / billed, 1) : 0;
  const sharePercent = share >= 1 ? 100 : Math.min(99, Math.round(share * 100));

  if (dashboard.properties_count === 0) {
    return (
      <EmptyState
        title="Start by adding a property"
        action={
          <ButtonLink href={routes.propertyNew} variant="primary">
            Add a property
          </ButtonLink>
        }
      >
        <p>Add the property and its units, then invite a tenant and draw up a lease. Rent, payments and maintenance for it will be summarised here.</p>
      </EmptyState>
    );
  }

  function approvalRow(item: ApprovalItem): RowItem {
    const place = item.unit_label ?? item.property_name;
    const recommendation =
      item.recommended_vendor_name && item.recommended_total_amount !== null
        ? `The manager recommends ${item.recommended_vendor_name} at ${formatMoney(item.recommended_total_amount, currency)}`
        : 'No recommendation recorded';
    return {
      key: item.maintenance_request_id,
      href: routes.maintenanceRequest(item.maintenance_request_id),
      title: item.title,
      detail: (
        <>
          <span className={styles.rowLine}>
            {item.reference_no} · {place}
          </span>
          <span className={styles.rowLine}>
            {plural(item.quotations_count, 'quotation')} · {recommendation}
          </span>
        </>
      ),
      aside: (
        <>
          {item.priority ? <StatusBadge info={lookup(PRIORITY, item.priority)} /> : null}
          <span className={styles.due}>Sent to you {sentence(timeAgo(item.waiting_since, now))}</span>
        </>
      ),
    };
  }

  return (
    <>
      <DashboardTop>
        <Hero label="Collected this month" link={{ href: routes.payments, text: 'All payments' }}>
          <HeroFigure
            value={formatMoney(collected, currency)}
            note={billed > 0 ? `${sharePercent}% of ${formatMoney(billed, currency)} billed` : 'No rent has been billed this month'}
          />
          <Meter share={share} label={billed > 0 ? `${sharePercent}% of this month’s billed rent has been collected` : 'No rent has been billed this month'} />
          <HeroFacts
            items={[
              { key: 'billed', label: 'Billed', value: formatMoney(billed, currency), href: routes.invoices },
              { key: 'pending', label: 'Still to collect', value: formatMoney(dashboard.rent_pending_amount, currency), href: routes.invoices },
              {
                key: 'overdue',
                label: 'Overdue',
                value: formatMoney(dashboard.overdue_amount, currency),
                note: plural(dashboard.overdue_invoices_count, 'invoice'),
                href: routes.invoices,
                tone: dashboard.overdue_invoices_count > 0 ? 'danger' : 'default',
              },
            ]}
          />
        </Hero>
        <Glance
          label="Portfolio, repairs and expenses"
          items={[
            {
              key: 'units',
              label: 'Units occupied',
              value: `${formatNumber(dashboard.occupied_units_count)} of ${formatNumber(dashboard.units_count)}`,
              note: `${formatNumber(dashboard.vacant_units_count)} vacant · ${plural(dashboard.properties_count, 'property', 'properties')}`,
              href: routes.properties,
            },
            { key: 'maintenance', label: 'Open maintenance', value: formatNumber(dashboard.open_maintenance_count), href: routes.maintenance },
            {
              key: 'approvals',
              label: 'Waiting for your approval',
              value: formatNumber(dashboard.pending_approvals_count),
              note: dashboard.pending_approvals_count > 0 ? 'Listed below' : undefined,
              tone: dashboard.pending_approvals_count > 0 ? 'warn' : 'default',
            },
            { key: 'expenses', label: 'Expenses this month', value: formatMoney(dashboard.expenses_month_amount, currency), href: routes.expenses },
          ]}
        />
      </DashboardTop>

      <Section title="Waiting for your approval" description="Quotations a property manager has recommended. Open one to compare every quotation and decide.">
        {dashboard.approvals.length === 0 ? (
          <p className="muted">Nothing is waiting for your approval.</p>
        ) : (
          <RowList label="Requests waiting for your approval" items={dashboard.approvals.map(approvalRow)} />
        )}
      </Section>

      <Section title="Rent billed and collected">
        <CollectionChart months={dashboard.collection_by_month} currency={currency} />
      </Section>

      <Section title="Recent payments" actions={<Link href={routes.payments}>All payments</Link>}>
        {dashboard.recent_payments.length === 0 ? (
          <p className="muted">No payments have been received yet. Payments tenants make online, and ones you record by hand, appear here.</p>
        ) : (
          <StaffPaymentsTable payments={dashboard.recent_payments} caption="Recent payments" showParty />
        )}
      </Section>
    </>
  );
}
