'use client';

import type { ApproveRequest, MaintenanceDetail, Quotation, QuotationComparison, QuotationRequestSummary, SubmitForApprovalRequest } from '@pm/types';
import { useMemo, useState, type ReactNode } from 'react';
import { formatBasisPoints, formatDate, formatDateTime, formatMoney, formatNumber, plural } from '@/lib/format';
import { QUOTATION_ITEM_TYPE_LABEL, QUOTATION_REQUEST_STATUS, QUOTATION_STATUS, label, lookup } from '@/lib/labels';
import type { QueryState } from '@/lib/query';
import { Money } from '@/components/ui/Facts';
import { RadioGroupField, TextAreaField, textOrNull } from '@/components/ui/Field';
import { Form, FormActions, SubmitButton, fail, useSubmit } from '@/components/ui/Form';
import { ErrorState, Loading } from '@/components/ui/States';
import { Notice, StatusBadge } from '@/components/ui/Status';
import { DataTable, TableFrame, tableStyles, type Column } from '@/components/ui/Table';
import { approverLine, useRequestAction, type Apply } from './helpers';
import styles from './maintenance.module.css';

/**
 * Quotations for one maintenance request, as staff see them: who was asked, the quotations side
 * by side, and the two decisions (recommend, approve). Nothing is ever chosen for the reader:
 * the markers are facts, and both decision forms start with no quotation selected.
 */

/** Quotations that can still be recommended or approved. */
function inTheRunning(quotation: Quotation): boolean {
  return quotation.status === 'SUBMITTED' || quotation.status === 'RECOMMENDED';
}

function daysText(days: number): string {
  return `${days} ${days === 1 ? 'day' : 'days'}`;
}

// -------------------------------------------------------------------------------------------------
// Who was asked
// -------------------------------------------------------------------------------------------------

const REQUEST_COLUMNS: Column<QuotationRequestSummary>[] = [
  { key: 'vendor', header: 'Vendor', cell: (request) => request.vendor_name },
  { key: 'status', header: 'Status', cell: (request) => <StatusBadge info={lookup(QUOTATION_REQUEST_STATUS, request.status)} /> },
  { key: 'respond_by', header: 'Reply by', cell: (request) => formatDateTime(request.respond_by), nowrap: true, hideOnPhone: true },
  {
    key: 'responded_at',
    header: 'Replied',
    cell: (request) => (request.responded_at ? formatDateTime(request.responded_at) : <span className="muted">Not yet</span>),
    nowrap: true,
  },
];

export function QuotationRequestsTable({ requests }: { requests: QuotationRequestSummary[] }) {
  return <DataTable caption="Vendors asked to quote" columns={REQUEST_COLUMNS} rows={requests} rowKey={(request) => request.id} dense />;
}

// -------------------------------------------------------------------------------------------------
// Side-by-side comparison
// -------------------------------------------------------------------------------------------------

export function QuotationComparisonSection({ query }: { query: QueryState<QuotationComparison> }) {
  if (query.data !== undefined) return <ComparisonView comparison={query.data} />;
  if (query.error) return <ErrorState error={query.error} onRetry={() => void query.reload()} title="The quotations could not be loaded" />;
  return <Loading label="Loading quotations…" />;
}

interface CompareRow {
  key: string;
  label: string;
  numeric?: boolean;
  cell: (quotation: Quotation) => ReactNode;
}

