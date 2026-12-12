import {
  dates,
  defineSource,
  errors,
  http,
  text,
  type ChapterInput,
  type Manga,
  type MangaInput,
  type MangaState,
  type PageInput,
  type SortOrder,
  type Chapter,
  type Tag,
} from "hondana";
import { get, isObject, numOf, strOf } from "../../lib/json";
import { tag } from "../../lib/dom";
import { parseInt64, uniqueBy } from "../../lib/text";
import { toAbsoluteUrl, urlEncode } from "../../lib/url";

/** TEMP (step 2 replaces it with an id key). */
function generateUid(s: string): number {
  let hash = BigInt(0);
  for (const c of s) hash = BigInt.asIntN(64, hash * BigInt(31) + BigInt(c.codePointAt(0) ?? 0));
  return Number(hash === BigInt(0) ? BigInt(-1) : hash);
}

const PAGE_SIZE = 12;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "ABANDONED", "PAUSED"];

function orderParams(order: SortOrder): string {
  switch (order) {
    case "POPULARITY": return "total_views&order=desc";
    case "POPULARITY_ASC": return "total_views&order=asc";
    case "NEWEST": return "created_at&order=desc";
    case "NEWEST_ASC": return "created_at&order=asc";
    case "UPDATED_ASC": return "latest&order=asc";
    case "ALPHABETICAL": return "title&order=asc";
    case "ALPHABETICAL_DESC": return "title&order=desc";
    default: return "latest&order=desc";
  }
}

function statusName(state: MangaState): string {
  switch (state) {
    case "FINISHED": return "Completed";
    case "ABANDONED": return "Dropped";
    case "PAUSED": return "Hiatus";
    default: return "Ongoing";
  }
}

/** An array of objects only (all-or-nothing, like the Rust `objects`). */
function objects(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) && v.every(isObject) ? (v as Record<string, unknown>[]) : [];
}

/** An integer, or a float with no fractional part. */
function intOf(v: unknown, key: string): number | undefined {
  const n = numOf(v, key);
  return n !== undefined && Number.isInteger(n) && Math.abs(n) < 9.0e15 ? n : undefined;
}

/** An `id` given as a number or a numeric string. */
function idOf(v: unknown): number | undefined {
  const n = intOf(v, "id");
  if (n !== undefined) return n;
  const s = strOf(v, "id");
  return s === undefined ? undefined : parseInt64(s);
}

/** `…/series/<series>/<chapter>` → its two slugs, from the last three path segments. */
function seriesChapterSlugs(url: string): [string, string] | undefined {
  const parts = url.split("/").filter((p) => p !== "");
  const n = parts.length;
  if (n >= 3 && parts[n - 3] === "series") return [parts[n - 2] ?? "", parts[n - 1] ?? ""];
  return undefined;
}

