import {
  defineSource,
  errors,
  html,
  http,
  text,
  type ChapterInput,
  type ContentType,
  type Element,
  type MangaInput,
  type MangaState,
  type PageInput,
  type SortOrder,
  type Tag,
} from "hondana";
import { PAGE_FETCH_LIMIT, settleChunked, unwrap } from "../lib/async";
import { parseRfc2822 } from "../lib/dates";
import { parseF32, parseF64, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

/**
 * xComic (comik.to). Chapters come from the title's English "source" (one per group) with the most
 * chapters, else the RSS feed (capped at 198 entries). Pages sit in Qwik's state as
 * `"imageUrls",4,[…]`.
 */

const PAGE_SIZE = 48;
const ADULT_RATINGS = ["erotica", "pornographic"];
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
const TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA", "COMICS", "OTHER"];
const LOCALES = ["ja", "ko", "zh", "en"];
/** Categories with their own search parameters: types, and demographics (`demographic=`). */
const TYPE_SLUGS = ["cartoon", "imageset", "manga", "manhua", "manhwa", "other", "western"];
const DEMOGRAPHICS = [
  "shounen",
  "shoujo",
  "seinen",
  "josei",
  "kodomo",
  "silver_golden",
  "non_human",
  "male_oriented",
  "female_oriented",
  "male_demographic_with_female_author",
  "male_demographic_with_female_lead",
  "female_demographic_with_male_lead",
];

/** The search page's state lists every category as `0,"slug",5,[1,122,1,N,1,124,0,"Name",…`. */
const CATEGORY = /0,"([a-z0-9_]+)",5,\[1,122,1,\d+,1,124,0,"([^"]+)"/g;
const QUOTED_URL = /"(https?:\/\/[^"]+)"/g;
const KEYED_CHAPTER = /(?:chapter|ch\.?)\s*(\d+(?:\.\d+)?)/i;

/** A category name or tag id as the site's slug: "Emperor's Daughter" → `emperors_daughter`. */
function categorySlug(name: string): string {
  let plain = "";
  let depth = 0;
  for (const c of name.toLowerCase()) {
    if (c === "(") depth += 1;
    else if (c === ")") depth = Math.max(depth - 1, 0);
    else if (c === "'" || c === "’") continue;
    else if (depth > 0) continue;
    else if (/^[a-z0-9]$/.test(c)) plain += c;
    else plain += " ";
  }
  return plain.split(/\s+/).filter((s) => s !== "").join("_");
}

function statusKey(state: MangaState): string | undefined {
  switch (state) {
    case "ONGOING":
      return "releasing";
    case "FINISHED":
      return "completed";
    case "PAUSED":
      return "hiatus";
    case "ABANDONED":
      return "cancelled";
    default:
      return undefined;
  }
}

function typeKey(t: ContentType): string | undefined {
  switch (t) {
    case "MANGA":
      return "manga";
    case "MANHWA":
      return "manhwa";
    case "MANHUA":
      return "manhua";
    case "COMICS":
      return "western";
    case "OTHER":
      return "other";
    default:
      return undefined;
  }
}

/** "/title/457bpl-some-slug" → "/title/457bpl" */
function titlePath(href: string): string {
  const rest = Array.from(href).slice("/title/".length).join("");
  const id = rest.split(/[-/?]/).find((s) => s !== "");
  return id === undefined ? href : `/title/${id}`;
}

/** Only keyed numbers count: unnumbered entries ("Extra 3") stay apart. */
function keyedChapterNumber(label: string): number | undefined {
  const m = KEYED_CHAPTER.exec(label);
  return m ? parseF32(m[1] as string) : undefined;
}

/** The image URLs in `"imageUrls",4,[…]`. */
function imageUrls(page: string): string[] {
  const marker = '"imageUrls",4,[';
  const at = page.indexOf(marker);
  if (at < 0) return [];
  const start = at + marker.length;
  const len = page.indexOf("]", start);
  if (len < 0) return [];
  const body = page.slice(start, len);
  const urls: string[] = [];
  for (const m of body.matchAll(QUOTED_URL)) urls.push(m[1] as string);
  return uniqueBy(urls, (u) => u);
}

