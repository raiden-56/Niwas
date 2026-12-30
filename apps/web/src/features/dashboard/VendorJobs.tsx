'use client';

import type { VendorDashboard } from '@pm/types';
import Link from 'next/link';
import { formatNumber } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { useRecord } from '@/lib/query';
import { routes } from '@/lib/routes';
import { quotationRequestRow } from '@/features/quotations/rows';
import { workOrderRow } from '@/features/work-orders/helpers';
import { RowList, Stat, StatGrid } from '@/components/ui/Facts';
import { PageBody, PageHeader, Section } from '@/components/ui/Page';
import { EmptyState, QueryView } from '@/components/ui/States';

/**
 * The vendor's landing page: what is waiting for a price, and the jobs in hand.
 * Refreshes on its own every minute while the tab is visible, so a new request shows up.
 */
export function VendorJobs() {
  const query = useRecord<VendorDashboard>('/dashboards/vendor', { refreshMs: 60_000 });
  return (
    <PageBody>
      <PageHeader title="Jobs" />
      <QueryView query={query}>{(dashboard) => <VendorJobsView dashboard={dashboard} />}</QueryView>
    </PageBody>
  );
}

function VendorJobsView({ dashboard }: { dashboard: VendorDashboard }) {
  const now = useNow();
  const nothingYet = dashboard.quotation_requests.length === 0 && dashboard.work_orders.length === 0;

  return (
    <>
      <StatGrid>
        <Stat
          label="Waiting for your quotation"
          value={formatNumber(dashboard.open_quotation_requests_count)}
          href={routes.quotationRequests}
          tone={dashboard.open_quotation_requests_count > 0 ? 'warn' : 'default'}
        />
        <Stat label="Quotations sent" value={formatNumber(dashboard.quotations_submitted_count)} href={routes.quotationRequests} />
        <Stat label="Work orders in hand" value={formatNumber(dashboard.active_work_orders_count)} href={routes.workOrders} />
        <Stat
          label="Jobs completed"
          value={formatNumber(dashboard.completed_jobs_count)}
          note={dashboard.rating_avg === null ? 'No ratings yet' : `Rated ${dashboard.rating_avg.toFixed(1)} of 5`}
        />
      </StatGrid>

      {nothingYet ? (
        <EmptyState title="No jobs yet">
          <p>When a property manager asks you for a quotation or gives you a work order, it appears here and you get a notification.</p>
        </EmptyState>
      ) : (
        <>
          <Section title="Quotation requests" actions={<Link href={routes.quotationRequests}>All quotations</Link>}>
            {dashboard.quotation_requests.length === 0 ? (
              <p className="muted">Nobody is waiting for a quotation from you.</p>
            ) : (
              <RowList label="Quotation requests" items={dashboard.quotation_requests.map((request) => quotationRequestRow(request, now))} />
            )}
          </Section>

          <Section title="Work orders" actions={<Link href={routes.workOrders}>All work orders</Link>}>
            {dashboard.work_orders.length === 0 ? (
              <p className="muted">You have no work orders in hand.</p>
            ) : (
              <RowList label="Work orders" items={dashboard.work_orders.map((workOrder) => workOrderRow(workOrder, now))} />
            )}
          </Section>
        </>
      )}
    </>
  );
}
