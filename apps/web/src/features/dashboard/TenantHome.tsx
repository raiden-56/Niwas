'use client';

import type { Invoice, Lease, MaintenanceRequest, Tenant, TenantDashboard } from '@pm/types';
import Link from 'next/link';
import { useState } from 'react';
import { seg } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { formatDate, formatMoney, formatPeriod, timeAgo } from '@/lib/format';
import { INVOICE_STATUS, LEASE_STATUS, MAINTENANCE_CATEGORY_LABEL, MAINTENANCE_STATUS_FOR_TENANT, label, lookup } from '@/lib/labels';
import { useRecord } from '@/lib/query';
import { routes } from '@/lib/routes';
import { isPayable } from '@/features/rent/PayPanel';
import { TenantPaymentRows } from '@/features/rent/payments';
import { ApplicationForm } from '@/features/tenants/ApplicationForm';
import { ButtonLink } from '@/components/ui/Button';
import { Facts, Money, RowList } from '@/components/ui/Facts';
import { Card, PageBody, PageHeader, Section } from '@/components/ui/Page';
import { EmptyState, QueryView } from '@/components/ui/States';
import { Notice, StatusBadge } from '@/components/ui/Status';
import styles from './TenantHome.module.css';

/**
 * The tenant's home page.
 *
 * A tenant who has not sent their application yet sees the application form and nothing else.
 * Everyone else sees what they owe, their lease, their open maintenance requests and their
 * recent payments. Costs and quotations are never shown here.
 */
export function TenantHome() {
  const me = useMe();
  const tenantQuery = useRecord<Tenant>(me.tenant_id ? `/tenants/${seg(me.tenant_id)}` : null);
  // True from the moment the application is sent until the page is left, to thank the tenant once.
  const [justSubmitted, setJustSubmitted] = useState(false);

  if (!me.tenant_id) {
    return (
      <PageBody>
        <PageHeader title="Home" />
        <Notice tone="warn" role="note" title="Your sign-in is not linked to a tenant record">
          <p>Ask your property manager to invite you again with this mobile number.</p>
        </Notice>
      </PageBody>
    );
  }

  return (
    <QueryView query={tenantQuery}>
      {(tenant) =>
        tenant.status === 'INVITED' || tenant.status === 'APPLICATION' ? (
          <PageBody>
            <PageHeader title="Welcome">Before your lease can be prepared, your property manager needs a few details about you. It takes a couple of minutes.</PageHeader>
            <Section title="Your application">
              <ApplicationForm
                tenant={tenant}
                forSelf
                onSubmitted={(updated) => {
                  setJustSubmitted(true);
                  tenantQuery.setData(updated);
                }}
              />
            </Section>
          </PageBody>
        ) : (
          <Dashboard tenant={tenant} justSubmitted={justSubmitted} />
        )
      }
    </QueryView>
  );
}

function Dashboard({ tenant, justSubmitted }: { tenant: Tenant; justSubmitted: boolean }) {
  const query = useRecord<TenantDashboard>('/dashboards/tenant');
  return (
    <PageBody>
      <PageHeader title="Home" />
      <ApplicationNotice tenant={tenant} justSubmitted={justSubmitted} />
      <QueryView query={query}>{(dashboard) => <DashboardView dashboard={dashboard} tenant={tenant} />}</QueryView>
    </PageBody>
  );
}

/** Where the tenant's application stands, while that is still the main thing going on. */
function ApplicationNotice({ tenant, justSubmitted }: { tenant: Tenant; justSubmitted: boolean }) {
  if (tenant.status === 'VERIFICATION') {
    return justSubmitted ? (
      <Notice tone="ok" role="status" title="Application sent">
        <p>Your property manager is checking your details. You will get a notification when it is approved. There is nothing more to do for now.</p>
      </Notice>
    ) : (
      <Notice tone="info" role="note" title="Your application is being checked">
        <p>Your property manager is checking your details. You will get a notification when it is approved.</p>
      </Notice>
    );
  }
  if (tenant.status === 'REJECTED') {
    return (
      <Notice tone="danger" role="note" title="Your application was not approved">
        <p>Contact your property manager to find out why and what to do next.</p>
      </Notice>
    );
  }
  if (tenant.status === 'WITHDRAWN') {
    return (
      <Notice tone="neutral" role="note" title="Your application was withdrawn">
        <p>Contact your property manager if you would like to apply again.</p>
      </Notice>
    );
  }
  return null;
}

