import {
  dates,
  defineSource,
  errors,
  http,
  text,
  type ChapterInput,
  type MangaInput,
  type MangaState,
  type Tag,
} from "hondana";
import { noImages } from "../lib/chapters";
import { arrOf, at, get, intOf, objects, sortedJson } from "../lib/json";
import { trimSpaces, uniqueBy } from "../lib/text";

/**
 * Voyce.me's public Hasura API. Coin-locked chapters (`locks`) are left out: the image list still
 * answers for them, but reading it would get around the paywall.
 */

const PAGE_SIZE = 20;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];

function statusValues(state: MangaState): string[] {
  switch (state) {
    case "ONGOING": return ["ongoing"];
    case "FINISHED": return ["completed"];
    case "PAUSED": return ["hiatus", "indefinite hiatus"];
    case "ABANDONED": return ["dropped"];
    default: return [];
  }
}

const GRAPHQL = "https://hasura.voyce.me/v1/graphql";
const STATIC_URL = "https://dlkfxmdtxtzpb.cloudfront.net/";
/** Published comics and webtoons (types 2 and 4; the rest are prose). */
const SERIES_FILTER = "publish: { _eq: 1 }, type: { id: { _in: [2, 4] } }";

/**
 * A chapter's id is the hash of `voyce-<id>` (stored ids depend on it), so the chapter's url carries
 * that prefix: the host derives the id from the url. Plain ids from older saves are accepted too.
 */
const CHAPTER_PREFIX = "voyce-";

