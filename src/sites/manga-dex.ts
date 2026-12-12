import {
  dates,
  defineSource,
  errors,
  http,
  signals,
  text,
  type ChapterInput,
  type FilterOptions,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type SortOrder,
  type Tag,
} from "hondana";
import { get, isObject, numOf, strOf, type JsonObject } from "../lib/json";
import { PAGE_FETCH_LIMIT, settleAll, settleChunked, unwrap } from "../lib/async";
import { formatNumber, parseF32, parseInt32, uniqueBy } from "../lib/text";
import { queryItemEncode } from "../lib/url";

/**
 * MangaDex: the public API (api.mangadex.org), English chapters only.
 *
 * MangaDex rejects spoofed browser User-Agents; a host may send its own app User-Agent instead
 * (that belongs to the host's HTTP client).
 */

const API_DOMAIN = "api.mangadex.org";
const SITE_DOMAIN = "mangadex.org";
const PAGE_SIZE = 20;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
/** Original languages offered for the original-locale filter (MangaDex's codes). */
const LOCALES = ["ja", "ko", "zh", "zh-hk", "en", "id", "vi", "th", "fr", "es", "pt-br", "ru", "de", "it", "pl", "tr"];
/** Publication demographics, offered as pseudo-tags (`demographic:<value>`) beside the genres. */
const DEMOGRAPHICS: [string, string][] = [
  ["shounen", "Shounen"],
  ["shoujo", "Shoujo"],
  ["seinen", "Seinen"],
  ["josei", "Josei"],
  ["none", "None"],
];
const DEMOGRAPHIC_PREFIX = "demographic:";
/** MangaDex wants API clients to identify themselves and redirects browser User-Agents to a challenge. */
const API_HEADERS: Record<string, string> = { "User-Agent": "Hondana/0.1.0" };

function apiUrl(path: string, items: [string, string][]): string {
  const query = items.map(([k, v]) => `${queryItemEncode(k)}=${queryItemEncode(v)}`).join("&");
  return `https://${API_DOMAIN}${path}?${query}`;
}

/** JSON-object arrays only: `null` unless every element is an object. */
function objectsOpt(v: unknown): JsonObject[] | null {
  if (!Array.isArray(v)) return null;
  return v.every(isObject) ? (v as JsonObject[]) : null;
}

/** Keys in alphabetical order (the Rust side's maps are sorted). */
const sortedKeys = (o: JsonObject): string[] => Object.keys(o).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

function localizedString(dict: unknown): string | undefined {
  if (!isObject(dict)) return undefined;
  const en = get(dict, "en");
  if (typeof en === "string") return en;
  const first = sortedKeys(dict)[0];
  const v = first === undefined ? undefined : dict[first];
  return typeof v === "string" ? v : undefined;
}

function localizedStringList(arr: unknown): string | undefined {
  const list = objectsOpt(arr);
  if (list === null) return undefined;
  for (const a of list) {
    const en = strOf(a, "en");
    if (en !== undefined) return en;
  }
  const first = list[0];
  if (first === undefined) return undefined;
  const key = sortedKeys(first)[0];
  const v = key === undefined ? undefined : first[key];
  return typeof v === "string" ? v : undefined;
}

function extractCoverUrl(mangaId: string, relationships: JsonObject[]): string | undefined {
  const cover = relationships.find((r) => strOf(r, "type") === "cover_art");
  if (cover === undefined) return undefined;
  const fileName = strOf(get(cover, "attributes"), "fileName");
  return fileName === undefined ? undefined : `https://uploads.mangadex.org/covers/${mangaId}/${fileName}.256.jpg`;
}

function nameOf(kind: string, relationships: JsonObject[]): string | undefined {
  const rel = relationships.find((r) => strOf(r, "type") === kind);
  if (rel === undefined) return undefined;
  return strOf(get(rel, "attributes"), "name");
}

function tagOf(item: unknown): Tag | undefined {
  const id = strOf(item, "id");
  if (id === undefined) return undefined;
  const name = get(get(get(item, "attributes"), "name"), "en");
  return typeof name === "string" ? { id, title: name } : undefined;
}

function tagsOf(attributes: unknown): Tag[] {
  const tags = (objectsOpt(get(attributes, "tags")) ?? []).map(tagOf).filter((t): t is Tag => t !== undefined);
  return uniqueBy(tags, (t) => t.id);
}

