'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { ApiError, errorMessage, isAbort } from '@/lib/api';
import { Button, type ButtonVariant } from './Button';
import styles from './Form.module.css';

/**
 * Form plumbing shared by every form in the app.
 *
 *   const form = useSubmit(async () => { await api.post(...); });
 *   <Form form={form}>
 *     <TextField label="Name" name="full_name" ... required />
 *     <FormActions><SubmitButton>Save</SubmitButton></FormActions>
 *   </Form>
 *
 * On submit the browser's own constraint checks run first (required, pattern, min, custom
 * validity) and their messages are shown inline under each field. Then the action runs with the
 * submit button disabled. An `ApiError` puts each of the API's `errors[]` under the field with
 * the same `name`, shows the `detail` above the buttons, and moves focus to the first field in
 * error. Errors for fields that are not on the form are listed with the message, so none is lost.
 */

export class FormFailure extends Error {
  readonly fields: Record<string, string>;
  constructor(fields: Record<string, string>, message?: string) {
    super(message ?? 'Check the marked fields.');
    this.name = 'FormFailure';
    this.fields = fields;
  }
}

/** Stops a submit with messages for specific fields, shown the same way as the API's own. */
export function fail(fields: Record<string, string>, message?: string): never {
  throw new FormFailure(fields, message);
}

export interface SubmitState {
  busy: boolean;
  /** The message for the whole form, or null. */
  error: string | null;
  fieldErrors: Record<string, string>;
  /** Field errors whose field has no control on this form. */
  unmatched: { field: string; message: string }[];
  formRef: RefObject<HTMLFormElement | null>;
  handleSubmit: (event: FormEvent<HTMLFormElement>) => void;
  /** Clears all messages. */
  clear: () => void;
}

type Validatable = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function isValidatable(element: Element): element is Validatable {
  return element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement;
}

function controlNames(form: HTMLFormElement): Set<string> {
  const names = new Set<string>();
  for (const element of Array.from(form.elements)) {
    const name = (element as Validatable).name;
    if (name) names.add(name);
  }
  return names;
}

export function useSubmit(action: () => Promise<void>): SubmitState {
  const formRef = useRef<HTMLFormElement | null>(null);
  const actionRef = useRef(action);
  actionRef.current = action;
  const busyRef = useRef(false);
  const mounted = useRef(true);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [unmatched, setUnmatched] = useState<{ field: string; message: string }[]>([]);
  const [failures, setFailures] = useState(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // After a failed submit, move focus to the first field in error, or to the message.
  useEffect(() => {
    if (failures === 0) return;
    const form = formRef.current;
    if (!form) return;
    const firstInvalid = form.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }
    form.querySelector<HTMLElement>('[data-form-message]')?.focus();
  }, [failures]);

  const showFailure = useCallback((message: string, fields: Record<string, string>) => {
    const form = formRef.current;
    const names = form ? controlNames(form) : new Set<string>();
    const matched: Record<string, string> = {};
    const rest: { field: string; message: string }[] = [];
    for (const [field, text] of Object.entries(fields)) {
      if (names.has(field)) matched[field] = text;
      else rest.push({ field, message: text });
    }
    setError(message);
    setFieldErrors(matched);
    setUnmatched(rest);
    setFailures((count) => count + 1);
  }, []);

  const clear = useCallback(() => {
    setError(null);
    setFieldErrors({});
    setUnmatched([]);
  }, []);

  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      event.stopPropagation();
      if (busyRef.current) return;
      const form = event.currentTarget;

      // The browser's own checks, shown inline instead of in a bubble.
      const invalid: Record<string, string> = {};
      for (const element of Array.from(form.elements)) {
        if (!isValidatable(element) || !element.willValidate || element.validity.valid) continue;
        const name = element.name || element.id;
        if (name && !invalid[name]) invalid[name] = element.validationMessage || 'This value is not valid.';
      }
      if (Object.keys(invalid).length > 0) {
        showFailure('Check the marked fields.', invalid);
        return;
      }

      busyRef.current = true;
      setBusy(true);
      void (async () => {
        try {
          await actionRef.current();
          if (mounted.current) clear();
        } catch (caught) {
          if (isAbort(caught) || !mounted.current) return;
          if (caught instanceof FormFailure) {
            showFailure(caught.message, caught.fields);
          } else if (caught instanceof ApiError) {
            const fields: Record<string, string> = {};
            for (const item of caught.fieldErrors) {
              if (!fields[item.field]) fields[item.field] = item.message;
            }
            showFailure(caught.detail, fields);
          } else {
            showFailure(errorMessage(caught), {});
          }
        } finally {
          busyRef.current = false;
          if (mounted.current) setBusy(false);
        }
      })();
    },
    [clear, showFailure],
  );

  return useMemo(
    () => ({ busy, error, fieldErrors, unmatched, formRef, handleSubmit, clear }),
    [busy, error, fieldErrors, unmatched, handleSubmit, clear],
  );
}

