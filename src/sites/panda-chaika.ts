import {
  archive,
  defineSource,
  http,
  type Chapter,
  type FilterOptions,
  type ListFilter,
  type MangaInput,
  type Page,
  type SortOrder,
  type Tag,
} from "hondana";
import { noImages } from "../lib/chapters";
import { arrOf, get, intOf, isObject, numOf, strOf, strings } from "../lib/json";
import { cmpStr, parseF32, parseInt64, spaced, toTitleCase, uniqueBy } from "../lib/text";
import { urlEncode } from "../lib/url";

/**
 * PandaChaika (panda.chaika.moe): each gallery is one chapter served as a ZIP; pages are read out of
 * it with ranged requests (`archive.zipImages`) and unpacked on first use (`archive.zipPageFile`).
 *
 * A title's url is its numeric archive id; the gallery's one chapter has the same url and the id
 * `uid("panda-<archive id>")` (stored ids depend on it).
 */

const PAGE_SIZE = 100;
const CHAPTER_ID_PREFIX = "panda-";

/** There's no tag index (only autocomplete): a fixed set of common tags. Detail-page tags work too. */
const COMMON_TAGS = [
  "female:ahegao", "female:anal", "female:big_breasts", "female:blowjob", "female:bondage", "female:bunny_girl",
  "female:catgirl", "female:cheating", "female:collar", "female:dark_skin", "female:defloration",
  "female:demon_girl", "female:elf", "female:exhibitionism", "female:femdom", "female:futanari", "female:glasses",
  "female:gyaru", "female:hairy", "female:harem", "female:huge_breasts", "female:incest", "female:kemonomimi",
  "female:kissing", "female:maid", "female:masturbation", "female:milf", "female:mind_break", "female:monster_girl",
  "female:nakadashi", "female:netorare", "female:paizuri", "female:pantyhose", "female:pregnant",
  "female:schoolgirl_uniform", "female:small_breasts", "female:sole_female", "female:stockings", "female:sweating",
  "female:swimsuit", "female:tentacles", "female:tomboy", "female:twintails", "female:x-ray", "female:yuri",
  "male:sole_male", "male:yaoi", "other:full_color", "other:mosaic_censorship", "other:multi-work_series",
  "other:story_arc", "other:uncensored",
];

/** `female:big_breasts` → id as is, title "big breasts". */
function tagOf(id: string): Tag {
  return { id, title: (id.split(":").pop() ?? id).split("_").join(" ") };
}

/** A numeric `id` as the site gives it: a number, or a numeric string. */
function archiveId(row: unknown): number | undefined {
  const n = intOf(row, "id");
  if (n !== undefined) return n;
  const s = strOf(row, "id");
  return s === undefined ? undefined : parseInt64(s);
}

function sortParams(order: SortOrder): [string, string] {
  switch (order) {
    case "NEWEST": return ["public_date", "desc"];
    case "NEWEST_ASC": return ["public_date", "asc"];
    case "ALPHABETICAL": return ["title", "asc"];
    case "ALPHABETICAL_DESC": return ["title", "desc"];
    case "POPULARITY_ASC": return ["rating", "asc"];
    default: return ["rating", "desc"];
  }
}

