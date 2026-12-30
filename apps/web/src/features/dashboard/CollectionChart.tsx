'use client';

import type { MonthlyCollection } from '@pm/types';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { formatCompactMoney, formatMoney, formatMonth, formatShortMonth } from '@/lib/format';
import { Money } from '@/components/ui/Facts';
import { DataTable, type Column } from '@/components/ui/Table';
import styles from './dashboard.module.css';

/**
 * Rent billed and rent collected for each month, as one column per month on one axis.
 *
 * Billed is the outline of the column and collected fills it, so the gap at the top is what is
 * still owed. Collected is the point, so it wears the chart's one colour; billed is context, in grey.
 * The row above the plot is the legend and also reads out the month under the pointer or the
 * keyboard focus (the latest month when neither is on the chart). The same figures are in the
 * table below, so nothing depends on hovering or on telling the two colours apart.
 */

const HEIGHT = 260;
const MARGIN = { top: 12, right: 4, bottom: 28, left: 52 };
const MAX_BAR = 40;
const RADIUS = 6;

/** The rendered width of an element, so the chart is drawn at its real size and its text stays readable on a phone. */
function useWidth(): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setWidth(Math.floor(element.getBoundingClientRect().width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** A round top for the axis and about four round steps up to it. */
function axisFor(max: number): { top: number; ticks: number[] } {
  if (max <= 0) return { top: 1, ticks: [0] };
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const unit = rough / power;
  const step = (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let value = 0; value <= top + step / 2; value += step) ticks.push(value);
  return { top, ticks };
}

/** A column that is square on the baseline and rounded, by `radius`, at the end that carries the value. */
function columnPath(x: number, y: number, width: number, baseline: number, radius = RADIUS): string {
  const height = baseline - y;
  if (height <= 0) return '';
  const r = Math.max(0, Math.min(radius, height, width / 2));
  return `M${x},${baseline}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${baseline}Z`;
}

function share(row: MonthlyCollection): string {
  if (row.billed_amount <= 0) return '–';
  return `${Math.round((row.collected_amount / row.billed_amount) * 100)}%`;
}

export function CollectionChart({ months, currency }: { months: MonthlyCollection[]; currency: string }) {
  const rows = [...months].sort((a, b) => a.month.localeCompare(b.month));
  const [ref, width] = useWidth();
  const [hovered, setHovered] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);

  const max = rows.reduce((highest, row) => Math.max(highest, row.billed_amount, row.collected_amount), 0);
  if (rows.length === 0 || max <= 0) {
    return <p className="muted">No rent has been billed yet. Once a lease is active and its first invoice is issued, each month’s billed and collected rent appears here.</p>;
  }

  const shownIndex = hovered ?? focused ?? rows.length - 1;
  const shown = rows[Math.min(shownIndex, rows.length - 1)]!;
  const onChart = hovered !== null || focused !== null;

  const { top, ticks } = axisFor(max);
  const plotWidth = Math.max(0, width - MARGIN.left - MARGIN.right);
  const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
  const baseline = MARGIN.top + plotHeight;
  const band = plotWidth / rows.length;
  const bar = Math.max(6, Math.min(MAX_BAR, Math.floor(band * 0.46)));
  const y = (value: number) => baseline - (value / top) * plotHeight;
  // Month names are thinned out when the columns are close together; the latest month always keeps its name.
  const labelEvery = band >= 34 ? 1 : band >= 17 ? 2 : 3;

  const totals = rows.reduce((sum, row) => ({ billed: sum.billed + row.billed_amount, collected: sum.collected + row.collected_amount }), { billed: 0, collected: 0 });

  const columns: Column<MonthlyCollection>[] = [
    { key: 'month', header: 'Month', cell: (row) => formatMonth(row.month), nowrap: true },
    { key: 'billed', header: 'Billed', align: 'right', cell: (row) => <Money value={row.billed_amount} currency={currency} /> },
    { key: 'collected', header: 'Collected', align: 'right', cell: (row) => <Money value={row.collected_amount} currency={currency} /> },
    { key: 'share', header: 'Collected of billed', align: 'right', cell: (row) => <span className="num">{share(row)}</span> },
  ];

  return (
    <div className={styles.chartCard}>
      <div className={styles.chartHead}>
        <div>
          <p className={styles.readoutMonth}>
            {formatMonth(shown.month)}
            {onChart ? '' : ' · latest month'}
          </p>
          <p className={styles.readoutFigure}>
            {formatMoney(shown.collected_amount, currency)} <span className={styles.readoutOf}>collected of {formatMoney(shown.billed_amount, currency)} billed</span>
          </p>
        </div>
        <ul className={styles.legend}>
          <li>
            <span className={`${styles.swatch} ${styles.swatchCollected}`} aria-hidden="true" />
            Collected
          </li>
          <li>
            <span className={`${styles.swatch} ${styles.swatchBilled}`} aria-hidden="true" />
            Billed
          </li>
        </ul>
      </div>

      <div ref={ref} className={onChart ? `${styles.plot} ${styles.plotActive}` : styles.plot}>
        {width > 0 ? (
          <svg className={styles.svg} width={width} height={HEIGHT} role="group" aria-label="Rent billed and collected, month by month. The table below gives the same figures.">
            {ticks.map((tick) => (
              <g key={tick}>
                <line
                  className={tick === 0 ? `${styles.grid} ${styles.gridBase}` : styles.grid}
                  x1={MARGIN.left}
                  x2={width - MARGIN.right}
                  y1={Math.round(y(tick)) + 0.5}
                  y2={Math.round(y(tick)) + 0.5}
                />
                <text className={styles.axisText} x={MARGIN.left - 10} y={y(tick)} textAnchor="end" dominantBaseline="middle">
                  {formatCompactMoney(tick, currency)}
                </text>
              </g>
            ))}
            {rows.map((row, index) => {
              const left = MARGIN.left + band * index;
              const start = Math.round(left + (band - bar) / 2) + 0.5;
              const fromEnd = rows.length - 1 - index;
              const billedTop = y(row.billed_amount);
              const collectedTop = y(row.collected_amount);
              // Inside the outline the fill's corners tighten as it nears the top, so it never pokes through the outline's own corners.
              const fillRadius = collectedTop > billedTop ? RADIUS - (collectedTop - billedTop) : RADIUS;
              return (
                <g
                  key={row.month}
                  className={index === shownIndex && onChart ? `${styles.month} ${styles.monthActive}` : styles.month}
                  role="img"
                  tabIndex={0}
                  aria-label={`${formatMonth(row.month)}: billed ${formatMoney(row.billed_amount, currency)}, collected ${formatMoney(row.collected_amount, currency)}`}
                  onPointerEnter={() => setHovered(index)}
                  onPointerLeave={() => setHovered((current) => (current === index ? null : current))}
                  onFocus={() => setFocused(index)}
                  onBlur={() => setFocused((current) => (current === index ? null : current))}
                >
                  <rect className={styles.hit} x={left + 2} y={MARGIN.top - 8} width={Math.max(0, band - 4)} height={plotHeight + MARGIN.bottom + 4} rx={8} />
                  <path className={styles.billed} d={columnPath(start, billedTop, bar, baseline)} />
                  <path className={styles.collected} d={columnPath(start, collectedTop, bar, baseline, fillRadius)} />
                  {fromEnd % labelEvery === 0 ? (
                    <text className={styles.axisText} x={left + band / 2} y={baseline + 18} textAnchor="middle">
                      {formatShortMonth(row.month)}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </svg>
        ) : null}
      </div>
      <p className={styles.chartNote}>Point at a month, or move to it with the Tab key, to read its figures above.</p>

      <div className={styles.figures}>
        <DataTable
          caption="Rent billed and collected by month"
          columns={columns}
          rows={rows}
          rowKey={(row) => row.month}
          dense
          footer={[
            'Total',
            <Money key="billed" value={totals.billed} currency={currency} />,
            <Money key="collected" value={totals.collected} currency={currency} />,
            <span key="share" className="num">
              {share({ month: '', billed_amount: totals.billed, collected_amount: totals.collected })}
            </span>,
          ]}
        />
      </div>
    </div>
  );
}