interface FormContextValue {
  busy: boolean;
  error: string | null;
  fieldErrors: Record<string, string>;
  unmatched: { field: string; message: string }[];
}

const FormContext = createContext<FormContextValue | null>(null);

/** The message for a named field of the enclosing form, if it has one. */
export function useFieldError(name: string | undefined): string | undefined {
  const context = useContext(FormContext);
  return name ? context?.fieldErrors[name] : undefined;
}

export function useFormBusy(): boolean {
  return useContext(FormContext)?.busy ?? false;
}

export function Form({ form, children, className }: { form: SubmitState; children: ReactNode; className?: string }) {
  const value = useMemo<FormContextValue>(
    () => ({ busy: form.busy, error: form.error, fieldErrors: form.fieldErrors, unmatched: form.unmatched }),
    [form.busy, form.error, form.fieldErrors, form.unmatched],
  );
  return (
    <FormContext.Provider value={value}>
      <form ref={form.formRef} onSubmit={form.handleSubmit} noValidate className={[styles.form, className ?? ''].filter(Boolean).join(' ')}>
        {children}
      </form>
    </FormContext.Provider>
  );
}

/**
 * The whole-form message. `FormActions` includes it; use it directly only in a form laid out
 * without `FormActions`. It is always in the page so screen readers announce it when it fills.
 */
export function FormMessage() {
  const context = useContext(FormContext);
  const error = context?.error ?? null;
  const unmatched = context?.unmatched ?? [];
  return (
    <div role="alert" tabIndex={-1} data-form-message className={error ? styles.message : styles.messageEmpty}>
      {error ? <p>{error}</p> : null}
      {error && unmatched.length > 0 ? (
        <ul className={styles.messageList}>
          {unmatched.map((item) => (
            <li key={`${item.field}:${item.message}`}>{item.field.startsWith('(') ? item.message : `${fieldLabel(item.field)}: ${item.message}`}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** "settings.quotation_min_count" -> "Quotation min count", for errors on fields that are not on the form. */
function fieldLabel(field: string): string {
  const last = field.split('.').filter((part) => !/^\d+$/.test(part)).pop() ?? field;
  const words = last.replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The row of buttons at the end of a form, with the form's message above it. */
export function FormActions({ children, align = 'start' }: { children: ReactNode; align?: 'start' | 'end' }) {
  return (
    <div className={styles.footer}>
      <FormMessage />
      <div className={align === 'end' ? styles.actionsEnd : styles.actions}>{children}</div>
    </div>
  );
}

export function SubmitButton({
  children,
  variant = 'primary',
  busyLabel,
  disabled,
  block,
  name,
  value,
  onClick,
}: {
  children: ReactNode;
  variant?: ButtonVariant;
  busyLabel?: string;
  disabled?: boolean;
  block?: boolean;
  /** For forms with more than one submit button: read `event.nativeEvent.submitter` or set state in onClick. */
  name?: string;
  value?: string;
  onClick?: () => void;
}) {
  const busy = useFormBusy();
  return (
    <Button type="submit" variant={variant} busy={busy} busyLabel={busyLabel} disabled={disabled} block={block} name={name} value={value} onClick={onClick}>
      {children}
    </Button>
  );
}