function DashboardView({ dashboard, tenant }: { dashboard: TenantDashboard; tenant: Tenant }) {
  const { lease, next_invoice: invoice, open_requests: requests, recent_payments: payments } = dashboard;
  return (
    <>
      {lease?.status === 'PENDING_SIGNATURE' ? (
        <Notice tone="warn" role="note" title="Your lease is ready to sign">
          <p>
            Read the terms and sign it so that it can start. <Link href={routes.lease(lease.id)}>Open lease {lease.reference_no}</Link>
          </p>
        </Notice>
      ) : null}

      <div className={styles.top}>
        <Section title="Rent" actions={<Link href={routes.invoices}>All invoices</Link>}>
          {invoice ? <RentDue invoice={invoice} outstanding={dashboard.outstanding_amount} currency={dashboard.currency} /> : <NothingDue hasLease={Boolean(lease)} />}
        </Section>

        <Section title="Your lease" actions={lease ? <Link href={routes.lease(lease.id)}>Open lease</Link> : null}>
          {lease ? (
            <Card>
              <LeaseSummary lease={lease} />
            </Card>
          ) : (
            <NoLease tenant={tenant} />
          )}
        </Section>
      </div>

      <Section
        title="Open requests"
        actions={
          requests.length > 0 ? (
            <ButtonLink href={routes.maintenanceNew} size="sm">
              Report a problem
            </ButtonLink>
          ) : null
        }
      >
        {requests.length > 0 ? (
          <>
            <RowList label="Your open maintenance requests" items={requests.map(requestRow)} />
            <p className={styles.more}>
              <Link href={routes.maintenance}>All requests</Link>
            </p>
          </>
        ) : (
          <EmptyState title="No open requests" action={<ButtonLink href={routes.maintenanceNew}>Report a problem</ButtonLink>}>
            <p>If something in your home needs fixing, report it here and your property manager will be told straight away.</p>
          </EmptyState>
        )}
      </Section>

      <Section title="Recent payments" actions={payments.length > 0 ? <Link href={routes.payments}>All payments</Link> : null}>
        {payments.length > 0 ? <TenantPaymentRows payments={payments} listLabel="Your recent payments" /> : <p className="muted">You have not made any payments yet. Receipts will be listed here once you do.</p>}
      </Section>
    </>
  );
}

/** The oldest unpaid invoice, with the way to pay it. */
function RentDue({ invoice, outstanding, currency }: { invoice: Invoice; outstanding: number; currency: string }) {
  const overdue = invoice.status === 'OVERDUE';
  const balance = formatMoney(invoice.balance_amount, invoice.currency);
  // More is owed than this one invoice when older or later invoices are also unpaid.
  const others = outstanding - invoice.balance_amount;
  return (
    <div className={`${styles.due} on-dark`}>
      <div className={styles.dueHead}>
        <div>
          <p className={styles.dueLabel}>{invoice.period_start && invoice.period_end ? `Rent for ${formatPeriod(invoice.period_start, invoice.period_end)}` : `Invoice ${invoice.invoice_no}`}</p>
          <p className={`${styles.dueAmount} num`}>{balance}</p>
        </div>
        <StatusBadge info={lookup(INVOICE_STATUS, invoice.status)} />
      </div>
      <p className={overdue ? styles.overdue : styles.dueDate}>{overdue ? `Overdue. It was due on ${formatDate(invoice.due_date)}.` : `Due on ${formatDate(invoice.due_date)}.`}</p>
      {invoice.amount_paid > 0 ? (
        <p className={styles.dueNote}>
          {formatMoney(invoice.amount_paid, invoice.currency)} of {formatMoney(invoice.total_amount, invoice.currency)} has been paid.
        </p>
      ) : null}
      <div className={styles.dueAction}>
        {isPayable(invoice) ? (
          <ButtonLink href={routes.invoice(invoice.id)} variant="primary" block>
            Pay {balance}
          </ButtonLink>
        ) : (
          <ButtonLink href={routes.invoice(invoice.id)} block>
            Open invoice {invoice.invoice_no}
          </ButtonLink>
        )}
      </div>
      <dl className={styles.outstanding}>
        <dt>Total outstanding</dt>
        <dd>
          <Money value={outstanding} currency={currency} />
        </dd>
      </dl>
      {others > 0 ? (
        <p className={styles.dueNote}>
          This includes {formatMoney(others, currency)} on other unpaid invoices. <Link href={routes.invoices}>See all invoices</Link>
        </p>
      ) : null}
    </div>
  );
}

