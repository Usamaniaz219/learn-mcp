// Dates and numbers, written the way the person's language does it.

// A date like 2026-11-05 has no time or time zone. Reading and writing it as
// UTC keeps it the same day everywhere in the world.
export function formatDate(day: string, locale?: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  return safely(locale, (l) => date.toLocaleDateString(l, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }));
}

export function formatNumber(value: number, locale?: string): string {
  return safely(locale, (l) => value.toLocaleString(l, { maximumFractionDigits: 2 }));
}

// 2026-11 -> "Nov 2026", or "Nov" when the year is clear.
export function formatMonth(month: string, locale?: string, year = true): string {
  const date = new Date(`${month}-01T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return month;
  return safely(locale, (l) => date.toLocaleDateString(l, { month: "short", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" }));
}

// 1500000 -> "1.5M", for the few numbers beside a chart.
export function formatShort(value: number, locale?: string): string {
  return safely(locale, (l) => value.toLocaleString(l, { notation: "compact", maximumFractionDigits: 1 }));
}

// A host may send a language code the browser doesn't accept: use English then.
function safely(locale: string | undefined, format: (locale: string) => string): string {
  try {
    return format(locale || "en");
  } catch {
    return format("en");
  }
}
