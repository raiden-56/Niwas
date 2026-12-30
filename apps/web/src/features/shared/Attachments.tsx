'use client';

import type { AttachmentStage, MaintenanceAttachment } from '@pm/types';
import { formatInstantDate } from '@/lib/format';
import { ATTACHMENT_STAGE_LABEL, label } from '@/lib/labels';
import { FileGrid, FileTile } from '@/components/ui/Files';
import styles from './Attachments.module.css';

const STAGE_ORDER: AttachmentStage[] = ['REPORTED', 'BEFORE', 'DURING', 'AFTER', 'INVOICE', 'OTHER'];

/** Photos and documents of a maintenance request or work order, grouped by the stage they belong to. */
export function AttachmentsByStage({ attachments, empty }: { attachments: MaintenanceAttachment[]; empty?: string }) {
  if (attachments.length === 0) return <p className="muted">{empty ?? 'No photos or documents have been added.'}</p>;
  const stages = STAGE_ORDER.filter((stage) => attachments.some((attachment) => attachment.stage === stage));
  const unknown = attachments.filter((attachment) => !STAGE_ORDER.includes(attachment.stage));
  return (
    <div className={styles.groups}>
      {stages.map((stage) => (
        <AttachmentGroup key={stage} title={label(ATTACHMENT_STAGE_LABEL, stage)} attachments={attachments.filter((attachment) => attachment.stage === stage)} />
      ))}
      {unknown.length > 0 ? <AttachmentGroup title="Other" attachments={unknown} /> : null}
    </div>
  );
}

function AttachmentGroup({ title, attachments }: { title: string; attachments: MaintenanceAttachment[] }) {
  return (
    <div>
      <h3 className={styles.stage}>{title}</h3>
      <FileGrid>
        {attachments.map((attachment) => (
          <FileTile key={attachment.id} file={attachment.file} caption={attachment.caption} meta={`${attachment.uploaded_by_name}, ${formatInstantDate(attachment.created_at)}`} />
        ))}
      </FileGrid>
    </div>
  );
}
