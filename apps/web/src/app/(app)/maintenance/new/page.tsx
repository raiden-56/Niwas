'use client';

import type { CreateMaintenanceRequest, FileRef, MaintenanceCategory, MaintenanceDetail, Property, Role, Unit } from '@pm/types';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, seg } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { useIdempotencyKey } from '@/lib/idempotency';
import { MAINTENANCE_CATEGORY_LABEL, optionsOf } from '@/lib/labels';
import { useList } from '@/lib/query';
import { STAFF_ROLES } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { RoleGate } from '@/components/shell/AppShell';
import { Button } from '@/components/ui/Button';
import { SelectField, TextAreaField, TextField, textOrNull, useFields } from '@/components/ui/Field';
import { FileUploader } from '@/components/ui/Files';
import { Form, FormActions, SubmitButton, useSubmit } from '@/components/ui/Form';
import { Card, PageBody, PageHeader } from '@/components/ui/Page';
import { Notice } from '@/components/ui/Status';

const CREATE_ROLES: Role[] = [...STAFF_ROLES, 'TENANT'];

export default function NewMaintenanceRequestPage() {
  const me = useMe();
  const tenant = me.role === 'TENANT';
  return (
    <RoleGate roles={CREATE_ROLES}>
      <PageBody>
        <PageHeader title={tenant ? 'Report a problem' : 'New maintenance request'} back={{ href: routes.maintenance, label: tenant ? 'Requests' : 'Maintenance' }}>
          {tenant
            ? 'Tell your property manager what is wrong. They are notified as soon as you send this.'
            : 'Raise a request for a property or one of its units. It starts as reported and waits for review.'}
        </PageHeader>
        <Card>
          <NewRequestForm tenant={tenant} />
        </Card>
      </PageBody>
    </RoleGate>
  );
}

function NewRequestForm({ tenant }: { tenant: boolean }) {
  const router = useRouter();
  const idem = useIdempotencyKey();
  const [values, set] = useFields({
    property_id: '',
    unit_id: '',
    category: '' as MaintenanceCategory | '',
    title: '',
    description: '',
    location_note: '',
  });
  const [photos, setPhotos] = useState<FileRef[]>([]);

  // Staff choose where the problem is. A tenant's request goes to the unit on their lease.
  const properties = useList<Property>(tenant ? null : '/properties');
  const units = useList<Unit>(!tenant && values.property_id ? `/properties/${seg(values.property_id)}/units` : null);
  const propertyOptions = properties.items.filter((property) => property.status !== 'ARCHIVED').map((property) => ({ value: property.id, label: property.name }));

  const form = useSubmit(async () => {
    const body: CreateMaintenanceRequest = {
      category: values.category as MaintenanceCategory,
      title: values.title.trim(),
      description: values.description.trim(),
      location_note: textOrNull(values.location_note),
    };
    if (!tenant) {
      body.property_id = values.property_id;
      body.unit_id = values.unit_id === '' ? null : values.unit_id;
    }
    if (photos.length > 0) body.attachment_file_ids = photos.map((photo) => photo.id);

    const created = await api.post<MaintenanceDetail>('/maintenance', body, { idempotencyKey: idem.keyFor(body) });
    idem.reset();
    router.replace(routes.maintenanceRequest(created.id));
  });

  return (
    <Form form={form}>
      <div className="form-wide">
        <div className="form-cols">
      <div className="stack-4">
      {!tenant ? (
        <div className="grid-2">
          <SelectField
            label="Property"
            name="property_id"
            value={values.property_id}
            onChange={(value) => {
              set('property_id')(value);
              set('unit_id')('');
            }}
            options={propertyOptions}
            required
            placeholder={properties.loading ? 'Loading properties…' : 'Choose…'}
          />
          <SelectField
            label="Unit"
            name="unit_id"
            value={values.unit_id}
            onChange={set('unit_id')}
            options={units.items.map((unit) => ({ value: unit.id, label: unit.unit_number }))}
            placeholder={values.property_id === '' ? 'Choose a property first' : units.loading ? 'Loading units…' : 'Whole property or common area'}
            disabled={values.property_id === ''}
            hint="Leave empty for a problem that is not inside one unit."
          />
        </div>
      ) : null}
      {!tenant && !properties.loading && !properties.error && propertyOptions.length === 0 ? (
        <Notice tone="warn" role="note">
          There are no properties to raise a request for. Add a property first, or ask the owner to assign one to you.
        </Notice>
      ) : null}

      <SelectField label="What kind of problem is it?" name="category" value={values.category} onChange={set('category')} options={optionsOf(MAINTENANCE_CATEGORY_LABEL)} required />
      <TextField
        label="Short title"
        name="title"
        value={values.title}
        onChange={set('title')}
        required
        minLength={3}
        maxLength={200}
        hint="For example: Kitchen tap is leaking."
        autoComplete="off"
      />
      </div>
      <div className="stack-4">
      <TextAreaField
        label="Describe the problem"
        name="description"
        value={values.description}
        onChange={set('description')}
        required
        minLength={3}
        maxLength={4000}
        rows={5}
        hint="What is happening, since when, and anything already tried."
      />
      <TextField
        label={tenant ? 'Where in the home?' : 'Where exactly?'}
        name="location_note"
        value={values.location_note}
        onChange={set('location_note')}
        maxLength={300}
        hint="For example: second bathroom, under the sink."
        autoComplete="off"
      />
      <FileUploader
        label="Photos"
        name="attachment_file_ids"
        purpose="MAINTENANCE"
        value={photos}
        onChange={setPhotos}
        imagesOnly
        maxFiles={6}
        hint="A photo of the problem helps the right person come with the right parts."
      />
      </div>
        </div>
      </div>
      <FormActions>
        <SubmitButton busyLabel="Sending…">{tenant ? 'Send request' : 'Create request'}</SubmitButton>
        <Button onClick={() => router.push(routes.maintenance)}>Cancel</Button>
      </FormActions>
    </Form>
  );
}
