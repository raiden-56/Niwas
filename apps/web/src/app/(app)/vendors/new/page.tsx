'use client';

import { useRouter } from 'next/navigation';
import { STAFF_ROLES } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { VendorForm } from '@/features/vendors/VendorForm';
import { RoleGate } from '@/components/shell/AppShell';
import { Card, PageBody, PageHeader } from '@/components/ui/Page';

export default function NewVendorPage() {
  const router = useRouter();
  return (
    <RoleGate roles={STAFF_ROLES}>
      <PageBody>
        <PageHeader title="Add vendor" back={{ href: routes.vendors, label: 'Vendors' }}>
          Adding a vendor creates a sign-in for their mobile number. They need no app: quotation requests and work orders open in their phone&apos;s browser.
        </PageHeader>
        <Card>
          <VendorForm onSaved={(vendor) => router.replace(routes.vendor(vendor.id))} onCancel={() => router.push(routes.vendors)} />
        </Card>
      </PageBody>
    </RoleGate>
  );
}
