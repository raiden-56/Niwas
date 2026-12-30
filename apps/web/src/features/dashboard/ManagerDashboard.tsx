'use client';

import type { ManagerDashboard as ManagerDashboardData, ManagerTask } from '@pm/types';
import { useMe } from '@/lib/auth';
import { formatMoney, formatNumber, plural, timeLeft } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { MANAGER_TASK_LABEL, PRIORITY, label, lookup } from '@/lib/labels';
import { useRecord } from '@/lib/query';
import { entityHref, routes } from '@/lib/routes';
import { RowList, type RowItem } from '@/components/ui/Facts';
import { PageBody, PageHeader, Section } from '@/components/ui/Page';
import { EmptyState, QueryView } from '@/components/ui/States';
import { Badge, StatusBadge } from '@/components/ui/Status';
import { DashboardTop, Glance, Hero, Queue } from './Panels';
import styles from './dashboard.module.css';

/**
 * The property manager's landing page: the counts that say how the day stands, then the list of
 * things waiting on them, most urgent first as the API orders it.
 */
export function ManagerDashboard() {
  const query = useRecord<ManagerDashboardData>('/dashboards/manager', { refreshMs: 60_000 });
  return (
    <PageBody>
      <PageHeader title="Dashboard" />
      <QueryView query={query}>{(dashboard) => <ManagerDashboardView dashboard={dashboard} />}</QueryView>
    </PageBody>
  );
}

function ManagerDashboardView({ dashboard }: { dashboard: ManagerDashboardData }) {
  const me = useMe();
  const now = useNow();

  function taskRow(task: ManagerTask, index: number): RowItem {
    const due = timeLeft(task.due_at, now);
    return {
      key: `${task.kind}-${task.entity_id}-${index}`,
      // The link is built from the task's type and id only; an unknown type gets no link.
      href: entityHref(task.entity_type, task.entity_id, me.role),
      title: task.title,
      detail: (
        <>
          <span className={styles.rowLine}>{label(MANAGER_TASK_LABEL, task.kind)}</span>
          <span className={styles.rowLine}>{task.detail}</span>
        </>
      ),
      aside: (
        <>
          {task.priority ? <StatusBadge info={lookup(PRIORITY, task.priority)} /> : null}
          {due ? due.overdue ? <Badge tone="danger">{due.text}</Badge> : <span className={styles.due}>{due.text}</span> : null}
        </>
      ),
    };
  }

  return (
    <>
      <DashboardTop>
        <Hero label="Maintenance queue" link={{ href: routes.maintenance, text: 'All maintenance' }}>
          <Queue
            items={[
              {
                key: 'review',
                label: 'To review',
                value: formatNumber(dashboard.untriaged_count),
                note: 'New, no priority yet',
                href: routes.maintenance,
                tone: dashboard.untriaged_count > 0 ? 'warn' : 'default',
              },
              { key: 'quotations', label: 'Waiting for quotations', value: formatNumber(dashboard.awaiting_quotations_count), href: routes.maintenance },
              {
                key: 'verify',
                label: 'Work to check',
                value: formatNumber(dashboard.to_verify_count),
                note: 'Completed, not yet confirmed',
                href: routes.maintenance,
                tone: dashboard.to_verify_count > 0 ? 'warn' : 'default',
              },
              {
                key: 'late',
                label: 'Past resolve-by time',
                value: formatNumber(dashboard.sla_breached_count),
                href: routes.maintenance,
                tone: dashboard.sla_breached_count > 0 ? 'danger' : 'default',
              },
            ]}
          />
        </Hero>
        <Glance
          label="Rent and portfolio"
          items={[
            { key: 'open', label: 'Open maintenance', value: formatNumber(dashboard.open_maintenance_count), href: routes.maintenance },
            {
              key: 'overdue',
              label: 'Overdue rent',
              value: formatMoney(dashboard.overdue_amount, dashboard.currency),
              note: plural(dashboard.overdue_invoices_count, 'invoice'),
              href: routes.invoices,
              tone: dashboard.overdue_invoices_count > 0 ? 'danger' : 'default',
            },
            { key: 'properties', label: 'Properties', value: formatNumber(dashboard.properties_count), href: routes.properties },
            {
              key: 'units',
              label: 'Units occupied',
              value: `${formatNumber(dashboard.occupied_units_count)} of ${formatNumber(dashboard.units_count)}`,
              href: routes.properties,
            },
          ]}
        />
      </DashboardTop>

      <Section title="Waiting on you">
        {dashboard.tasks.length === 0 ? (
          dashboard.properties_count === 0 ? (
            <EmptyState title="No properties are assigned to you yet">
              <p>The owner assigns properties to a manager from each property’s page. Once one is assigned, its rent and maintenance work appears here.</p>
            </EmptyState>
          ) : (
            <EmptyState title="Nothing is waiting on you">
              <p>New maintenance requests, quotations to review, completed work to check and overdue rent appear here as they come up.</p>
            </EmptyState>
          )
        ) : (
          <RowList label="Tasks waiting on you" items={dashboard.tasks.map(taskRow)} />
        )}
      </Section>
    </>
  );
}
