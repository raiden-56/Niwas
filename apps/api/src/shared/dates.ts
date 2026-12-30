/**
 * Calendar-date arithmetic on YYYY-MM-DD strings. Rent works in whole local days, so these
 * functions never involve a time of day or a time zone.
 */

const DAY_MS = 86_400_000;

function toUtc(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function fromUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return fromUtc(toUtc(date) + days * DAY_MS);
}

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / DAY_MS);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export interface RentPeriod {
  period_start: string;
  period_end: string;
  due_date: string;
  rent_amount: number;
  other_charges_amount: number;
}

/**
 * Splits a lease into calendar-month rent periods. A first or last month that is not a whole
 * month is charged in proportion to the days occupied, rounded to the nearest paisa.
 * Rent is due on `dueDay` of the month it covers, or on the first day of the period when the
 * tenancy starts after that day.
 */
export function rentPeriods(startDate: string, endDate: string, rent: number, otherCharges: number, dueDay: number): RentPeriod[] {
  const periods: RentPeriod[] = [];
  let [year, month] = startDate.split('-').map(Number);
  for (let guard = 0; guard < 600; guard += 1) {
    const monthStart = `${year}-${String(month).padStart(2, '0')}-01`;
    if (monthStart > endDate) break;
    const length = daysInMonth(year, month);
    const monthEnd = `${year}-${String(month).padStart(2, '0')}-${String(length).padStart(2, '0')}`;
    const periodStart = startDate > monthStart ? startDate : monthStart;
    const periodEnd = endDate < monthEnd ? endDate : monthEnd;
    const days = daysBetween(periodStart, periodEnd) + 1;
    const share = (amount: number) => (days === length ? amount : Math.round((amount * days) / length));
    const nominalDue = `${year}-${String(month).padStart(2, '0')}-${String(dueDay).padStart(2, '0')}`;
    periods.push({
      period_start: periodStart,
      period_end: periodEnd,
      due_date: nominalDue < periodStart ? periodStart : nominalDue,
      rent_amount: share(rent),
      other_charges_amount: share(otherCharges),
    });
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return periods;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "5 Dec 2026" */
export function formatDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** "1 to 31 Dec 2026" or "15 Dec 2026 to 14 Jan 2027" */
export function formatPeriod(start: string, end: string): string {
  const [ys, ms, ds] = start.split('-').map(Number);
  const [ye, me] = end.split('-').map(Number);
  return ys === ye && ms === me ? `${ds} to ${formatDate(end)}` : `${formatDate(start)} to ${formatDate(end)}`;
}
