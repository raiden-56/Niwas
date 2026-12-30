'use client';

import { useId, type ReactNode } from 'react';
import { useFieldError } from '@/components/ui/Form';
import styles from './maintenance.module.css';

export interface CheckOption {
  value: string;
  label: string;
  note?: ReactNode;
  disabled?: boolean;
}

/**
 * Several checkboxes under one legend, filling one API field (an array of ids).
 * The field's error, from the form or the API, is shown once under the group.
 */
export function CheckboxGroup({
  legend,
  name,
  options,
  value,
  onChange,
  hint,
}: {
  legend: string;
  name: string;
  options: CheckOption[];
  value: string[];
  onChange: (value: string[]) => void;
  hint?: ReactNode;
}) {
  const id = useId();
  const error = useFieldError(name);
  const describedBy = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;

  function toggle(option: string, checked: boolean) {
    onChange(checked ? [...value.filter((item) => item !== option), option] : value.filter((item) => item !== option));
  }

  return (
    <fieldset className={styles.checks} aria-describedby={describedBy}>
      <legend className={styles.checksLegend}>{legend}</legend>
      {hint ? (
        <p id={`${id}-hint`} className={styles.checksHint}>
          {hint}
        </p>
      ) : null}
      <div className={styles.checksList}>
        {options.map((option, index) => (
          <label key={option.value} className={styles.checkItem}>
            <input
              type="checkbox"
              name={name}
              value={option.value}
              className={styles.checkBox}
              checked={value.includes(option.value)}
              disabled={option.disabled}
              onChange={(event) => toggle(option.value, event.target.checked)}
              aria-invalid={error && index === 0 ? true : undefined}
            />
            <span>
              {option.label}
              {option.note ? <span className={styles.checkNote}>{option.note}</span> : null}
            </span>
          </label>
        ))}
      </div>
      {error ? (
        <p id={`${id}-error`} className={styles.checksError}>
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
