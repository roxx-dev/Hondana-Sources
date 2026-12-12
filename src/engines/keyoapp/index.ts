import {
  SINGLE_PAGE_LIST_SIZE,
  defineSource,
  dates,
  errors,
  html,
  http,
  text,
  type ChapterInput,
  type ContentType,
  type Document,
  type Element,
  type FilterOptions,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type PageInput,
  type Tag,
} from "hondana";
import { isHttpStatus, nonEmpty, removeOrdinalSuffixes, uniqueBy } from "../../lib/engines-a-util";
import { parseRelativeWith, startOfToday, type RelativeStyle } from "../../lib/engines-a-dates";

/**
 * Keyoapp: the catalogue is one page filtered client-side; images are uids on a CDN named in a script.
 * Paid early-access chapters (a lock icon on the chapter row) and "Upcoming" ones are left out.
 * No per-site settings.
 */

const STATES: MangaState[] = ["ONGOING", "FINISHED", "ABANDONED", "PAUSED"];
const TYPES: ContentType[] = ["MANHWA", "MANHUA", "MANGA", "COMICS"];

/** "3 days ago" with the number first ("a day ago" is 1), days when no other unit is named. */
const RELATIVE: RelativeStyle = {
  units: [
    ["sec", "second"],
    ["min", "minute"],
    ["hour", "hour"],
    ["week", "week"],
    ["month", "month"],
    ["year", "year"],
  ],
  shortSuffixes: false,
  fallback: "day",
  number: "word",
};

