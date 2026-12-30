'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, type ButtonVariant } from './Button';
import { TextAreaField } from './Field';
import { Form, FormActions, SubmitButton, useSubmit } from './Form';
import styles from './ActionPanel.module.css';

export interface PanelAction {
  key: string;
  label: string;
  variant?: ButtonVariant;
  /** The form for this action. Call `done` after it succeeds to close the form. */
  render: (done: () => void) => ReactNode;
}

/**
 * The things a person can do to a record right now. One button per action; choosing one opens
 * its form in place. Callers build the list from the record's `allowed_actions`, so a button
 * only exists when the API says the action is allowed.
 */
export function ActionPanel({ title = 'Actions', actions, empty }: { title?: string; actions: PanelAction[]; empty?: ReactNode }) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const buttonRefs = useRef(new Map<string, HTMLButtonElement>());
  const lastOpened = useRef<string | null>(null);

  const open = actions.find((action) => action.key === openKey) ?? null;

  // If the open action is no longer allowed (the record moved on), close its form.
  useEffect(() => {
    if (openKey && !open) setOpenKey(null);
  }, [openKey, open]);

  useEffect(() => {
    if (open) {
      lastOpened.current = open.key;
      headingRef.current?.focus();
    } else if (lastOpened.current) {
      buttonRefs.current.get(lastOpened.current)?.focus();
      lastOpened.current = null;
    }
  }, [open]);

  const close = () => setOpenKey(null);

  return (
    <section className={`${styles.panel} no-print`} aria-label={title}>
      <h2 className={styles.title}>{title}</h2>
      {actions.length === 0 ? (
        <p className={styles.empty}>{empty ?? 'Nothing needs doing here right now.'}</p>
      ) : open ? (
        <div className={styles.open}>
          <div className={styles.openHead}>
            <h3 ref={headingRef} tabIndex={-1} className={styles.openTitle}>
              {open.label}
            </h3>
            <Button variant="quiet" onClick={close}>
              Cancel
            </Button>
          </div>
          {open.render(close)}
        </div>
      ) : (
        <ul className={styles.buttons}>
          {actions.map((action) => (
            <li key={action.key}>
              <Button
                ref={(node) => {
                  if (node) buttonRefs.current.set(action.key, node);
                  else buttonRefs.current.delete(action.key);
                }}
                variant={action.variant ?? 'secondary'}
                block
                onClick={() => setOpenKey(action.key)}
              >
                {action.label}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** A form that asks for one piece of written reasoning, used by void, reject, hold, cancel and the like. */
export function ReasonForm({
  label,
  hint,
  submitLabel,
  variant = 'primary',
  name = 'reason',
  required = true,
  intro,
  onSubmit,
}: {
  label: string;
  hint?: ReactNode;
  submitLabel: string;
  variant?: ButtonVariant;
  /** The API field name, so the API's own error lands under the box. */
  name?: string;
  required?: boolean;
  /** What will happen, in a sentence, above the box. */
  intro?: ReactNode;
  onSubmit: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const form = useSubmit(() => onSubmit(reason.trim()));
  return (
    <Form form={form}>
      {intro ? <p className={styles.intro}>{intro}</p> : null}
      <TextAreaField label={label} name={name} value={reason} onChange={setReason} hint={hint} required={required} maxLength={1000} rows={3} />
      <FormActions>
        <SubmitButton variant={variant}>{submitLabel}</SubmitButton>
      </FormActions>
    </Form>
  );
}

/** A one-button form for an action that needs no input, with a sentence saying what it does. */
export function ConfirmForm({
  message,
  submitLabel,
  variant = 'primary',
  onSubmit,
}: {
  message: ReactNode;
  submitLabel: string;
  variant?: ButtonVariant;
  onSubmit: () => Promise<void>;
}) {
  const form = useSubmit(onSubmit);
  return (
    <Form form={form}>
      <p className={styles.intro}>{message}</p>
      <FormActions>
        <SubmitButton variant={variant}>{submitLabel}</SubmitButton>
      </FormActions>
    </Form>
  );
}
