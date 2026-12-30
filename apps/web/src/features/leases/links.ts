import { isUuid, routes } from '@/lib/routes';

/**
 * The "create lease" screen with a tenant or unit already chosen. Only UUIDs are ever placed in
 * the query string; anything else is dropped.
 */
export function newLeaseHref(preset: { tenantId?: string | null; unitId?: string | null } = {}): string {
  const params = new URLSearchParams();
  if (isUuid(preset.tenantId)) params.set('tenant_id', preset.tenantId.toLowerCase());
  if (isUuid(preset.unitId)) params.set('unit_id', preset.unitId.toLowerCase());
  const query = params.toString();
  return query ? `${routes.leaseNew}?${query}` : routes.leaseNew;
}
