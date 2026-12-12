/** Relative dates ("3 days ago", "a day ago", "5 h") the way the engines of this group read them. */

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

/** Plain English with abbreviations ("2 hrs", "1 wk"), largest unit first. */
export const ENGLISH: RelativeStyle = {
  units: [
    ["year", "year"],
    ["yr", "year"],
    ["mth", "month"],
    ["month", "month"],
    ["week", "week"],
    ["wk", "week"],
    ["day", "day"],
    ["hour", "hour"],
    ["hr", "hour"],
    ["min", "minute"],
    ["sec", "second"],
  ],
  shortSuffixes: false,
  number: "digits",
};

/** Plain-English "3 days ago" / "2 hrs ago"; 0 without "ago", a number or a known unit. */
export function parseRelativeEnglish(text: string | null | undefined): number {
  if (text === null || text === undefined || !text.toLowerCase().includes("ago")) return 0;
  return parseRelativeWith(text, ENGLISH) ?? 0;
}