/** MangaDex's `status[]` values. */
function stateRawValue(state: MangaState): string | undefined {
  switch (state) {
    case "ONGOING":
      return "ongoing";
    case "FINISHED":
      return "completed";
    case "ABANDONED":
      return "cancelled";
    case "PAUSED":
      return "hiatus";
    default:
      return undefined;
  }
}

function sortKey(order: SortOrder): [string, string] {
  switch (order) {
    case "UPDATED":
      return ["latestUploadedChapter", "desc"];
    case "UPDATED_ASC":
      return ["latestUploadedChapter", "asc"];
    case "POPULARITY":
      return ["followedCount", "desc"];
    case "POPULARITY_ASC":
      return ["followedCount", "asc"];
    case "NEWEST":
      return ["createdAt", "desc"];
    case "NEWEST_ASC":
    case "OLDEST":
      return ["createdAt", "asc"];
    case "ALPHABETICAL":
      return ["title", "asc"];
    case "ALPHABETICAL_DESC":
      return ["title", "desc"];
    case "RATING":
      return ["rating", "desc"];
    case "RATING_ASC":
      return ["rating", "asc"];
    case "RELEVANCE":
      return ["relevance", "desc"];
  }
}

const demographicOf = (tag: Tag): string | undefined =>
  tag.id.startsWith(DEMOGRAPHIC_PREFIX) ? tag.id.slice(DEMOGRAPHIC_PREFIX.length) : undefined;

/** `null` when the demographic pseudo-tags rule everything out. */
function listUrl(offset: number, order: SortOrder, filter: ListFilter, author: string | undefined): string | null {
  const [sortField, direction] = sortKey(order);
  const items: [string, string][] = [
    ["limit", String(PAGE_SIZE)],
    ["offset", String(offset)],
    ["includes[]", "cover_art"],
    ["includes[]", "author"],
    ["contentRating[]", "safe"],
    ["contentRating[]", "suggestive"],
    ["contentRating[]", "erotica"],
    // Otherwise titles with no English chapters slip through with an empty feed.
    ["availableTranslatedLanguage[]", "en"],
    ["hasAvailableChapters", "true"],
    [`order[${sortField}]`, direction],
  ];
  const query = filter.query?.trim();
  if (query) items.push(["title", query]);
  const isDemographic = (t: Tag) => t.id.startsWith(DEMOGRAPHIC_PREFIX);
  for (const t of filter.tags) if (!isDemographic(t)) items.push(["includedTags[]", t.id]);
  for (const t of filter.tagsExclude) if (!isDemographic(t)) items.push(["excludedTags[]", t.id]);
  // Demographics have no exclude parameter: send the ones left over.
  const included = filter.tags.map(demographicOf).filter((d): d is string => d !== undefined);
  const excluded = filter.tagsExclude.map(demographicOf).filter((d): d is string => d !== undefined);
  if (included.length > 0 || excluded.length > 0) {
    const wanted = DEMOGRAPHICS.map(([key]) => key).filter(
      (k) => (included.length === 0 || included.includes(k)) && !excluded.includes(k),
    );
    if (wanted.length === 0) return null;
    for (const k of wanted) items.push(["publicationDemographic[]", k]);
  }
  for (const s of filter.states) {
    const raw = stateRawValue(s);
    if (raw !== undefined) items.push(["status[]", raw]);
  }
  if (filter.locale) items.push(["originalLanguage[]", filter.locale]);
  if (filter.year !== undefined && filter.year !== null && filter.year > 0) items.push(["year", String(filter.year)]);
  if (author !== undefined) items.push(["authorOrArtist", author]);
  return apiUrl("/manga", items);
}

