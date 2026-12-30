'use client';

import { useId, type ReactNode } from 'react';
import { useFieldError } from '@/components/ui/Form';
import styles from './CheckboxGroup.module.css';

export interface CheckboxOption<V extends string> {
  value: V;
  label: string;
}

/**
 * A set of choices where any number can be ticked. Every box carries the group's `name`, so an
 * API error for that field shows once, under the group, and focus lands on the first box.
 */
export function CheckboxGroup<V extends string>({
  legend,
  name,
  options,
  value,
  onChange,
  hint,
}: {
  legend: ReactNode;
  name: string;
  options: readonly CheckboxOption<V>[];
  value: readonly V[];
  onChange: (value: V[]) => void;
  hint?: ReactNode;
}) {
  const id = useId();
  const error = useFieldError(name);
  const describedBy = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;

  function toggle(option: V, checked: boolean) {
    const next = options.map((item) => item.value).filter((item) => (item === option ? checked : value.includes(item)));
    onChange(next);
  }

  return (
    <fieldset className={styles.group} aria-describedby={describedBy}>
      <legend className={styles.legend}>{legend}</legend>
      {hint ? (
        <p id={`${id}-hint`} className={styles.hint}>
          {hint}
        </p>
      ) : null}
      <div className={styles.boxes}>
        {options.map((option, index) => (
          <label key={option.value} className={styles.option}>
            <input
              type="checkbox"
              name={name}
              value={option.value}
              className={styles.box}
              checked={value.includes(option.value)}
              onChange={(event) => toggle(option.value, event.target.checked)}
              aria-invalid={error && index === 0 ? true : undefined}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
      {error ? (
        <p id={`${id}-error`} className={styles.error}>
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
