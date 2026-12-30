/**
 * Money and date formatting, used by every screen.
 *
 * Money travels as an integer number of paise. It is only ever divided by 100 for display, and
 * typed amounts are converted from text to paise digit by digit, never through a float.
 */

import { currentTime } from './clock';

const LOCALE = 'en-IN';
const TIME_ZONE = 'Asia/Kolkata';

// -------------------------------------------------------------------------------------------------
// Money
// -------------------------------------------------------------------------------------------------

const moneyFormatters = new Map<string, Intl.NumberFormat>();

function moneyFormatter(currency: string): Intl.NumberFormat {
  let formatter = moneyFormatters.get(currency);
  if (!formatter) {
    try {
      formatter = new Intl.NumberFormat(LOCALE, { style: 'currency', currency });
    } catch {
      formatter = new Intl.NumberFormat(LOCALE, { style: 'currency', currency: 'INR' });
    }
    moneyFormatters.set(currency, formatter);
  }
  return formatter;
}

/** 2600000 -> "₹26,000.00". Null and undefined render as a dash. */
export function formatMoney(paise: number | null | undefined, currency = 'INR'): string {
  if (paise === null || paise === undefined || !Number.isFinite(paise)) return '–';
  return moneyFormatter(currency).format(paise / 100);
}

const compactMoneyFormatters = new Map<string, Intl.NumberFormat>();

/** A short amount for a chart axis: 15000000 -> "₹1.5L", 5000000 -> "₹50K". Not for ledgers. */
export function formatCompactMoney(paise: number, currency = 'INR'): string {
  let formatter = compactMoneyFormatters.get(currency);
  if (!formatter) {
    const options: Intl.NumberFormatOptions = { style: 'currency', notation: 'compact', maximumFractionDigits: 1 };
    try {
      formatter = new Intl.NumberFormat(LOCALE, { ...options, currency });
    } catch {
      formatter = new Intl.NumberFormat(LOCALE, { ...options, currency: 'INR' });
    }
    compactMoneyFormatters.set(currency, formatter);
  }
  return formatter.format(paise / 100);
}

/**
 * Parses an amount typed in rupees ("26,000", "26000.5", "₹ 1,250.75") into integer paise.
 * Returns null when the text is not a non-negative amount with at most two decimals.
 * Works on the digits of the string, so there is no floating-point drift.
 */
export function parseRupees(input: string): number | null {
  const text = input.replace(/[\s,₹]/g, '').replace(/^(rs\.?|inr)/i, '');
  const match = /^(\d{1,11})(?:\.(\d{0,2}))?$/.exec(text);
  if (!match) return null;
  const rupees = Number.parseInt(match[1]!, 10);
  const fraction = (match[2] ?? '').padEnd(2, '0');
  return rupees * 100 + Number.parseInt(fraction || '0', 10);
}

/** Integer paise as plain text for an amount field: 2600000 -> "26000", 2600050 -> "26000.50". */
export function paiseToInput(paise: number | null | undefined): string {
  if (paise === null || paise === undefined || !Number.isFinite(paise)) return '';
  const whole = Math.trunc(Math.abs(paise));
  const rupees = Math.floor(whole / 100);
  const rest = whole % 100;
  const text = rest === 0 ? String(rupees) : `${rupees}.${String(rest).padStart(2, '0')}`;
  return paise < 0 ? `-${text}` : text;
}

/** Basis points as a percentage: 200 -> "2%", 1250 -> "12.5%". */
export function formatBasisPoints(bp: number): string {
  const whole = Math.floor(bp / 100);
  const rest = bp % 100;
  if (rest === 0) return `${whole}%`;
  return `${whole}.${String(rest).padStart(2, '0').replace(/0$/, '')}%`;
}

/** A percentage typed by a person ("2", "12.5") as basis points, or null when it is not valid. */
export function parsePercentToBasisPoints(input: string): number | null {
  const match = /^(\d{1,3})(?:\.(\d{0,2}))?$/.exec(input.trim().replace(/%$/, '').trim());
  if (!match) return null;
  const bp = Number.parseInt(match[1]!, 10) * 100 + Number.parseInt((match[2] ?? '').padEnd(2, '0') || '0', 10);
  return bp <= 10000 ? bp : null;
}

/** Basis points as plain text for a percentage field: 1800 -> "18", 1250 -> "12.5". */
export function basisPointsToInput(bp: number | null | undefined): string {
  if (bp === null || bp === undefined) return '';
  return formatBasisPoints(bp).replace('%', '');
}

