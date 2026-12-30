'use client';

import type { WorkOrder } from '@pm/types';
import { useCallback } from 'react';
import { api, seg } from '@/lib/api';
import { formatDateTime, timeLeft } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { MAINTENANCE_CATEGORY_LABEL, WORK_ORDER_STATUS, label, lookup } from '@/lib/labels';
import { routes } from '@/lib/routes';
import type { RowItem } from '@/components/ui/Facts';
import { StatusBadge } from '@/components/ui/Status';
import styles from './work-orders.module.css';

/** Puts the work order an action returned on screen, with a sentence saying what happened. */
export type ApplyWorkOrder = (workOrder: WorkOrder, message: string) => void;

/**
 * Sends one of a work order's actions (POST /work-orders/{id}/{path}). Each opened form has its
 * own Idempotency-Key, so a second click or a retry after a lost response cannot record a second
 * payment or a second variation.
 */
export function useWorkOrderAction(workOrderId: string, apply: ApplyWorkOrder) {
  const idem = useIdempotencyKey();
  return useCallback(
    async (path: string, body: unknown, message: string) => {
      const workOrder = await api.post<WorkOrder>(`/work-orders/${seg(workOrderId)}/${path}`, body, {
        idempotencyKey: idem.keyFor({ path, body: body ?? null }),
      });
      idem.reset();
      apply(workOrder, message);
    },
    [workOrderId, apply, idem],
  );
}

/** What was agreed with the vendor: the approved amount plus approved variations. */
export function agreedAmount(workOrder: Pick<WorkOrder, 'approved_amount' | 'variation_amount'>): number {
  return workOrder.approved_amount + workOrder.variation_amount;
}

/** What is still to be paid to the vendor; never below zero. */
export function balanceDue(workOrder: Pick<WorkOrder, 'approved_amount' | 'variation_amount' | 'actual_amount' | 'paid_amount'>): number {
  const owed = workOrder.actual_amount ?? agreedAmount(workOrder);
  return Math.max(0, owed - workOrder.paid_amount);
}

const WAITING_ON_VENDOR = new Set(['ISSUED', 'ACCEPTED', 'SCHEDULED', 'IN_PROGRESS', 'ON_HOLD', 'REWORK']);

/** True while the vendor still has something to do on the work order. */
export function isActiveWorkOrder(workOrder: Pick<WorkOrder, 'status'>): boolean {
  return WAITING_ON_VENDOR.has(workOrder.status);
}

/** The one date that matters most right now: reply by, scheduled for, or when it was finished. */
export function workOrderTiming(workOrder: WorkOrder, now: number): { text: string; overdue: boolean } | null {
  if (workOrder.status === 'ISSUED' && workOrder.respond_by) {
    const left = timeLeft(workOrder.respond_by, now);
    return left ? { text: left.overdue ? left.text : `${left.text} to respond`, overdue: left.overdue } : null;
  }
  if ((workOrder.status === 'SCHEDULED' || workOrder.status === 'ACCEPTED') && workOrder.scheduled_start_at) {
    return { text: `Starts ${formatDateTime(workOrder.scheduled_start_at)}`, overdue: false };
  }
  if (workOrder.completed_at && !isActiveWorkOrder(workOrder)) return { text: `Completed ${formatDateTime(workOrder.completed_at)}`, overdue: false };
  return null;
}

/** One work order as a row of a phone-friendly list, for the vendor. */
export function workOrderRow(workOrder: WorkOrder, now: number): RowItem {
  const timing = workOrderTiming(workOrder, now);
  return {
    key: workOrder.id,
    href: routes.workOrder(workOrder.id),
    title: workOrder.title,
    detail: (
      <>
        <span className={styles.rowLine}>
          {workOrder.work_order_no} · {label(MAINTENANCE_CATEGORY_LABEL, workOrder.category)}
        </span>
        <span className={styles.rowLine}>{workOrder.unit_label ?? workOrder.property_name}</span>
      </>
    ),
    aside: (
      <>
        <StatusBadge info={lookup(WORK_ORDER_STATUS, workOrder.status)} />
        {timing ? <span className={timing.overdue ? styles.overdue : styles.timing}>{timing.text}</span> : null}
      </>
    ),
  };
}
