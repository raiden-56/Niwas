import type { Role } from '@pm/types';
import { routes } from './routes';

export const STAFF_ROLES: Role[] = ['OWNER', 'ADMIN', 'PROPERTY_MANAGER'];
/** Owner and administrator: the roles that can change settings, void, refund and read the audit log. */
export const OWNER_ROLES: Role[] = ['OWNER', 'ADMIN'];

export function isStaff(role: Role): boolean {
  return role === 'OWNER' || role === 'ADMIN' || role === 'PROPERTY_MANAGER';
}

export function isOwnerLike(role: Role): boolean {
  return role === 'OWNER' || role === 'ADMIN';
}

export type NavIcon =
  | 'dashboard'
  | 'home'
  | 'jobs'
  | 'properties'
  | 'tenants'
  | 'leases'
  | 'rent'
  | 'payments'
  | 'maintenance'
  | 'vendors'
  | 'workOrders'
  | 'expenses'
  | 'settlements'
  | 'settings'
  | 'auditLog'
  | 'quotations';

export interface NavItem {
  href: string;
  label: string;
  icon: NavIcon;
  /** A heading in the sidebar. Consecutive items with the same section sit under one heading. */
  section?: string;
  /** Shown in the phone's bottom bar. Everything else sits behind "More". */
  primary?: boolean;
}

const OWNER_NAV: NavItem[] = [
  { href: routes.home, label: 'Dashboard', icon: 'dashboard', primary: true },
  { href: routes.properties, label: 'Properties', icon: 'properties', section: 'Portfolio', primary: true },
  { href: routes.tenants, label: 'Tenants', icon: 'tenants', section: 'Portfolio' },
  { href: routes.leases, label: 'Leases', icon: 'leases', section: 'Portfolio' },
  { href: routes.invoices, label: 'Rent', icon: 'rent', section: 'Money', primary: true },
  { href: routes.payments, label: 'Payments', icon: 'payments', section: 'Money' },
  { href: routes.expenses, label: 'Expenses', icon: 'expenses', section: 'Money' },
  { href: routes.settlements, label: 'Settlements', icon: 'settlements', section: 'Money' },
  { href: routes.maintenance, label: 'Maintenance', icon: 'maintenance', section: 'Repairs', primary: true },
  { href: routes.vendors, label: 'Vendors', icon: 'vendors', section: 'Repairs' },
  { href: routes.workOrders, label: 'Work orders', icon: 'workOrders', section: 'Repairs' },
  { href: routes.settings, label: 'Settings', icon: 'settings', section: 'Organization' },
  { href: routes.auditLog, label: 'Audit log', icon: 'auditLog', section: 'Organization' },
];

const MANAGER_NAV: NavItem[] = [
  { href: routes.home, label: 'Dashboard', icon: 'dashboard', primary: true },
  { href: routes.properties, label: 'Properties', icon: 'properties', section: 'Portfolio', primary: true },
  { href: routes.tenants, label: 'Tenants', icon: 'tenants', section: 'Portfolio' },
  { href: routes.leases, label: 'Leases', icon: 'leases', section: 'Portfolio' },
  { href: routes.invoices, label: 'Rent', icon: 'rent', section: 'Money', primary: true },
  { href: routes.payments, label: 'Payments', icon: 'payments', section: 'Money' },
  { href: routes.expenses, label: 'Expenses', icon: 'expenses', section: 'Money' },
  { href: routes.maintenance, label: 'Maintenance', icon: 'maintenance', section: 'Repairs', primary: true },
  { href: routes.vendors, label: 'Vendors', icon: 'vendors', section: 'Repairs' },
  { href: routes.workOrders, label: 'Work orders', icon: 'workOrders', section: 'Repairs' },
];

const TENANT_NAV: NavItem[] = [
  { href: routes.home, label: 'Home', icon: 'home', primary: true },
  { href: routes.invoices, label: 'Rent', icon: 'rent', primary: true },
  { href: routes.payments, label: 'Payments', icon: 'payments', primary: true },
  { href: routes.maintenance, label: 'Requests', icon: 'maintenance', primary: true },
];

const VENDOR_NAV: NavItem[] = [
  { href: routes.home, label: 'Jobs', icon: 'jobs', primary: true },
  { href: routes.quotationRequests, label: 'Quotations', icon: 'quotations', primary: true },
  { href: routes.workOrders, label: 'Work orders', icon: 'workOrders', primary: true },
];

/** The navigation for a role. A role only ever sees links to screens it can use. */
export function navFor(role: Role): NavItem[] {
  switch (role) {
    case 'OWNER':
    case 'ADMIN':
      return OWNER_NAV;
    case 'PROPERTY_MANAGER':
      return MANAGER_NAV;
    case 'TENANT':
      return TENANT_NAV;
    case 'VENDOR':
      return VENDOR_NAV;
    default:
      return [];
  }
}

/** Whether a nav link is the current section. The home link only matches exactly. */
export function isCurrentSection(href: string, pathname: string): boolean {
  if (href === '/') return pathname === '/';
  return pathname === href || pathname.startsWith(`${href}/`);
}
