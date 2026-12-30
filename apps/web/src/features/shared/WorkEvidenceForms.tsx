'use client';

import type { FileRef } from '@pm/types';
import { useState } from 'react';
import { TextAreaField } from '@/components/ui/Field';
import { FileUploader } from '@/components/ui/Files';
import { Form, FormActions, SubmitButton, useSubmit } from '@/components/ui/Form';

/**
 * Starting and completing work both need photo evidence. The vendor does this on a work order;
 * staff can do it on the vendor's behalf from the maintenance request. The forms are the same,
 * only the endpoint differs, so the caller supplies `onSubmit`.
 */

export function StartWorkForm({ onSubmit, onBehalf }: { onSubmit: (beforeFileIds: string[]) => Promise<void>; onBehalf?: boolean }) {
  const [files, setFiles] = useState<FileRef[]>([]);
  const form = useSubmit(() => onSubmit(files.map((file) => file.id)));
  return (
    <Form form={form}>
      <p className="muted">{onBehalf ? 'Record that the vendor has started. At least one photo taken before work begins is needed.' : 'Take at least one photo of the problem before you begin. It protects you if there is a dispute later.'}</p>
      <FileUploader label="Photos before work" name="before_file_ids" purpose="MAINTENANCE" value={files} onChange={setFiles} required imagesOnly />
      <FormActions>
        <SubmitButton busyLabel="Starting…">Start work</SubmitButton>
      </FormActions>
    </Form>
  );
}

export function CompleteWorkForm({ onSubmit, onBehalf }: { onSubmit: (afterFileIds: string[], completionNote: string) => Promise<void>; onBehalf?: boolean }) {
  const [files, setFiles] = useState<FileRef[]>([]);
  const [note, setNote] = useState('');
  const form = useSubmit(() =>
    onSubmit(
      files.map((file) => file.id),
      note.trim(),
    ),
  );
  return (
    <Form form={form}>
      <p className="muted">{onBehalf ? 'Record that the vendor has finished. At least one photo of the finished work and a note are needed.' : 'Add at least one photo of the finished work and say what was done.'}</p>
      <FileUploader label="Photos after work" name="after_file_ids" purpose="MAINTENANCE" value={files} onChange={setFiles} required imagesOnly />
      <TextAreaField
        label="What was done"
        name="completion_note"
        value={note}
        onChange={setNote}
        required
        maxLength={2000}
        rows={4}
        hint="Parts replaced, anything the tenant should know, anything left to watch."
      />
      <FormActions>
        <SubmitButton busyLabel="Saving…">Mark work as completed</SubmitButton>
      </FormActions>
    </Form>
  );
}