function NothingDue({ hasLease }: { hasLease: boolean }) {
  return (
    <EmptyState title="Nothing is due">
      <p>{hasLease ? 'You are up to date. Your next rent invoice will appear here a few days before it is due.' : 'Rent invoices will appear here once your lease has started.'}</p>
    </EmptyState>
  );
}

function LeaseSummary({ lease }: { lease: Lease }) {
  return (
    <Facts
      items={[
        { label: 'Home', value: lease.unit_label },
        { label: 'Monthly rent', value: <Money value={lease.rent_amount} currency={lease.currency} /> },
        lease.maintenance_charge_amount > 0 ? { label: 'Monthly maintenance charge', value: <Money value={lease.maintenance_charge_amount} currency={lease.currency} /> } : null,
        { label: 'Rent due', value: `On the ${ordinal(lease.rent_due_day)} of each month` },
        { label: 'Lease period', value: formatPeriod(lease.start_date, lease.end_date) },
        { label: 'Status', value: <StatusBadge info={lookup(LEASE_STATUS, lease.status)} /> },
        lease.move_out_date ? { label: 'Moving out on', value: formatDate(lease.move_out_date) } : null,
        lease.credit_balance_amount > 0
          ? {
              label: 'Credit held for you',
              value: (
                <>
                  <Money value={lease.credit_balance_amount} currency={lease.currency} />
                  <div className="small muted">It will be taken off your next invoice.</div>
                </>
              ),
            }
          : null,
      ]}
    />
  );
}

function NoLease({ tenant }: { tenant: Tenant }) {
  const text =
    tenant.status === 'VERIFICATION'
      ? 'Your lease will be prepared once your application has been approved.'
      : tenant.status === 'APPROVED'
        ? 'Your application is approved. Your property manager will prepare your lease next, and you will get a notification when it is ready to sign.'
        : tenant.status === 'VACATED'
          ? 'Your lease has ended. Your invoices, payments and receipts are still available under Rent and Payments.'
          : 'When your property manager prepares a lease for you, it will appear here and you will get a notification.';
  return (
    <EmptyState title="No lease to show">
      <p>{text}</p>
    </EmptyState>
  );
}

/** One open request as a row. The status is the tenant's wording, which leaves out quotations and approvals. */
function requestRow(request: MaintenanceRequest) {
  return {
    key: request.id,
    href: routes.maintenanceRequest(request.id),
    title: request.title,
    detail: `${request.reference_no} · ${label(MAINTENANCE_CATEGORY_LABEL, request.category)} · Reported ${timeAgo(request.created_at)}`,
    aside: <StatusBadge info={lookup(MAINTENANCE_STATUS_FOR_TENANT, request.status)} />,
  };
}

/** 1st, 2nd, 3rd, 4th … for a day of the month. */
function ordinal(day: number): string {
  const lastTwo = day % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return `${day}th`;
  switch (day % 10) {
    case 1:
      return `${day}st`;
    case 2:
      return `${day}nd`;
    case 3:
      return `${day}rd`;
    default:
      return `${day}th`;
  }
}
