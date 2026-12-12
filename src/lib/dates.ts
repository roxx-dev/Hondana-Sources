/** Relative-date reading with per-site unit styles ("3 days ago", "a day ago", "5 h"), and RFC 2822 dates. */

export type Unit = "second" | "minute" | "hour" | "day" | "week" | "month" | "year";

export interface RelativeStyle {
  /** Unit words, checked in order: the first one found in the text decides. */
  units: [string, Unit][];
  /** "5 h" and "2 d" (compact labels). */
  shortSuffixes: boolean;
  /** With no known unit, this one (undefined: no date). */
  fallback?: Unit;
  /** `digits`: the first run of digits, no digits no date. `word`: the first word (it may be signed), 1 when it isn't a number. */
  number: "digits" | "word";
}

/** Midnight today in local time. */
export function startOfToday(): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

/** `n` units before now (epoch ms); undefined when the number is out of range. */
export function ago(unit: Unit, n: number): number | undefined {
  if (!Number.isFinite(n)) return undefined;
  const now = new Date();
  let t: number;
  if (unit === "month" || unit === "year") {
    const months = unit === "year" ? n * 12 : n;
    if (!Number.isSafeInteger(months) || Math.abs(months) > 4_000_000) return undefined;
    const total = now.getFullYear() * 12 + now.getMonth() - months;
    const year = Math.floor(total / 12);
    const month = total - year * 12;
    const day = Math.min(now.getDate(), daysInMonth(year, month));
    const then = new Date(now.getTime());
    then.setFullYear(year, month, day);
    t = then.getTime();
  } else {
    const ms = unit === "second" ? 1000 : unit === "minute" ? 60_000 : unit === "hour" ? 3_600_000 : unit === "day" ? 86_400_000 : 604_800_000;
    t = now.getTime() - n * ms;
  }
  return Number.isFinite(t) && Math.abs(t) <= 8.64e15 ? t : undefined;
}

/** "2 days ago", "5 h"… as `style` reads them; undefined without a number or unit, or when the number is out of range. */
export function parseRelativeWith(input: string, style: RelativeStyle): number | undefined {
  const text = input.toLowerCase();
  let n: number;
  if (style.number === "digits") {
    const m = /\d+/.exec(text);
    if (m === null) return undefined;
    n = Number(m[0]);
  } else {
    const first = text.split(" ")[0] ?? "";
    n = /^[+-]?\d+$/.test(first) ? Number(first) : 1;
  }
  let unit: Unit | undefined;
  for (const [word, u] of style.units) {
    if (text.includes(word)) {
      unit = u;
      break;
    }
  }
  if (unit === undefined && style.shortSuffixes) {
    if (text.endsWith(" h")) unit = "hour";
    else if (text.endsWith(" d")) unit = "day";
  }
  unit ??= style.fallback;
  return unit === undefined ? undefined : ago(unit, n);
}

/** RFC 2822 date ("Tue, 05 Mar 2024 10:00:00 GMT"); undefined when it doesn't parse. */
export function parseRfc2822(input: string): number | undefined {
  const m = /^(?:[A-Za-z]{3},\s*)?(\d{1,2})\s+([A-Za-z]{3})\s+(\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([A-Za-z]+|[+-]\d{4})?$/.exec(
    input.trim(),
  );
  if (!m) return undefined;
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const month = months.indexOf((m[2] as string).toLowerCase());
  if (month < 0) return undefined;
  let year = Number(m[3]);
  if ((m[3] as string).length === 2) year += year < 50 ? 2000 : 1900;
  else if ((m[3] as string).length === 3) year += 1900;
  const zone = m[7] ?? "GMT";
  const named: Record<string, number> = { GMT: 0, UT: 0, UTC: 0, Z: 0, EST: -300, EDT: -240, CST: -360, CDT: -300, MST: -420, MDT: -360, PST: -480, PDT: -420 };
  let offset: number;
  if (/^[+-]\d{4}$/.test(zone)) {
    offset = (zone.startsWith("-") ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3, 5)));
  } else {
    const o = named[zone.toUpperCase()];
    offset = o === undefined ? 0 : o;
  }
  const ms = Date.UTC(year, month, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6] ?? "0"));
  return ms - offset * 60000;
}
