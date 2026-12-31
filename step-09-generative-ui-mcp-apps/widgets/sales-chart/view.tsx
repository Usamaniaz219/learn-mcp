// What the sales chart looks like: one bar per month, product or customer.
// The bars are plain boxes with a height or width in percent, so they fit any
// screen without a chart library.
import { useState } from "react";
import { formatMonth, formatNumber, formatDate, formatShort } from "../shared/format";
import type { WidgetState } from "../shared/read-result";

type GroupBy = "month" | "product" | "customer";

export interface Bar {
  key: string; // never shown: two customers may share a name
  name: string;
  revenue: number;
  orders: number;
  units: number;
}

export interface Sales {
  groupBy: GroupBy;
  bars: Bar[];
  total: { revenue: number; orders: number; units: number };
}

// Is this really get_sales_summary's answer?
export function readSales(value: unknown): Sales | null {
  const v = value as { group_by?: unknown; groups?: unknown; total?: Partial<Sales["total"]> } | null | undefined;
  const groupBy = v?.group_by;
  if (groupBy !== "month" && groupBy !== "product" && groupBy !== "customer") return null;
  if (!Array.isArray(v?.groups) || typeof v.total?.revenue !== "number") return null;
  const bars: Bar[] = [];
  for (const g of v.groups as Record<string, unknown>[]) {
    if (typeof g?.[groupBy] !== "string" || typeof g.revenue !== "number") return null;
    const name = g[groupBy] as string;
    bars.push({ key: String(g.customer_email ?? name), name, revenue: g.revenue, orders: Number(g.orders ?? 0), units: Number(g.units ?? 0) });
  }
  return { groupBy, bars, total: { revenue: v.total.revenue, orders: Number(v.total.orders ?? 0), units: Number(v.total.units ?? 0) } };
}

const MOST_COLUMNS = 24;

// A month with no sales has no row in the answer. Without its empty place, June
// would stand right beside March, and the gap would be invisible.
// Returns null when the months are too far apart to draw them side by side.
export function withEmptyMonths(bars: Bar[]): Bar[] | null {
  const byMonth = new Map(bars.map((b) => [b.name, b]));
  const names = [...byMonth.keys()].sort();
  const [first, last] = [names[0], names.at(-1)];
  if (!first || !last || !names.every((n) => /^\d{4}-(0[1-9]|1[0-2])$/.test(n))) return null;
  const all: Bar[] = [];
  const start = Number(first.slice(0, 4)) * 12 + Number(first.slice(5)) - 1; // months since year 0
  for (let m = start; m < start + MOST_COLUMNS; m++) {
    const name = `${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}`;
    all.push(byMonth.get(name) ?? { key: name, name, revenue: 0, orders: 0, units: 0 });
    if (name === last) return all;
  }
  return null;
}

// Round numbers for the scale: 0, 50K, 100K and so on, at most five lines.
export function scale(highest: number): number[] {
  if (highest <= 0) return [0, 1];
  const rough = highest / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= rough)!;
  return Array.from({ length: Math.ceil(highest / step) + 1 }, (_, i) => i * step);
}

const TITLES: Record<GroupBy, string> = { month: "Sales by month", product: "Sales by product", customer: "Sales by customer" };
const HEADINGS: Record<GroupBy, string> = { month: "Month", product: "Product", customer: "Customer" };

