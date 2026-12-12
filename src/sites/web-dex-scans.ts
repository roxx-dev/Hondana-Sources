import {
  crypto,
  defineSource,
  dates,
  errors,
  http,
  text,
  type ChapterInput,
  type ContentType,
  type Manga,
  type MangaInput,
  type MangaState,
  type PageInput,
  type SortOrder,
  type Tag,
} from "hondana";
import { get, isObject, numOf, strOf, type JsonObject } from "../lib/json";
import { formatNumber, trimSpaces, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

/**
 * WebDexScans. Reads the site's Supabase database directly (its pages are behind Cloudflare, the
 * database isn't), with the public "anon" key taken from the site's own scripts. Paid chapters
 * wait for `free_at`.
 */

const PAGE_SIZE = 24;
/** PostgREST's cap. */
const MAX_ROWS = 1000;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED"];
const TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA"];

const typeKey = (t: ContentType): string | undefined =>
  t === "MANGA" ? "manga" : t === "MANHWA" ? "manhwa" : t === "MANHUA" ? "manhua" : undefined;

const statusKey = (s: MangaState): string | undefined =>
  s === "ONGOING" ? "ongoing" : s === "FINISHED" ? "completed" : s === "PAUSED" ? "hiatus" : undefined;

interface Endpoint {
  base: string;
  key: string;
}

const SCRIPT = /\/_next\/static\/chunks\/[A-Za-z0-9_.~-]+\.js/g;
const API_BASE = /https:\/\/apidb\.[A-Za-z0-9.-]+/;
const JWT = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

/** Only the public read-only key will do. */
function isAnonKey(jwt: string): boolean {
  const parts = jwt.split(".");
  if (parts.length !== 3) return false;
  let payload = parts[1]!.replace(/-/g, "+").replace(/_/g, "/");
  payload += "=".repeat((4 - (payload.length % 4)) % 4);
  const data = crypto.base64Decode(payload);
  if (data === null) return false;
  try {
    return strOf(JSON.parse(crypto.utf8Decode(data)), "role") === "anon";
  } catch {
    return false;
  }
}

/** WordPress-era paths go straight to the CDN, skipping the Cloudflare-checked site. */
function assetUrl(raw: string, domain: string): string | undefined {
  if (raw === "") return undefined;
  const prefix = "/wp-content/uploads/";
  if (raw.startsWith(prefix)) return `https://cdn.${domain}/${raw.slice(prefix.length)}`;
  return toAbsoluteUrl(raw, domain);
}

function parseFloatStrict(s: string): number | undefined {
  return /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s) ? Number(s) : undefined;
}

function dateOf(value: unknown): number {
  return typeof value === "string" ? dates.parseIso(value) : 0;
}

/** A JSON array whose every element is an object; anything else is no rows. */
function intoObjects(v: unknown): JsonObject[] {
  return Array.isArray(v) && v.every(isObject) ? (v as JsonObject[]) : [];
}