export default defineSource((ctx) => {
  async function query(queryText: string, variables: Record<string, unknown>): Promise<unknown> {
    const domain = ctx.domain();
    // Origin and Referer are the site's, not the API host's.
    const response = await http.post(GRAPHQL, sortedJson({ query: queryText, variables }), {
      "Content-Type": "application/json",
      Origin: `https://${domain}`,
      Referer: `https://${domain}/`,
    });
    const root = response.json();
    const first = arrOf(root, "errors")[0];
    const message = get(first, "message");
    if (first !== null && typeof first === "object" && typeof message === "string") {
      throw errors.parse(`Voyce.me: ${message}`);
    }
    const data = get(root, "data");
    return typeof data === "object" && data !== null && !Array.isArray(data) ? data : {};
  }

  function mangaFrom(row: unknown, base: { cover?: string | null; tags?: Tag[]; state?: MangaState | null; author?: string | null; description?: string | null } | null, domain: string): MangaInput | null {
    const slug = get(row, "slug");
    const title = get(row, "title");
    if (typeof slug !== "string" || slug === "" || typeof title !== "string" || title === "") return null;
    const url = `/series/${slug}`;
    const tags: Tag[] = [];
    for (const entry of arrOf(row, "genres")) {
      const name = at(entry, ["genre", "title"]);
      if (typeof name === "string") tags.push({ id: name.toLowerCase(), title: name });
    }
    const unique = uniqueBy(tags, (t) => t.id);
    const thumbnail = get(row, "thumbnail");
    const status = get(row, "status");
    const author = at(row, ["author", "username"]);
    const description = get(row, "description");
    const described = typeof description === "string" ? text.stripHtml(text.decodeHtmlEntities(description)) : "";
    return {
      url,
      title,
      publicUrl: `https://${domain}${url}`,
      coverUrl: typeof thumbnail === "string" && thumbnail !== "" ? `${STATIC_URL}${thumbnail}` : (base?.cover ?? null),
      tags: unique.length > 0 ? unique : (base?.tags ?? []),
      state: (typeof status === "string" ? text.stateFromLabel(status) : null) ?? base?.state ?? null,
      author: typeof author === "string" && author !== "" ? author : (base?.author ?? null),
      description: described !== "" ? described : (base?.description ?? null),
    };
  }

  function chaptersOf(series: unknown): ChapterInput[] {
    const seenNames = new Set<string>();
    const out: ChapterInput[] = [];
    arrOf(series, "chapters")
      .filter((r) => {
        const locks = get(r, "locks");
        return !Array.isArray(locks) || locks.length === 0;
      })
      .forEach((row, index) => {
        const id = intOf(row, "id");
        if (id === undefined) return;
        const titleRaw = get(row, "title");
        const trimmed = typeof titleRaw === "string" ? trimSpaces(titleRaw) : "";
        const name = trimmed !== "" ? trimmed : `Chapter ${index + 1}`;
        // The site repeats some chapters under the same name.
        if (seenNames.has(name)) return;
        seenNames.add(name);
        const created = get(row, "created_at");
        out.push({
          url: `${CHAPTER_PREFIX}${id}`,
          name,
          number: text.keyedChapterNumber(name) ?? index + 1,
          uploadDate: typeof created === "string" ? dates.parse("yyyy-MM-dd", Array.from(created).slice(0, 10).join("")) : 0,
        });
      });
    return out;
  }

  return {
    sortOrders: ["POPULARITY", "UPDATED", "NEWEST", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isAuthorSupported: true,
      availableStates: STATES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      // Anyone can start a series there, and the newest are mostly empty stubs.
      let conditions = `${SERIES_FILTER}, chapters: { publish: { _eq: 1 } }`;
      const variables: Record<string, unknown> = { limit: PAGE_SIZE, offset };
      let parameters = "$limit: Int, $offset: Int";
      const term = trimSpaces(filter.query ?? "");
      if (term !== "") {
        conditions += ", title: { _ilike: $term }";
        parameters += ", $term: String!";
        variables["term"] = `%${term}%`;
      }
      const author = trimSpaces(filter.author ?? "");
      if (author !== "") {
        conditions += ", author: { username: { _ilike: $author } }";
        parameters += ", $author: String!";
        variables["author"] = `%${author}%`;
      }
      // Tag ids are lower-cased genre titles (as on details); `_ilike` without wildcards is a
      // case-insensitive match. Every included genre must match; any excluded one rules a series out.
      const included: string[] = [];
      filter.tags.forEach((tag, i) => {
        included.push(`{ genres: { genre: { title: { _ilike: $g${i} } } } }`);
        parameters += `, $g${i}: String!`;
        variables[`g${i}`] = tag.id;
      });
      if (included.length > 0) conditions += `, _and: [${included.join(", ")}]`;
      const excluded: string[] = [];
      filter.tagsExclude.forEach((tag, i) => {
        excluded.push(`{ genres: { genre: { title: { _ilike: $x${i} } } } }`);
        parameters += `, $x${i}: String!`;
        variables[`x${i}`] = tag.id;
      });
      if (excluded.length > 0) conditions += `, _not: { _or: [${excluded.join(", ")}] }`;
      const statuses = filter.states.flatMap(statusValues);
      if (statuses.length > 0) {
        conditions += ", status: { _in: $statuses }";
        parameters += ", $statuses: [String!]";
        variables["statuses"] = statuses;
      }
      let orderBy: string;
      switch (order) {
        case "UPDATED": orderBy = "[{ latest_chapter_publish: desc_nulls_last }]"; break;
        case "NEWEST": orderBy = "[{ created_at: desc }]"; break;
        case "ALPHABETICAL": orderBy = "[{ title: asc }]"; break;
        case "ALPHABETICAL_DESC": orderBy = "[{ title: desc }]"; break;
        default: orderBy = "[{ views_counts: { count: desc_nulls_last } }]";
      }
      const data = await query(
        `query(${parameters}) {\n  voyce_series(where: { ${conditions} }, order_by: ${orderBy}, limit: $limit, offset: $offset) {\n    id slug thumbnail title\n  }\n}`,
        variables,
      );
      const domain = ctx.domain();
      return arrOf(data, "voyce_series")
        .map((r) => mangaFrom(r, null, domain))
        .filter((m): m is MangaInput => m !== null);
    },

    async getFilterOptions() {
      const data = await query("query {\n  voyce_genres(order_by: { title: asc }) { title }\n}", {});
      const tags: Tag[] = [];
      for (const g of arrOf(data, "voyce_genres")) {
        const title = get(g, "title");
        if (typeof title === "string" && title !== "") tags.push({ id: title.toLowerCase(), title });
      }
      return { availableTags: tags, availableStates: STATES };
    },

    async getDetails(manga) {
      const slug = manga.url.split("/").filter((s) => s !== "").pop() ?? "";
      const data = await query(
        `query($slug: String!) {\n  voyce_series(where: { ${SERIES_FILTER}, slug: { _eq: $slug } }, limit: 1) {\n    id slug thumbnail title description status\n    author { username }\n    genres(order_by: [{ genre: { title: asc } }]) { genre { title } }\n    chapters(where: { publish: { _eq: 1 } }, order_by: [{ created_at: asc }]) {\n      id title created_at locks { id }\n    }\n  }\n}`,
        { slug },
      );
      const series = objects(arrOf(data, "voyce_series").slice(0, 1))[0];
      if (!series) throw errors.notFound(manga.publicUrl);
      const chapters = chaptersOf(series);
      const base = {
        cover: manga.coverUrl,
        tags: manga.tags,
        state: manga.state,
        author: manga.author,
        description: manga.description,
      };
      const details = mangaFrom(series, base, ctx.domain());
      return { ...(details ?? { url: manga.url, title: manga.title }), chapters };
    },

    async getPages(chapter) {
      const raw = chapter.url.startsWith(CHAPTER_PREFIX) ? chapter.url.slice(CHAPTER_PREFIX.length) : chapter.url;
      const id = /^[+-]?\d+$/.test(raw) ? Number(raw) : undefined;
      if (id === undefined) throw noImages(raw, ctx.domain());
      const data = await query(
        "query($chapterId: Int!) {\n  voyce_chapter_images(where: { chapter_id: { _eq: $chapterId } }, order_by: { sort_order: asc }) {\n    image\n  }\n}",
        { chapterId: id },
      );
      const pages = arrOf(data, "voyce_chapter_images")
        .map((r) => get(r, "image"))
        .filter((i): i is string => typeof i === "string" && i !== "")
        .map((i) => ({ url: `${STATIC_URL}${i}` }));
      if (pages.length === 0) throw noImages(raw, ctx.domain());
      return pages;
    },
  };
});