export default defineSource((ctx) => {
  /** The site's own domain (public links), not the catalogue's API host. */
  const siteDomain = (): string => {
    const d = ctx.domain();
    return d === API_DOMAIN ? SITE_DOMAIN : d;
  };

  /**
   * Covers (uploads.mangadex.org) and pages (*.mangadex.network) also reject browser
   * User-Agents, so the host's image loader is told to send the API one.
   */
  function announceImageHeaders(): void {
    for (const host of ["mangadex.org", "mangadex.network"]) signals.imageHeaders(host, { ...API_HEADERS });
  }

  function parseChapter(item: unknown): ChapterInput | undefined {
    const id = strOf(item, "id");
    if (id === undefined) return undefined;
    const attributes = get(item, "attributes");
    if (!isObject(attributes)) return undefined;
    // Hosted off-site (official publishers): no pages here.
    const external = strOf(attributes, "externalUrl");
    if (external !== undefined && external !== "") return undefined;
    const chapterLabel = strOf(attributes, "chapter");
    const number = (chapterLabel === undefined ? undefined : parseF32(chapterLabel)) ?? 0;
    const title = strOf(attributes, "title")?.trim();
    const relationships = objectsOpt(get(item, "relationships")) ?? [];
    const volume = strOf(attributes, "volume");
    const publishAt = strOf(attributes, "publishAt");
    return {
      url: id,
      name: title ? title : `Chapter ${formatNumber(number)}`,
      number,
      volume: (volume === undefined ? undefined : parseInt32(volume)) ?? 0,
      scanlator: nameOf("scanlation_group", relationships) ?? null,
      uploadDate: publishAt === undefined ? 0 : dates.parseIso(publishAt),
    };
  }

  function parseManga(item: unknown, domain: string): MangaInput | undefined {
    const id = strOf(item, "id");
    if (id === undefined) return undefined;
    const attributes = get(item, "attributes");
    if (!isObject(attributes)) return undefined;
    const rels = objectsOpt(get(item, "relationships")) ?? [];
    const status = strOf(attributes, "status");
    return {
      url: id,
      title: localizedString(get(attributes, "title")) ?? "",
      publicUrl: `https://${domain}/title/${id}`,
      isNsfw: strOf(attributes, "contentRating") === "pornographic",
      coverUrl: extractCoverUrl(id, rels) ?? null,
      tags: tagsOf(attributes),
      state: status === undefined ? null : text.stateFromLabel(status),
      author: nameOf("author", rels) ?? null,
      description: localizedString(get(attributes, "description")) ?? null,
    };
  }

  /** The best match for an author or artist name: an exact (case-insensitive) one, else the first. */
  async function authorId(name: string): Promise<string | undefined> {
    const json = await http.getJson(apiUrl("/author", [["name", name], ["limit", "20"]]), API_HEADERS);
    const rows = objectsOpt(get(json, "data")) ?? [];
    const wanted = name.toLowerCase();
    const nameLower = (r: JsonObject) => (strOf(get(r, "attributes"), "name") ?? "").toLowerCase();
    const best = rows.find((r) => nameLower(r) === wanted) ?? rows[0];
    return best === undefined ? undefined : strOf(best, "id");
  }

  async function fetchAllChapters(mangaId: string): Promise<ChapterInput[]> {
    const feedUrl = (offset: number) =>
      apiUrl(`/manga/${mangaId}/feed`, [
        ["limit", "500"],
        ["offset", String(offset)],
        ["translatedLanguage[]", "en"],
        ["order[chapter]", "asc"],
        ["includes[]", "scanlation_group"],
      ]);
    const first = await http.getJson(feedUrl(0), API_HEADERS);
    const data = objectsOpt(get(first, "data"));
    if (data === null) return [];
    const chapters = data.map(parseChapter).filter((c): c is ChapterInput => c !== undefined);
    // The first answer gives the total and the page size: fetch the rest together (at most 50 pages,
    // so a bogus total can't fan out forever).
    const step = data.length;
    const rawTotal = numOf(first, "total");
    const total = rawTotal !== undefined && Number.isInteger(rawTotal) ? rawTotal : 0;
    if (step > 0 && step < total) {
      const urls: string[] = [];
      for (let k = 1; k < 50 && k * step < total; k++) urls.push(feedUrl(k * step));
      const results = await settleChunked(
        urls.map((u) => () => http.getJson(u, API_HEADERS)),
        PAGE_FETCH_LIMIT,
      );
      for (const r of results) {
        const json = unwrap(r);
        for (const c of objectsOpt(get(json, "data")) ?? []) {
          const parsed = parseChapter(c);
          if (parsed !== undefined) chapters.push(parsed);
        }
      }
    }
    return chapters;
  }

  return {
    sortOrders: [
      "UPDATED",
      "UPDATED_ASC",
      "POPULARITY",
      "POPULARITY_ASC",
      "NEWEST",
      "NEWEST_ASC",
      "ALPHABETICAL",
      "ALPHABETICAL_DESC",
      "RATING",
      "RATING_ASC",
      "RELEVANCE",
    ],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isYearSupported: true,
      isOriginalLocaleSupported: true,
      isAuthorSupported: true,
      availableStates: STATES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      announceImageHeaders();
      // The API filters by author id: resolve the name first; an unknown name matches nothing.
      let author: string | undefined;
      const name = filter.author?.trim();
      if (name) {
        author = await authorId(name);
        if (author === undefined) return [];
      }
      const url = listUrl(offset, order, filter, author);
      if (url === null) return [];
      const json = await http.getJson(url, API_HEADERS);
      const data = objectsOpt(get(json, "data"));
      if (data === null) throw errors.parse("Invalid MangaDex list response");
      const domain = siteDomain();
      return data.map((m) => parseManga(m, domain)).filter((m): m is MangaInput => m !== undefined);
    },

    async getDetails(manga) {
      announceImageHeaders();
      const mangaId = manga.url;
      const url = `https://${API_DOMAIN}/manga/${mangaId}?includes[]=cover_art&includes[]=author&includes[]=tag`;
      const [detailsResult, chaptersResult] = await settleAll<unknown>([
        http.getJson(url, API_HEADERS),
        fetchAllChapters(mangaId),
      ]);
      const json = unwrap(detailsResult as NonNullable<typeof detailsResult>);
      const data = get(json, "data");
      if (!isObject(data)) throw errors.parse("Invalid MangaDex details response");
      const attributes = get(data, "attributes");
      const attrs: JsonObject = isObject(attributes) ? attributes : {};
      const relationships = objectsOpt(get(data, "relationships")) ?? [];

      const altTitle = localizedStringList(get(attrs, "altTitles"));
      const isNsfw = strOf(attrs, "contentRating") === "pornographic";
      const coverUrl = extractCoverUrl(mangaId, relationships);
      const status = strOf(attrs, "status");
      const chapters = unwrap(chaptersResult as NonNullable<typeof chaptersResult>) as ChapterInput[];
      return {
        url: manga.url,
        title: manga.title,
        altTitle: altTitle ?? null,
        publicUrl: `https://${siteDomain()}/title/${mangaId}`,
        isNsfw,
        coverUrl: coverUrl ?? null,
        largeCoverUrl: coverUrl ?? null,
        tags: tagsOf(attrs),
        state: status === undefined ? null : text.stateFromLabel(status),
        author: nameOf("author", relationships) ?? null,
        description: localizedString(get(attrs, "description")) ?? null,
        chapters,
      };
    },

    async getPages(chapter) {
      announceImageHeaders();
      const json = await http.getJson(`https://${API_DOMAIN}/at-home/server/${chapter.url}`, API_HEADERS);
      const baseUrl = strOf(json, "baseUrl");
      const chapterData = get(json, "chapter");
      const hash = isObject(chapterData) ? strOf(chapterData, "hash") : undefined;
      const rawFiles = isObject(chapterData) ? get(chapterData, "data") : undefined;
      const files =
        Array.isArray(rawFiles) && rawFiles.every((f): f is string => typeof f === "string") ? rawFiles : undefined;
      if (baseUrl === undefined || hash === undefined || files === undefined) {
        throw errors.parse(`Invalid at-home response for chapter ${chapter.url}`);
      }
      // Page ids hash the chapter id and the position, not the (per-session) server url.
      return files.map((filename, index) => ({ id: `${chapter.url}/${index}`, url: `${baseUrl}/data/${hash}/${filename}` }));
    },

    async getFilterOptions(): Promise<FilterOptions> {
      const json = await http.getJson(`https://${API_DOMAIN}/manga/tag`, API_HEADERS);
      const data = objectsOpt(get(json, "data"));
      if (data === null) return { availableTags: [] };
      const tags = data.map(tagOf).filter((t): t is Tag => t !== undefined);
      tags.sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
      for (const [key, title] of DEMOGRAPHICS) {
        tags.push({ id: `${DEMOGRAPHIC_PREFIX}${key}`, title: `${title} (demographic)` });
      }
      return { availableTags: tags, availableLocales: LOCALES, availableStates: STATES };
    },
  };
});