export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '–';
  return new Intl.NumberFormat(LOCALE).format(value);
}

// -------------------------------------------------------------------------------------------------
// Dates
// -------------------------------------------------------------------------------------------------

const dateFormat = new Intl.DateTimeFormat(LOCALE, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const dateTimeFormat = new Intl.DateTimeFormat(LOCALE, {
  timeZone: TIME_ZONE,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
const instantDateFormat = new Intl.DateTimeFormat(LOCALE, { timeZone: TIME_ZONE, day: 'numeric', month: 'short', year: 'numeric' });
const monthFormat = new Intl.DateTimeFormat(LOCALE, { timeZone: 'UTC', month: 'short', year: 'numeric' });
const shortMonthFormat = new Intl.DateTimeFormat(LOCALE, { timeZone: 'UTC', month: 'short' });
const isoDayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

function parseIsoDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** A calendar date ("2027-01-05") as "5 Jan 2027". A calendar date has no time zone to convert. */
export function formatDate(value: string | null | undefined): string {
  if (!value) return '–';
  const date = parseIsoDate(value);
  return date ? dateFormat.format(date) : '–';
}

/** A timestamp shown in India time: "5 Jan 2027, 4:30 pm". */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '–';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '–' : dateTimeFormat.format(date);
}

/** Only the India-time day of a timestamp: "5 Jan 2027". */
export function formatInstantDate(value: string | null | undefined): string {
  if (!value) return '–';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '–' : instantDateFormat.format(date);
}

/** "2027-01" -> "Jan 2027". */
export function formatMonth(value: string): string {
  const date = parseIsoDate(`${value}-01`);
  return date ? monthFormat.format(date) : value;
}

/** "2027-01" -> "Jan". */
export function formatShortMonth(value: string): string {
  const date = parseIsoDate(`${value}-01`);
  return date ? shortMonthFormat.format(date) : value;
}

/** "5 Jan 2027 to 4 Feb 2027", or a dash when either end is missing. */
export function formatPeriod(start: string | null | undefined, end: string | null | undefined): string {
  if (!start || !end) return '–';
  return `${formatDate(start)} to ${formatDate(end)}`;
}

/** Today's calendar date in India, as YYYY-MM-DD, for date fields. */
export function todayInIndia(): string {
  return isoDayFormat.format(new Date(currentTime()));
}

/** Adds days to a YYYY-MM-DD date. */
export function addDays(isoDate: string, days: number): string {
  const date = parseIsoDate(isoDate);
  if (!date) return isoDate;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * A `datetime-local` value is wall-clock time with no zone. This app shows times in India time,
 * so the value is read as India time (UTC+05:30, no daylight saving) and returned as UTC ISO.
 */
export function indiaLocalToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return null;
  const date = new Date(`${value.slice(0, 16)}:00+05:30`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** The reverse of `indiaLocalToIso`: a timestamp as a `datetime-local` value in India time. */
export function isoToIndiaLocal(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() + 330 * 60_000).toISOString().slice(0, 16);
}

/**
 * How long until (or since) a moment, in plain words: "3 hours left", "2 days left",
 * "Overdue by 40 minutes". `now` is passed in so a list renders one consistent reading.
 */
export function timeLeft(value: string | null | undefined, now: number = currentTime()): { text: string; overdue: boolean } | null {
  if (!value) return null;
  const target = new Date(value).getTime();
  if (Number.isNaN(target)) return null;
  const diff = target - now;
  const span = describeSpan(Math.abs(diff));
  return diff >= 0 ? { text: `${span} left`, overdue: false } : { text: `Overdue by ${span}`, overdue: true };
}

/** "5 minutes ago", "3 days ago". Falls back to the date after a month. */
export function timeAgo(value: string | null | undefined, now: number = currentTime()): string {
  if (!value) return '–';
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return '–';
  const diff = now - then;
  if (diff < 60_000) return 'Just now';
  if (diff > 30 * 86_400_000) return formatInstantDate(value);
  return `${describeSpan(diff)} ago`;
}

function describeSpan(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return plural(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours < 48) return plural(hours, 'hour');
  return plural(Math.round(hours / 24), 'day');
}

export function plural(count: number, singular: string, pluralForm?: string): string {
  return `${formatNumber(count)} ${count === 1 ? singular : (pluralForm ?? `${singular}s`)}`;
}

/** File size in plain units: 1536000 -> "1.5 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
