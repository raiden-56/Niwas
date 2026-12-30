'use client';

import type { Tenant, Unit } from '@pm/types';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { useList } from '@/lib/query';
import { STAFF_ROLES } from '@/lib/roles';
import { isUuid, routes } from '@/lib/routes';
import { NewLeaseForm } from '@/features/leases/NewLeaseForm';
import { RoleGate } from '@/components/shell/AppShell';
import { ButtonLink } from '@/components/ui/Button';
import { Card, PageBody, PageHeader } from '@/components/ui/Page';
import { EmptyState, ErrorState, Loading } from '@/components/ui/States';

export default function NewLeasePage() {
  return (
    <RoleGate roles={STAFF_ROLES}>
      <PageBody>
        <PageHeader title="Create lease" back={{ href: routes.leases, label: 'Leases' }}>
          The lease starts as a draft. Send it for signature, mark it signed, then activate it to start billing rent.
        </PageHeader>
        {/* useSearchParams needs a Suspense boundary so the rest of the page can be prerendered. */}
        <Suspense fallback={<Loading />}>
          <NewLease />
        </Suspense>
      </PageBody>
    </RoleGate>
  );
}

function NewLease() {
  const router = useRouter();
  const params = useSearchParams();
  // Only UUIDs are accepted from the address bar; anything else is ignored.
  const tenantParam = params.get('tenant_id');
  const unitParam = params.get('unit_id');
  const presetTenantId = isUuid(tenantParam) ? tenantParam.toLowerCase() : null;
  const presetUnitId = isUuid(unitParam) ? unitParam.toLowerCase() : null;

  const units = useList<Unit>('/units', { occupancy_status: 'VACANT' });
  const tenants = useList<Tenant>('/tenants', { status: 'APPROVED' });

  if (units.loading || tenants.loading) return <Loading />;
  if (units.error && units.items.length === 0) return <ErrorState error={units.error} onRetry={() => void units.reload()} />;
  if (tenants.error && tenants.items.length === 0) return <ErrorState error={tenants.error} onRetry={() => void tenants.reload()} />;

  if (units.items.length === 0 || tenants.items.length === 0) {
    return (
      <div className="stack-4">
        {tenants.items.length === 0 ? (
          <EmptyState title="No tenant is approved yet" action={<ButtonLink href={routes.tenants}>Go to tenants</ButtonLink>}>
            <p>A lease needs a tenant whose application has been approved. Add a tenant, or approve an application that is waiting for verification, then come back.</p>
          </EmptyState>
        ) : null}
        {units.items.length === 0 ? (
          <EmptyState title="No unit is vacant" action={<ButtonLink href={routes.properties}>Go to properties</ButtonLink>}>
            <p>A lease needs a vacant unit. Add a unit to a property, or end the lease on a unit that is being vacated, then come back.</p>
          </EmptyState>
        ) : null}
      </div>
    );
  }

  return (
    <Card>
      <NewLeaseForm
        units={units.items}
        tenants={tenants.items}
        presetUnitId={presetUnitId}
        presetTenantId={presetTenantId}
        onCreated={(lease) => router.replace(routes.lease(lease.id))}
        onCancel={() => router.push(routes.leases)}
      />
    </Card>
  );
}
