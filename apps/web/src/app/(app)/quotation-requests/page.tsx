'use client';

import type { QuotationRequestStatus, Role, VendorQuotationRequest } from '@pm/types';
import { useState } from 'react';
import { useNow } from '@/lib/hooks';
import { QUOTATION_REQUEST_STATUS_FOR_VENDOR, optionsOf } from '@/lib/labels';
import { useList } from '@/lib/query';
import { isAwaitingQuotation, quotationRequestRow } from '@/features/quotations/rows';
import { RoleGate } from '@/components/shell/AppShell';
import { RowList } from '@/components/ui/Facts';
import { SelectField } from '@/components/ui/Field';
import { FilterBar } from '@/components/ui/Filters';
import { PageBody, PageHeader, Section } from '@/components/ui/Page';
import { EmptyState, ListView } from '@/components/ui/States';

const VENDOR_ONLY: Role[] = ['VENDOR'];

export default function QuotationRequestsPage() {
  return (
    <RoleGate roles={VENDOR_ONLY}>
      <QuotationRequests />
    </RoleGate>
  );
}

function QuotationRequests() {
  const [status, setStatus] = useState<QuotationRequestStatus | ''>('');
  const list = useList<VendorQuotationRequest>('/quotation-requests', { status });
  const now = useNow();

  return (
    <PageBody>
      <PageHeader title="Quotations">Jobs you have been asked to quote for, and the quotations you have sent.</PageHeader>
      <FilterBar>
        <SelectField label="Status" name="status" value={status} onChange={setStatus} options={optionsOf(QUOTATION_REQUEST_STATUS_FOR_VENDOR)} placeholder="All" hideOptional />
      </FilterBar>
      <ListView
        list={list}
        empty={
          status !== '' ? (
            <EmptyState title="Nothing with this status">
              <p>Choose “All” to see every request you have been sent.</p>
            </EmptyState>
          ) : (
            <EmptyState title="No quotation requests yet">
              <p>When a property manager asks you to quote for a job, it appears here and you get a notification. Open it to read the job and send your price.</p>
            </EmptyState>
          )
        }
      >
        {(items) => {
          const waiting = items.filter(isAwaitingQuotation);
          const rest = items.filter((item) => !isAwaitingQuotation(item));
          return (
            <>
              {waiting.length > 0 ? (
                <Section title="Waiting for your quotation">
                  <RowList label="Requests waiting for your quotation" items={waiting.map((item) => quotationRequestRow(item, now))} />
                </Section>
              ) : null}
              {rest.length > 0 ? (
                <Section title={waiting.length > 0 ? 'Earlier requests' : 'Requests'}>
                  <RowList label="Earlier requests" items={rest.map((item) => quotationRequestRow(item, now))} />
                </Section>
              ) : null}
            </>
          );
        }}
      </ListView>
    </PageBody>
  );
}
