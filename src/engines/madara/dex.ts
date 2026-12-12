/**
 * madaradex.org's CDN (`cdn.madaradex.org`) serves pages only with the cookies its chapter page
 * earns: the page's script passes a Cloudflare Turnstile check, then posts `mdx_image_auth_refresh`,
 * which sets the access cookies and `mdx_ready` (`<version>.<unix expiry>`). The user completes that
 * check in the host's site-check view, which copies the site's cookies into the jar the script and
 * the image loader both use.
 */
import {
  cookies,
  errors,
  html,
  http,
  log,
  signals,
  siteCheck,
  text,
  type Chapter,
  type ContentType,
  type Document,
  type FilterCapabilities,
  type ListFilter,
  type MangaState,
  type PageInput,
  type SortOrder,
  type SourceContext,
  type Tag,
} from "hondana";
import { AsyncMutex } from "../../lib/async";
import { asciiLower } from "../../lib/text";
import { hostOf, urlEncode } from "../../lib/url";

/** Even with access, the CDN answers 403 unless the request carries a browser's image headers. */
const IMAGE_HEADERS: Record<string, string> = {
  Accept: "image/webp,image/avif,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5",
  "Accept-Language": "en-US,en;q=0.9",
  "Sec-Fetch-Dest": "image",
  "Sec-Fetch-Mode": "no-cors",
  "Sec-Fetch-Site": "same-site",
};

const READY_COOKIE = "mdx_ready";

/** Access counts as usable while it has more than this long left (ms). */
const RENEW_MARGIN = 30_000;
/** Another chapter asked for this soon after a grant is the reader preloading the next one (ms). */
const PREFETCH_WINDOW = 20_000;
/** A dismissed or failed check isn't put straight back up for every page that loads (ms). */
const RETRY_AFTER_FAILURE = 60_000;

const FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** The site's own catalogue (`/all/`): see `listUrl`. */
export const DEX_SORT_ORDERS: SortOrder[] = [
  "UPDATED",
  "POPULARITY",
  "NEWEST",
  "NEWEST_ASC",
  "ALPHABETICAL",
  "ALPHABETICAL_DESC",
  "RATING",
  "RELEVANCE",
];
export const DEX_STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
export const DEX_CONTENT_TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA", "OTHER"];

export const DEX_CAPABILITIES: FilterCapabilities = {
  isSearchSupported: true,
  isSearchWithFiltersSupported: true,
  isMultipleTagsSupported: true,
  isTagsExcludeSupported: true,
  isAuthorSupported: true,
  availableStates: DEX_STATES,
  availableContentTypes: DEX_CONTENT_TYPES,
};

/** Genres from the filter form: `genre_state[<term id>]` selects, labelled with the name. */
export function genres(doc: Document): Tag[] {
  const out: Tag[] = [];
  for (const select of doc.select("#mdxr-filters select[name^=genre_state]")) {
    const name = select.attr("name");
    if (!name.startsWith("genre_state[") || !name.endsWith("]")) continue;
    const id = name.slice("genre_state[".length, name.length - 1);
    const title = select.parent()?.ownText() ?? "";
    if (title === "") continue;
    out.push({ id, title: text.titleCase(title) });
  }
  return out;
}

const isDigits = (s: string) => /^\d*$/.test(s);

/** Tags taken from a details page carry the genre's slug, the form only its id: match by name. */
function genreIds(tags: Tag[], form: Tag[]): string[] {
  const ids: string[] = [];
  for (const t of tags) {
    if (isDigits(t.id)) {
      ids.push(t.id);
      continue;
    }
    const found = form.find(
      (g) => asciiLower(g.title) === asciiLower(t.title) || asciiLower(g.title) === asciiLower(t.id),
    );
    if (found) ids.push(found.id);
  }
  return ids;
}

export interface DexSession {
  genreForm(): Promise<Tag[]>;
  pages(chapter: Chapter): Promise<PageInput[]>;
  ensure(retryingRecentFailure: boolean): Promise<boolean>;
  listUrl(page: number, order: SortOrder, filter: ListFilter): Promise<string>;
}

