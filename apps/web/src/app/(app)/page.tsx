'use client';

import { useMe } from '@/lib/auth';
import { ManagerDashboard } from '@/features/dashboard/ManagerDashboard';
import { OwnerDashboard } from '@/features/dashboard/OwnerDashboard';
import { TenantHome } from '@/features/dashboard/TenantHome';
import { VendorJobs } from '@/features/dashboard/VendorJobs';

/** The landing page. The role decides which one a person gets. */
export default function HomePage() {
  const me = useMe();
  switch (me.role) {
    case 'OWNER':
    case 'ADMIN':
      return <OwnerDashboard />;
    case 'PROPERTY_MANAGER':
      return <ManagerDashboard />;
    case 'TENANT':
      return <TenantHome />;
    case 'VENDOR':
      return <VendorJobs />;
    default:
      return null;
  }
}