/** The first `<name>` or `<name …>` open tag: where it ends, and whether it closes itself. */
function openTag(block: string, name: string): { end: number; selfClosing: boolean } | null {
  const needle = `<${name}`;
  let from = 0;
  for (;;) {
    const i = block.indexOf(needle, from);
    if (i < 0) return null;
    const after = i + needle.length;
    const rest = block.slice(after);
    const first = Array.from(rest)[0];
    if (first === ">") return { end: after + 1, selfClosing: false };
    if (first === "/" && rest.slice(1).startsWith(">")) return { end: after + 2, selfClosing: true };
    if (first !== undefined && /\s/.test(first)) {
      const close = rest.indexOf(">");
      if (close < 0) return null;
      return { end: after + close + 1, selfClosing: rest.slice(0, close).endsWith("/") };
    }
    // A longer name (`<titles>`): keep looking.
    from = after;
  }
}

const removeTags = (s: string): string => s.replace(/<[^>]+>/g, "");

/** The normalised text of the first `<name>` child (CDATA kept verbatim, entities decoded elsewhere). */
function xmlChildText(block: string, name: string): string | undefined {
  const open = openTag(block, name);
  if (open === null || open.selfClosing) return undefined;
  const closeTag = `</${name}>`;
  const endRel = block.slice(open.end).indexOf(closeTag);
  if (endRel < 0) return undefined;
  const inner = block.slice(open.end, open.end + endRel);
  let out = "";
  let cursor = 0;
  for (const m of inner.matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)) {
    const start = m.index as number;
    out += text.decodeHtmlEntities(removeTags(inner.slice(cursor, start)));
    out += m[1] as string;
    cursor = start + m[0].length;
  }
  out += text.decodeHtmlEntities(removeTags(inner.slice(cursor)));
  const joined = out.split(/\s+/).filter((s) => s !== "").join(" ");
  return joined === "" ? undefined : joined;
}

interface FeedItem {
  title?: string;
  link?: string;
  description?: string;
  pubDate?: string;
}

function feedItems(xml: string): FeedItem[] {
  const items: FeedItem[] = [];
  for (const m of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/g)) {
    const block = m[1] as string;
    items.push({
      title: xmlChildText(block, "title"),
      link: xmlChildText(block, "link"),
      description: xmlChildText(block, "description"),
      pubDate: xmlChildText(block, "pubDate"),
    });
  }
  return items;
}

interface FeedRow {
  id: string;
  name: string;
  number: number | undefined;
  date: number;
}

const isRegionalIndicator = (c: string | undefined): boolean => {
  if (c === undefined) return false;
  const cp = c.codePointAt(0) ?? 0;
  return cp >= 0x1f1e6 && cp <= 0x1f1ff;
};