export default defineSource((ctx) => {
  // Dropped when the database rejects the key, so the next call re-reads it.
  let cached: Endpoint | null = null;

  async function endpoint(): Promise<Endpoint> {
    if (cached) return cached;
    const domain = ctx.domain();
    const home = await http.getText(`https://${domain}/`);
    const scripts = uniqueBy(home.match(SCRIPT) ?? [], (s) => s);
    for (const script of scripts) {
      let js: string;
      try {
        js = await http.getText(`https://${domain}${script}`);
      } catch {
        continue;
      }
      const base = API_BASE.exec(js)?.[0];
      if (base === undefined) continue;
      const key = (js.match(JWT) ?? []).find(isAnonKey);
      if (key === undefined) continue;
      cached = { base: `${base}/rest/v1`, key };
      return cached;
    }
    throw errors.unsupported("WebDexScans changed how its site reaches its library, so the app can't read it right now.");
  }

  async function rows(table: string, query: string[]): Promise<JsonObject[]> {
    const api = await endpoint();
    const url = `${api.base}/${table}?${query.join("&")}`;
    try {
      const v = await http.getJson(url, {
        apikey: api.key,
        Authorization: `Bearer ${api.key}`,
        Accept: "application/json",
      });
      return intoObjects(v);
    } catch (e) {
      if (errors.httpStatus(e) === 401) {
        cached = null;
        throw errors.unsupported("WebDexScans refused the request. Try again.");
      }
      throw e;
    }
  }

  function tag(row: unknown): Tag | undefined {
    const id = strOf(row, "slug");
    const title = strOf(row, "name");
    return id === undefined || title === undefined ? undefined : { id, title };
  }

  function mangaFrom(row: JsonObject, base: Manga | undefined, domain: string): MangaInput | undefined {
    const slug = strOf(row, "slug");
    if (slug === undefined || slug === "") return undefined;
    const rawTitle = strOf(row, "title");
    const title = rawTitle === undefined ? "" : text.decodeHtmlEntities(rawTitle);
    if (title === "") return undefined;
    const url = `/series/${slug}`;
    const genres = Array.isArray(row.genres) ? row.genres : [];
    const tags = uniqueBy(
      genres.map(tag).filter((t): t is Tag => t !== undefined),
      (t) => t.id,
    );
    const people = uniqueBy(
      ["author", "artist"].map((k) => strOf(row, k)).filter((s): s is string => s !== undefined && s !== ""),
      (s) => s,
    );
    const ratingRaw = numOf(row, "rating") ?? (strOf(row, "rating") === undefined ? undefined : parseFloatStrict(strOf(row, "rating")!));
    const alt = strOf(row, "alternative_titles");
    const cover = strOf(row, "cover_url");
    const status = strOf(row, "status");
    const descRaw = strOf(row, "description");
    const description = descRaw === undefined ? "" : text.stripHtml(descRaw);
    return {
      url,
      title,
      altTitle: alt !== undefined && alt !== "" ? alt : (base?.altTitle ?? null),
      publicUrl: `https://${domain}${url}`,
      rating: ratingRaw !== undefined ? Math.fround(ratingRaw / 10) : (base?.rating ?? -1),
      coverUrl: (cover === undefined ? undefined : assetUrl(cover, domain)) ?? base?.coverUrl ?? null,
      tags: tags.length === 0 ? (base?.tags ?? []) : tags,
      state: (status === undefined ? null : text.stateFromLabel(status)) ?? base?.state ?? null,
      author: people.length === 0 ? (base?.author ?? null) : people.join(", "),
      description: description !== "" ? description : (base?.description ?? null),
    };
  }

  return {
    sortOrders: ["POPULARITY", "UPDATED", "NEWEST", "RATING", "ALPHABETICAL"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order: SortOrder, filter) {
      const first = filter.tags[0];
      const query: string[] =
        first !== undefined
          ? ["select=id,title,slug,cover_url,genres!inner(slug)", `genres.slug=eq.${urlEncode(first.id)}`]
          : ["select=id,title,slug,cover_url"];
      const q = filter.query === undefined || filter.query === null ? "" : trimSpaces(filter.query);
      if (q !== "") query.push(`title=ilike.*${urlEncode(q.replace(/\*/g, " "))}*`);
      const type = filter.contentTypes.map(typeKey).find((t) => t !== undefined);
      if (type !== undefined) query.push(`type=eq.${type}`);
      const status = filter.states.map(statusKey).find((s) => s !== undefined);
      query.push(status !== undefined ? `status=eq.${status}` : "status=neq.draft");
      query.push(
        order === "POPULARITY"
          ? "order=view_count.desc"
          : order === "RATING"
            ? "order=rating.desc.nullslast"
            : order === "ALPHABETICAL"
              ? "order=title.asc"
              : order === "NEWEST"
                ? "order=created_at.desc"
                : "order=updated_at.desc",
      );
      query.push(`offset=${offset}`, `limit=${PAGE_SIZE}`);
      const found = await rows("series", query);
      const domain = ctx.domain();
      return found.map((r) => mangaFrom(r, undefined, domain)).filter((m): m is MangaInput => m !== undefined);
    },

    async getDetails(manga) {
      const parts = manga.url.split("/").filter((s) => s !== "");
      const slug = parts[parts.length - 1] ?? "";
      const series = (await rows("series", [`slug=eq.${urlEncode(slug)}`, "select=*,genres(name,slug)"]))[0];
      const id = series === undefined ? undefined : strOf(series, "id");
      if (series === undefined || id === undefined) throw errors.notFound(manga.publicUrl);

      const entries: JsonObject[] = [];
      for (;;) {
        const batch = await rows("chapters", [
          `series_id=eq.${id}`,
          "select=id,chapter_number,title,slug,created_at,is_premium,free_at",
          "order=chapter_number.asc",
          `offset=${entries.length}`,
          `limit=${MAX_ROWS}`,
        ]);
        entries.push(...batch);
        if (batch.length !== MAX_ROWS) break;
      }

      const now = Date.now();
      const chapters: ChapterInput[] = [];
      for (const entry of entries) {
        const chapterId = strOf(entry, "id");
        if (chapterId === undefined) continue;
        if (get(entry, "is_premium") === true) {
          const free = dateOf(get(entry, "free_at"));
          if (free === 0 || free > now) continue;
        }
        const number = Math.fround(numOf(entry, "chapter_number") ?? 0);
        const rawName = strOf(entry, "title");
        const name = rawName === undefined ? "" : trimSpaces(rawName);
        chapters.push({
          url: chapterId,
          name: `Chapter ${formatNumber(number)}` + (name !== "" ? ` – ${name}` : ""),
          number,
          uploadDate: dateOf(get(entry, "created_at")),
        });
      }

      const details = mangaFrom(series, manga, ctx.domain()) ?? { url: manga.url, title: manga.title };
      return { ...details, chapters, largeCoverUrl: details.coverUrl ?? null };
    },

    async getPages(chapter) {
      const found = await rows("pages", [
        `chapter_id=eq.${chapter.url}`,
        "select=image_url,page_number",
        "order=page_number.asc",
      ]);
      const domain = ctx.domain();
      const pages: PageInput[] = [];
      for (const r of found) {
        const raw = strOf(r, "image_url");
        const url = raw === undefined ? undefined : assetUrl(raw, domain);
        if (url !== undefined) pages.push({ url });
      }
      if (pages.length === 0) throw errors.unsupported("This chapter is paid on WebDexScans and isn't free yet.");
      return pages;
    },

    async getFilterOptions() {
      // Most listed genres have no series: the inner join keeps the ones in use.
      const found = await rows("genres", [
        "select=name,slug,series_genres!inner(series_id)",
        "series_genres.limit=1",
        "order=name.asc",
      ]);
      return {
        availableTags: found.map(tag).filter((t): t is Tag => t !== undefined),
        availableStates: STATES,
        availableContentTypes: TYPES,
      };
    },
  };
});
