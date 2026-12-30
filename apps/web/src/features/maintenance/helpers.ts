'use client';

import type { MaintenanceDetail, MaintenanceRequest, Role } from '@pm/types';
import { useCallback } from 'react';
import { api, seg } from '@/lib/api';
import { formatMoney, timeLeft } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { MAINTENANCE_STATUS, MAINTENANCE_STATUS_FOR_TENANT, lookup, type StatusInfo } from '@/lib/labels';

/** Puts the request an action returned on screen, with a sentence saying what happened. */
export type Apply = (detail: MaintenanceDetail, message: string) => void;

/** A request's status in words. A tenant gets wording without quotations or approvals. */
export function requestStatus(status: string, role: Role): StatusInfo {
  return lookup(role === 'TENANT' ? MAINTENANCE_STATUS_FOR_TENANT : MAINTENANCE_STATUS, status);
}

/**
 * Sends one of the request's state-changing actions (POST /maintenance/{id}/{action}).
 * Each opened form gets its own Idempotency-Key, so a second click or a retry after a lost
 * response cannot issue a second work order or record a second expense.
 */
export function useRequestAction(requestId: string, apply: Apply) {
  const idem = useIdempotencyKey();
  return useCallback(
    async (action: string, body: unknown, message: string) => {
      const detail = await api.post<MaintenanceDetail>(`/maintenance/${seg(requestId)}/${action}`, body, {
        idempotencyKey: idem.keyFor({ action, body: body ?? null }),
      });
      idem.reset();
      apply(detail, message);
    },
    [requestId, apply, idem],
  );
}

export type RequestAction = ReturnType<typeof useRequestAction>;

/**
 * Who has to approve a quotation of this total, given the manager's approval limit.
 * This only informs the reader; the API decides.
 */
export function approverLine(total: number, limit: number, currency: string): { text: string; ownerOnly: boolean } {
  const amount = formatMoney(limit, currency);
  return total <= limit
    ? { text: `Within the manager's approval limit of ${amount}: a property manager or the owner can approve.`, ownerOnly: false }
    : { text: `Above the manager's approval limit of ${amount}: the owner must approve.`, ownerOnly: true };
}

const FINISHED = new Set(['COMPLETED', 'VERIFIED', 'CLOSED', 'CANCELLED']);

/** The resolve-by reading for a request: breached, time left, or nothing once the work is done. */
export function slaReading(request: MaintenanceRequest, now: number): { text: string; breached: boolean } | null {
  if (request.sla_breached) return { text: 'Breached', breached: true };
  if (!request.sla_resolve_due_at || FINISHED.has(request.status)) return null;
  const left = timeLeft(request.sla_resolve_due_at, now);
  return left ? { text: left.text, breached: left.overdue } : null;
}

/** "36 hours" or "5 days", for SLA targets given in hours. */
export function describeHours(hours: number): string {
  if (hours < 48 || hours % 24 !== 0) return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  const days = hours / 24;
  return `${days} days`;
}
