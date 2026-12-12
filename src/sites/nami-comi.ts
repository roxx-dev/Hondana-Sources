import {
  dates,
  defineSource,
  errors,
  http,
  text,
  type ChapterInput,
  type ContentType,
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
import { urlEncode } from "../lib/url";

/**
 * NamiComi: an official platform with a MangaDex-shaped API; paid chapters (`/gating/check`)
 * are left out.
 */

const API = "https://api.namicomi.com";
const API_DOMAIN = "api.namicomi.com";
const SITE_DOMAIN = "namicomi.com";
const UPLOADS = "https://uploads.namicomi.com";
const LANGUAGE = "en";
const PAGE_SIZE = 24;
const CHAPTER_BATCH = 200;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
const TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA", "COMICS"];
/** Original languages that have English-available titles. */
const LOCALES = ["en", "ja", "ko", "fr", "de", "it", "pl", "pt-BR", "ru", "id", "th", "ar"];

function statusKey(state: MangaState): string | undefined {
  switch (state) {
    case "ONGOING":
      return "ongoing";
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
      return "manwha"; // sic
    case "MANHUA":
      return "manhua";
    case "COMICS":
      return "comic";
    default:
      return undefined;
  }
}

function objects(v: unknown): JsonObject[] {
  return Array.isArray(v) && v.every(isObject) ? (v as JsonObject[]) : [];
}

/** A `{lang: text}` map (English, else any value, trimmed and non-empty) or a plain string. */
function localized(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isObject(value) || !Object.values(value).every((v) => typeof v === "string")) {
    // A plain string passes untrimmed, even empty.
    return typeof value === "string" ? value : undefined;
  }
  // Otherwise the first language alphabetically.
  const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const picked = get(value, LANGUAGE) ?? (keys[0] === undefined ? undefined : value[keys[0]]);
  if (typeof picked !== "string") return undefined;
  const t = picked.trim();
  return t === "" ? undefined : t;
}

function listUrl(offset: number, order: SortOrder, filter: ListFilter): string {
  let url =
    `${API}/title/search?availableTranslatedLanguages[]=${LANGUAGE}&hasAvailableChapters=true` +
    `&limit=${PAGE_SIZE}&offset=${offset}&includes[]=cover_art`;
  switch (order) {
    case "NEWEST":
      url += "&order[publishedAt]=desc";
      break;
    case "NEWEST_ASC":
      url += "&order[publishedAt]=asc";
      break;
    case "UPDATED":
      url += "&order[latestUploadedChapter]=desc";
      break;
    case "UPDATED_ASC":
      url += "&order[latestUploadedChapter]=asc";
      break;
    case "RATING":
      url += "&order[rating]=desc";
      break;
    case "RATING_ASC":
      url += "&order[rating]=asc";
      break;
    case "POPULARITY_ASC":
      url += "&order[views]=asc";
      break;
    default:
      url += "&order[views]=desc";
  }
  const query = filter.query?.trim();
  if (query) url += `&title=${urlEncode(query)}`;
  // Included tags must all match; excluded ones exclude on any match.
  for (const tag of filter.tags) url += `&includedTags[]=${urlEncode(tag.id)}`;
  for (const tag of filter.tagsExclude) url += `&excludedTags[]=${urlEncode(tag.id)}`;
  for (const s of filter.states) {
    const key = statusKey(s);
    if (key !== undefined) url += `&publicationStatuses[]=${key}`;
  }
  for (const t of filter.contentTypes) {
    const key = typeKey(t);
    if (key !== undefined) url += `&types[]=${key}`;
  }
  if (filter.year !== undefined && filter.year !== null && filter.year > 0) url += `&year=${filter.year}`;
  const locale = filter.locale?.trim();
  if (locale) url += `&originalLanguages[]=${urlEncode(locale.toLowerCase())}`;
  return url;
}

/** An object of booleans only; `undefined` otherwise. */
function boolMap(v: unknown): Record<string, boolean> | undefined {
  if (!isObject(v)) return undefined;
  const out: Record<string, boolean> = {};
  for (const [k, x] of Object.entries(v)) {
    if (typeof x !== "boolean") return undefined;
    out[k] = x;
  }
  return out;
}

