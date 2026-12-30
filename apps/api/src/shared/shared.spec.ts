import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, formatPeriod, rentPeriods } from './dates.js';
import { canonicalJson, hmac, safeEqual, uuidv7, UUID_PATTERN } from './ids.js';
import { normalizePhone } from './validation.js';

describe('rentPeriods', () => {
  it('charges whole months in full', () => {
    const periods = rentPeriods('2026-01-01', '2026-12-31', 2500000, 150000, 5);
    expect(periods).toHaveLength(12);
    expect(periods.every((p) => p.rent_amount === 2500000 && p.other_charges_amount === 150000)).toBe(true);
    expect(periods[1]).toMatchObject({ period_start: '2026-02-01', period_end: '2026-02-28', due_date: '2026-02-05' });
  });

  it('charges a part month in proportion to the days occupied', () => {
    const periods = rentPeriods('2026-01-16', '2026-03-10', 3100000, 0, 5);
    expect(periods.map((p) => p.rent_amount)).toEqual([1600000, 3100000, 1000000]);
    // Rent for a tenancy that starts after the due day is due on its first day.
    expect(periods[0].due_date).toBe('2026-01-16');
    expect(periods[2]).toMatchObject({ period_start: '2026-03-01', period_end: '2026-03-10', due_date: '2026-03-05' });
  });

  it('rounds to the nearest paisa and never loses a period across a year end', () => {
    const periods = rentPeriods('2027-12-20', '2028-02-29', 1000000, 0, 1);
    expect(periods.map((p) => p.period_start)).toEqual(['2027-12-20', '2028-01-01', '2028-02-01']);
    expect(periods[0].rent_amount).toBe(Math.round((1000000 * 12) / 31));
    expect(periods[2].rent_amount).toBe(1000000); // February 2028 has 29 days and is covered in full
  });

  it('returns nothing when the lease ends before it starts', () => {
    expect(rentPeriods('2026-05-01', '2026-04-30', 100, 0, 5)).toEqual([]);
  });
});

describe('dates', () => {
  it('adds and counts days across month and year ends', () => {
    expect(addDays('2026-12-29', 5)).toBe('2027-01-03');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(daysBetween('2026-12-05', '2026-12-11')).toBe(6);
    expect(daysBetween('2026-12-11', '2026-12-05')).toBe(-6);
  });

  it('formats a billing period', () => {
    expect(formatPeriod('2026-12-01', '2026-12-31')).toBe('1 to 31 Dec 2026');
    expect(formatPeriod('2026-12-15', '2027-01-14')).toBe('15 Dec 2026 to 14 Jan 2027');
  });
});

describe('ids', () => {
  it('produces time-ordered version 7 UUIDs', async () => {
    const first = uuidv7();
    await new Promise((resolve) => setTimeout(resolve, 3));
    const second = uuidv7();
    expect(first).toMatch(UUID_PATTERN);
    expect(first[14]).toBe('7');
    expect(first < second).toBe(true);
  });

  it('hashes the same data to the same canonical form whatever the key order', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, 2], c: null }, skipped: undefined })).toBe('{"a":{"c":null,"d":[1,2]},"b":1}');
    expect(canonicalJson({ a: { c: null, d: [1, 2] }, b: 1 })).toBe(canonicalJson({ b: 1, a: { d: [1, 2], c: null } }));
  });

  it('compares signatures without accepting a prefix or a different length', () => {
    const signature = hmac('secret', '{"amount":100}');
    expect(safeEqual(signature, hmac('secret', '{"amount":100}'))).toBe(true);
    expect(safeEqual(signature, hmac('secret', '{"amount":101}'))).toBe(false);
    expect(safeEqual(signature, signature.slice(0, 32))).toBe(false);
    expect(safeEqual(signature, '')).toBe(false);
  });
});

describe('normalizePhone', () => {
  it('accepts Indian mobile numbers and E.164, and nothing else', () => {
    expect(normalizePhone('98765 43210')).toBe('+919876543210');
    expect(normalizePhone('+91 98765-43210')).toBe('+919876543210');
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('5876543210')).toBeNull();
    expect(normalizePhone("+91987654321'; DROP TABLE users")).toBeNull();
  });
});
