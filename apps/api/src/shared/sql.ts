/**
 * Builds the SET list for a partial update from validated input.
 * `allowed` is a fixed list of column names written in code; a key that is not in it is ignored,
 * so request data can never choose a column. Values always travel as parameters.
 */
export function setClause(
  input: Record<string, unknown>,
  allowed: readonly string[],
  params: unknown[],
): { sets: string[]; changed: Record<string, unknown> } {
  const sets: string[] = [];
  const changed: Record<string, unknown> = {};
  for (const column of allowed) {
    if (input[column] === undefined) continue;
    params.push(input[column]);
    sets.push(`${column} = $${params.length}`);
    changed[column] = input[column];
  }
  return { sets, changed };
}

/** Picks the listed keys from a row, for audit old-value snapshots. */
export function pick(row: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  return Object.fromEntries(keys.map((key) => [key, row[key] ?? null]));
}

/** Adds `column = $n` to `where` when the value is present. */
export function whereEq(where: string[], params: unknown[], column: string, value: unknown): void {
  if (value === undefined || value === null || value === '') return;
  params.push(value);
  where.push(`${column} = $${params.length}`);
}

/** Today's date (YYYY-MM-DD) in a time zone; rent dates follow the organization's local calendar. */
export function todayIn(timeZone = 'Asia/Kolkata', now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
