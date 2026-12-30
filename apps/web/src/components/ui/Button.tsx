'use client';

import Link from 'next/link';
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import styles from './Button.module.css';

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'quiet';
export type ButtonSize = 'md' | 'sm';

function classes(variant: ButtonVariant, size: ButtonSize, block?: boolean, extra?: string): string {
  return [styles.button, styles[variant], size === 'sm' ? styles.sm : '', block ? styles.block : '', extra ?? ''].filter(Boolean).join(' ');
}

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Disables the button and announces that work is in progress. */
  busy?: boolean;
  /** Text shown while busy. Defaults to "Working…". */
  busyLabel?: string;
  /** Full width, for the main action on a phone. */
  block?: boolean;
  className?: string;
  ref?: Ref<HTMLButtonElement>;
}

export function Button({ variant = 'secondary', size = 'md', busy = false, busyLabel, block, className, disabled, type = 'button', children, ref, ...rest }: ButtonProps) {
  return (
    <button ref={ref} type={type} className={classes(variant, size, block, className)} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {busy ? (busyLabel ?? 'Working…') : children}
    </button>
  );
}

export interface ButtonLinkProps {
  href: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  className?: string;
  children: ReactNode;
}

/** A link to another screen that looks like a button. */
export function ButtonLink({ href, variant = 'secondary', size = 'md', block, className, children }: ButtonLinkProps) {
  return (
    <Link href={href} className={classes(variant, size, block, className)}>
      {children}
    </Link>
  );
}
