/** ZinManga.net lists chapters from its own `/api/comics/<slug>/chapters` route, 100 a page. */
import { dates, http, type ChapterInput, type MangaState, type SourceContext } from "hondana";
import { get, numOf, strOf } from "../../lib/json";
import { formatNumber } from "../../lib/text";
import { pathOf } from "../../lib/url";
import { PAGE_FETCH_LIMIT } from "../../lib/async";

/** Pages fetched together (Rust `PAGE_FETCH_LIMIT`). */

export async function loadChapters(ctx: SourceContext, mangaUrl: string): Promise<ChapterInput[]> {
  const domain = ctx.domain();
  const absolute = ctx.absoluteUrl(mangaUrl);
  const path = pathOf(absolute) ?? mangaUrl;
  const parts = path.split("/").filter((p) => p !== "");
  const index = parts.indexOf("manga");
  if (index < 0) return [];
  const slug = parts[index + 1];
  if (slug === undefined) return [];
  const headers = {
    Accept: "application/json",
    "X-Requested-With": "XMLHttpRequest",
    Referer: `https://${domain}/manga/${slug}/`,
  };

  const fetchPage = async (number: number): Promise<{ rows: unknown[]; last: number }> => {
    const url = `https://${domain}/api/comics/${slug}/chapters?per_page=100&order=asc&page=${number}`;
    const root = await http.getJson(url, headers);
    const data = get(root, "data");
    const rows = get(data, "chapters");
    const last = get(data, "last_page");
    return {
      rows: Array.isArray(rows) ? rows : [],
      last: typeof last === "number" && Number.isInteger(last) && last >= 0 ? last : 1,
    };
  };

  const first = await fetchPage(1);
  const rows = [...first.rows];
  // The first answer gives the page count: fetch the rest together.
  const rest: number[] = [];
  for (let n = 2; n <= Math.min(first.last, 100); n++) rest.push(n);
  for (let i = 0; i < rest.length; i += PAGE_FETCH_LIMIT) {
    const chunk = await Promise.all(rest.slice(i, i + PAGE_FETCH_LIMIT).map(fetchPage));
    for (const page of chunk) rows.push(...page.rows);
  }

  const seen = new Set<string>();
  const out: ChapterInput[] = [];
  rows.forEach((row, i) => {
    const chapterSlug = strOf(row, "chapter_slug");
    if (!chapterSlug) return;
    if (seen.has(chapterSlug)) return;
    seen.add(chapterSlug);
    // No trailing slash: with one, the site redirects to plain http.
    const url = `/manga/${slug}/${chapterSlug}`;
    const number = Math.fround(numOf(row, "chapter_num") ?? i + 1);
    const name = strOf(row, "chapter_name");
    const updated = strOf(row, "updated_at");
    out.push({
      url,
      name: name ? name : `Chapter ${formatNumber(number)}`,
      number,
      volume: 0,
      // Six fractional digits, in UTC.
      uploadDate: updated === undefined ? 0 : dates.parseIso(updated),
    });
  });
  return out;
}

/** Its search form's statuses: `ongoing`, `completed`, `drop` (and `new`, which nothing has). */
export const ZIN_STATES: MangaState[] = ["ONGOING", "FINISHED", "ABANDONED"];

export function zinStatusSlug(state: MangaState): string | undefined {
  switch (state) {
    case "ONGOING":
      return "ongoing";
    case "FINISHED":
      return "completed";
    case "ABANDONED":
      return "drop";
    default:
      return undefined;
  }
}
