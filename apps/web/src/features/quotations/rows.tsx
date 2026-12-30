import type { VendorQuotationRequest } from '@pm/types';
import { timeLeft } from '@/lib/format';
import { MAINTENANCE_CATEGORY_LABEL, PRIORITY, QUOTATION_REQUEST_STATUS_FOR_VENDOR, label, lookup } from '@/lib/labels';
import { routes } from '@/lib/routes';
import type { RowItem } from '@/components/ui/Facts';
import { StatusBadge } from '@/components/ui/Status';
import styles from './Quotation.module.css';

/** True while the vendor can still answer: the request was sent or opened and no quotation has gone in. */
export function isAwaitingQuotation(request: VendorQuotationRequest): boolean {
  return request.status === 'SENT' || request.status === 'VIEWED';
}

/** Where the job is, in one line: "Property name, locality, city". */
export function jobPlace(request: VendorQuotationRequest): string {
  return [request.property_name, request.locality, request.city].filter(Boolean).join(', ');
}

/** One quotation request as a row of a phone-friendly list, with the time left to respond. */
export function quotationRequestRow(request: VendorQuotationRequest, now: number): RowItem {
  const awaiting = isAwaitingQuotation(request);
  const left = awaiting ? timeLeft(request.respond_by, now) : null;
  const hasDraft = awaiting && request.quotation?.status === 'DRAFT';
  return {
    key: request.id,
    href: routes.quotationRequest(request.id),
    title: request.title,
    detail: (
      <>
        <span className={styles.rowLine}>
          {label(MAINTENANCE_CATEGORY_LABEL, request.category)}
          {request.priority ? ` · ${lookup(PRIORITY, request.priority).label}` : ''}
        </span>
        <span className={styles.rowLine}>{jobPlace(request)}</span>
        {hasDraft ? <span className={styles.rowLine}>Draft saved, not sent yet</span> : null}
      </>
    ),
    aside: (
      <>
        <StatusBadge info={lookup(QUOTATION_REQUEST_STATUS_FOR_VENDOR, request.status)} />
        {left ? <span className={left.overdue ? styles.overdue : styles.timeLeft}>{left.overdue ? left.text : `${left.text} to respond`}</span> : null}
      </>
    ),
  };
}