export function SalesChart({ state, input, locale }: { state: WidgetState<Sales>; input: Record<string, unknown>; locale?: string }) {
  const [asTable, setAsTable] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  if (state.status === "loading") return <p className="message quiet" role="status">Loading sales…</p>;
  if (state.status === "problem") return <p className="message" role="alert">{state.message}</p>;

  const { groupBy, total } = state.data;
  const from = typeof input.from === "string" ? formatDate(input.from, locale) : "";
  const to = typeof input.to === "string" ? formatDate(input.to, locale) : "";
  const period = from && to ? `${from} to ${to}` : from ? `from ${from}` : to ? `up to ${to}` : "all time";
  if (state.data.bars.length === 0) return <p className="message" role="status">No sales found, {period}.</p>;

  const label = (name: string) => (groupBy === "month" ? formatMonth(name, locale) : name);
  const count = (n: number, one: string) => `${formatNumber(n, locale)} ${n === 1 ? one : `${one}s`}`;
  const money = (n: number) => `PKR ${formatNumber(n, locale)}`;

  const months = groupBy === "month" ? withEmptyMonths(state.data.bars) : null;
  const bars = months ?? state.data.bars;
  const shown = state.data.bars.reduce((sum, b) => sum + b.revenue, 0);
  const chosen = bars.find((b) => b.key === picked);
  const pick = { picked, onPick: setPicked };

  return (
    <>
      <h1>
        {TITLES[groupBy]} <span className="quiet">{period}, revenue in PKR</span>
      </h1>
      {/* The total, or the bar under the finger. One fixed place, so nothing jumps or is cut off. */}
      <p className="detail" aria-live="polite">
        <strong>{money(chosen ? chosen.revenue : total.revenue)}</strong>
        <span className="quiet">
          {chosen ? label(chosen.name) : "Total"}, {count((chosen ?? total).orders, "order")}, {count((chosen ?? total).units, "unit")}
        </span>
      </p>
      {asTable ? (
        <Table bars={bars} heading={HEADINGS[groupBy]} label={label} locale={locale} />
      ) : months && months.length > 2 ? (
        <Columns bars={months} label={label} money={money} locale={locale} {...pick} />
      ) : (
        <List bars={bars} label={label} money={money} locale={locale} {...pick} />
      )}
      {/* A cut-off list must say so, or the bars look like the whole company. */}
      {total.revenue - shown > 0.5 && (
        <p className="message quiet">
          {groupBy === "month" ? `Only the latest ${state.data.bars.length} months with sales are shown.` : `Only the top ${state.data.bars.length} are shown.`} They make up{" "}
          {Math.min(99, Math.floor((shown / total.revenue) * 100))}% of the total.
        </p>
      )}
      <button type="button" onClick={() => setAsTable(!asTable)}>{asTable ? "Show as chart" : "Show as table"}</button>
    </>
  );
}

interface Drawing {
  bars: Bar[];
  label: (name: string) => string;
  money: (n: number) => string;
  locale?: string;
  picked: string | null;
  onPick: (key: string | null) => void;
}

// Pointing, tapping and the Tab key all show a bar's numbers.
const reactions = (bar: Bar, { picked, onPick }: Pick<Drawing, "picked" | "onPick">) => ({
  onPointerEnter: () => onPick(bar.key),
  onPointerLeave: () => onPick(null),
  onFocus: () => onPick(bar.key),
  onBlur: () => onPick(null),
  "data-picked": picked === bar.key || undefined,
});

function Columns({ bars, label, money, locale, ...pick }: Drawing) {
  const lines = scale(Math.max(...bars.map((b) => b.revenue)));
  const top = lines.at(-1)!;
  const highest = bars.reduce((a, b) => (b.revenue > a.revenue ? b : a));
  const every = Math.ceil(bars.length / 12); // a name under each bar only when they fit
  return (
    <div className="columns">
      <div className="scale" aria-hidden="true">
        {lines.map((n) => <span key={n} style={{ bottom: `${(n / top) * 100}%` }}>{formatShort(n, locale)}</span>)}
      </div>
      <ul>
        {bars.map((b, i) => (
          <li key={b.key} tabIndex={0} aria-label={`${label(b.name)}: ${money(b.revenue)}`} {...reactions(b, pick)}>
            <span className="bar" style={{ height: `${(b.revenue / top) * 100}%` }}>
              {b === highest && <span className="tip">{formatShort(b.revenue, locale)}</span>}
            </span>
            {i % every === 0 && <span className="name">{formatMonth(b.name, locale, false)}{(i === 0 || b.name.endsWith("-01")) && <small>{b.name.slice(0, 4)}</small>}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function List({ bars, label, money, locale, ...pick }: Drawing) {
  const highest = Math.max(...bars.map((b) => b.revenue), 1);
  return (
    <ul className="list">
      {bars.map((b) => (
        <li key={b.key} tabIndex={0} aria-label={`${label(b.name)}: ${money(b.revenue)}`} {...reactions(b, pick)}>
          <span className="name">{label(b.name)}</span>
          <span className="track"><span className="bar" style={{ width: `${(b.revenue / highest) * 100}%` }} /></span>
          <span className="number">{formatNumber(b.revenue, locale)}</span>
        </li>
      ))}
    </ul>
  );
}

function Table({ bars, heading, label, locale }: { bars: Bar[]; heading: string; label: (name: string) => string; locale?: string }) {
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">{heading}</th>
          <th scope="col" className="number">Revenue</th>
          <th scope="col" className="number">Orders</th>
          <th scope="col" className="number">Units</th>
        </tr>
      </thead>
      <tbody>
        {bars.map((b) => (
          <tr key={b.key}>
            <td>{label(b.name)}</td>
            <td className="number">{formatNumber(b.revenue, locale)}</td>
            <td className="number">{formatNumber(b.orders, locale)}</td>
            <td className="number">{formatNumber(b.units, locale)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
