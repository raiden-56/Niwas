import { Injectable, PipeTransform } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from './errors.js';
import { UUID_PATTERN } from './ids.js';

/** Validates input against a schema, or throws a 422 that lists each failing field. */
export function parse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const result = schema.safeParse(value ?? {});
  if (!result.success) {
    throw AppError.unprocessable(
      'VALIDATION_FAILED',
      'The request is not valid.',
      result.error.issues.map((issue) => ({
        field: issue.path.join('.') || '(body)',
        code: String(issue.code).toUpperCase(),
        message: issue.message,
      })),
    );
  }
  return result.data;
}

/** Path ids that are not UUIDs are answered with 404, like any other unknown id. */
@Injectable()
export class UuidPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw AppError.notFound();
    return value.toLowerCase();
  }
}

/** Accepts a 10-digit Indian mobile number or any E.164 number; returns E.164. */
export function normalizePhone(input: string): string | null {
  const compact = input.replace(/[\s()-]/g, '');
  if (/^[6-9][0-9]{9}$/.test(compact)) return `+91${compact}`;
  if (/^\+[1-9][0-9]{7,14}$/.test(compact)) return compact;
  return null;
}

function isRealDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export const zUuid = z.string().regex(UUID_PATTERN, 'Must be a UUID').transform((v) => v.toLowerCase());
/** Money is always an integer number of minor units (paise). */
export const zMoney = z.number().int('Must be a whole number of paise').min(0).max(10_000_000_000_00);
export const zPositiveMoney = zMoney.refine((v) => v > 0, 'Must be greater than zero');
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine(isRealDate, 'Not a real date');
export const zPhone = z
  .string()
  .max(20)
  .transform((value, ctx) => {
    const phone = normalizePhone(value);
    if (!phone) {
      ctx.addIssue({ code: 'custom', message: 'Enter a valid mobile number' });
      return z.NEVER;
    }
    return phone;
  });
export const zText = (max: number, min = 1) => z.string().trim().min(min).max(max);
export const zOptionalText = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));

export { z };
