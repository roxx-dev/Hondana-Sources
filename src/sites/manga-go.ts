import {
  crypto,
  dates,
  defineSource,
  errors,
  html,
  http,
  type Document,
  type Element,
  type MangaInput,
  type MangaState,
  type Tag,
} from "hondana";
import { noImages } from "../lib/chapters";
import { attrOpt, textOpt } from "../lib/dom";
import { queryText, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

/** Mangago (mangago.me). */

const PAGE_SIZE = 48;

// The mobile layout has no chapter table or page list.
const STATES: MangaState[] = ["ONGOING", "FINISHED"];
const DESKTOP = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
};

// `var imgsrcs = '<base64>'` is AES-128-CBC (zero padding) over the comma-joined page URLs.
const IMAGE_KEY = "e11adc3949ba59abbe56e057f20f883e";
const IMAGE_IV = "1234567890abcdef1234567890abcdef";
const IMGSRCS = /var imgsrcs\s*=\s*'([^']+)'/;

function stripSearchSuffix(title: string): string {
  for (const suffix of [" Manga", " Manhwa", " Manhua"]) {
    if (title.endsWith(suffix)) return title.slice(0, -suffix.length);
  }
  return title;
}

/** The page URLs hidden in a chapter page's `imgsrcs`. */
function decryptPageList(source: string): string[] | null {
  const encrypted = IMGSRCS.exec(source)?.[1];
  if (encrypted === undefined) return null;
  const ciphertext = crypto.base64Decode(encrypted);
  const key = crypto.hexDecode(IMAGE_KEY);
  const iv = crypto.hexDecode(IMAGE_IV);
  if (!ciphertext || !key || !iv) return null;
  const plain = crypto.aesCbcDecrypt(ciphertext, key, iv, "zero");
  if (!plain) return null;
  return crypto
    .utf8Decode(plain)
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.startsWith("http"));
}

export default defineSource((ctx) => {
  const fetch = (url: string) => http.getText(url, DESKTOP);

  function parseList(doc: Document, isSearch: boolean): MangaInput[] {
    const domain = ctx.domain();
    const seen = new Set<string>();
    const out: MangaInput[] = [];
    for (const a of doc.select("a.thm-effect")) {
      const href = attrOpt(a, "href");
      if (href === undefined || !href.includes("/read-manga/") || seen.has(href)) continue;
      seen.add(href);
      const img = a.first("img");
      const raw = attrOpt(a, "title") ?? attrOpt(img, "alt");
      if (raw === undefined) continue;
      const cover = img?.imageSrc();
      out.push({
        url: href,
        title: isSearch ? stripSearchSuffix(raw) : raw,
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: cover ? toAbsoluteUrl(cover, domain) : null,
      });
    }
    return out;
  }

  function genreTag(a: Element): Tag | null {
    const href = a.attr("href");
    const parts = href.split("/genre/");
    const key = (parts[parts.length - 1] ?? "").replace(/^\/+|\/+$/g, "");
    if (key === "" || key.includes("/")) return null;
    return { id: key, title: textOpt(a) ?? key };
  }

  return {
    sortOrders: ["UPDATED", "POPULARITY", "NEWEST", "RATING"],
    filterCapabilities: {
      isSearchSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      availableStates: STATES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      const query = queryText(filter);
      if (query !== undefined) {
        const url = `https://${domain}/r/l_search/?name=${urlEncode(query)}&page=${page}`;
        return parseList(html.parse(await fetch(url), url), true);
      }
      const join = (tags: Tag[]) => tags.map((t) => urlEncode(t.id)).join(",");
      const genre = filter.tags.length === 0 ? "All" : join(filter.tags);
      const excluded = join(filter.tagsExclude);
      // Two checkboxes, "completed" and "ongoing"; neither ticked means both.
      const has = (s: MangaState) => filter.states.length === 0 || filter.states.includes(s);
      const f = has("FINISHED") ? 1 : 0;
      const o = has("ONGOING") ? 1 : 0;
      let sort: string;
      switch (order) {
        case "POPULARITY": sort = "view"; break;
        case "NEWEST": sort = "create_date"; break;
        case "RATING": sort = "comment_count"; break;
        default: sort = "update_date";
      }
      const url = `https://${domain}/genre/${genre}/${page}/?f=${f}&o=${o}&sortby=${sort}&e=${excluded}`;
      return parseList(html.parse(await fetch(url), url), false);
    },

    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = html.parse(await fetch(url), url);

      const rows = doc.select("table#chapter_table tr").reverse();
      const seen = new Set<string>();
      // Numbered by row position, including rows without a link.
      const chapters = rows.flatMap((row, i) => {
        const a = row.first("a.chico");
        const href = attrOpt(a, "href");
        if (!a || href === undefined || seen.has(href)) return [];
        seen.add(href);
        const cells = row.select("td.no");
        const last = cells[cells.length - 1];
        return [
          {
            url: href,
            name: a.text().trim() || `Chapter ${i + 1}`,
            number: i + 1,
            uploadDate: last ? dates.parse("MMM d, yyyy", last.text().trim()) : 0,
          },
        ];
      });

      // Scoped to the info panel; the nav links every genre.
      const tags: Tag[] = [...manga.tags];
      for (const a of doc.select(".manga_right a[href*='/genre/']")) {
        const t = genreTag(a);
        if (t) tags.push(t);
      }

      const statusText = (textOpt(doc.first(".manga_right")) ?? "").toLowerCase();
      const out: MangaInput = {
        url: manga.url,
        title: manga.title,
        tags: uniqueBy(tags, (t) => t.id),
        state: statusText.includes("completed") ? "FINISHED" : statusText.includes("ongoing") ? "ONGOING" : null,
        chapters,
        description: textOpt(doc.first(".manga_summary")) ?? doc.meta("og:description"),
      };
      const cover = doc.meta("og:image");
      if (cover) out.coverUrl = cover;
      const author = textOpt(doc.first(".manga_right a[href*='/author/']"));
      if (author !== undefined) out.author = author;
      return out;
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const urls = decryptPageList(await fetch(url));
      if (urls === null) throw errors.parse(`Could not read the page list for ${url}`);
      if (urls.length === 0) throw noImages(chapter.url, domain);
      return urls.map((u) => ({ url: u }));
    },

    async getFilterOptions() {
      const url = `https://${ctx.domain()}/genre/all/`;
      const doc = html.parse(await fetch(url), url);
      // "all" is the unfiltered listing.
      const tags: Tag[] = [];
      for (const a of doc.select("a[href*='/genre/']")) {
        const t = genreTag(a);
        if (t && t.id.toLowerCase() !== "all") tags.push(t);
      }
      return { availableTags: uniqueBy(tags, (t) => t.id), availableStates: STATES };
    },
  };
});