export default defineSource((ctx) => {
  const referer = () => `https://${ctx.domain()}/`;
  const jsonHeaders = () => ({ Referer: referer(), Accept: "application/json" });

  function mangaFrom(row: unknown, domain: string): MangaInput | undefined {
    const id = archiveId(row);
    const title = strOf(row, "title");
    if (id === undefined || title === undefined || title === "") return undefined;
    const tagStrings = strings(get(row, "tags")) ?? [];
    const artists = tagStrings.filter((t) => t.startsWith("artist:")).map((t) => toTitleCase(t.slice("artist:".length)));
    const tags = uniqueBy(
      tagStrings
        .filter((t) => !t.startsWith("language:") && !t.startsWith("artist:"))
        .slice(0, 30)
        .map(tagOf),
      (t) => t.id,
    );
    const rating = numOf(row, "rating");
    const ratingText = strOf(row, "rating");
    const parsed = ratingText === undefined ? undefined : parseF32(ratingText);
    const stars = rating !== undefined ? rating / 5 : parsed !== undefined ? parsed / 5 : undefined;
    const alt = strOf(row, "title_jpn");
    const cover = strOf(row, "thumbnail");
    return {
      url: String(id),
      title,
      altTitle: alt === undefined || alt === "" ? null : alt,
      publicUrl: `https://${domain}/archive/${id}/`,
      rating: stars === undefined ? undefined : Math.fround(stars),
      isNsfw: true,
      coverUrl: cover === undefined || cover === "" ? null : cover,
      tags,
      state: "FINISHED",
      author: artists.length === 0 ? null : artists.join(", "),
    };
  }

  return {
    sortOrders: ["POPULARITY", "POPULARITY_ASC", "NEWEST", "NEWEST_ASC", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isAuthorSupported: true,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset: number, order: SortOrder, filter: ListFilter) {
      const [sort, dir] = sortParams(order);
      // Comma-separated, all must match; `-` excludes.
      const tags = ["english", ...filter.tags.map((t) => t.id), ...filter.tagsExclude.map((t) => `-${t.id}`)];
      const author = spaced(filter.author);
      if (author !== undefined) tags.push(`artist:${author.toLowerCase().split(" ").join("_")}`);
      let url =
        `https://${ctx.domain()}/search/?tags=${urlEncode(tags.join(","))}&sort=${sort}&asc_desc=${dir}` +
        `&apply=&json=&page=${Math.floor(offset / PAGE_SIZE) + 1}`;
      const query = spaced(filter.query);
      if (query !== undefined) url += `&title=${urlEncode(query)}`;
      const root = await http.getJson(url, jsonHeaders());
      const domain = ctx.domain();
      return arrOf(root, "archives").flatMap((row) => mangaFrom(row, domain) ?? []);
    },

    async getFilterOptions(): Promise<FilterOptions> {
      const tags = COMMON_TAGS.map(tagOf);
      tags.sort((a, b) => cmpStr(a.title, b.title));
      return { availableTags: tags };
    },

    async getDetails(manga) {
      const domain = ctx.domain();
      const root = await http.getJson(`https://${domain}/api?archive=${manga.url}`, jsonHeaders());
      const fresh =
        isObject(root) && get(root, "title") !== undefined ? mangaFrom({ ...root, id: manga.url }, domain) : undefined;
      const posted = numOf(root, "posted");
      const count = intOf(root, "filecount") ?? 0;
      const tags = fresh?.tags ?? manga.tags;
      const titles = tags.map((t) => t.title).sort(cmpStr);
      return {
        url: manga.url,
        title: fresh?.title ?? manga.title,
        altTitle: fresh?.altTitle ?? manga.altTitle ?? null,
        // A fresh read replaces the rating, "unknown" included.
        rating: fresh === undefined ? manga.rating : (fresh.rating ?? -1),
        isNsfw: true,
        description: tags.length > 0 ? titles.join(", ") : null,
        tags: tags.length > 0 ? tags : manga.tags,
        state: "FINISHED",
        author: fresh?.author ?? manga.author ?? null,
        chapters: [
          {
            id: `${CHAPTER_ID_PREFIX}${manga.url}`,
            url: manga.url,
            name: count > 0 ? `Gallery (${count} pages)` : "Gallery",
            number: 1,
            uploadDate: posted === undefined ? 0 : Math.trunc(posted * 1000),
          },
        ],
      };
    },

    async getPages(chapter: Chapter) {
      const pages = await archive.zipImages(`https://${ctx.domain()}/archive/${chapter.url}/download/`, {
        Referer: referer(),
      });
      if (pages.length === 0) throw noImages(chapter.url, ctx.domain());
      return pages;
    },

    getPageUrl(page: Page) {
      return archive.zipPageFile(page.url, { Referer: referer() });
    },
  };
});
