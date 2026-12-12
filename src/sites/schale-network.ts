import {
  defineSource,
  errors,
  http,
  siteCheck,
  signals,
  storage,
  type ChapterInput,
  type ContentType,
  type ListFilter,
  type MangaInput,
  type SortOrder,
  type Tag,
} from "hondana";
import { noImages } from "../lib/chapters";
import { arrOf, get, intOf } from "../lib/json";
import { capitalized, cmpStr, trimSpaces, uniqueBy } from "../lib/text";
import { hostOf, toAbsoluteUrl, urlEncode } from "../lib/url";

/**
 * SchaleNetwork (niyaniya.moe): a JSON API. Reading needs the site's `crt` token, issued after a check
 * the user completes in the host's site-check view; it's kept until the API refuses it.
 */

const API = "https://api.schale.network";
/** The site keeps the token in localStorage under this key. */
const TOKEN_KEY = "clearance";
/** Persisted in the host's storage. */
const STORED_TOKEN_KEY = "hondana.schale.crt";
/** The API holds the token to the user agent that earned it. */
const STORED_AGENT_KEY = "hondana.schale.ua";
const PAGE_SIZE = 40;
/** Categories: Manga, and Other for doujinshi and illustrations. */
const TYPES: ContentType[] = ["MANGA", "OTHER"];
const CAT_MANGA = 1 << 1;
const CAT_OTHER = (1 << 2) | (1 << 3);

/**
 * The gallery's one chapter had the id `uid("schale-<gallery>")` (stored ids depend on it), so its url
 * carries that prefix: the host derives a chapter's id from its url. Bare "<id>/<key>" urls from older
 * saves are accepted too.
 */
const CHAPTER_PREFIX = "schale-";

