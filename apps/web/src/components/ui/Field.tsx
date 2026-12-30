'use client';

import { useEffect, useId, useRef, useState, type HTMLInputTypeAttribute, type ReactNode } from 'react';
import { parseRupees } from '@/lib/format';
import { fail, useFieldError } from './Form';
import styles from './Field.module.css';

/**
 * Form fields. Every field has a visible label, an optional hint, and an inline error that is
 * tied to the control for screen readers. Inside a `<Form>` the error for the field's `name`
 * appears on its own; pass `error` only to override it.
 */

interface FieldShellProps {
  id: string;
  label: ReactNode;
  hint?: ReactNode;
  error?: string;
  optional?: boolean;
  className?: string;
  children: ReactNode;
}

function describedBy(id: string, hint: unknown, error: unknown): string | undefined {
  const ids = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ');
  return ids || undefined;
}

function FieldShell({ id, label, hint, error, optional, className, children }: FieldShellProps) {
  return (
    <div className={[styles.field, className ?? ''].filter(Boolean).join(' ')}>
      <label htmlFor={id} className={styles.label}>
        {label}
        {optional ? <span className={styles.optional}> (optional)</span> : null}
      </label>
      {children}
      {hint ? (
        <p id={`${id}-hint`} className={styles.hint}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className={styles.error}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

interface CommonProps {
  label: ReactNode;
  /** The API field this control fills. Errors from the API are matched on it. */
  name: string;
  hint?: ReactNode;
  error?: string;
  required?: boolean;
  disabled?: boolean;
  /** Leaves out the "(optional)" mark, for filters and search boxes where nothing is required. */
  hideOptional?: boolean;
  className?: string;
}

export interface TextFieldProps extends CommonProps {
  value: string;
  onChange: (value: string) => void;
  type?: HTMLInputTypeAttribute;
  placeholder?: string;
  autoComplete?: string;
  inputMode?: 'text' | 'numeric' | 'decimal' | 'tel' | 'email' | 'search' | 'url' | 'none';
  maxLength?: number;
  minLength?: number;
  pattern?: string;
  min?: number | string;
  max?: number | string;
  step?: number | string;
  readOnly?: boolean;
  autoFocus?: boolean;
  /** Short text shown inside the field before the value, such as a currency symbol. */
  prefix?: string;
  /** Short text shown inside the field after the value, such as "days" or "%". */
  suffix?: string;
  /** A message that makes the field invalid while it is set (shown on submit). */
  customError?: string | null;
}

export function TextField({
  label,
  name,
  hint,
  error,
  required,
  disabled,
  hideOptional,
  className,
  value,
  onChange,
  type = 'text',
  prefix,
  suffix,
  customError,
  ...input
}: TextFieldProps) {
  const id = useId();
  const ref = useRef<HTMLInputElement>(null);
  const contextError = useFieldError(name);
  const shown = error ?? contextError;

  useEffect(() => {
    ref.current?.setCustomValidity(customError ?? '');
  }, [customError]);

  const control = (
    <input
      ref={ref}
      id={id}
      name={name}
      type={type}
      className={styles.control}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      required={required}
      disabled={disabled}
      aria-invalid={shown ? true : undefined}
      aria-describedby={describedBy(id, hint, shown)}
      {...input}
    />
  );

  return (
    <FieldShell id={id} label={label} hint={hint} error={shown} optional={!required && !disabled && !hideOptional && !input.readOnly} className={className}>
      {prefix || suffix ? (
        <div className={styles.affixed}>
          {prefix ? (
            <span className={styles.affix} aria-hidden="true">
              {prefix}
            </span>
          ) : null}
          {control}
          {suffix ? (
            <span className={styles.affix} aria-hidden="true">
              {suffix}
            </span>
          ) : null}
        </div>
      ) : (
        control
      )}
    </FieldShell>
  );
}

const MONEY_FORMAT_MESSAGE = 'Enter an amount in rupees, for example 12500 or 12500.50.';

export interface MoneyFieldProps extends CommonProps {
  /** The amount as typed, in rupees. Convert with `rupeesToPaise` when submitting. */
  value: string;
  onChange: (value: string) => void;
  /** Currency symbol shown in the field. */
  symbol?: string;
  autoFocus?: boolean;
  readOnly?: boolean;
}

/** An amount in rupees. The typed text is kept as text and converted to integer paise on submit. */
export function MoneyField({ symbol = '₹', value, ...rest }: MoneyFieldProps) {
  const invalid = value.trim() !== '' && parseRupees(value) === null;
  return (
    <TextField
      {...rest}
      value={value}
      inputMode="decimal"
      autoComplete="off"
      prefix={symbol}
      customError={invalid ? MONEY_FORMAT_MESSAGE : null}
      className={[styles.money, rest.className ?? ''].filter(Boolean).join(' ')}
    />
  );
}

/**
 * Converts a money field's text to integer paise when a form is submitted.
 * An empty optional field gives null. A bad value stops the submit with an inline message.
 */
export function rupeesToPaise(name: string, text: string, rule: { required?: boolean; min?: number; max?: number; minMessage?: string; maxMessage?: string } = {}): number | null {
  if (text.trim() === '') {
    if (rule.required) fail({ [name]: 'Enter an amount.' });
    return null;
  }
  const paise = parseRupees(text);
  if (paise === null) fail({ [name]: MONEY_FORMAT_MESSAGE });
  if (rule.min !== undefined && paise < rule.min) fail({ [name]: rule.minMessage ?? 'This amount is too low.' });
  if (rule.max !== undefined && paise > rule.max) fail({ [name]: rule.maxMessage ?? 'This amount is too high.' });
  return paise;
}

/** As `rupeesToPaise`, for a field that must be filled in. */
export function requiredPaise(name: string, text: string, rule: { min?: number; max?: number; minMessage?: string; maxMessage?: string } = {}): number {
  return rupeesToPaise(name, text, { ...rule, required: true }) as number;
}

/** Converts a whole-number field's text when a form is submitted. Empty gives null. */
export function wholeNumber(name: string, text: string, rule: { required?: boolean; min?: number; max?: number } = {}): number | null {
  const trimmed = text.trim();
  if (trimmed === '') {
    if (rule.required) fail({ [name]: 'Enter a number.' });
    return null;
  }
  if (!/^-?\d{1,9}$/.test(trimmed)) fail({ [name]: 'Enter a whole number.' });
  const value = Number.parseInt(trimmed, 10);
  if (rule.min !== undefined && value < rule.min) fail({ [name]: `Enter ${rule.min} or more.` });
  if (rule.max !== undefined && value > rule.max) fail({ [name]: `Enter ${rule.max} or less.` });
  return value;
}

export interface TextAreaFieldProps extends CommonProps {
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  placeholder?: string;
  maxLength?: number;
  minLength?: number;
  autoFocus?: boolean;
}

export function TextAreaField({ label, name, hint, error, required, disabled, hideOptional, className, value, onChange, rows = 3, ...textarea }: TextAreaFieldProps) {
  const id = useId();
  const contextError = useFieldError(name);
  const shown = error ?? contextError;
  return (
    <FieldShell id={id} label={label} hint={hint} error={shown} optional={!required && !disabled && !hideOptional} className={className}>
      <textarea
        id={id}
        name={name}
        className={`${styles.control} ${styles.textarea}`}
        rows={rows}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        required={required}
        disabled={disabled}
        aria-invalid={shown ? true : undefined}
        aria-describedby={describedBy(id, hint, shown)}
        {...textarea}
      />
    </FieldShell>
  );
}

export interface Option<V extends string = string> {
  value: V;
  label: string;
  disabled?: boolean;
}

export interface SelectFieldProps<V extends string = string> extends CommonProps {
  value: V | '';
  onChange: (value: V | '') => void;
  options: readonly Option<V>[];
  /** Text of the empty choice. Shown first; with `required` it cannot be submitted. */
  placeholder?: string;
  autoFocus?: boolean;
}

export function SelectField<V extends string = string>({
  label,
  name,
  hint,
  error,
  required,
  disabled,
  hideOptional,
  className,
  value,
  onChange,
  options,
  placeholder,
  autoFocus,
}: SelectFieldProps<V>) {
  const id = useId();
  const contextError = useFieldError(name);
  const shown = error ?? contextError;
  const emptyLabel = placeholder ?? (required ? 'Choose…' : undefined);
  return (
    <FieldShell id={id} label={label} hint={hint} error={shown} optional={!required && !disabled && !hideOptional && placeholder === undefined} className={className}>
      <select
        id={id}
        name={name}
        className={`${styles.control} ${styles.select}`}
        value={value}
        onChange={(event) => onChange(event.target.value as V | '')}
        required={required}
        disabled={disabled}
        autoFocus={autoFocus}
        aria-invalid={shown ? true : undefined}
        aria-describedby={describedBy(id, hint, shown)}
      >
        {emptyLabel !== undefined || value === '' ? <option value="">{emptyLabel ?? 'Not set'}</option> : null}
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
    </FieldShell>
  );
}

export interface CheckboxFieldProps {
  label: ReactNode;
  name: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  hint?: ReactNode;
  disabled?: boolean;
  className?: string;
}

export function CheckboxField({ label, name, checked, onChange, hint, disabled, className }: CheckboxFieldProps) {
  const id = useId();
  const shown = useFieldError(name);
  return (
    <div className={[styles.check, className ?? ''].filter(Boolean).join(' ')}>
      <input
        id={id}
        name={name}
        type="checkbox"
        className={styles.box}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        disabled={disabled}
        aria-invalid={shown ? true : undefined}
        aria-describedby={describedBy(id, hint, shown)}
      />
      <div>
        <label htmlFor={id} className={styles.checkLabel}>
          {label}
        </label>
        {hint ? (
          <p id={`${id}-hint`} className={styles.hint}>
            {hint}
          </p>
        ) : null}
        {shown ? (
          <p id={`${id}-error`} className={styles.error}>
            {shown}
          </p>
        ) : null}
      </div>
    </div>
  );
}

export interface RadioOption<V extends string = string> {
  value: V;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
}

export interface RadioGroupFieldProps<V extends string = string> {
  legend: ReactNode;
  name: string;
  value: V | '';
  onChange: (value: V) => void;
  options: readonly RadioOption<V>[];
  hint?: ReactNode;
  error?: string;
  required?: boolean;
  /** Lay the choices out in a row when there is room. */
  inline?: boolean;
  className?: string;
}

/** A set of choices where exactly one is picked. Nothing is selected until the person chooses. */
export function RadioGroupField<V extends string = string>({ legend, name, value, onChange, options, hint, error, required, inline, className }: RadioGroupFieldProps<V>) {
  const id = useId();
  const contextError = useFieldError(name);
  const shown = error ?? contextError;
  return (
    <fieldset className={[styles.field, className ?? ''].filter(Boolean).join(' ')} aria-describedby={describedBy(id, hint, shown)}>
      <legend className={styles.label}>{legend}</legend>
      {hint ? (
        <p id={`${id}-hint`} className={styles.hint}>
          {hint}
        </p>
      ) : null}
      <div className={inline ? styles.radiosInline : styles.radios}>
        {options.map((option, index) => (
          <label key={option.value} className={styles.radio}>
            <input
              type="radio"
              name={name}
              className={styles.box}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              required={required}
              disabled={option.disabled}
              aria-invalid={shown && index === 0 ? true : undefined}
            />
            <span>
              <span className={styles.checkLabel}>{option.label}</span>
              {option.description ? <span className={styles.radioDescription}>{option.description}</span> : null}
            </span>
          </label>
        ))}
      </div>
      {shown ? (
        <p id={`${id}-error`} className={styles.error}>
          {shown}
        </p>
      ) : null}
    </fieldset>
  );
}

/** A group of related fields with a heading. */
export function FieldGroup({ legend, hint, children, className }: { legend: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <fieldset className={[styles.group, className ?? ''].filter(Boolean).join(' ')}>
      <legend className={styles.groupLegend}>{legend}</legend>
      {hint ? <p className={styles.hint}>{hint}</p> : null}
      <div className={styles.groupBody}>{children}</div>
    </fieldset>
  );
}

/**
 * Holds the text of a form's fields.
 *
 *   const [values, set] = useFields({ name: '', city: '' });
 *   <TextField value={values.name} onChange={set('name')} ... />
 */
export function useFields<T extends Record<string, string | boolean>>(initial: T | (() => T)) {
  const [values, setValues] = useState<T>(initial);
  const setters = useRef(new Map<keyof T, (value: T[keyof T]) => void>());
  function set<K extends keyof T>(key: K): (value: T[K]) => void {
    let setter = setters.current.get(key);
    if (!setter) {
      setter = (value) => setValues((previous) => ({ ...previous, [key]: value }));
      setters.current.set(key, setter);
    }
    return setter as (value: T[K]) => void;
  }
  return [values, set, setValues] as const;
}

/** Trims text for the API: an empty optional field is sent as null. */
export function textOrNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}
