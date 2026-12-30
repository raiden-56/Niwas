'use client';

import { useRouter } from 'next/navigation';
import { OWNER_ROLES } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { PropertyForm } from '@/features/properties/PropertyForm';
import { RoleGate } from '@/components/shell/AppShell';
import { Card, PageBody, PageHeader } from '@/components/ui/Page';

export default function NewPropertyPage() {
  const router = useRouter();
  return (
    <RoleGate roles={OWNER_ROLES}>
      <PageBody>
        <PageHeader title="Add property" back={{ href: routes.properties, label: 'Properties' }}>
          The property starts as a draft. Add its units next, then make it active.
        </PageHeader>
        <Card>
          <PropertyForm onSaved={(property) => router.replace(routes.property(property.id))} onCancel={() => router.push(routes.properties)} />
        </Card>
      </PageBody>
    </RoleGate>
  );
}