const DROPDOWN_ITEM = /value:\s*"([^"]*)"\s*,\s*displayName:\s*"([^"]*)"/g;

/** `url(…)` in an inline style, unquoted. */
function cssBackgroundUrl(style: string): string | undefined {
  const open = style.indexOf("url(");
  if (open < 0) return undefined;
  const from = open + "url(".length;
  const close = style.indexOf(")", from);
  if (close < 0) return undefined;
  const url = style.slice(from, close).replace(/^['" ]+|['" ]+$/g, "");
  return url === "" ? undefined : url;
}

/** A card's genres, lower-cased: the `tags` JSON attribute (apostrophes stored as `___`), else its genre links. */
function cardTags(card: Element): string[] {
  const raw = nonEmpty(card.attr("tags"));
  if (raw !== undefined) {
    try {
      const parsed: unknown = JSON.parse(raw.split("___").join("'"));
      if (Array.isArray(parsed) && parsed.every((t): t is string => typeof t === "string")) {
        return parsed.map((t) => t.trim().toLowerCase());
      }
    } catch {
      // fall through to the genre links
    }
  }
  return card.select("div.gap-1 a").map((a) => a.text().trim().toLowerCase());
}

function contentType(value: string): ContentType | undefined {
  switch (value.trim().toLowerCase()) {
    case "manga":
      return "MANGA";
    case "manhwa":
      return "MANHWA";
    case "manhua":
      return "MANHUA";
    case "comic":
      return "COMICS";
    default:
      return undefined;
  }
}

/** `(value, displayName)` items of the catalogue's `initializeDropdownMenu({ type: "<kind>", … })` script. */
function dropdownItems(scripts: string[], kind: string): [string, string][] {
  const marker = `type: "${kind}"`;
  let body: string | undefined;
  for (const s of scripts) {
    const i = s.indexOf(marker);
    if (i >= 0) {
      body = s.slice(i);
      break;
    }
  }
  if (body === undefined) return [];
  const end = body.indexOf("]");
  if (end >= 0) body = body.slice(0, end);
  const out: [string, string][] = [];
  for (const m of body.matchAll(DROPDOWN_ITEM)) {
    const value = (m[1] ?? "").trim();
    const name = (m[2] ?? "").trim();
    if (value !== "" && name !== "") out.push([value, name]);
  }
  return out;
}

/** The CDN named in a script as ``realUrl = `https://…` ``. */
function cdnHost(scripts: string[]): string | undefined {
  for (const body of scripts) {
    const marker = body.indexOf("realUrl");
    if (marker < 0) continue;
    const tail = body.slice(marker + "realUrl".length);
    const scheme = tail.indexOf("//");
    if (scheme < 0) continue;
    const after = tail.slice(scheme + 2);
    let host = "";
    for (const c of after) {
      if (c === "/" || c === "`" || c === '"' || c === "'") break;
      host += c;
    }
    if (host === "") continue;
    return `https://${host}/uploads`;
  }
  return undefined;
}

/** "today", "3 days ago", or `MMM d, yyyy`. */
function parseDate(input: string | undefined): number {
  const raw = input?.trim();
  if (raw === undefined || raw === "") return 0;
  const lower = raw.toLowerCase();
  if (lower === "today") return startOfToday();
  if (lower.endsWith("ago")) {
    // Out-of-range numbers read as "now".
    return parseRelativeWith(lower, RELATIVE) ?? Date.now();
  }
  return dates.parse("MMM d, yyyy", removeOrdinalSuffixes(raw));
}

export default defineSource((ctx) => {
  function tagFromLink(a: Element): Tag | undefined {
    const name = a.text();
    if (name === "") return undefined;
    const href = a.attr("href");
    const id = href.slice(href.lastIndexOf("=") + 1);
    return { id, title: text.titleCase(name) };
  }

  function mangaFrom(card: Element): MangaInput | undefined {
    const a = card.tag === "a" ? card : card.first("a");
    if (a === null) return undefined;
    const href = nonEmpty(a.attr("href"));
    if (href === undefined || !href.includes("/series/")) return undefined;
    const title =
      nonEmpty(card.first("h3")?.text()) ?? nonEmpty(a.attr("title")) ?? nonEmpty(a.attr("alt")) ?? "";
    if (title === "") return undefined;
    // A CSS background on a child div, the anchor, or the card.
    const bg = card.first("div.bg-cover");
    const coverUrl =
      (bg === null ? undefined : cssBackgroundUrl(bg.attr("style"))) ??
      cssBackgroundUrl(a.attr("style")) ??
      cssBackgroundUrl(card.attr("style")) ??
      card.first("img")?.imageSrc() ??
      undefined;
    const tags = card.select("div.gap-1 a").flatMap((t) => tagFromLink(t) ?? []);
    return { url: href, title, coverUrl: coverUrl ?? null, tags: uniqueBy(tags, (t) => t.id) };
  }

  function parseList(source: string, url: string, filter: ListFilter): MangaInput[] {
    const doc = html.parse(source, url);
    let cards = doc.select("#searched_series_page button");
    for (const fallback of [
      "div.grid > div.group",
      "div.group:has(a[href*=/series/])",
      "a[href*=/series/]:has(h3)",
      "a[href*=/series/][title]",
    ]) {
      if (cards.length > 0) break;
      cards = doc.select(fallback);
    }
    const query = filter.query?.trim().toLowerCase() || undefined;
    // The site filters its one catalogue page in the browser, from each card's attributes.
    const wantedTags = filter.tags.map((t) => t.id.trim().toLowerCase());
    const out: MangaInput[] = [];
    for (const card of cards) {
      const manga = mangaFrom(card);
      if (manga === undefined) continue;
      // `title` also carries the alternative names.
      if (query !== undefined) {
        const haystack = (nonEmpty(card.attr("title")) ?? manga.title).toLowerCase();
        if (!haystack.includes(query) && !manga.title.toLowerCase().includes(query)) continue;
      }
      if (wantedTags.length > 0) {
        const tags = cardTags(card);
        if (!wantedTags.every((t) => tags.includes(t))) continue;
      }
      if (filter.states.length > 0) {
        const label = nonEmpty(card.attr("data-status"));
        const state = label === undefined ? undefined : text.stateFromLabel(label);
        if (!state || !filter.states.includes(state)) continue;
      }
      if (filter.contentTypes.length > 0) {
        const label = nonEmpty(card.attr("data-type"));
        const kind = label === undefined ? undefined : contentType(label);
        if (kind === undefined || !filter.contentTypes.includes(kind)) continue;
      }
      out.push(manga);
    }
    return out;
  }

  /** A reader page that holds a notice instead of the chapter. */
  function unreadable(source: string): Error | undefined {
    const site = ctx.title;
    if (source.includes("This is an early access chapter")) {
      return errors.unsupported(`This chapter is in paid early access on ${site} — it unlocks for free later.`);
    }
    if (source.includes("this chapter is not available to the public yet")) {
      return errors.pagesUnavailable(`This chapter isn't public on ${site} yet.`);
    }
    return undefined;
  }

  function readerPages(doc: Document): PageInput[] {
    let candidates = doc.select("#pages img");
    if (candidates.length === 0) candidates = doc.select("section img, main img");
    const seen = new Set<string>();
    const out: PageInput[] = [];
    for (const img of candidates) {
      const raw = img.imageSrc();
      if (raw === null) continue;
      const src = ctx.absoluteUrl(raw);
      const lower = src.toLowerCase();
      if (!(lower.includes("/uploads") || lower.includes("storage.") || lower.includes("/chapter"))) continue;
      if (seen.has(src)) continue;
      seen.add(src);
      out.push({ url: src });
    }
    return out;
  }

  return {
    sortOrders: ["UPDATED", "NEWEST"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: SINGLE_PAGE_LIST_SIZE,

    async getList(offset, order, filter) {
      if (offset !== 0) return [];
      // The trailing slash matters (kencomics.com 404s "/series"); not every install has /latest.
      // Only the catalogue page's cards carry the genre/status/type attributes filters read.
      const filtered = filter.tags.length > 0 || filter.states.length > 0 || filter.contentTypes.length > 0;
      const paths = order === "UPDATED" && !filtered ? ["latest", "series/", ""] : ["series/", "latest", ""];
      for (const path of paths) {
        const url = `https://${ctx.domain()}/${path}`;
        let body: string;
        try {
          body = await http.getText(url);
        } catch (e) {
          if (isHttpStatus(e, 404)) continue;
          throw e;
        }
        return parseList(body, url, filter);
      }
      return [];
    },

    async getDetails(manga) {
      const url = ctx.absoluteUrl(manga.url);
      const doc = await http.getHtml(url);
      // kencomics.com (Astro) has no `#chapters`; links are plain anchors under the series path.
      let rowEls = doc.select("#chapters > a");
      if (rowEls.length === 0) {
        const seen = new Set<string>();
        rowEls = doc.select("a[href*=/chapter]").filter((a) => {
          const href = a.attr("href");
          if (!href.includes(manga.url)) return false;
          if (seen.has(href)) return false;
          seen.add(href);
          return true;
        });
      }
      const chapters: ChapterInput[] = [];
      [...rowEls].reverse().forEach((a, i) => {
        const href = nonEmpty(a.attr("href"));
        if (href === undefined) return;
        // Upcoming (not public yet) or early access (a lock over the thumbnail, coins to read).
        if (a.text().toLowerCase().includes("upcoming") || a.first("img[src*=/lock.svg]") !== null) return;
        const name = nonEmpty(a.first("span.truncate")?.text()) ?? a.text();
        const dateText = nonEmpty(a.last("div.text-xs.w-fit")?.text());
        chapters.push({
          url: href,
          name: nonEmpty(name) ?? `Chapter ${i + 1}`,
          number: i + 1,
          uploadDate: parseDate(dateText),
        });
      });
      const tags = [...manga.tags];
      for (const a of doc.select("div.grid:has(>h1) > div > a")) {
        const tag = tagFromLink(a);
        if (tag !== undefined) tags.push(tag);
      }
      const statusLabel = nonEmpty(doc.first("div[alt=Status]")?.text());
      return {
        url: manga.url,
        title: manga.title,
        tags: uniqueBy(tags, (t) => t.id),
        state: (statusLabel === undefined ? null : text.stateFromLabel(statusLabel)) ?? null,
        author: nonEmpty(doc.first("div[alt=Author]")?.text()) ?? manga.author,
        chapters,
        description: nonEmpty(doc.first("div.grid > div.overflow-hidden > p")?.text()) ?? null,
        largeCoverUrl: null,
      };
    },

    async getPages(chapter) {
      const url = ctx.absoluteUrl(chapter.url);
      const body = await http.getText(url);
      const notice = unreadable(body);
      if (notice !== undefined) throw notice;
      {
        const doc = html.parse(body, url);
        // `<img uid="…">` against the CDN named in a script as `realUrl = \`https://…\``.
        const cdn = cdnHost(doc.scripts());
        if (cdn !== undefined) {
          const pages: PageInput[] = [];
          for (const img of doc.select("#pages > img")) {
            const uid = nonEmpty(img.attr("uid"));
            if (uid !== undefined) pages.push({ url: `${cdn}/${uid}` });
          }
          if (pages.length > 0) return pages;
        }
        const pages: PageInput[] = [];
        for (const img of doc.select("#pages > img")) {
          const src = img.imageSrc();
          if (src !== null) pages.push({ url: ctx.absoluteUrl(src) });
        }
        if (pages.length > 0) return pages;
      }
      // Astro forks (kencomics.com) hydrate client-side.
      const rendered = await http.renderedHtml(url);
      if (rendered !== null) {
        const pages = readerPages(rendered);
        if (pages.length > 0) return pages;
      }
      throw errors.parse(`No images for ${url}`);
    },

    async getFilterOptions(): Promise<FilterOptions> {
      const url = `https://${ctx.domain()}/series/`;
      const body = await http.getText(url);
      const scripts = html.parse(body, url).scripts();
      const seen = new Set<string>();
      const tags: Tag[] = [];
      for (const [value, name] of dropdownItems(scripts, "genre")) {
        const key = value.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        tags.push({ id: key, title: text.titleCase(name) });
      }
      const states = uniqueBy(
        dropdownItems(scripts, "status").flatMap(([v]) => text.stateFromLabel(v) ?? []),
        (s) => s,
      );
      const types = uniqueBy(
        dropdownItems(scripts, "type").flatMap(([v]) => contentType(v) ?? []),
        (t) => t,
      );
      return {
        availableTags: tags,
        availableStates: states.length === 0 ? STATES : states,
        availableContentTypes: types.length === 0 ? TYPES : types,
      };
    },
  };
});
