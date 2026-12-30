import type { Role } from '@pm/types';
import { BASE_PATH } from './demo';

/**
 * Every in-app link is built here from a fixed path and an id. Ids are checked to be UUIDs before
 * they are placed in a path, so no other text from the API can ever shape a URL.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function withId(prefix: string, id: string, suffix = ''): string {
  return isUuid(id) ? `${prefix}/${id.toLowerCase()}${suffix}` : '/not-found';
}

export const routes = {
  home: '/',
  login: '/login',
  register: '/register',
  notifications: '/notifications',

  properties: '/properties',
  propertyNew: '/properties/new',
  property: (id: string) => withId('/properties', id),

  tenants: '/tenants',
  tenantNew: '/tenants/new',
  tenant: (id: string) => withId('/tenants', id),

  leases: '/leases',
  leaseNew: '/leases/new',
  lease: (id: string) => withId('/leases', id),

  invoices: '/invoices',
  invoice: (id: string) => withId('/invoices', id),

  payments: '/payments',
  payment: (id: string) => withId('/payments', id),
  receipt: (paymentId: string) => withId('/payments', paymentId, '/receipt'),
  settlements: '/settlements',

  maintenance: '/maintenance',
  maintenanceNew: '/maintenance/new',
  maintenanceRequest: (id: string) => withId('/maintenance', id),

  vendors: '/vendors',
  vendorNew: '/vendors/new',
  vendor: (id: string) => withId('/vendors', id),

  quotationRequests: '/quotation-requests',
  quotationRequest: (id: string) => withId('/quotation-requests', id),

  workOrders: '/work-orders',
  workOrder: (id: string) => withId('/work-orders', id),

  expenses: '/expenses',
  expenseNew: '/expenses/new',
  expense: (id: string) => withId('/expenses', id),

  settings: '/settings',
  auditLog: '/audit-log',
} as const;

/**
 * Where a notification or task leads, from its `entity_type` and `entity_id`.
 * Returns null when the type is unknown, the id is not a UUID, or the role has no such screen.
 */
export function entityHref(entityType: string | null | undefined, entityId: string | null | undefined, role: Role): string | null {
  if (!entityType || !isUuid(entityId)) return null;
  const staff = role === 'OWNER' || role === 'ADMIN' || role === 'PROPERTY_MANAGER';
  switch (entityType.toUpperCase()) {
    case 'INVOICE':
      return role === 'VENDOR' ? null : routes.invoice(entityId);
    case 'PAYMENT':
      return role === 'VENDOR' ? null : routes.payment(entityId);
    case 'LEASE':
      return role === 'VENDOR' ? null : routes.lease(entityId);
    case 'MAINTENANCE_REQUEST':
    case 'MAINTENANCE':
      return routes.maintenanceRequest(entityId);
    case 'QUOTATION_REQUEST':
      return role === 'VENDOR' ? routes.quotationRequest(entityId) : null;
    case 'WORK_ORDER':
      return staff || role === 'VENDOR' ? routes.workOrder(entityId) : null;
    case 'TENANT':
      if (staff) return routes.tenant(entityId);
      return role === 'TENANT' ? routes.home : null;
    case 'PROPERTY':
      return staff ? routes.property(entityId) : null;
    case 'VENDOR':
      return staff ? routes.vendor(entityId) : null;
    case 'EXPENSE':
      return staff ? routes.expense(entityId) : null;
    default:
      return null;
  }
}

/**
 * A path inside this app that is safe to return to after signing in:
 * it must start with a single slash, so it can never point at another site.
 */
export function safeInternalPath(path: string | null | undefined): string | null {
  if (!path || !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return null;
  return path;
}

/**
 * The page being shown, as a path inside this app with its query. When the site is served from a
 * folder (the demo on GitHub Pages is), the folder is left off: links and the router add it back.
 */
export function currentAppPath(): string {
  const { pathname, search } = window.location;
  const inApp = BASE_PATH && pathname.startsWith(`${BASE_PATH}/`) ? pathname.slice(BASE_PATH.length) : pathname;
  return `${inApp}${search}`;
}
