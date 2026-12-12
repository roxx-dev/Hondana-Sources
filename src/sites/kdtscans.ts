import {
  dates,
  defineSource,
  html,
  http,
  text,
  type ChapterInput,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type Tag,
} from "hondana";
import { numOf, strOf } from "../lib/json";
import { attrOpt, textOpt } from "../lib/dom";
import { balancedSlice, capitalizeFirst, parseF32, trimSpaces, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

const PAGE_SIZE = 24;
const ADULT_GENRES = ["adult", "erotica", "mature", "smut", "hentai"];
const STATES: MangaState[] = ["ONGOING", "FINISHED"];

/** Left unescaped in a query value: RFC 3986 query characters, less `&` and `=`. */
function queryValue(s: string): string {
  let out = "";
  for (const ch of s) {
    out += /[A-Za-z0-9\-._~!$'()*+,;:@/?]/.test(ch) ? ch : urlEncode(ch);
  }
  return out;
}

/** The RSC payload: every `self.__next_f.push([1,"…"])` string literal, decoded and joined. */
function flightPayload(page: string): string {
  let out = "";
  for (const c of page.matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g)) {
    try {
      out += JSON.parse(`"${c[1]}"`) as string;
    } catch {
      // Chunks that aren't valid string literals are skipped.
    }
  }
  return out;
}

/** The JSON array right after `key` (balanced brackets, strings skipped), when it holds only objects. */
function jsonArray(key: string, payload: string): Record<string, unknown>[] | null {
  const at = payload.indexOf(key);
  if (at < 0) return null;
  const start = at + key.length;
  if (payload[start] !== "[") return null;
  const array = balancedSlice(payload, start, ['"']);
  if (array === undefined) return null;
  try {
    const rows: unknown = JSON.parse(array);
    if (Array.isArray(rows) && rows.every((r) => typeof r === "object" && r !== null && !Array.isArray(r))) {
      return rows as Record<string, unknown>[];
    }
  } catch {
    // Not JSON.
  }
  return null;
}

/** `NSNumber.stringValue` / a string `chapter_no`. */
function numberText(row: Record<string, unknown>): string | null {
  const v = row["chapter_no"];
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "1" : "0";
  return null;
}

/**
 * KDT Scans (silentquill.net). Chapter lists and page images exist only in the page's React
 * Server Components payload (`self.__next_f.push(...)`).
 */
export default defineSource((ctx) => {
  function listUrl(offset: number, filter: ListFilter): string {
    const items: [string, string][] = [];
    const q = filter.query === null || filter.query === undefined ? "" : trimSpaces(filter.query);
    if (q !== "") items.push(["q", q]);
    const tag = filter.tags[0];
    if (tag) items.push(["genre", tag.id]);
    if (filter.states[0] === "ONGOING") items.push(["status", "ongoing"]);
    else if (filter.states[0] === "FINISHED") items.push(["status", "completed"]);
    const page = Math.floor(offset / PAGE_SIZE) + 1;
    if (page > 1) items.push(["page", String(page)]);
    let url = `https://${ctx.domain()}/search/`;
    if (items.length > 0) url += "?" + items.map(([k, v]) => `${k}=${queryValue(v)}`).join("&");
    return url;
  }

  return {
    sortOrders: ["UPDATED"],
    filterCapabilities: { isSearchSupported: true, isSearchWithFiltersSupported: true, availableStates: STATES },
    listPageSize: PAGE_SIZE,

    async getList(offset, _order, filter) {
      const url = listUrl(offset, filter);
      const doc = await http.getHtml(url);
      const domain = ctx.domain();
      const items: MangaInput[] = [];
      for (const a of doc.select("a.block[href^=/series/]")) {
        const href = attrOpt(a, "href");
        if (href === undefined) continue;
        const h = a.first("h3");
        const title = h ? (attrOpt(h, "title") ?? textOpt(h)) : undefined;
        if (title === undefined) continue;
        const src = a.first("img");
        const cover = src ? attrOpt(src, "src") : undefined;
        items.push({
          url: href,
          title,
          publicUrl: toAbsoluteUrl(href, domain),
          isNsfw: href.includes("-r18"),
          coverUrl: cover === undefined ? null : toAbsoluteUrl(cover, domain),
        });
      }
      return uniqueBy(items, (m) => m.url);
    },

    async getDetails(manga) {
      const pageUrl = toAbsoluteUrl(manga.url, ctx.domain());
      const body = (await http.get(pageUrl)).text();
      const doc = html.parse(body, pageUrl);
      const flight = flightPayload(body);

      const tags: Tag[] = [];
      for (const a of doc.select("a[href^=/search/?genre=]")) {
        const parts = a.attr("href").split("genre=");
        const key = parts[parts.length - 1] ?? "";
        const name = textOpt(a);
        if (name === undefined || key === "") continue;
        tags.push({ id: key, title: name });
      }
      const uniqueTags = uniqueBy(tags, (t) => t.id);
      const dt = doc.select("dt").find((d) => d.text().toLowerCase() === "status");
      const statusText = dt?.nextSibling()?.text() ?? null;

      const seriesPath = manga.url.endsWith("/") ? manga.url : `${manga.url}/`;
      const rows = (jsonArray('"chapters":', flight) ?? []).map((r, i) => ({ r, i }));
      rows.sort((a, b) => (numOf(a.r, "sort_key") ?? 0) - (numOf(b.r, "sort_key") ?? 0) || a.i - b.i);
      const seen = new Set<string>();
      const chapters: ChapterInput[] = [];
      rows.forEach(({ r: row }, index) => {
        const slug = strOf(row, "slug");
        if (!slug) return;
        if (seen.has(slug)) return;
        seen.add(slug);
        const nt = numberText(row);
        let name = nt === null ? `Chapter ${index + 1}` : `Chapter ${nt}`;
        const subtitle = trimSpaces(strOf(row, "subtitle") ?? "");
        if (subtitle !== "") name += `: ${subtitle}`;
        const sortKey = numOf(row, "sort_key");
        const timeAgo = strOf(row, "time_ago");
        chapters.push({
          url: `${seriesPath}${slug}/`,
          name,
          number: (nt === null ? undefined : parseF32(nt)) ?? (sortKey === undefined ? undefined : Math.fround(sortKey)) ?? index + 1,
          volume: 0,
          // "7 months": approximate by nature.
          uploadDate: timeAgo === undefined ? 0 : dates.parseRelative(`${timeAgo} ago`),
        });
      });

      const isAdult = uniqueTags.some((t) => ADULT_GENRES.includes(t.id));
      const og = doc.first("meta[property=og:description]");
      return {
        url: manga.url,
        title: textOpt(doc.first("h1")) ?? manga.title,
        isNsfw: manga.isNsfw || isAdult,
        tags: uniqueTags,
        state: statusText === null ? null : text.stateFromLabel(statusText),
        author: null,
        chapters,
        description: og ? attrOpt(og, "content") : null,
      };
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const body = (await http.get(toAbsoluteUrl(chapter.url, domain))).text();
      const rows = jsonArray('"pages":', flightPayload(body)) ?? [];
      const urls: string[] = [];
      for (const r of rows) {
        const u = strOf(r, "url");
        if (u) urls.push(toAbsoluteUrl(u, domain));
      }
      return uniqueBy(urls, (u) => u).map((url) => ({ url }));
    },

    async getFilterOptions() {
      const doc = await http.getHtml(`https://${ctx.domain()}/search/`);
      const seen = new Set<string>();
      const tags: Tag[] = [];
      for (const option of doc.select("option[value]")) {
        const key = option.attr("value");
        // "completed" is offered as a state filter instead.
        if (key === "" || key === "completed" || seen.has(key)) continue;
        seen.add(key);
        const name = option.text().replace(/\s*\(\d+\)$/, "");
        if (name === "") continue;
        tags.push({ id: key, title: capitalizeFirst(name) });
      }
      return { availableTags: tags, availableStates: STATES };
    },
  };
});
