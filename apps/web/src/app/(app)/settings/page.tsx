'use client';

import type { Organization } from '@pm/types';
import { useRecord } from '@/lib/query';
import { OWNER_ROLES } from '@/lib/roles';
import { MembersSection } from '@/features/settings/MembersSection';
import { OrganizationForm } from '@/features/settings/OrganizationForm';
import { RentJobSection } from '@/features/settings/RentJobSection';
import { RoleGate } from '@/components/shell/AppShell';
import { Card, PageBody, PageHeader, Section } from '@/components/ui/Page';
import { QueryView } from '@/components/ui/States';

export default function SettingsPage() {
  return (
    <RoleGate roles={OWNER_ROLES}>
      <Settings />
    </RoleGate>
  );
}

function Settings() {
  const organization = useRecord<Organization>('/organization');
  return (
    <PageBody>
      <PageHeader title="Settings">Your organization&apos;s details, the limits that decide who approves spending, and the people who can sign in.</PageHeader>
      <Section title="Organization and rules">
        <QueryView query={organization}>
          {(record) => (
            <Card>
              <OrganizationForm organization={record} onSaved={organization.setData} />
            </Card>
          )}
        </QueryView>
      </Section>
      <MembersSection />
      <RentJobSection />
    </PageBody>
  );
}