/** Chapters from the RSS feed: English only, the newest upload of each number. */
function chaptersFromFeed(xml: string): ChapterInput[] {
  const rows: FeedRow[] = [];
  for (const item of feedItems(xml)) {
    if (item.link === undefined) continue;
    const pos = item.link.indexOf("/chapter/");
    if (pos < 0) continue;
    let title = item.title ?? "";
    // A leading flag marks the translation.
    const chars = Array.from(title);
    if (isRegionalIndicator(chars[0])) {
      if (!title.startsWith("\u{1F1EC}\u{1F1E7}")) continue;
      // Drop the whole flag: both of its regional-indicator scalars.
      chars.shift();
      if (isRegionalIndicator(chars[0])) chars.shift();
      title = chars.join("").trim();
    }
    // "<series name> - Chapter 26"
    const cut = title.lastIndexOf(" - ");
    const label = cut < 0 ? title : title.slice(cut + 3);
    // Some feeds put the synopsis here.
    const subtitle = item.description !== undefined && Array.from(item.description).length <= 80 ? item.description : undefined;
    rows.push({
      id: item.link.slice(pos + "/chapter/".length),
      name: subtitle !== undefined ? `${label}: ${subtitle}` : label,
      number: keyedChapterNumber(label),
      date: (item.pubDate !== undefined ? parseRfc2822(item.pubDate) : undefined) ?? 0,
    });
  }

  // Keep the newest upload of each number.
  const byNumber = new Map<number, FeedRow>();
  const unnumbered: FeedRow[] = [];
  for (const row of rows) {
    if (row.number === undefined) {
      unnumbered.push(row);
      continue;
    }
    const existing = byNumber.get(row.number);
    if (existing !== undefined && existing.date >= row.date) continue;
    byNumber.set(row.number, row);
  }
  const ordered = [...byNumber.values()].sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  unnumbered.sort((a, b) => a.date - b.date);
  ordered.push(...unnumbered);
  return ordered.map((row, index) => ({
    url: `/chapter/${row.id}`,
    name: row.name,
    number: row.number ?? index + 1,
    volume: 0,
    uploadDate: row.date,
  }));
}

/** An English source card: "🇬🇧 <name> · 313 chapters". */
interface SourceCard {
  id: string;
  group: string | undefined;
  count: number;
}

const textOpt = (e: Element | null | undefined): string | undefined => {
  const t = e?.text() ?? "";
  return t === "" ? undefined : t;
};

function englishSources(doc: { select(css: string): Element[] }): SourceCard[] {
  const out: SourceCard[] = [];
  for (const card of doc.select("div.border:has(a[href^=/source/])")) {
    if (textOpt(card.first("span.font-family-NotoColorEmoji")) !== "\u{1F1EC}\u{1F1E7}") continue;
    const link = card.first("a[href^=/source/]");
    if (link === null) continue;
    const id = link
      .attr("href")
      .split("/")
      .filter((s) => s !== "")
      .pop();
    if (id === undefined) continue;
    const countText =
      card
        .select("span.opacity-60")
        .map((e) => textOpt(e))
        .find((t) => t !== undefined && t.includes("chapters")) ?? "";
    const lead = /^[0-9]+/.exec(countText);
    const count = lead ? Number(lead[0]) : 0;
    const group = card
      .select("div.absolute span.rounded-box")
      .map((e) => textOpt(e))
      .find((t) => t !== undefined && !t.startsWith("#"));
    if (count > 0) out.push({ id, group, count });
  }
  return out;
}

/** The source with the highest count; the first one on ties. */
function bestSource(sources: SourceCard[]): SourceCard | undefined {
  let best: SourceCard | undefined;
  for (const s of sources) if (best === undefined || s.count > best.count) best = s;
  return best;
}