export default defineSource((ctx) => {
  function headers(): Record<string, string> {
    const domain = ctx.domain();
    const out: Record<string, string> = {
      Origin: `https://${domain}`,
      Referer: `https://${domain}/`,
      Accept: "application/json",
    };
    const agent = storage.get(STORED_AGENT_KEY);
    if (agent !== null) out["User-Agent"] = agent;
    return out;
  }

  const getJson = (url: string) => http.getJson(url, headers());

  async function pagesWith(galleryUrl: string, token: string): Promise<{ url: string }[]> {
    const domain = ctx.domain();
    const response = await http.post(`${API}/books/detail/${galleryUrl}?crt=${urlEncode(token)}`, "", headers());
    const detail = response.json();
    const qualities = get(detail, "data");
    const usable = (q: string) => {
      const entry = get(qualities, q);
      return intOf(get(entry, "id")) !== undefined && typeof get(entry, "key") === "string";
    };
    const quality = ["1280", "1600", "980", "780", "0"].find(usable);
    if (quality === undefined) throw noImages(galleryUrl, domain);
    const selected = get(qualities, quality);
    const id = intOf(selected, "id") ?? 0;
    const key = (get(selected, "key") as string | undefined) ?? "";
    const info = await getJson(`${API}/books/data/${galleryUrl}/${id}/${key}/${quality}?crt=${urlEncode(token)}`);
    const base = get(info, "base");
    if (typeof base !== "string") throw noImages(galleryUrl, domain);
    const imageHost = hostOf(base);
    if (imageHost !== "") signals.imageHeaders(imageHost, { Origin: `https://${ctx.domain()}` });
    const pages = arrOf(info, "entries")
      .map((e) => get(e, "path"))
      .filter((p): p is string => typeof p === "string")
      .map((path) => ({ url: `${base}${path}` }));
    if (pages.length === 0) throw noImages(galleryUrl, domain);
    return pages;
  }

  async function accessToken(galleryUrl: string, rejected: string | null): Promise<string> {
    if (rejected !== null && storage.get(STORED_TOKEN_KEY) === rejected) storage.set(STORED_TOKEN_KEY, null);
    const stored = storage.get(STORED_TOKEN_KEY);
    if (stored !== null && stored !== "") return stored;
    const domain = ctx.domain();
    const request = (silent: boolean) => ({
      url: `https://${domain}/g/${galleryUrl}/read/1`,
      storageKey: TOKEN_KEY,
      prompt: "Complete the site's check to read. The app keeps the access the site gives you.",
      useImageUserAgent: false,
      cookieDomains: ["schale.network", domain],
      refused: rejected,
      silent,
    });
    // Out of sight first; the sheet only when the check wants a tap.
    const grant = (await siteCheck(request(true))) ?? (await siteCheck(request(false)));
    const token = grant === null ? null : grant.token.replace(/^[" ]+|[" ]+$/g, "");
    if (token === null || token === "" || token === rejected) {
      throw errors.unsupported("SchaleNetwork asks for a quick check before reading. Open the chapter again to do it.");
    }
    storage.set(STORED_TOKEN_KEY, token);
    if (grant?.userAgent) storage.set(STORED_AGENT_KEY, grant.userAgent);
    return token;
  }

  return {
    sortOrders: ["POPULARITY", "UPDATED", "ALPHABETICAL_DESC"] as SortOrder[],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isAuthorSupported: true,
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter: ListFilter) {
      const terms = [`language:"^english$"`];
      const title = trimSpaces(filter.query ?? "");
      if (title !== "") terms.push(`title:"${title.replace(/"/g, "")}"`);
      // `tag:` matches a name in any content namespace; terms are ANDed, `-` negates.
      for (const tag of filter.tags) terms.push(`tag:"^${tag.id.replace(/"/g, "")}$"`);
      for (const tag of filter.tagsExclude) terms.push(`-tag:"^${tag.id.replace(/"/g, "")}$"`);
      const author = trimSpaces(filter.author ?? "");
      if (author !== "") terms.push(`artist:"${author.replace(/"/g, "")}"`);
      let url = `${API}/books?page=${Math.floor(offset / PAGE_SIZE) + 1}&s=${urlEncode(terms.join(" "))}`;
      if (order === "POPULARITY") url += "&sort=8";
      else if (order === "ALPHABETICAL_DESC") url += "&sort=2";
      // A bitmask of 1 << category.
      let cat = 0;
      for (const t of filter.contentTypes) {
        if (t === "MANGA") cat |= CAT_MANGA;
        else if (t === "OTHER") cat |= CAT_OTHER;
      }
      if (cat !== 0) url += `&cat=${cat}`;
      const root = await getJson(url);
      const domain = ctx.domain();
      const out: MangaInput[] = [];
      for (const entry of arrOf(root, "entries")) {
        const id = intOf(entry, "id");
        const key = get(entry, "key");
        const title = get(entry, "title");
        if (id === undefined || typeof key !== "string" || typeof title !== "string" || title === "") continue;
        const path = `${id}/${key}`;
        const thumb = get(get(entry, "thumbnail"), "path");
        out.push({
          url: path,
          title,
          publicUrl: `https://${domain}/g/${path}`,
          isNsfw: true,
          coverUrl: typeof thumb === "string" ? thumb : null,
          state: "FINISHED",
        });
      }
      return out;
    },

    async getFilterOptions() {
      // Content tags across namespaces (general, male, female, mixed); a name can repeat.
      const root = await getJson(`${API}/books/tags`);
      const names: string[] = [];
      if (Array.isArray(root)) {
        for (const t of root) {
          const name = get(t, "name");
          if (typeof name === "string") names.push(name);
        }
      }
      const tags: Tag[] = uniqueBy(names, (n) => n).map((name) => ({ id: name, title: capitalized(name) }));
      tags.sort((a, b) => cmpStr(a.title.toLowerCase(), b.title.toLowerCase()));
      return { availableTags: tags, availableContentTypes: TYPES };
    },

    async getDetails(manga) {
      const root = await getJson(`${API}/books/detail/${manga.url}`);
      const tags = arrOf(root, "tags");
      const names = (namespace: number): string[] => {
        const out: string[] = [];
        for (const t of tags) {
          const ns = intOf(t, "namespace") ?? 0;
          const name = get(t, "name");
          if (ns === namespace && typeof name === "string") out.push(name);
        }
        return out;
      };
      // Namespaces: 1 artist, 2 circle, 3 parody, 0/8/9/10/12 content tags, 11 language.
      const circles = names(2);
      const people = circles.length === 0 ? names(1) : circles;
      const genre: Tag[] = [];
      for (const t of tags) {
        const ns = intOf(t, "namespace") ?? 0;
        const name = get(t, "name");
        if (typeof name !== "string") continue;
        if ([0, 3, 8, 9, 10, 12].includes(ns)) genre.push({ id: name, title: capitalized(name) });
      }
      const thumbnails = get(root, "thumbnails");
      const thumbBase = get(thumbnails, "base");
      const thumbMain = get(get(thumbnails, "main"), "path");
      const cover = typeof thumbBase === "string" && typeof thumbMain === "string" ? `${thumbBase}${thumbMain}` : null;
      const pageCount = arrOf(thumbnails, "entries").length;
      const updated = get(root, "updated_at");
      const created = get(root, "created_at");
      const millis = typeof updated === "number" ? updated : typeof created === "number" ? created : null;
      const chapter: ChapterInput = {
        url: `${CHAPTER_PREFIX}${manga.url}`,
        name: pageCount > 0 ? `Gallery (${pageCount} pages)` : "Gallery",
        number: 1,
        uploadDate: millis === null ? 0 : Math.trunc(millis),
      };
      const parodies = names(3);
      const rootTitle = get(root, "title");
      const out: MangaInput = {
        url: manga.url,
        title: typeof rootTitle === "string" && rootTitle.trim() !== "" ? rootTitle.trim() : manga.title,
        isNsfw: true,
        state: "FINISHED",
        author: people.length > 0 ? people.map(capitalized).join(", ") : null,
        chapters: [chapter],
        description: parodies.length > 0 ? `Parodies: ${parodies.map(capitalized).join(", ")}` : null,
        largeCoverUrl: cover,
      };
      if (!manga.coverUrl && cover !== null) out.coverUrl = cover;
      if (genre.length > 0) out.tags = uniqueBy(genre, (t) => t.id);
      return out;
    },

    async getPages(chapter) {
      const galleryUrl = chapter.url.startsWith(CHAPTER_PREFIX) ? chapter.url.slice(CHAPTER_PREFIX.length) : chapter.url;
      const token = await accessToken(galleryUrl, null);
      try {
        return await pagesWith(galleryUrl, token);
      } catch (e) {
        const status = errors.httpStatus(e);
        if (status !== 401 && status !== 403) throw e;
        const fresh = await accessToken(galleryUrl, token);
        return await pagesWith(galleryUrl, fresh);
      }
    },
  };
});
