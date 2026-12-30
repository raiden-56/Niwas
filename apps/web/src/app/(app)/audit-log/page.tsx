'use client';

import type { AuditLog, AuditVerification } from '@pm/types';
import Link from 'next/link';
import { Fragment, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { formatDateTime, plural } from '@/lib/format';
import { useDebounced } from '@/lib/hooks';
import { ROLE_LABEL, humanize, label } from '@/lib/labels';
import { useList } from '@/lib/query';
import { OWNER_ROLES } from '@/lib/roles';
import { entityHref, isUuid } from '@/lib/routes';
import { RoleGate } from '@/components/shell/AppShell';
import { Button } from '@/components/ui/Button';
import { SelectField, TextField } from '@/components/ui/Field';
import { FilterBar } from '@/components/ui/Filters';
import { PageBody, PageHeader } from '@/components/ui/Page';
import { EmptyState, ListView } from '@/components/ui/States';
import { Notice } from '@/components/ui/Status';
import { TableFrame, tableStyles } from '@/components/ui/Table';
import styles from './audit-log.module.css';

export default function AuditLogPage() {
  return (
    <RoleGate roles={OWNER_ROLES}>
      <AuditLogScreen />
    </RoleGate>
  );
}

/** The kinds of record the log is written against. */
const RESOURCE_TYPES = [
  'ORGANIZATION',
  'PROPERTY',
  'UNIT',
  'TENANT',
  'LEASE',
  'INVOICE',
  'PAYMENT',
  'MAINTENANCE_REQUEST',
  'QUOTATION_REQUEST',
  'QUOTATION',
  'WORK_ORDER',
  'VENDOR',
  'EXPENSE',
  'USER',
] as const;

const RESOURCE_OPTIONS = RESOURCE_TYPES.map((type) => ({ value: type, label: humanize(type) }));

const COLUMN_COUNT = 6;

function actorOf(entry: AuditLog): { name: string; role: string | null } {
  if (entry.actor_type === 'SYSTEM') return { name: 'System', role: null };
  if (entry.actor_type === 'WEBHOOK') return { name: 'Webhook', role: null };
  return { name: entry.actor_name ?? 'A user', role: entry.actor_role ? label(ROLE_LABEL, entry.actor_role) : null };
}

/** Recorded values are shown exactly as stored, as text. They are never interpreted as markup. */
function asText(value: Record<string, unknown> | null): string | null {
  if (value === null || value === undefined) return null;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

type Verification = { state: 'idle' } | { state: 'checking' } | { state: 'done'; result: AuditVerification } | { state: 'failed'; message: string };

function AuditLogScreen() {
  const [resourceType, setResourceType] = useState<(typeof RESOURCE_TYPES)[number] | ''>('');
  const [action, setAction] = useState('');
  const [resourceId, setResourceId] = useState('');
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [verification, setVerification] = useState<Verification>({ state: 'idle' });

  const debouncedAction = useDebounced(action.trim(), 400);
  const typedId = resourceId.trim();
  const idIsUsable = isUuid(typedId);
  const list = useList<AuditLog>('/audit-logs', {
    resource_type: resourceType,
    action: debouncedAction,
    // Only a complete record id is sent; a half-typed one would be refused by the API.
    resource_id: idIsUsable ? typedId.toLowerCase() : '',
  });
  const filtered = resourceType !== '' || debouncedAction !== '' || idIsUsable;

  function toggle(id: string) {
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function verify() {
    setVerification({ state: 'checking' });
    try {
      setVerification({ state: 'done', result: await api.get<AuditVerification>('/audit-logs/verify') });
    } catch (error) {
      setVerification({ state: 'failed', message: errorMessage(error) });
    }
  }

  return (
    <PageBody>
      <PageHeader
        title="Audit log"
        actions={
          <Button onClick={() => void verify()} busy={verification.state === 'checking'} busyLabel="Verifying…">
            Verify chain
          </Button>
        }
      >
        Every change to money, leases, approvals and settings, with who made it and when. Entries cannot be edited or removed; each one is chained to the one before it, and
        &ldquo;Verify chain&rdquo; checks that nothing has been altered.
      </PageHeader>

      <div role="status" aria-live="polite">
        {verification.state === 'done' ? (
          verification.result.valid ? (
            <Notice tone="ok" title={`${plural(verification.result.checked, 'entry', 'entries')} checked, chain intact`}>
              No entry has been changed or removed since it was written.
            </Notice>
          ) : (
            <Notice tone="danger" title="The chain is broken">
              <p>
                Broken at entry <span className="mono">{verification.result.broken_at ?? 'unknown'}</span>
              </p>
              <p>{plural(verification.result.checked, 'entry', 'entries')} before it checked out. An entry from this point on has been changed or is missing. Tell whoever runs this system for you.</p>
            </Notice>
          )
        ) : null}
        {verification.state === 'failed' ? (
          <Notice tone="danger" title="The chain could not be verified">
            {verification.message}
          </Notice>
        ) : null}
      </div>

      <FilterBar label="Audit log filters">
        <SelectField label="Record type" name="resource_type" value={resourceType} onChange={setResourceType} options={RESOURCE_OPTIONS} placeholder="All" />
        <TextField label="Action" name="action" value={action} onChange={setAction} hideOptional maxLength={80} autoComplete="off" placeholder="payment.captured" hint="The exact action as recorded." />
        <TextField
          label="Record id"
          name="resource_id"
          value={resourceId}
          onChange={setResourceId}
          hideOptional
          maxLength={36}
          autoComplete="off"
          error={typedId !== '' && !idIsUsable ? 'Enter the full 36-character id.' : undefined}
          hint="The id of one record, to see only its history."
        />
      </FilterBar>

      <ListView
        list={list}
        empty={
          filtered ? (
            <EmptyState title="No entries match these filters">
              <p>The action has to be typed exactly as it was recorded, for example invoice.voided. Clear a filter to see more.</p>
            </EmptyState>
          ) : (
            <EmptyState title="Nothing has been recorded yet">
              <p>Entries appear here as soon as someone creates a lease, takes a payment, approves a quotation or changes a setting.</p>
            </EmptyState>
          )
        }
      >
        {(items) => (
          <>
            <TableFrame label="Audit log entries">
              <table className={tableStyles.table}>
                <caption className="visually-hidden">Audit log entries, newest first</caption>
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col" className={tableStyles.hideOnPhone}>
                      Who
                    </th>
                    <th scope="col">Action</th>
                    <th scope="col" className={tableStyles.hideOnPhone}>
                      Record
                    </th>
                    <th scope="col" className={tableStyles.hideOnPhone}>
                      Reason
                    </th>
                    <th scope="col">
                      <span className="visually-hidden">Changes</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((entry) => (
                    <AuditRow key={entry.id} entry={entry} expanded={open.has(entry.id)} onToggle={() => toggle(entry.id)} />
                  ))}
                </tbody>
              </table>
            </TableFrame>
            <p className="small muted">{plural(items.length, 'entry', 'entries')} shown, newest first. Only the most recent entries are listed; use the filters to find older ones.</p>
          </>
        )}
      </ListView>
    </PageBody>
  );
}

/** An action code with a place to wrap after each dot and underscore: `work_order.payment_recorded`. */
function breakable(code: string) {
  const parts = code.match(/[^._]+[._]?|[._]/g) ?? [code];
  return parts.flatMap((part, index) => (index === 0 ? [part] : [<wbr key={index} />, part]));
}

function AuditRow({ entry, expanded, onToggle }: { entry: AuditLog; expanded: boolean; onToggle: () => void }) {
  const me = useMe();
  const actor = actorOf(entry);
  const when = formatDateTime(entry.occurred_at);
  const detailId = `audit-${entry.id}`;
  const href = entityHref(entry.resource_type, entry.resource_id, me.role);
  const before = asText(entry.old_value);
  const after = asText(entry.new_value);

  const record = (
    <>
      {humanize(entry.resource_type)}
      {entry.resource_ref ? <div className={`small ${styles.ref}`}>{href ? <Link href={href}>{entry.resource_ref}</Link> : entry.resource_ref}</div> : null}
    </>
  );
  const who = (
    <>
      {actor.name}
      {actor.role ? <div className="small muted">{actor.role}</div> : null}
    </>
  );

  return (
    <Fragment>
      <tr className={expanded ? styles.openRow : undefined}>
        <td className={tableStyles.nowrap}>{when}</td>
        <td className={`${tableStyles.hideOnPhone} ${tableStyles.nowrap}`}>{who}</td>
        <td>
          <span className={`mono ${styles.action}`}>{breakable(entry.action)}</span>
        </td>
        <td className={tableStyles.hideOnPhone}>{record}</td>
        <td className={tableStyles.hideOnPhone}>{entry.reason ? <span className="prose">{entry.reason}</span> : <span className="muted">–</span>}</td>
        <td className={tableStyles.right}>
          <Button size="sm" variant="quiet" onClick={onToggle} aria-expanded={expanded} aria-controls={detailId}>
            {expanded ? 'Hide changes' : 'Show changes'}
            <span className="visually-hidden">
              {' '}
              for {entry.action} at {when}
            </span>
          </Button>
        </td>
      </tr>
      {expanded ? (
        <tr id={detailId} className={styles.detailRow}>
          <td colSpan={COLUMN_COUNT}>
            <div className="stack-3">
              <dl className={styles.summary}>
                <div>
                  <dt>Who</dt>
                  <dd>{who}</dd>
                </div>
                <div>
                  <dt>Record</dt>
                  <dd>{record}</dd>
                </div>
                <div>
                  <dt>Record id</dt>
                  <dd className={`mono ${styles.id}`}>{entry.resource_id}</dd>
                </div>
                {entry.reason ? (
                  <div>
                    <dt>Reason</dt>
                    <dd className="prose">{entry.reason}</dd>
                  </div>
                ) : null}
              </dl>
              {before === null && after === null ? (
                <p className="small muted">No values were recorded with this entry.</p>
              ) : (
                <div className={styles.changes}>
                  <ValueBlock title="Before" text={before} empty="Nothing before: this entry created the record or did not change stored values." />
                  <ValueBlock title="After" text={after} empty="Nothing after was recorded." />
                </div>
              )}
            </div>
          </td>
        </tr>
      ) : null}
    </Fragment>
  );
}

function ValueBlock({ title, text, empty }: { title: string; text: string | null; empty: string }) {
  return (
    <div className={styles.value}>
      <p className="small strong">{title}</p>
      {text === null ? <p className="small muted">{empty}</p> : <pre className={styles.pre}>{text}</pre>}
    </div>
  );
}