export default defineSource((ctx) => {
  function parseList(page: string, base: string): MangaInput[] {
    const doc = html.parse(page, base);
    const domain = ctx.domain();
    const items: MangaInput[] = [];
    for (const cover of doc.select("a[href^=/title/]:has(img)")) {
      const rawHref = cover.attr("href");
      if (rawHref === "") continue;
      const href = titlePath(rawHref);
      const img = cover.first("img");
      if (img === null) continue;
      const title = text.decodeHtmlEntities(img.attr("alt")).trim();
      if (title === "") continue;
      items.push({ url: href, title, publicUrl: toAbsoluteUrl(href, domain), coverUrl: img.absUrl("src") });
    }
    return uniqueBy(items, (m) => m.url);
  }

  function facts(page: string, base: string) {
    const doc = html.parse(page, base);
    // Origin · content rating · year · status · genres
    const info = doc.first("div.space-y-3 > div.flex-wrap.text-sm");
    const rating = textOpt(info?.first("div.text-error"))?.toLowerCase();
    const status = (info?.select("div > span.font-variant-small-caps") ?? [])
      .map((e) => textOpt(e)?.toLowerCase())
      .filter((t): t is string => t !== undefined);
    const has = (s: string) => status.includes(s);
    let state: MangaState | null = null;
    if (has("completed")) state = "FINISHED";
    else if (has("releasing") || has("ongoing")) state = "ONGOING";
    else if (has("hiatus")) state = "PAUSED";
    else if (has("cancelled")) state = "ABANDONED";
    const genres = (info?.select("span.whitespace-nowrap[style]") ?? [])
      .map((e) => textOpt(e))
      .filter((t): t is string => t !== undefined);
    const tags: Tag[] = uniqueBy(
      genres.map((g) => ({ id: g.toLowerCase(), title: g })),
      (t) => t.id,
    );
    const people = uniqueBy(
      doc
        .select("a[href^=/search?word=]")
        .map((a) => textOpt(a))
        .filter((t): t is string => t !== undefined),
      (p) => p,
    );
    const altNames = doc
      .select("div.overflow-hidden > ul.p-3 > li")
      .map((e) => textOpt(e))
      .filter((t): t is string => t !== undefined);
    return {
      bestSource: bestSource(englishSources(doc)),
      title: textOpt(doc.first("h1 a, h1")),
      altTitle: altNames.length === 0 ? undefined : altNames.join(" / "),
      adult:
        (rating !== undefined && ADULT_RATINGS.includes(rating)) ||
        genres.some((g) => ["adult", "hentai", "smut"].includes(g.toLowerCase())),
      cover: doc.first("img.not-prose")?.absUrl("src") ?? undefined,
      tags,
      state,
      author: people.length === 0 ? undefined : people.join(", "),
      description: textOpt(doc.first("div.limit-html")),
    };
  }

  async function loadSource(source: SourceCard): Promise<ChapterInput[]> {
    const MAX_PAGES = 30;
    const domain = ctx.domain();
    const pageUrl = (page: number) => `https://${domain}/source/${source.id}?page=${page}`;
    const rows: { url: string; name: string; date: number }[] = [];
    const seen = new Set<string>();
    // New rows on one page; `rows` gets them.
    const addPage = (page: string, url: string): number => {
      const doc = html.parse(page, url);
      let added = 0;
      for (const a of doc.select("div.break-inside-avoid a[href^=/chapter/]")) {
        const href = a.attr("href");
        if (href === "") continue;
        if (seen.has(href)) continue;
        seen.add(href);
        const stamp = a.parent()?.parent()?.first("time")?.attr("data-time");
        const ms = stamp === undefined ? undefined : parseF64(stamp);
        rows.push({ url: href, name: a.text(), date: ms === undefined ? 0 : Math.trunc(ms) });
        added += 1;
      }
      return added;
    };
    const firstUrl = pageUrl(1);
    const first = await http.getText(firstUrl);
    const perPage = addPage(first, firstUrl);
    if (perPage > 0 && rows.length < source.count) {
      // The source's chapter count and page 1's size give the page count: fetch the rest together.
      const pages = Math.min(Math.max(Math.ceil(source.count / perPage), 1), MAX_PAGES);
      const urls: string[] = [];
      for (let p = 2; p <= pages; p++) urls.push(pageUrl(p));
      const results = await settleChunked(
        urls.map((u) => () => http.getText(u)),
        PAGE_FETCH_LIMIT,
      );
      for (let i = 0; i < urls.length; i++) {
        const body = unwrap(results[i] as NonNullable<(typeof results)[number]>);
        if (addPage(body, urls[i] as string) === 0 || rows.length >= source.count) break;
      }
    }
    return rows.reverse().map((row, index) => ({
      url: row.url,
      name: row.name === "" ? `Chapter ${index + 1}` : row.name,
      number: keyedChapterNumber(row.name) ?? index + 1,
      scanlator: source.group ?? null,
      uploadDate: row.date,
    }));
  }

  return {
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY", "RATING", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isYearSupported: true,
      isOriginalLocaleSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getFilterOptions() {
      const body = await http.getText(`https://${ctx.domain()}/search`);
      const pairs: [string, string][] = [];
      for (const m of body.matchAll(CATEGORY)) pairs.push([m[1] as string, text.decodeHtmlEntities(m[2] as string)]);
      const kept = pairs.filter(([slug]) => !TYPE_SLUGS.includes(slug) && !ADULT_RATINGS.includes(slug));
      const tags: Tag[] = uniqueBy(kept, (p) => p[0]).map(([slug, name]) => ({ id: slug, title: name }));
      const key = (t: Tag) => t.title.toLowerCase();
      tags.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
      return {
        availableTags: tags,
        availableLocales: LOCALES,
        availableStates: STATES,
        availableContentTypes: TYPES,
      };
    },

    async getList(offset, order: SortOrder, filter) {
      let sort: string;
      switch (order) {
        case "NEWEST":
          sort = "field_create";
          break;
        case "POPULARITY":
          sort = "field_follow";
          break;
        case "RATING":
          sort = "field_score";
          break;
        case "ALPHABETICAL":
          sort = "field_name_asc";
          break;
        case "ALPHABETICAL_DESC":
          sort = "field_name_desc";
          break;
        default:
          sort = "field_update";
      }
      const query = [`page=${Math.floor(offset / PAGE_SIZE) + 1}`, `sortby=${sort}`];
      const word = filter.query?.trim();
      if (word) query.push(`word=${urlEncode(word)}`);
      // Lists are comma-joined like the site's own URLs; included genres must all match.
      const join = (items: string[]) => items.map((i) => urlEncode(i)).join(",");
      const demographics: string[] = [];
      const genres: string[] = [];
      for (const t of filter.tags) {
        const slug = categorySlug(t.id);
        (DEMOGRAPHICS.includes(slug) ? demographics : genres).push(slug);
      }
      const excluded = filter.tagsExclude.map((t) => categorySlug(t.id)).filter((s) => !DEMOGRAPHICS.includes(s));
      const types = filter.contentTypes.map(typeKey).filter((t): t is string => t !== undefined);
      const statuses = filter.states.map(statusKey).filter((s): s is string => s !== undefined);
      const groups: [string, string[]][] = [
        ["genres_in", genres],
        ["genres_ex", excluded],
        ["demographic", demographics],
        ["types", types],
        ["status", statuses],
      ];
      for (const [key, values] of groups) {
        if (values.length > 0) query.push(`${key}=${join(values)}`);
      }
      const locale = filter.locale?.trim();
      if (locale) query.push(`orig=${urlEncode(locale.toLowerCase())}`);
      if (filter.year !== undefined && filter.year !== null && filter.year > 0) {
        query.push(`year_min=${filter.year}&year_max=${filter.year}`);
      }
      const url = `https://${ctx.domain()}/search?${query.join("&")}`;
      const page = await http.getText(url);
      return parseList(page, url);
    },

    async getDetails(manga) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(manga.url, domain);
      const page = await http.getText(url);
      const f = facts(page, url);
      let chapters: ChapterInput[];
      if (f.bestSource !== undefined) {
        chapters = await loadSource(f.bestSource);
      } else {
        const id = Array.from(manga.url).slice("/title/".length).join("");
        const xml = await http.getText(`https://${domain}/rss/title/${id}.xml`);
        chapters = chaptersFromFeed(xml);
      }
      return {
        url: manga.url,
        title: f.title ?? manga.title,
        ...(f.altTitle !== undefined ? { altTitle: f.altTitle } : {}),
        isNsfw: manga.isNsfw || f.adult,
        ...(f.cover !== undefined ? { coverUrl: f.cover } : {}),
        tags: f.tags,
        state: f.state,
        author: f.author ?? null,
        chapters,
        description: f.description ?? null,
      };
    },

    async getPages(chapter) {
      const url = toAbsoluteUrl(chapter.url, ctx.domain());
      const page = await http.getText(url);
      const urls = imageUrls(page);
      if (urls.length === 0) throw errors.parse(`No images for ${url}`);
      return urls.map((u): PageInput => ({ url: u }));
    },
  };
});