/** HeanCMS: lists and chapters from the `api.<domain>` JSON API. */
export default defineSource((ctx) => {
  const apiDomain = () => `api.${ctx.domain()}`;

  function listUrl(offset: number, order: SortOrder, filter: { query?: string | null; states: MangaState[]; tags: Tag[] }): string {
    let url = `https://${apiDomain()}/query?query_string=${urlEncode(filter.query ?? "")}&series_type=Comic&perPage=${PAGE_SIZE}`;
    const state = filter.states[0];
    if (state !== undefined) url += `&status=${statusName(state)}`;
    url += `&orderBy=${orderParams(order)}`;
    if (filter.tags.length > 0) url += `&tags_ids=%5B${filter.tags.map((t) => t.id).join(",")}%5D`;
    return `${url}&page=${Math.floor(offset / PAGE_SIZE) + 1}`;
  }

  function mangaFrom(json: Record<string, unknown>, domain: string): MangaInput | undefined {
    const slug = strOf(json, "series_slug");
    const title = strOf(json, "title");
    if (slug === undefined || title === undefined) return undefined;
    // `url` carries the numeric id the chapter endpoint keys on.
    const id = idOf(json) ?? generateUid(slug);
    const thumbnail = strOf(json, "thumbnail") ?? "";
    const alt = strOf(json, "alternative_names");
    const rating = numOf(json, "rating");
    const status = strOf(json, "status");
    const description = strOf(json, "description");
    return {
      url: String(id),
      title,
      altTitle: alt !== undefined && alt !== "" ? alt : null,
      publicUrl: toAbsoluteUrl(`/series/${slug}`, domain),
      rating: rating === undefined ? undefined : Math.fround(rating / 5),
      isNsfw: true,
      coverUrl: thumbnail.startsWith("https://") ? thumbnail : `https://${apiDomain()}/${thumbnail}`,
      state: status === undefined ? null : text.stateFromLabel(status),
      description: description === undefined ? null : text.stripHtml(description),
    };
  }

  function chaptersFrom(entries: Record<string, unknown>[], manga: Manga): ChapterInput[] {
    const out: ChapterInput[] = [];
    [...entries].reverse().forEach((entry, i) => {
      const chapterSlug = strOf(entry, "chapter_slug");
      if (chapterSlug === undefined) return;
      const parts = manga.publicUrl.split("/series/");
      const series = strOf(get(entry, "series"), "series_slug") ?? parts[parts.length - 1] ?? "";
      const url = `/series/${series}/${chapterSlug}`;
      const created = strOf(entry, "created_at");
      const day = created === undefined ? undefined : created.split("T")[0];
      const name = strOf(entry, "chapter_name");
      out.push({
        url,
        name: name !== undefined && name !== "" ? name : `Chapter ${i + 1}`,
        number: i + 1,
        uploadDate: day === undefined ? 0 : dates.parse("yyyy-MM-dd", day),
      });
    });
    return out;
  }

  /** `undefined` when the chapter URL isn't `/series/<series>/<chapter>`; empty when paywalled. */
  async function apiPages(chapter: Chapter): Promise<PageInput[] | undefined> {
    const slugs = seriesChapterSlugs(chapter.url);
    if (slugs === undefined) return undefined;
    const api = apiDomain();
    const root = await http.getJson(`https://${api}/chapter/${slugs[0]}/${slugs[1]}`);
    const data = get(get(root, "chapter"), "chapter_data");
    const images = isObject(data) && Array.isArray(data.images) ? (data.images as unknown[]) : [];
    const out: PageInput[] = [];
    for (const item of images) {
      // A string, or an object on some sites.
      const raw = typeof item === "string" ? item : strOf(item, "src");
      if (raw === undefined) continue;
      const src = raw.trim();
      if (src === "") continue;
      out.push({ url: src.startsWith("http") ? src : toAbsoluteUrl(src, api) });
    }
    return out;
  }

  return {
    sortOrders: [
      "POPULARITY", "POPULARITY_ASC", "UPDATED", "UPDATED_ASC", "NEWEST", "NEWEST_ASC", "ALPHABETICAL", "ALPHABETICAL_DESC",
    ],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const root = await http.getJson(listUrl(offset, order, filter));
      const domain = ctx.domain();
      const out: MangaInput[] = [];
      for (const j of objects(get(root, "data"))) {
        const m = mangaFrom(j, domain);
        if (m !== undefined) out.push(m);
      }
      return out;
    },

    async getDetails(manga) {
      const seriesId = parseInt64(manga.url);
      if (seriesId === undefined) throw errors.parse(`Not a series id: ${manga.url}`);
      const root = await http.getJson(`https://${apiDomain()}/chapter/query?page=1&perPage=9999&series_id=${seriesId}`);
      return {
        url: manga.url,
        title: manga.title,
        isNsfw: true,
        chapters: chaptersFrom(objects(get(root, "data")), manga),
      };
    },

    async getPages(chapter) {
      // The API first: it answers where the reader page is filtered or slow.
      try {
        const pages = await apiPages(chapter);
        if (pages !== undefined && pages.length > 0) return pages;
      } catch {
        // fall through to the reader page
      }
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = await http.getHtml(url);
      let pages: PageInput[] = [];
      for (const img of doc.select(".flex > img:not([alt])")) {
        const src = img.imageSrc();
        if (src !== null) pages.push({ url: toAbsoluteUrl(src, domain) });
      }
      if (pages.length === 0) {
        // Media-host images without alt text (the logo and thumbnails have one).
        const seen = new Set<string>();
        pages = [];
        for (const img of doc.select("img")) {
          if (img.attr("alt") !== "") continue;
          const raw = img.imageSrc();
          if (raw === null) continue;
          const src = toAbsoluteUrl(raw, domain);
          if (!(src.includes("/file/") || src.includes("media.")) || seen.has(src)) continue;
          seen.add(src);
          pages.push({ url: src });
        }
      }
      if (pages.length === 0) throw errors.parse(`No images for ${url}`);
      return pages;
    },

    async getFilterOptions() {
      const root = await http.getJson(`https://${apiDomain()}/tags`);
      let tags: Tag[] = [];
      if (Array.isArray(root)) {
        for (const genre of root) {
          const id = idOf(genre);
          const name = strOf(genre, "name")?.trim();
          if (id === undefined || name === undefined || name === "") continue;
          tags.push(tag(String(id), text.titleCase(name)));
        }
      }
      tags = uniqueBy(tags, (t) => t.id);
      const keyed = tags.map((t) => ({ t, k: t.title.toLowerCase() }));
      keyed.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
      return { availableTags: keyed.map((x) => x.t), availableStates: STATES };
    },
  };
});
