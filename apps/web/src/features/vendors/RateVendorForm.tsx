'use client';

import type { RateVendorRequest, Vendor, WorkOrder } from '@pm/types';
import { useState } from 'react';
import { api, errorMessage, seg } from '@/lib/api';
import { formatInstantDate } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import type { ListState } from '@/lib/query';
import { RadioGroupField, SelectField, TextAreaField, textOrNull } from '@/components/ui/Field';
import { Form, FormActions, SubmitButton, fail, useSubmit } from '@/components/ui/Form';

type Rating = '1' | '2' | '3' | '4' | '5';

const RATING_OPTIONS: { value: Rating; label: string }[] = [
  { value: '1', label: '1 – poor' },
  { value: '2', label: '2 – below expectations' },
  { value: '3', label: '3 – acceptable' },
  { value: '4', label: '4 – good' },
  { value: '5', label: '5 – excellent' },
];

/** Jobs that are far enough along to be judged. */
export function isRateable(order: WorkOrder): boolean {
  return order.status === 'COMPLETED' || order.status === 'VERIFIED' || order.status === 'CLOSED';
}

/** Rates one of the vendor's finished jobs. Nothing is preselected: the rating is a deliberate choice. */
export function RateVendorForm({ vendor, workOrders, onRated }: { vendor: Vendor; workOrders: ListState<WorkOrder>; onRated: (vendor: Vendor) => void }) {
  const idem = useIdempotencyKey();
  const [workOrderId, setWorkOrderId] = useState('');
  const [rating, setRating] = useState<Rating | ''>('');
  const [comment, setComment] = useState('');

  const form = useSubmit(async () => {
    if (rating === '') fail({ rating: 'Choose a rating from 1 to 5.' });
    const body: RateVendorRequest = {
      work_order_id: workOrderId,
      rating: Number(rating) as RateVendorRequest['rating'],
      comment: textOrNull(comment),
    };
    const updated = await api.post<Vendor>(`/vendors/${seg(vendor.id)}/ratings`, body, { idempotencyKey: idem.keyFor(body) });
    idem.reset();
    onRated(updated);
  });

  if (workOrders.loading) return <p className="muted">Loading this vendor&apos;s jobs…</p>;
  if (workOrders.error && workOrders.items.length === 0) return <p role="alert">{errorMessage(workOrders.error)}</p>;

  const rateable = workOrders.items.filter(isRateable);
  if (rateable.length === 0) {
    return <p className="small">This vendor has no completed job to rate yet. A job can be rated once its work is marked as completed.</p>;
  }

  return (
    <Form form={form}>
      <SelectField
        label="Job"
        name="work_order_id"
        value={workOrderId}
        onChange={setWorkOrderId}
        required
        options={rateable.map((order) => ({
          value: order.id,
          label: `${order.work_order_no} · ${order.title}${order.completed_at ? ` · completed ${formatInstantDate(order.completed_at)}` : ''}`,
        }))}
      />
      <RadioGroupField legend="Rating" name="rating" value={rating} onChange={setRating} options={RATING_OPTIONS} />
      <TextAreaField label="Comment" name="comment" value={comment} onChange={setComment} rows={3} maxLength={1000} hint="What went well or badly. Staff can read this; the vendor sees only their average." />
      <FormActions>
        <SubmitButton busyLabel="Saving…">Save rating</SubmitButton>
      </FormActions>
    </Form>
  );
}
