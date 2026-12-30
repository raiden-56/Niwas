import type { DemoAccount } from '@pm/types';

/**
 * Sign-ins created by the demo seed. The numbers are from a range that is not issued to real
 * subscribers, and every name in the seed is invented.
 */
export const DEMO_ACCOUNTS: DemoAccount[] = [
  { label: 'Owner', role: 'OWNER', phone: '+919000000001' },
  { label: 'Property manager', role: 'PROPERTY_MANAGER', phone: '+919000000002' },
  { label: 'Tenant', role: 'TENANT', phone: '+919000000003' },
  { label: 'Vendor A (plumbing)', role: 'VENDOR', phone: '+919000000011' },
  { label: 'Vendor B (plumbing)', role: 'VENDOR', phone: '+919000000012' },
  { label: 'Vendor C (plumbing)', role: 'VENDOR', phone: '+919000000013' },
];