export default defineSource((ctx) => {
  /** The site's own domain, not the catalogue's API host. */
  const siteDomain = (): string => {
    const d = ctx.domain();
    return d === API_DOMAIN ? SITE_DOMAIN : d;
  };
  const referer = (): string => `https://${siteDomain()}/`;

  const getJson = (url: string): Promise<unknown> =>
    http.getJson(url, { Referer: referer(), Accept: "application/json" });

  function mangaFrom(json: unknown, domain: string): MangaInput | undefined {
    const id = strOf(json, "id");
    if (id === undefined) return undefined;
    const attributes = get(json, "attributes");
    if (!isObject(attributes)) return undefined;
    const title = localized(get(attributes, "title"));
    if (title === undefined) return undefined;
    const relationships = objects(get(json, "relationships"));

    const covers = relationships
      .filter((r) => strOf(r, "type") === "cover_art")
      .map((r) => get(r, "attributes"))
      .filter(isObject);
    const cover = (covers.find((c) => strOf(c, "locale") === LANGUAGE) ?? covers[0]);
    const coverFile = cover === undefined ? undefined : strOf(cover, "fileName");

    const tags: Tag[] = [];
    for (const rel of relationships) {
      const type = strOf(rel, "type");
      if (type === undefined || !type.endsWith("tag")) continue;
      const tagId = strOf(rel, "id");
      if (tagId === undefined) continue;
      const relAttrs = get(rel, "attributes");
      const name = localized(isObject(relAttrs) ? get(relAttrs, "name") : undefined);
      if (name === undefined) continue;
      tags.push({ id: tagId, title: name });
    }
    const organization = relationships.find((r) => strOf(r, "type") === "organization");
    const rating = strOf(attributes, "contentRating");
    const publicationStatus = strOf(attributes, "publicationStatus");
    return {
      url: `/title/${id}`,
      title,
      publicUrl: `https://${domain}/${LANGUAGE}/title/${id}`,
      isNsfw: rating !== undefined ? rating !== "safe" : false,
      coverUrl: coverFile === undefined ? null : `${UPLOADS}/covers/${id}/${coverFile}.512.jpg`,
      tags: uniqueBy(tags, (t) => t.id),
      state: publicationStatus === undefined ? null : text.stateFromLabel(publicationStatus),
      author: organization === undefined ? null : (strOf(get(organization, "attributes"), "name") ?? null),
      description: localized(get(attributes, "description")) ?? null,
      largeCoverUrl: coverFile === undefined ? null : `${UPLOADS}/covers/${id}/${coverFile}`,
    };
  }

  /** Chapters open without an account; empty on failure, so nothing is hidden on a guess. */
  async function accessMap(ids: string[]): Promise<Map<string, boolean>> {
    const tasks: (() => Promise<Record<string, boolean> | undefined>)[] = [];
    for (let i = 0; i < ids.length; i += CHAPTER_BATCH) {
      const chunk = ids.slice(i, i + CHAPTER_BATCH);
      tasks.push(async () => {
        try {
          const response = await http.request({
            url: `${API}/gating/check`,
            method: "POST",
            headers: { Origin: API, Referer: referer(), Accept: "application/json" },
            body: { json: { entities: chunk.map((id) => ({ entityId: id, entityType: "chapter" })) } },
          });
          const json = response.json();
          return boolMap(get(get(get(json, "data"), "attributes"), "map"));
        } catch {
          return undefined;
        }
      });
    }
    // A failed batch just leaves its chapters unchecked.
    const results = await settleChunked(tasks, PAGE_FETCH_LIMIT);
    const map = new Map<string, boolean>();
    for (const r of results) {
      if (!r.ok || r.value === undefined) continue;
      for (const [k, v] of Object.entries(r.value)) map.set(k, v);
    }
    return map;
  }

  return {
    sortOrders: [
      "POPULARITY",
      "POPULARITY_ASC",
      "UPDATED",
      "UPDATED_ASC",
      "NEWEST",
      "NEWEST_ASC",
      "RATING",
      "RATING_ASC",
    ],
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

    async getList(offset, order, filter) {
      const root = await getJson(listUrl(offset, order, filter));
      const domain = siteDomain();
      return objects(get(root, "data"))
        .map((m) => mangaFrom(m, domain))
        .filter((m): m is MangaInput => m !== undefined);
    },

    async getDetails(manga) {
      const segments = manga.url.split("/");
      const titleId = segments[segments.length - 1] ?? "";
      const detailUrl =
        `${API}/title/${titleId}?includes[]=cover_art&includes[]=organization` +
        `&includes[]=tag&includes[]=primary_tag&includes[]=secondary_tag`;
      const pageUrl = (offset: number) =>
        `${API}/chapter?titleId=${titleId}&translatedLanguages[]=${LANGUAGE}` +
        `&limit=${CHAPTER_BATCH}&offset=${offset}&order[volume]=asc&order[chapter]=asc`;
      const [detailResult, firstResult] = await settleAll<unknown>([getJson(detailUrl), getJson(pageUrl(0))]);
      const detailRoot = unwrap(detailResult as NonNullable<typeof detailResult>);
      const dataNode = get(detailRoot, "data");
      const d = isObject(dataNode) ? mangaFrom(dataNode, siteDomain()) : undefined;
      const first = unwrap(firstResult as NonNullable<typeof firstResult>);
      const entries = [...objects(get(first, "data"))];
      // The first answer gives the total and the batch size: fetch the rest together.
      const step = entries.length;
      const metaTotal = numOf(get(first, "meta"), "total");
      const total = metaTotal !== undefined && Number.isInteger(metaTotal) ? Math.max(metaTotal, 0) : 0;
      if (step > 0 && step < total) {
        const urls: string[] = [];
        for (let k = 1; k < 100 && k * step < total; k++) urls.push(pageUrl(k * step));
        const results = await settleChunked(
          urls.map((u) => () => getJson(u)),
          PAGE_FETCH_LIMIT,
        );
        for (const r of results) entries.push(...objects(get(unwrap(r), "data")));
      }

      const ids = entries.map((e) => strOf(e, "id")).filter((id): id is string => id !== undefined);
      const accessible = await accessMap(ids);
      const chapters: ChapterInput[] = [];
      entries.forEach((entry, index) => {
        const id = strOf(entry, "id");
        if (id === undefined) return;
        if (accessible.get(id) === false) return;
        const attributes = get(entry, "attributes");
        if (!isObject(attributes)) return;
        const chapterLabel = strOf(attributes, "chapter");
        const number = (chapterLabel === undefined ? undefined : parseF32(chapterLabel)) ?? index + 1;
        const volumeLabel = strOf(attributes, "volume");
        const volume = (volumeLabel === undefined ? undefined : parseInt32(volumeLabel)) ?? 0;
        const name = strOf(attributes, "name")?.trim();
        const dateValue = Object.prototype.hasOwnProperty.call(attributes, "publishAt")
          ? attributes["publishAt"]
          : attributes["createdAt"];
        const date = typeof dateValue === "string" ? dates.parseIsoStrict(dateValue, false) : 0;
        chapters.push({
          url: id,
          name: `Chapter ${formatNumber(number)}` + (name ? ` – ${name}` : ""),
          number,
          volume,
          uploadDate: date,
        });
      });

      return {
        url: manga.url,
        title: d?.title ?? manga.title,
        ...(d !== undefined ? { isNsfw: d.isNsfw } : {}),
        ...(d?.coverUrl ? { coverUrl: d.coverUrl } : {}),
        ...(d !== undefined && d.tags !== undefined && d.tags.length > 0 ? { tags: d.tags } : {}),
        ...(d?.state ? { state: d.state } : {}),
        ...(d?.author ? { author: d.author } : {}),
        chapters,
        ...(d?.description ? { description: d.description } : {}),
        ...(d?.largeCoverUrl ? { largeCoverUrl: d.largeCoverUrl } : {}),
      };
    },

    async getPages(chapter) {
      let root: unknown;
      try {
        root = await getJson(`${API}/images/chapter/${chapter.url}?newQualities=true`);
      } catch (e) {
        const code = errors.httpStatus(e);
        if (code === 402 || code === 403) throw errors.unsupported("This chapter needs a NamiComi subscription.");
        throw e;
      }
      const data = get(root, "data");
      const base = isObject(data) ? strOf(data, "baseUrl") : undefined;
      const hash = isObject(data) ? strOf(data, "hash") : undefined;
      if (base === undefined || hash === undefined) return [];
      return objects(isObject(data) ? get(data, "source") : undefined)
        .map((s) => strOf(s, "filename"))
        .filter((f): f is string => f !== undefined)
        .map((f) => ({ url: `${base}/chapter/${chapter.url}/${hash}/source/${f}` }));
    },

    async getFilterOptions(): Promise<FilterOptions> {
      const root = await getJson(`${API}/title/tags`);
      const tags: Tag[] = [];
      for (const t of objects(get(root, "data"))) {
        const id = strOf(t, "id");
        if (id === undefined) continue;
        const title = localized(get(get(t, "attributes"), "name"));
        if (title === undefined) continue;
        tags.push({ id, title });
      }
      const key = (t: Tag) => t.title.toLowerCase();
      tags.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
      return { availableTags: tags, availableLocales: LOCALES, availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
