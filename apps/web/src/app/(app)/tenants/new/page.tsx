'use client';

import { useRouter } from 'next/navigation';
import { STAFF_ROLES } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { NewTenantForm } from '@/features/tenants/TenantForms';
import { RoleGate } from '@/components/shell/AppShell';
import { Card, PageBody, PageHeader } from '@/components/ui/Page';

export default function NewTenantPage() {
  const router = useRouter();
  return (
    <RoleGate roles={STAFF_ROLES}>
      <PageBody>
        <PageHeader title="Add tenant" back={{ href: routes.tenants, label: 'Tenants' }}>
          The tenant is invited to sign in with this mobile number and fill in their application. You can also fill it in for them.
        </PageHeader>
        <Card>
          <NewTenantForm onCreated={(tenant) => router.replace(routes.tenant(tenant.id))} onCancel={() => router.push(routes.tenants)} />
        </Card>
      </PageBody>
    </RoleGate>
  );
}