export function createDexSession(
  ctx: SourceContext,
  genericPages: (chapter: Chapter) => Promise<PageInput[]>,
): DexSession {
  const state = {
    failedAt: null as number | null,
    /** Where the check runs: a page URL is a CDN file, which has no check of its own. */
    chapterUrl: null as string | null,
    /** The chapter the current access was earned on (access covers only that chapter's images). */
    earnedFor: null as string | null,
    grantedAt: null as number | null,
    /** Bumped by every finished check, so callers that waited on it share its result. */
    generation: 0,
    lastResult: false,
  };
  /** One check at a time: the host shows one at a time. */
  const checkTurn = new AsyncMutex();
  /** The `/all/` filter form's genres, which every filtered page by genre name needs. */
  let genreFormCache: Tag[] | null = null;

  async function genreForm(): Promise<Tag[]> {
    if (genreFormCache !== null) return genreFormCache;
    const url = `https://${ctx.domain()}/all/`;
    const doc = html.parse(await http.getText(url), url);
    const form = genres(doc);
    // An empty form isn't kept.
    if (form.length > 0) genreFormCache = form;
    return form;
  }

  /** The access cookie's expiry (epoch ms): `<version>.<unix expiry>`; the version has changed (5 → 6) without the meaning changing. */
  function expiry(): number | undefined {
    const value = cookies(`https://${ctx.domain()}/`)[READY_COOKIE];
    if (value === undefined) return undefined;
    const dot = value.indexOf(".");
    if (dot < 0) return undefined;
    const version = value.slice(0, dot);
    const seconds = value.slice(dot + 1);
    if (version === "" || !/^\d+$/.test(version)) return undefined;
    if (!FLOAT.test(seconds)) return undefined;
    const n = Number(seconds);
    return Number.isFinite(n) && n >= 0 ? n * 1000 : undefined;
  }

  function isValid(): boolean {
    const e = expiry();
    return e !== undefined && e > Date.now() + RENEW_MARGIN;
  }

  /** One site check for `url`; true when fresh access landed in the jar. */
  async function check(url: string): Promise<boolean> {
    // Hand back whatever value is there now, so the check waits for a newly issued one.
    const current = cookies(`https://${ctx.domain()}/`)[READY_COOKIE];
    let grant: { token: string; userAgent: string | null } | null = null;
    try {
      grant = await siteCheck({
        url,
        storageKey: `cookie:${READY_COOKIE}`,
        prompt: "Complete the site's check to load this chapter's pages.",
        // The image loader sends its own UA, so the access is earned with it.
        useImageUserAgent: true,
        cookieDomains: [ctx.domain()],
        refused: current ?? null,
        silent: false,
      });
    } catch (_) {
      grant = null;
    }
    const passed = grant !== null && isValid();
    if (grant !== null && !passed) {
      log.warn(`check passed but ${READY_COOKIE} isn't valid in the jar (token ${JSON.stringify(grant.token)})`);
    }
    return passed;
  }

  /** `newChapter`: access held for another chapter doesn't count. */
  async function ensureWith(retryingRecentFailure: boolean, newChapter: boolean): Promise<boolean> {
    if (!newChapter && isValid()) return true;
    const generation = state.generation;
    const release = await checkTurn.lock();
    try {
      {
        const sameChapter = state.earnedFor !== null && state.earnedFor === state.chapterUrl;
        if (state.generation !== generation && (!newChapter || sameChapter)) {
          // A check finished while this caller waited: share its outcome.
          return state.lastResult || isValid();
        }
      }
      if (!newChapter && isValid()) return true;
      let url: string;
      {
        if (newChapter && state.earnedFor !== null && state.earnedFor === state.chapterUrl && isValid()) return true;
        if (!retryingRecentFailure && state.failedAt !== null && Date.now() - state.failedAt < RETRY_AFTER_FAILURE) {
          return false;
        }
        if (state.chapterUrl === null) return false;
        url = state.chapterUrl;
      }
      // Visible only: since scheme 6 (Nov 2026) the site starts its Turnstile check only from a real
      // tap on its "Load chapter" button, so a hidden page can't renew access.
      log.info("madaradex image access expired — asking for the site's check");
      const passed = await check(url);
      log.info(`madaradex image access ${passed ? "granted" : "not granted"}`);
      state.failedAt = passed ? null : Date.now();
      if (passed) {
        state.earnedFor = url;
        state.grantedAt = Date.now();
      }
      state.generation += 1;
      state.lastResult = passed;
      return passed;
    } finally {
      release();
    }
  }

  /** Opening a chapter is the user's own action, so a recently dismissed check is offered again. */
  async function pages(chapter: Chapter): Promise<PageInput[]> {
    const url = ctx.absoluteUrl(chapter.url);
    const elsewhere = state.earnedFor !== null && state.earnedFor !== url;
    const prefetch = elsewhere && state.grantedAt !== null && Date.now() - state.grantedAt < PREFETCH_WINDOW;
    let otherChapter: boolean;
    if (prefetch) {
      // Don't move the access (or the check) away from the chapter being read.
      otherChapter = false;
    } else {
      state.chapterUrl = url;
      otherChapter = state.earnedFor !== url;
    }
    if (!(await ensureWith(true, otherChapter))) {
      throw errors.unsupported("MadaraDex asks for a quick check before showing pages. Open the chapter again to do it.");
    }
    const found = await genericPages(chapter);
    const hosts = new Set<string>();
    for (const p of found) {
      const h = hostOf(p.url);
      if (h !== "") hosts.add(h);
    }
    for (const host of hosts) signals.imageHeaders(host, IMAGE_HEADERS);
    return found;
  }

  async function listUrl(page: number, order: SortOrder, filter: ListFilter): Promise<string> {
    let url = `https://${ctx.domain()}/all/`;
    if (page > 0) url += `page/${page + 1}/`;
    url += "?mdxr_index=1";
    const allNumeric = [...filter.tags, ...filter.tagsExclude].every((t) => isDigits(t.id));
    const form = allNumeric ? [] : await genreForm();
    for (const id of genreIds(filter.tags, form)) url += `&genre_state%5B${id}%5D=include`;
    for (const id of genreIds(filter.tagsExclude, form)) url += `&genre_state%5B${id}%5D=exclude`;
    const query = filter.query?.trim() ?? "";
    if (query !== "") url += `&q=${urlEncode(query)}`;
    const author = filter.author?.trim() ?? "";
    if (author !== "") url += `&author_q=${urlEncode(author)}`;
    const state = filter.states[0];
    if (state !== undefined) {
      const slug =
        state === "ONGOING" ? "on-going" : state === "FINISHED" ? "end" : state === "PAUSED" ? "on-hold" : "canceled";
      url += `&status=${slug}`;
    }
    const kind = filter.contentTypes[0];
    if (kind !== undefined) {
      const label = kind === "MANGA" ? "Manga" : kind === "MANHWA" ? "Manhwa" : kind === "MANHUA" ? "Manhua" : "Other";
      url += `&type=${label}`;
    }
    let key: string | null;
    switch (order) {
      case "POPULARITY":
        key = "views";
        break;
      case "NEWEST":
        key = "new";
        break;
      case "NEWEST_ASC":
        key = "oldest";
        break;
      case "ALPHABETICAL":
        key = "az";
        break;
      case "ALPHABETICAL_DESC":
        key = "za";
        break;
      case "RATING":
        key = "rating";
        break;
      case "RELEVANCE":
        key = query !== "" ? null : "latest";
        break;
      default:
        key = "latest";
    }
    if (key !== null) url += `&order=${key}`;
    return url;
  }

  return {
    genreForm,
    pages,
    listUrl,
    ensure: (retrying) => ensureWith(retrying, false),
  };
}