function ComparisonView({ comparison }: { comparison: QuotationComparison }) {
  const { quotations } = comparison;

  const rows = useMemo<CompareRow[]>(() => {
    const marker = (show: boolean, text: string) => (show ? <span className={styles.marker}>{text}</span> : null);
    return [
      { key: 'no', label: 'Quotation', cell: (q) => `${q.quotation_no}, revision ${q.revision}` },
      { key: 'status', label: 'Status', cell: (q) => <StatusBadge info={lookup(QUOTATION_STATUS, q.status)} /> },
      { key: 'material', label: 'Material', numeric: true, cell: (q) => <Money value={q.material_amount} currency={q.currency} /> },
      { key: 'labour', label: 'Labour', numeric: true, cell: (q) => <Money value={q.labour_amount} currency={q.currency} /> },
      { key: 'other', label: 'Other', numeric: true, cell: (q) => <Money value={q.other_amount} currency={q.currency} /> },
      { key: 'discount', label: 'Discount', numeric: true, cell: (q) => (q.discount_amount > 0 ? <Money value={-q.discount_amount} currency={q.currency} /> : '–') },
      { key: 'tax', label: 'Tax', numeric: true, cell: (q) => <Money value={q.tax_amount} currency={q.currency} /> },
      {
        key: 'total',
        label: 'Total',
        numeric: true,
        cell: (q) => (
          <>
            <Money value={q.total_amount} currency={q.currency} className={styles.total} />
            {marker(comparison.lowest_total_id === q.id, 'Lowest total')}
          </>
        ),
      },
      {
        key: 'days',
        label: 'Days to complete',
        numeric: true,
        cell: (q) => (
          <>
            {daysText(q.estimated_days)}
            {marker(comparison.fastest_id === q.id, 'Fastest')}
          </>
        ),
      },
      {
        key: 'warranty',
        label: 'Warranty',
        numeric: true,
        cell: (q) => (
          <>
            {q.warranty_days === null ? 'None stated' : daysText(q.warranty_days)}
            {marker(comparison.longest_warranty_id === q.id, 'Longest warranty')}
          </>
        ),
      },
      { key: 'valid', label: 'Valid until', numeric: true, cell: (q) => formatDate(q.valid_until) },
      { key: 'rating', label: 'Vendor rating', numeric: true, cell: (q) => (q.vendor_rating_avg === null ? 'No ratings yet' : `${q.vendor_rating_avg.toFixed(1)} of 5`) },
      { key: 'jobs', label: 'Jobs done', numeric: true, cell: (q) => formatNumber(q.vendor_jobs_completed) },
      { key: 'notes', label: 'Vendor notes', cell: (q) => (q.notes ? <span className={`prose ${styles.cellText}`}>{q.notes}</span> : '–') },
      {
        key: 'approver',
        label: 'Who can approve',
        cell: (q) =>
          inTheRunning(q) ? <span className={styles.cellText}>{approverLine(q.total_amount, comparison.manager_approval_limit_amount, q.currency).text}</span> : <span className="muted">No longer open</span>,
      },
    ];
  }, [comparison]);

  return (
    <div className="stack-4">
      <p>
        {comparison.received} of {comparison.requested} requested {comparison.requested === 1 ? 'quotation' : 'quotations'} received. At least {comparison.min_required}{' '}
        {comparison.min_required === 1 ? 'is' : 'are'} needed before one can be sent for approval.
      </p>
      {quotations.length === 0 ? (
        <p className="muted">No quotation has arrived yet. Each vendor replies from their own screen, and their quotation appears here when they send it.</p>
      ) : (
        <>
          <TableFrame label="Quotations side by side">
            <table className={`${tableStyles.table} ${styles.compare}`}>
              <caption className="visually-hidden">Quotations side by side, one column for each quotation</caption>
              <thead>
                <tr>
                  <th scope="col">
                    <span className="visually-hidden">Detail</span>
                  </th>
                  {quotations.map((q) => (
                    <th key={q.id} scope="col">
                      <span className={styles.compareVendor}>{q.vendor_name}</span>
                      {comparison.recommended_id === q.id ? <span className={styles.marker}>Recommended by the manager</span> : null}
                      {comparison.approved_id === q.id ? <span className={styles.marker}>Approved</span> : null}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key}>
                    <th scope="row">{row.label}</th>
                    {quotations.map((q) => (
                      <td key={q.id} className={row.numeric ? tableStyles.right : undefined}>
                        {row.cell(q)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableFrame>
          <p className="small muted">The markers state facts about the quotations. Nothing is chosen automatically, and the lowest total is not selected for you.</p>
          <DecisionNotes quotations={quotations} />
          <div>
            {quotations.map((q) => (
              <LineItems key={q.id} quotation={q} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** What the manager wrote when recommending, and what the approver wrote when deciding. */
function DecisionNotes({ quotations }: { quotations: Quotation[] }) {
  const noted = quotations.filter((q) => q.recommendation_note || q.decision_reason);
  if (noted.length === 0) return null;
  return (
    <div className="stack-2">
      {noted.map((q) => (
        <Notice key={q.id} tone="neutral" role="note" title={`${q.vendor_name}, ${q.quotation_no}`}>
          {q.recommendation_note ? (
            <p>
              <span className="strong">Manager&rsquo;s recommendation: </span>
              <span className="prose">{q.recommendation_note}</span>
            </p>
          ) : null}
          {q.decision_reason ? (
            <p>
              <span className="strong">Reason given with the decision: </span>
              <span className="prose">{q.decision_reason}</span>
            </p>
          ) : null}
        </Notice>
      ))}
    </div>
  );
}

function LineItems({ quotation }: { quotation: Quotation }) {
  return (
    <details className={styles.items}>
      <summary className={styles.itemsSummary}>
        Line items: {quotation.vendor_name}, {quotation.quotation_no} ({plural(quotation.items.length, 'line')})
      </summary>
      <div className={styles.itemsBody}>
        {quotation.items.length === 0 ? (
          <p className="muted">This quotation has no line items.</p>
        ) : (
          <TableFrame label={`Line items of ${quotation.quotation_no}`}>
            <table className={`${tableStyles.table} ${tableStyles.dense}`}>
              <thead>
                <tr>
                  <th scope="col">Item</th>
                  <th scope="col" className={tableStyles.hideOnPhone}>
                    Type
                  </th>
                  <th scope="col" className={tableStyles.right}>
                    Quantity
                  </th>
                  <th scope="col" className={tableStyles.right}>
                    Unit price
                  </th>
                  <th scope="col" className={`${tableStyles.right} ${tableStyles.hideOnPhone}`}>
                    Tax rate
                  </th>
                  <th scope="col" className={tableStyles.right}>
                    Amount before tax
                  </th>
                </tr>
              </thead>
              <tbody>
                {quotation.items.map((item) => (
                  <tr key={item.line_no}>
                    <td>{item.description}</td>
                    <td className={tableStyles.hideOnPhone}>{label(QUOTATION_ITEM_TYPE_LABEL, item.item_type)}</td>
                    <td className={tableStyles.right}>
                      {formatNumber(item.quantity)}
                      {item.unit ? ` ${item.unit}` : ''}
                    </td>
                    <td className={tableStyles.right}>
                      <Money value={item.unit_price_amount} currency={quotation.currency} />
                    </td>
                    <td className={`${tableStyles.right} ${tableStyles.hideOnPhone}`}>{formatBasisPoints(item.tax_rate_bp)}</td>
                    <td className={tableStyles.right}>
                      <Money value={item.line_total_amount} currency={quotation.currency} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableFrame>
        )}
      </div>
    </details>
  );
}

// -------------------------------------------------------------------------------------------------
// Choosing a quotation (shared by the two decision forms)
// -------------------------------------------------------------------------------------------------

function useChoices(comparison: QuotationComparison) {
  const candidates = comparison.quotations.filter(inTheRunning);
  const lowest = comparison.quotations.find((q) => q.id === comparison.lowest_total_id) ?? null;
  const recommended = candidates.find((q) => q.id === comparison.recommended_id) ?? null;

  const options = candidates.map((q) => {
    const facts = [
      q.quotation_no,
      daysText(q.estimated_days),
      q.warranty_days === null ? 'no warranty stated' : `${daysText(q.warranty_days)} warranty`,
      comparison.lowest_total_id === q.id ? 'Lowest total' : '',
      comparison.fastest_id === q.id ? 'Fastest' : '',
      comparison.longest_warranty_id === q.id ? 'Longest warranty' : '',
      comparison.recommended_id === q.id ? 'Recommended by the manager' : '',
    ].filter(Boolean);
    return { value: q.id, label: `${q.vendor_name}: ${formatMoney(q.total_amount, q.currency)}`, description: facts.join(' · ') };
  });

  /** True when the quotation costs more than the lowest total on the table. */
  const aboveLowest = (q: Quotation) => lowest !== null && q.total_amount > lowest.total_amount;
  return { candidates, options, recommended, aboveLowest };
}

function ComparisonGate({ query, children }: { query: QueryState<QuotationComparison>; children: (comparison: QuotationComparison) => ReactNode }) {
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.error) return <ErrorState error={query.error} onRetry={() => void query.reload()} title="The quotations could not be loaded" />;
  return <Loading label="Loading quotations…" />;
}

function NothingToChoose() {
  return (
    <Notice tone="warn" role="note">
      No quotation is open for a decision. Quotations that were withdrawn, replaced, expired or already decided cannot be chosen.
    </Notice>
  );
}

function ApproverLine({ quotation, limit }: { quotation: Quotation; limit: number }) {
  const line = approverLine(quotation.total_amount, limit, quotation.currency);
  return (
    <Notice tone={line.ownerOnly ? 'warn' : 'info'} role="note">
      {line.text}
    </Notice>
  );
}

interface DecisionProps {
  request: MaintenanceDetail;
  apply: Apply;
  query: QueryState<QuotationComparison>;
}

// -------------------------------------------------------------------------------------------------
// Send for approval (the manager recommends one)
// -------------------------------------------------------------------------------------------------

export function SubmitForApprovalForm({ request, apply, query }: DecisionProps) {
  return <ComparisonGate query={query}>{(comparison) => <SubmitForApprovalFields request={request} apply={apply} comparison={comparison} />}</ComparisonGate>;
}

function SubmitForApprovalFields({ request, apply, comparison }: Omit<DecisionProps, 'query'> & { comparison: QuotationComparison }) {
  const act = useRequestAction(request.id, apply);
  const { candidates, options, aboveLowest } = useChoices(comparison);
  const [quotationId, setQuotationId] = useState('');
  const [note, setNote] = useState('');

  const chosen = candidates.find((q) => q.id === quotationId) ?? null;
  const noteNeeded = chosen !== null && aboveLowest(chosen);

  const form = useSubmit(async () => {
    if (!chosen) fail({ recommended_quotation_id: 'Choose the quotation you recommend.' });
    if (noteNeeded && note.trim() === '') {
      fail({ note: 'This is not the lowest total, so say why you recommend it. The owner sees your reason next to the quotation.' });
    }
    const body: SubmitForApprovalRequest = { recommended_quotation_id: chosen.id, note: textOrNull(note) };
    await act('submit-for-approval', body, 'Your recommendation was sent to the owner for a decision.');
  });

  if (candidates.length === 0) return <NothingToChoose />;

  return (
    <Form form={form}>
      <p className="muted">
        The owner is asked to decide, and sees every quotation with your recommendation marked. {comparison.received} received; at least {comparison.min_required} needed.
      </p>
      <RadioGroupField
        legend="Which quotation do you recommend?"
        name="recommended_quotation_id"
        value={quotationId}
        onChange={setQuotationId}
        options={options}
        hint="Nothing is selected for you. Compare the quotations, then choose."
      />
      {chosen ? <ApproverLine quotation={chosen} limit={comparison.manager_approval_limit_amount} /> : null}
      <TextAreaField
        label="Why this quotation?"
        name="note"
        value={note}
        onChange={setNote}
        maxLength={1000}
        rows={3}
        hideOptional
        hint={noteNeeded ? 'Required: the quotation you chose is not the lowest total.' : 'Required when the quotation you recommend is not the lowest total; otherwise optional.'}
      />
      <FormActions>
        <SubmitButton busyLabel="Sending…">Send for approval</SubmitButton>
      </FormActions>
    </Form>
  );
}

// -------------------------------------------------------------------------------------------------
// Approve
// -------------------------------------------------------------------------------------------------

export function ApproveForm({ request, apply, query }: DecisionProps) {
  return <ComparisonGate query={query}>{(comparison) => <ApproveFields request={request} apply={apply} comparison={comparison} />}</ComparisonGate>;
}

function ApproveFields({ request, apply, comparison }: Omit<DecisionProps, 'query'> & { comparison: QuotationComparison }) {
  const act = useRequestAction(request.id, apply);
  const { candidates, options, recommended, aboveLowest } = useChoices(comparison);
  const [quotationId, setQuotationId] = useState('');
  const [reason, setReason] = useState('');

  const chosen = candidates.find((q) => q.id === quotationId) ?? null;
  const notLowest = chosen !== null && aboveLowest(chosen);
  const notRecommended = chosen !== null && recommended !== null && chosen.id !== recommended.id;
  // The same rule the API applies. The manager's recommendation already carries a written reason,
  // so approving it needs none; going against it does. With no recommendation, anything above the
  // lowest total needs one.
  const reasonNeeded = recommended !== null ? notRecommended : notLowest;
  const why = notRecommended ? 'it is not the one the manager recommended' : 'it is not the lowest total';

  const form = useSubmit(async () => {
    if (!chosen) fail({ quotation_id: 'Choose the quotation to approve.' });
    if (reasonNeeded && reason.trim() === '') fail({ reason: `Give a reason for approving this quotation: ${why}.` });
    const body: ApproveRequest = { quotation_id: chosen.id, reason: textOrNull(reason) };
    await act('approve', body, `The quotation from ${chosen.vendor_name} was approved and a work order issued.`);
  });

  if (candidates.length === 0) return <NothingToChoose />;

  return (
    <Form form={form}>
      <p className="muted">Approving a quotation issues a work order to that vendor for the quoted total. The other quotations are marked as not selected.</p>
      <RadioGroupField
        legend="Which quotation do you approve?"
        name="quotation_id"
        value={quotationId}
        onChange={setQuotationId}
        options={options}
        hint="Nothing is selected for you. Compare the quotations, then choose."
      />
      {chosen ? <ApproverLine quotation={chosen} limit={comparison.manager_approval_limit_amount} /> : null}
      <TextAreaField
        label="Reason for this choice"
        name="reason"
        value={reason}
        onChange={setReason}
        maxLength={1000}
        rows={3}
        hideOptional
        hint={
          reasonNeeded
            ? `Required: ${why}. The reason is kept with the decision.`
            : recommended !== null
              ? 'Required when you approve a quotation other than the one the manager recommended; otherwise optional.'
              : 'Required when the quotation you approve is not the lowest total; otherwise optional.'
        }
      />
      <FormActions>
        <SubmitButton busyLabel="Approving…">Approve quotation</SubmitButton>
      </FormActions>
    </Form>
  );
}
