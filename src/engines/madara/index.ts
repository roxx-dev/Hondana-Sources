/**
 * Madara, the WordPress "wp-manga" theme behind dozens of scanlation sites. Per-site settings come
 * from the catalogue entry's `params` (see `readSettings`); `variant` selects the two sites with
 * their own routes: "dex" (madaradex.org) and "zin" (zinmanga.net).
 */
import {
  crypto,
  defineSource,
  errors,
  html,
  http,
  log,
  signals,
  dates,
  text,
  type Chapter,
  type ChapterInput,
  type Document,
  type Element,
  type FilterCapabilities,
  type FilterOptions,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type Page,
  type PageInput,
  type SortOrder,
  type SourceContext,
  type Tag,
} from "hondana";
import { errorKind } from "../../lib/errors";
import { isObject } from "../../lib/json";
import { parseF32, parseUsize, sliceBetween, uniqueBy } from "../../lib/text";
import { urlEncode } from "../../lib/url";
import { DEX_CAPABILITIES, DEX_CONTENT_TYPES, DEX_SORT_ORDERS, DEX_STATES, createDexSession } from "./dex";
import { ZIN_STATES, loadChapters as loadZinChapters, zinStatusSlug } from "./zinmanga";

const SELECT_STATE =
  "div.post-content_item:contains(Status), div.post-content_item:contains(Statut), " +
  "div.post-content_item:contains(Estado), div.post-content_item:contains(Stato), " +
  "div.post-content_item:contains(Durum), div.post-content_item:contains(Статус)";
const SELECT_ALT = ".post-content_item:contains(Alt) .summary-content";
const SELECT_CHAPTER = "li.wp-manga-chapter";
const SELECT_DATE = "span.chapter-release-date i";
/** Its absence means the chapter list loads separately. */
const SELECT_TEST_ASYNC = "div.listing-chapters_wrap";
const SELECT_REQUIRED_LOGIN = ".content-blocked, .login-required";
const DEFAULT_DESC =
  "div.description-summary div.summary__content, " +
  "div.summary_content div.post-content_item > h5 + div, div.summary_content div.manga-excerpt, " +
  "div.post-content div.manga-summary, div.post-content div.desc, div.c-page__content div.summary__content";

const MBK_BASE = /MBK_BASE\s*=\s*"([^"]+)"/;
const MBK_TOKEN = /MBK_TOKEN\s*=\s*"([^"]+)"/;

/** Statuses admin-ajax answers when it is switched off for a host. */
const AJAX_DISABLED_CODES = [400, 404, 405];

const ALL_STATES: MangaState[] = ["ONGOING", "FINISHED", "ABANDONED", "PAUSED", "UPCOMING"];

const CARD_SELECTORS = [
  "div.row.c-tabs-item__content",
  "div.page-item-detail",
  // Same card as an <article> (hentai4free.net).
  "article.page-item-detail",
  "article.aqua-manga-card",
  // Plain `?s=` search results.
  "div.c-blog_item",
  // hentai4free.net tag pages; their "featured" rail repeats on every page, so only the grid.
  "article.h4f-genre-card--grid",
  // madaradex.org's own theme.
  "article.mdxr-card",
  // The "madara-ember" child theme (manhwatoon.com).
  "article.mt-card",
];

/** What a catalogue entry's `params` can set (all optional). */
interface Settings {
  pageSize: number;
  dateFormat: string;
  tagPrefix: string;
  listUrl: string;
  stylePage: string;
  selectPage: string;
  selectDesc: string;
  selectGenre: string;
  selectBodyPage: string;
  postReq: boolean;
  withoutAjax: boolean;
  plainListing: boolean;
  /** The "mbk" child theme (manhwa-raw.com): token search, genres only on genre pages, "Finished" as the `fin` tag. */
  mbkTheme: boolean;
  /** Image hosts that serve the same files: when a page fails on one, the others are tried. */
  mirrorHosts: string[];
  variant: "" | "dex" | "zin";
}

function readSettings(params: Readonly<Record<string, unknown>>): Settings {
  const str = (k: string, d: string): string => (typeof params[k] === "string" ? (params[k] as string) : d);
  const bool = (k: string): boolean => params[k] === true;
  const mirrors = params["mirrorHosts"];
  const variant = params["variant"];
  return {
    pageSize: typeof params["pageSize"] === "number" ? (params["pageSize"] as number) : 12,
    dateFormat: str("dateFormat", "MMMM d, yyyy"),
    tagPrefix: str("tagPrefix", "manga-genre/"),
    listUrl: str("listUrl", "manga/"),
    stylePage: str("stylePage", "?style=list"),
    selectPage: str("selectPage", "div.page-break"),
    selectDesc: str("selectDesc", DEFAULT_DESC),
    selectGenre: str("selectGenre", "div.genres-content a"),
    selectBodyPage: str("selectBodyPage", "div.main-col-inner div.reading-content"),
    postReq: bool("postReq"),
    withoutAjax: bool("withoutAjax"),
    plainListing: bool("plainListing"),
    mbkTheme: bool("mbkTheme"),
    mirrorHosts: Array.isArray(mirrors) ? mirrors.filter((h): h is string => typeof h === "string") : [],
    variant: variant === "dex" || variant === "zin" ? variant : "",
  };
}

// ----------------------------------------------------------------------------------------------
// Small helpers

const nonEmpty = (s: string): string | undefined => (s === "" ? undefined : s);
const textOpt = (e: Element | null | undefined): string | undefined => (e ? nonEmpty(e.text()) : undefined);
const ownTextOpt = (e: Element | null | undefined): string | undefined => (e ? nonEmpty(e.ownText()) : undefined);
const attrOpt = (e: Element | null | undefined, name: string): string | undefined =>
  e ? nonEmpty(e.attr(name)) : undefined;

/** The slug in a `?genre=<slug>` link. */
function genreQuery(href: string): string | undefined {
  const q = href.indexOf("?");
  if (q < 0) return undefined;
  for (const pair of href.slice(q + 1).split(/[&;]/)) {
    if (pair.startsWith("genre=")) return pair.slice("genre=".length);
  }
  return undefined;
}

/** `href` + `suffix`; a `?query` suffix joins an existing query with `&`. */
function appendQuery(suffix: string, href: string): string {
  if (suffix.startsWith("?") && href.includes("?")) return `${href}&${suffix.slice(1)}`;
  return `${href}${suffix}`;
}

function orderBy(order: SortOrder): string | undefined {
  switch (order) {
    case "POPULARITY":
      return "views";
    case "UPDATED":
      return "latest";
    case "NEWEST":
      return "new-manga";
    case "ALPHABETICAL":
      return "alphabet";
    case "RATING":
      return "rating";
    default:
      return undefined;
  }
}

function statusSlug(state: MangaState): string {
  switch (state) {
    case "ONGOING":
      return "on-going";
    case "FINISHED":
      return "end";
    case "ABANDONED":
      return "canceled";
    case "PAUSED":
      return "on-hold";
    default:
      return "upcoming";
  }
}

/** A JSON-ish array of URLs: strip brackets, escapes and quotes, then split. */
function pageUrlsFromDecrypted(decrypted: string): string[] {
  return decrypted
    .replace(/[\[\]\\"]/g, "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/** A novel chapter's prose: the `<p>` texts, or the whole text; `undefined` below 200 characters. */
function chapterParagraphs(root: Element): string[] | undefined {
  let paragraphs = root.select("p").map((p) => nonEmpty(p.text())).filter((t): t is string => t !== undefined);
  if (paragraphs.length === 0) {
    const whole = nonEmpty(root.text());
    if (whole !== undefined) paragraphs = [whole];
  }
  const total = paragraphs.reduce((n, p) => n + Array.from(p).length, 0);
  return total >= 200 ? paragraphs : undefined;
}

/** Whether `filter` is the empty filter (Rust `ListFilter::default()`). */
function isDefaultFilter(f: ListFilter): boolean {
  return (
    f.query == null &&
    f.tags.length === 0 &&
    f.tagsExclude.length === 0 &&
    f.locale == null &&
    f.states.length === 0 &&
    f.contentTypes.length === 0 &&
    f.year == null &&
    f.author == null
  );
}

const EMPTY_FILTER: ListFilter = { tags: [], tagsExclude: [], states: [], contentTypes: [] };

/** A chapter `<li>`, read out into plain values. */
interface ChapterRow {
  href?: string;
  pText?: string;
  ownText?: string;
  dateTitle?: string;
  dateText?: string;
}

/** What the page says about loading more chapters. */
interface MoreChapters {
  readMore?: { mangaId: string; offset?: number; total?: number };
  nextPage?: string;
}

interface LoadedPage {
  html: string;
  url: string;
}

export default defineSource((ctx: SourceContext) => {
  const s = readSettings(ctx.params);
  const isDex = s.variant === "dex";
  const isZin = s.variant === "zin";

  /** Hosts whose admin-ajax is switched off; they use static listing pages from then on. */
  const ajaxDisabled = new Set<string>();
  /** The mbk theme's search `[MBK_BASE, MBK_TOKEN]`, read from the home page once and again when a search with it fails. */
  let mbkSearch: [string, string] | null = null;

  /** Tells the host which image hosts stand in for each other. */
  function announceMirrors(): void {
    for (const host of s.mirrorHosts) {
      const replacements = s.mirrorHosts.filter((h) => h !== host).map((h) => `https://${h}/`);
      signals.imageFallback(`https://${host}/`, replacements);
    }
  }

  const states = (): MangaState[] => {
    if (s.plainListing) return [];
    if (s.mbkTheme) return ["FINISHED"];
    if (isZin) return ZIN_STATES;
    return ALL_STATES;
  };

  // --------------------------------------------------------------------------------------------
  // List

  /** The mbk theme's search base and token, from the home page's script; `cached` says it wasn't read just now. */
  async function mbkSearchToken(domain: string): Promise<{ pair: [string, string]; cached: boolean }> {
    if (mbkSearch !== null) return { pair: mbkSearch, cached: true };
    const body = await http.getText(`https://${domain}/`);
    const base = MBK_BASE.exec(body)?.[1];
    const token = MBK_TOKEN.exec(body)?.[1];
    if (base === undefined || token === undefined) {
      throw errors.parse(`${domain}: no search token on the home page`);
    }
    mbkSearch = [base, token];
    return { pair: mbkSearch, cached: false };
  }

  /** Search, "Finished" or a genre for the mbk theme; `url` is undefined for the plain listing (admin-ajax). */
  async function mbkListUrl(page: number, filter: ListFilter): Promise<{ url?: string; cached: boolean }> {
    const domain = ctx.domain();
    const pagePath = page > 0 ? `page/${page + 1}/` : "";
    const query = filter.query?.trim() ?? "";
    if (query !== "") {
      // The site's own form: `MBK_BASE + MBK_TOKEN + "/" + slug + "/"`, the token read from a page.
      const { pair, cached } = await mbkSearchToken(domain);
      const slug = query
        .toLowerCase()
        .split(/[^\p{Alphabetic}\p{N}]+/u)
        .filter((w) => w !== "")
        .join("-");
      return { url: `${pair[0]}${pair[1]}/${slug}/${pagePath}`, cached };
    }
    if (filter.states.includes("FINISHED")) {
      return { url: `https://${domain}/manga-tag/fin/${pagePath}`, cached: false };
    }
    const tag = filter.tags[0];
    if (tag !== undefined) return { url: `https://${domain}/${s.tagPrefix}${tag.id}/${pagePath}`, cached: false };
    return { cached: false };
  }

  /** A 404 past page 1 is the end of the catalogue. */
  async function getUnlessPastEnd(url: string, page: number): Promise<string | null> {
    try {
      return await http.getText(url);
    } catch (e) {
      if (errors.httpStatus(e) === 404 && page > 0) {
        log.info(`page ${page + 1} is 404 host=${ctx.domain()} — end of catalogue`);
        return null;
      }
      throw e;
    }
  }

  async function listPage(url: string, page: number): Promise<MangaInput[]> {
    const body = await getUnlessPastEnd(url, page);
    return body === null ? [] : parseMangaList(html.parse(body, url));
  }

  async function staticList(page: number, order: SortOrder, filter: ListFilter): Promise<LoadedPage | null> {
    const url = staticListUrl(page, order, filter);
    const body = await getUnlessPastEnd(url, page);
    return body === null ? null : { html: body, url };
  }

  function staticListUrl(page: number, order: SortOrder, filter: ListFilter): string {
    // The plain listing can't filter; the search page takes genres and statuses too.
    const hasQuery = filter.query != null && filter.query !== "";
    const hasAuthor = filter.author != null && filter.author.trim() !== "";
    if (hasQuery || hasAuthor || filter.tags.length > 0 || filter.states.length > 0 || filter.year != null) {
      return searchUrl(page, order, filter);
    }
    let url = `https://${ctx.domain()}/${s.listUrl}`;
    if (page > 0) url += `page/${page + 1}/`;
    const o = orderBy(order);
    if (o !== undefined) url += `?m_orderby=${o}`;
    return url;
  }

  function plainListUrl(page: number, order: SortOrder, filter: ListFilter): string {
    const domain = ctx.domain();
    const pagePath = page > 0 ? `page/${page + 1}/` : "";
    const o = order === "RELEVANCE" ? undefined : orderBy(order);
    const query = filter.query?.trim() ?? "";
    if (query !== "") {
      // Search only with words: an empty `?s=` is a 400 there.
      return `https://${domain}/${pagePath}?s=${urlEncode(query)}` + (o !== undefined ? `&m_orderby=${o}` : "");
    }
    const tag = filter.tags[0];
    if (tag !== undefined) return `https://${domain}/${s.tagPrefix}${tag.id}/${pagePath}`;
    return `https://${domain}/${s.listUrl}${pagePath}` + (o !== undefined ? `?m_orderby=${o}` : "");
  }

  function searchUrl(page: number, order: SortOrder, filter: ListFilter): string {
    let url = `https://${ctx.domain()}`;
    if (page > 0) url += `/page/${page + 1}`;
    url += `/?s=${urlEncode(filter.query ?? "")}&post_type=wp-manga`;
    for (const tag of filter.tags) url += `&genre[]=${tag.id}`;
    for (const state of filter.states) {
      const slug = isZin ? zinStatusSlug(state) : statusSlug(state);
      if (slug !== undefined) url += `&status[]=${slug}`;
    }
    if (filter.year != null) url += `&release=${filter.year}`;
    if (filter.author != null && filter.author !== "") {
      url += `&author=${filter.author.toLowerCase().split(" ").join("-")}`;
    }
    // ZinManga's search page sorts by `orderby`.
    return url + (isZin ? "&orderby=" : "&m_orderby=") + (orderBy(order) ?? "");
  }

  /** Mirrors Madara's `madara_load_more` template. */
  function ajaxPayload(page: number, order: SortOrder, filter: ListFilter): [string, string][] {
    const f: [string, string][] = [
      ["action", "madara_load_more"],
      ["page", String(page)],
      ["template", "madara-core/content/content-search"],
      ["vars[paged]", "1"],
      ["vars[template]", "search"],
      ["vars[meta_query][0][relation]", "AND"],
      ["vars[meta_query][relation]", "AND"],
      ["vars[post_type]", "wp-manga"],
      ["vars[post_status]", "publish"],
      // Otherwise the site's own page size desyncs the offset→page math.
      ["vars[posts_per_page]", String(s.pageSize)],
      ["vars[manga_archives_item_layout]", "default"],
      ["vars[s]", filter.query ?? ""],
    ];
    const push = (k: string, v: string) => f.push([k, v]);
    const genres = (index: number, tags: Tag[], op: string) => {
      if (tags.length === 0) return;
      push(`vars[tax_query][${index}][taxonomy]`, "wp-manga-genre");
      push(`vars[tax_query][${index}][field]`, "slug");
      tags.forEach((tag, i) => push(`vars[tax_query][${index}][terms][${i}]`, tag.id));
      push(`vars[tax_query][${index}][operator]`, op);
    };
    genres(0, filter.tags, "IN");
    genres(1, filter.tagsExclude, "NOT IN");
    if (filter.year != null) {
      push("vars[tax_query][2][taxonomy]", "wp-manga-release");
      push("vars[tax_query][2][field]", "slug");
      push("vars[tax_query][2][terms][]", String(filter.year));
    }
    // Exact name (any case), like the author links on a details page.
    const author = filter.author?.trim() ?? "";
    if (author !== "") {
      push("vars[tax_query][3][taxonomy]", "wp-manga-author");
      push("vars[tax_query][3][field]", "name");
      push("vars[tax_query][3][terms][]", author);
    }
    if (filter.tags.length > 0 || filter.tagsExclude.length > 0 || filter.year != null || author !== "") {
      push("vars[tax_query][relation]", "AND");
    }
    switch (order) {
      case "POPULARITY":
      case "POPULARITY_ASC":
        push("vars[meta_key]", "_wp_manga_views");
        push("vars[orderby]", "meta_value_num");
        push("vars[order]", order === "POPULARITY" ? "desc" : "asc");
        break;
      case "UPDATED":
      case "UPDATED_ASC":
        push("vars[meta_key]", "_latest_update");
        push("vars[orderby]", "meta_value_num");
        push("vars[order]", order === "UPDATED" ? "desc" : "asc");
        break;
      case "NEWEST":
      case "NEWEST_ASC":
        push("vars[orderby]", "date");
        push("vars[order]", order === "NEWEST" ? "desc" : "asc");
        break;
      case "ALPHABETICAL":
      case "ALPHABETICAL_DESC":
        push("vars[orderby]", "post_title");
        push("vars[order]", order === "ALPHABETICAL" ? "asc" : "desc");
        break;
      case "RATING":
      case "RATING_ASC": {
        const dir = order === "RATING" ? "DESC" : "ASC";
        push("vars[meta_query][0][query_avarage_reviews][key]", "_manga_avarage_reviews");
        push("vars[meta_query][0][query_total_reviews][key]", "_manga_total_votes");
        push("vars[orderby][query_avarage_reviews]", dir);
        push("vars[orderby][query_total_reviews]", dir);
        break;
      }
      default:
        push("vars[orderby]", "");
    }
    for (const state of filter.states) {
      push("vars[meta_query][0][0][key]", "_wp_manga_status");
      push("vars[meta_query][0][0][compare]", "IN");
      push("vars[meta_query][0][0][value][]", statusSlug(state));
    }
    return f;
  }

  /** Whether admin-ajax answers an unfiltered first page with nothing. */
  async function ajaxListsNothing(order: SortOrder): Promise<boolean> {
    const url = `https://${ctx.domain()}/wp-admin/admin-ajax.php`;
    try {
      const res = await http.postAjax(url, { form: ajaxPayload(0, order, EMPTY_FILTER) });
      return parseMangaList(html.parse(res.text(), url)).length === 0;
    } catch (_) {
      return true;
    }
  }

  async function searchPageListsNothing(order: SortOrder): Promise<boolean> {
    const url = searchUrl(0, order, EMPTY_FILTER);
    try {
      return parseMangaList(html.parse(await http.getText(url), url)).length === 0;
    } catch (_) {
      return true;
    }
  }

  function makeTag(a: Element): Tag | undefined {
    let href = a.attr("href");
    if (href.endsWith("/")) href = href.slice(0, -1);
    // `…/manga-genre/<slug>` or a `?genre=<slug>` query (aquamanga.io).
    const fromQuery = genreQuery(href);
    const key = fromQuery !== undefined ? fromQuery : href.slice(href.lastIndexOf("/") + 1);
    if (key === "") return undefined;
    const title = a.text();
    if (title === "") return undefined;
    return { id: key, title: text.titleCase(title) };
  }

  function parseMangaList(doc: Document): MangaInput[] {
    let cards: Element[] = [];
    for (const sel of CARD_SELECTORS) {
      const found = doc.select(sel);
      if (found.length > 0) {
        cards = found;
        break;
      }
    }
    const out: MangaInput[] = [];
    for (const div of cards) {
      // The title link: some themes point the cover at the latest chapter (lilymanga.net).
      const a = div.first(".post-title a, h3 a, h4 a, .aqua-manga-card__title a") ?? div.first("a");
      if (a === null) continue;
      const href = attrOpt(a, "href");
      if (href === undefined) continue;
      // Broken JS-template cards in some AJAX responses.
      if (href.replace(/\/+$/, "").endsWith("/undefined") || href.includes("/error-4")) continue;
      const summary = div.first(".tab-summary") ?? div.first(".item-summary");
      const title =
        textOpt(summary?.first("h3, h4")) ??
        textOpt(
          div.first(
            ".manga-name, .post-title, .aqua-manga-card__title, .h4f-genre-card__title, .mdxr-card-copy h3, " +
              ".mt-card-info h3",
          ),
        ) ??
        "";
      const manga: MangaInput = { url: href, title };
      const votes = ownTextOpt(div.first("span.total_votes"));
      const rating = votes === undefined ? undefined : parseF32(votes);
      if (rating !== undefined) manga.rating = Math.fround(rating / 5);
      const tags = summary
        ? summary
            .select(".mg_genres a")
            .map(makeTag)
            .filter((t): t is Tag => t !== undefined)
        : [];
      manga.tags = uniqueBy(tags, (t) => t.id);
      const stateLabel = ownTextOpt(summary?.first(".mg_status")?.first(".summary-content"));
      const badge = div.first(".mt-status-badge");
      const state =
        (stateLabel === undefined ? null : text.stateFromExactLabel(stateLabel)) ??
        // madara-ember cards: "● Ongoing".
        (badge === null ? null : text.stateFromLabel(badge.text()));
      if (state !== null) manga.state = state;
      const author = ownTextOpt(summary?.first(".mg_author, .mg_artists")?.first("a"));
      if (author !== undefined) manga.author = author;
      manga.coverUrl = div.first("img")?.imageSrc() ?? null;
      out.push(manga);
    }
    return out;
  }

  // --------------------------------------------------------------------------------------------
  // Chapters

  function chapterRow(li: Element): ChapterRow {
    const a = li.first("a");
    return {
      href: attrOpt(a, "href"),
      pText: textOpt(a?.first("p")),
      ownText: ownTextOpt(a),
      dateTitle: attrOpt(li.first("a.c-new-tag"), "title"),
      dateText: textOpt(li.first(SELECT_DATE)),
    };
  }

  const chapterRows = (doc: Document): ChapterRow[] => doc.select(SELECT_CHAPTER).map(chapterRow);

  function moreChapters(doc: Document): MoreChapters {
    const button = doc.first(".chapter-readmore[data-manga-id]");
    const next = doc.first("a[rel=next][href*=chapter_page]");
    return {
      readMore: button
        ? {
            mangaId: button.attr("data-manga-id"),
            offset: parseUsize(button.attr("data-offset")),
            total: parseUsize(button.attr("data-total")),
          }
        : undefined,
      nextPage: next ? next.attr("href") : undefined,
    };
  }

  function pageChapterRows(doc: Document): { rows: ChapterRow[]; more: MoreChapters } {
    return { rows: chapterRows(doc), more: moreChapters(doc) };
  }

  /** Rows already on a page, plus "Show more" and paged lists, deduped and in reading order. */
  async function chaptersFromPage(body: string, base: string): Promise<ChapterInput[]> {
    return completeChapters(pageChapterRows(html.parse(body, base)));
  }

  async function completeChapters(onPage: { rows: ChapterRow[]; more: MoreChapters }): Promise<ChapterInput[]> {
    const rows = [...onPage.rows];
    const initial = rows.length;
    rows.push(...(await readMoreChapters(onPage.more.readMore, initial)));
    rows.push(...(await pagedChapters(onPage.more.nextPage)));
    const seen = new Set<string>();
    // Rows without a link stay here; they're dropped when built.
    const kept = rows.filter((r) => {
      if (r.href === undefined) return true;
      if (seen.has(r.href)) return false;
      seen.add(r.href);
      return true;
    });
    kept.reverse();
    return buildChapters(kept);
  }

  /**
   * Some builds (webtoonscan.org, manhwahub.to) list only the newest 12 chapters plus a "Show more"
   * button whose script posts `wp-manga-get-chapters` for the rest, as JSON `{data: {html}}`.
   */
  async function readMoreChapters(button: MoreChapters["readMore"], initial: number): Promise<ChapterRow[]> {
    if (button === undefined) return [];
    const domain = ctx.domain();
    let offset = button.offset ?? initial;
    const total = button.total ?? Number.MAX_SAFE_INTEGER;
    const rows: ChapterRow[] = [];
    for (let i = 0; i < 50; i++) {
      if (offset >= total) break;
      const body = `action=wp-manga-get-chapters&manga_id=${button.mangaId}&offset=${offset}`;
      let response: string;
      try {
        response = (await http.postAjax(`https://${domain}/wp-admin/admin-ajax.php`, body)).text();
      } catch (_) {
        break;
      }
      let fragment: string | undefined;
      try {
        const data = (JSON.parse(response) as { data?: { html?: unknown } } | null)?.data;
        fragment = typeof data?.html === "string" ? data.html : undefined;
      } catch (_) {
        fragment = undefined;
      }
      if (fragment === undefined) break;
      const more = chapterRows(html.parse(fragment, `https://${domain}/`));
      if (more.length === 0) break;
      offset += more.length;
      rows.push(...more);
    }
    if (rows.length > 0) log.info(`show-more chapters host=${domain} +${rows.length}`);
    return rows;
  }

  /** Others page their list instead (madaradex.org: "Page 1 of 2", `?mdxr_chapter_page=2`). */
  async function pagedChapters(first: string | undefined): Promise<ChapterRow[]> {
    const domain = ctx.domain();
    const visited = new Set<string>();
    const rows: ChapterRow[] = [];
    let next = first;
    for (let i = 0; i < 50; i++) {
      let page = next;
      next = undefined;
      if (page === undefined || page === "") break;
      const hash = page.indexOf("#");
      if (hash >= 0) page = page.slice(0, hash);
      if (visited.has(page)) break;
      visited.add(page);
      const url = ctx.absoluteUrl(page);
      let body: string;
      try {
        body = await http.getText(url);
      } catch (_) {
        break;
      }
      const doc = html.parse(body, url);
      const more = chapterRows(doc);
      const moreNext = moreChapters(doc).nextPage;
      if (more.length === 0) break;
      rows.push(...more);
      next = moreNext;
    }
    if (rows.length > 0) log.info(`paged chapters host=${domain} +${rows.length}`);
    return rows;
  }

  async function loadChapters(mangaUrl: string, postId: string | undefined): Promise<ChapterInput[]> {
    const domain = ctx.domain();
    let base = ctx.absoluteUrl(mangaUrl);
    if (base.endsWith("/")) base = base.slice(0, -1);
    if (s.postReq) {
      if (postId !== undefined && postId !== "") {
        const url = `https://${domain}/wp-admin/admin-ajax.php`;
        try {
          const res = await http.postAjax(url, `action=manga_get_chapters&manga=${postId}`);
          const chapters = await chaptersFromPage(res.text(), url);
          if (chapters.length > 0) return chapters;
        } catch (_) {
          // fall through to /ajax/chapters/
        }
      }
      log.info(`postReq chapter endpoint failed/empty host=${domain} — trying /ajax/chapters/`);
    }
    const url = `${base}/ajax/chapters/`;
    try {
      const res = await http.postAjax(url, "");
      return await chaptersFromPage(res.text(), url);
    } catch (_) {
      return [];
    }
  }

  function buildChapters(rows: ChapterRow[]): ChapterInput[] {
    const out: ChapterInput[] = [];
    rows.forEach((row, i) => {
      if (row.href === undefined) return;
      const date = row.dateTitle ?? row.dateText;
      out.push({
        // The id hashes the bare link: the style query is added to the url only.
        id: row.href,
        url: appendQuery(s.stylePage, row.href),
        name: row.pText ?? row.ownText ?? `Chapter ${i + 1}`,
        number: i + 1,
        uploadDate: dates.parseChapterDate(s.dateFormat, date),
      });
    });
    return out;
  }

  // --------------------------------------------------------------------------------------------
  // Pages

  function extractPages(doc: Document): PageInput[] | undefined {
    const root = doc.first(s.selectBodyPage);
    if (root === null) return undefined;
    const wrapped: string[] = [];
    for (const w of root.select(s.selectPage)) {
      for (const img of w.select("img")) {
        const src = img.imageSrc();
        if (src !== null) wrapped.push(src);
      }
    }
    // Unclosed wrappers nest (tritinia.org), so each one re-collects every image below it.
    const unique = uniqueBy(wrapped, (u) => u);
    if (unique.length > 0) return unique.map((u) => ({ url: ctx.absoluteUrl(u) }));
    // No per-page wrappers: take bare reader images, skipping theme furniture.
    const bare: PageInput[] = [];
    for (const img of root.select("img")) {
      const src = img.imageSrc();
      if (src === null) continue;
      const lower = src.toLowerCase();
      if (lower.includes("/themes/") || lower.includes("logo")) continue;
      bare.push({ url: ctx.absoluteUrl(src) });
    }
    return bare;
  }

  /** hentai4free.net's own reader ships its page list as JSON instead of <img> tags. */
  function jsonReaderPages(script: Element): PageInput[] | undefined {
    let v: unknown;
    try {
      v = JSON.parse(script.data());
    } catch (_) {
      return undefined;
    }
    const images = isObject(v) ? v["images"] : undefined;
    if (!Array.isArray(images)) return undefined;
    const out: PageInput[] = [];
    for (const item of images) {
      const src = isObject(item) ? item["src"] : undefined;
      if (typeof src !== "string") continue;
      const trimmed = src.trim();
      if (trimmed !== "") out.push({ url: ctx.absoluteUrl(trimmed) });
    }
    return out;
  }

  /** The "chapter protector": a CryptoJS-encrypted page list with its passphrase in the same script. */
  function decryptProtectedPages(protector: Element): PageInput[] {
    let script: string | undefined;
    const src = protector.attr("src");
    const prefix = "data:text/javascript;base64,";
    if (src.startsWith(prefix)) {
      const bytes = crypto.base64Decode(src.slice(prefix.length));
      script = bytes === null ? undefined : crypto.utf8Decode(bytes);
    }
    if (script === undefined) script = protector.innerHtml();
    const password = sliceBetween(script, "wpmangaprotectornonce='", "';");
    const payload = sliceBetween(script, "chapter_data='", "';");
    if (password === undefined || payload === undefined) {
      throw errors.parse("Could not read chapter protector data");
    }
    let obj: unknown;
    try {
      obj = JSON.parse(payload.split("\\/").join("/"));
    } catch (_) {
      throw errors.parse("Malformed chapter protector payload");
    }
    const ctText = isObject(obj) ? obj["ct"] : undefined;
    const saltHex = isObject(obj) ? obj["s"] : undefined;
    const ct = typeof ctText === "string" ? crypto.base64Decode(ctText) : null;
    const salt = typeof saltHex === "string" ? crypto.hexDecode(saltHex) : null;
    if (ct === null || salt === null) throw errors.parse("Malformed chapter protector payload");
    const decrypted = crypto.decryptSalted(ct, salt, password);
    if (decrypted === null) throw errors.parse("Could not decrypt the chapter page list");
    const urls = pageUrlsFromDecrypted(decrypted);
    if (urls.length === 0) throw errors.parse("Decrypted page list was empty");
    return urls.map((u) => ({ url: ctx.absoluteUrl(u) }));
  }

  async function genericPages(chapter: Chapter): Promise<PageInput[]> {
    const fullUrl = ctx.absoluteUrl(chapter.url);
    const body = await http.getText(fullUrl);
    {
      const doc = html.parse(body, fullUrl);
      const protector = doc.byId("chapter-protector-data");
      if (protector !== null) return decryptProtectedPages(protector);
      // Mixed sites (sleepytranslations.com) list text novels beside comics; Madara marks their reader.
      // Checked before images: a novel chapter can carry an inline picture.
      if (doc.exists(".chapter-type-text")) {
        const reader = doc.first(`${s.selectBodyPage} .text-left`) ?? doc.first(s.selectBodyPage) ?? doc.first(".reading-content");
        const paragraphs = reader === null ? undefined : chapterParagraphs(reader);
        if (paragraphs !== undefined) throw errors.textChapter(paragraphs);
        // Comic chapters posted with the text template: the pages are <img>s in a paragraph
        // (manhuaplus.com, manhwaden.com).
        const images: PageInput[] = [];
        if (reader !== null) {
          for (const img of reader.select("img")) {
            const src = img.imageSrc();
            if (src !== null) images.push({ url: ctx.absoluteUrl(src) });
          }
        }
        if (images.length > 0) return images;
        throw errors.pagesUnavailable(
          "This title is a text novel, and this chapter’s text couldn’t be read. Comic titles from this source still work.",
        );
      }
      // Pages first: a login marker can belong to the comment box of a readable chapter (zinmanga.net).
      const pages = extractPages(doc);
      if (pages !== undefined && pages.length > 0) return pages;
      // hentai4free.net's own reader ships its page list as JSON instead of <img> tags.
      const reader = doc.byId("h4f-r2-data");
      const jsonPages = reader === null ? undefined : jsonReaderPages(reader);
      if (jsonPages !== undefined && jsonPages.length > 0) return jsonPages;
      if (doc.exists(SELECT_REQUIRED_LOGIN)) throw errors.authRequired();
    }
    let rendered: Document | null = null;
    try {
      rendered = await http.renderedHtml(fullUrl);
    } catch (_) {
      rendered = null;
    }
    if (rendered !== null) {
      const pages = extractPages(rendered);
      if (pages !== undefined && pages.length > 0) return pages;
    }
    throw errors.parse(`No images found for ${fullUrl}`);
  }

  const dex = isDex ? createDexSession(ctx, genericPages) : null;

  // --------------------------------------------------------------------------------------------
  // Filter options

  /** The genre slug in a tag link: `…/<prefix><slug>/` (minus any cache-busting query) or `?genre=<slug>`. */
  function tagKey(href: string): string | undefined {
    const q = href.indexOf("?");
    let path = q < 0 ? href : href.slice(0, q);
    if (path.endsWith("/")) path = path.slice(0, -1);
    const fromPath = path.split(s.tagPrefix)[1];
    const key = fromPath !== undefined ? fromPath : genreQuery(href);
    return key === undefined || key === "" ? undefined : key;
  }

  function listingTags(doc: Document): Tag[] {
    const items: Element[] = [];
    const menu = doc.first("header ul.second-menu");
    if (menu !== null) items.push(...menu.select("li"));
    const wrap = doc.first("div.genres_wrap ul.list-unstyled");
    if (wrap !== null) items.push(...wrap.select("li"));
    const anchors: Element[] = [];
    for (const li of items) {
      const a = li.first("a");
      if (a !== null) anchors.push(a);
    }
    // The "madara-ember" catalogue's genre strip (manhwatoon.com) lists every genre.
    anchors.push(...doc.select("div.mt-genre-scroll a"));
    // aquamanga.io's catalogue: a strip of `/manga/?genre=<slug>` pills.
    anchors.push(...doc.select("div.aqua-genre-pills a[href*='genre=']"));
    // Themes without (full) genre menus still link their tags (hentai4free.net).
    if (anchors.length < 10) anchors.push(...doc.select(`a[href*='/${s.tagPrefix}']`));
    // The genres widget counts titles; it lists empty genres too, which only lead to empty lists.
    const seen = new Set<string>();
    for (const a of anchors) {
      const count = a.first("span.count");
      if (count !== null && count.text().replace(/^[\s()]+|[\s()]+$/g, "") === "0") {
        const key = tagKey(a.attr("href"));
        if (key !== undefined) seen.add(key);
      }
    }
    const out: Tag[] = [];
    for (const a of anchors) {
      const key = tagKey(a.attr("href"));
      if (key === undefined) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      const title = ownTextOpt(a) ?? textOpt(a.first(".menu-image-title"));
      if (title === undefined) continue;
      out.push({ id: key, title: text.titleCase(title) });
    }
    return out;
  }

  async function fetchAvailableTags(): Promise<Tag[]> {
    // The mbk theme shows its genre block only on genre pages.
    const page = s.mbkTheme ? "manga-genre/romance/" : s.listUrl;
    const url = `https://${ctx.domain()}/${page}`;
    const tags = listingTags(html.parse(await http.getText(url), url));
    if (tags.length >= 10 || s.plainListing) return tags;
    // Few or no genre links on the catalogue (sleepytranslations.com, hentaixyuri.com): the search
    // form lists them all.
    const searchPage = `https://${ctx.domain()}/?s=&post_type=wp-manga`;
    let doc: Document;
    try {
      doc = html.parse(await http.getText(searchPage), searchPage);
    } catch (_) {
      return tags;
    }
    const seen = new Set<string>();
    const form: Tag[] = [];
    for (const div of doc.select("form.search-advanced-form div.checkbox")) {
      const id = attrOpt(div.first("input[name='genre[]']"), "value");
      if (id === undefined) continue;
      const title = textOpt(div.first("label"));
      if (title === undefined) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      form.push({ id, title: text.titleCase(title) });
    }
    return form.length > tags.length ? form : tags;
  }

  // --------------------------------------------------------------------------------------------
  // The source

  const sortOrders: SortOrder[] = isDex
    ? DEX_SORT_ORDERS
    : s.mbkTheme
      ? // Its catalogue ignores every order but the newest updates (admin-ajax and the page alike).
        ["UPDATED"]
      : s.withoutAjax || s.plainListing
        ? ["UPDATED", "POPULARITY", "NEWEST", "ALPHABETICAL", "RATING", "RELEVANCE"]
        : [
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
          ];

  const filterCapabilities: FilterCapabilities = s.plainListing
    ? // A tag page lists one tag; it can't add a search, statuses or a year.
      { isSearchSupported: true }
    : isDex
      ? DEX_CAPABILITIES
      : s.mbkTheme
        ? // Search, one genre page or the "fin" tag page: each on its own.
          { isSearchSupported: true, availableStates: states() }
        : {
            isSearchSupported: true,
            isSearchWithFiltersSupported: true,
            isMultipleTagsSupported: true,
            // The search page has no "exclude".
            isTagsExcludeSupported: !s.withoutAjax,
            isYearSupported: true,
            isAuthorSupported: true,
            availableStates: states(),
          };

  return {
    sortOrders,
    filterCapabilities,
    listPageSize: s.pageSize,

    async getList(offset: number, order: SortOrder, filter: ListFilter): Promise<MangaInput[]> {
      const page = Math.floor(offset / s.pageSize);
      const domain = ctx.domain();
      let url: string | undefined;
      let cachedToken = false;
      if (dex !== null) {
        url = await dex.listUrl(page, order, filter);
      } else if (s.mbkTheme) {
        ({ url, cached: cachedToken } = await mbkListUrl(page, filter));
      } else if (s.plainListing) {
        url = plainListUrl(page, order, filter);
      }
      if (url !== undefined) {
        let items: MangaInput[] | undefined;
        let failure: { error: unknown } | undefined;
        try {
          items = await listPage(url, page);
        } catch (e) {
          failure = { error: e };
        }
        if (cachedToken && !(items !== undefined && items.length > 0)) {
          // The search token may have rotated: read it again and retry once.
          mbkSearch = null;
          const retry = await mbkListUrl(page, filter);
          if (retry.url !== undefined) return listPage(retry.url, page);
        }
        if (failure !== undefined) throw failure.error;
        return items ?? [];
      }

      let doc: LoadedPage | null;
      if (s.withoutAjax) {
        const searchPage = searchUrl(page, order, filter);
        const body = await getUnlessPastEnd(searchPage, page);
        doc = body === null ? null : { html: body, url: searchPage };
      } else if (ajaxDisabled.has(domain)) {
        doc = await staticList(page, order, filter);
      } else {
        const ajaxUrl = `https://${domain}/wp-admin/admin-ajax.php`;
        try {
          const res = await http.postAjax(ajaxUrl, { form: ajaxPayload(page, order, filter) });
          doc = { html: res.text(), url: ajaxUrl };
        } catch (e) {
          const status = errors.httpStatus(e);
          if (status !== null && AJAX_DISABLED_CODES.includes(status)) {
            log.info(`admin-ajax disabled (${status}) host=${domain} — using static listing pages`);
            ajaxDisabled.add(domain);
            doc = await staticList(page, order, filter);
          } else if (errorKind(e) === "firewallBlocked") {
            // Some sites firewall admin-ajax for non-browsers while their pages only need the bot
            // check: lift the host cooldown that block set, then list from the pages.
            log.info(`admin-ajax firewalled host=${domain} — using static listing pages`);
            ajaxDisabled.add(domain);
            signals.liftSiteBlock(domain);
            doc = await staticList(page, order, filter);
          } else {
            throw e;
          }
        }
      }
      let items = doc === null ? [] : parseMangaList(html.parse(doc.html, doc.url));
      if (items.length === 0 && offset === 0 && !s.withoutAjax && !ajaxDisabled.has(domain)) {
        // A filter that matches nothing is no reason to drop admin-ajax for the host (nor to retry
        // the search page, which ignores genres without titles): check the plain listing first.
        if (!isDefaultFilter(filter) && !(await ajaxListsNothing(order))) return items;
        // An empty 200 means the same as a 404 here (lilymanga.net, mangadistrict.com).
        log.info(`admin-ajax returned no items host=${domain} — using static listing pages`);
        ajaxDisabled.add(domain);
        const loaded = await staticList(page, order, filter);
        if (loaded !== null) items = parseMangaList(html.parse(loaded.html, loaded.url));
      }
      if (
        items.length === 0 &&
        offset === 0 &&
        s.withoutAjax &&
        !isDefaultFilter(filter) &&
        !(await searchPageListsNothing(order))
      ) {
        // The unfiltered search page lists titles, so the filter just matches nothing: no render.
        return items;
      }
      if (items.length === 0 && offset === 0) {
        // A JS-gated catalogue: retry through the browser.
        log.info(`list parse: 0 items on FIRST page host=${domain} — retrying through the web view`);
        const renderUrl = staticListUrl(page, order, filter);
        let rendered: Document | null = null;
        try {
          rendered = await http.renderedHtml(renderUrl);
        } catch (_) {
          rendered = null;
        }
        if (rendered !== null) items = parseMangaList(rendered);
      }
      return items;
    },

    async getDetails(manga): Promise<MangaInput> {
      const domain = ctx.domain();
      const pageUrl = ctx.absoluteUrl(manga.url);
      const doc = html.parse(await http.getText(pageUrl), pageUrl);

      const needsAsync = !doc.exists(SELECT_TEST_ASYNC);
      const href = attrOpt(doc.first("head meta[property='og:url']"), "content") ?? manga.url;
      // Themes without the chapters holder still carry the post ID in the rating form.
      const holder = attrOpt(doc.first("div#manga-chapters-holder"), "data-id");
      const ratingInput = doc.first("input.rating-post-id");
      const postId = holder ?? (ratingInput === null ? undefined : ratingInput.attr("value"));
      // Not an 18+ gate's heading, which can come first (madaradex.org).
      const title = textOpt(doc.first("h1:not(#mdxr-age-title)"));
      const altNode = doc.first(SELECT_ALT);
      const altValue = altNode === null ? null : tableValue(altNode);
      const altTitle = textOpt(altValue);
      const adult = doc.exists(".adult-confirm");
      const tags = uniqueBy(
        doc
          .select(s.selectGenre)
          .map(makeTag)
          .filter((t): t is Tag => t !== undefined),
        (t) => t.id,
      );
      const stateText = textOpt(doc.first(SELECT_STATE)?.last("div.summary-content"));
      const pill = doc.first(".mt-status-pill");
      const state =
        (stateText === undefined ? null : text.stateFromExactLabel(stateText)) ??
        // madara-ember: "● OnGoing".
        (pill === null ? null : text.stateFromLabel(pill.text()));
      const description = nonEmpty(
        doc
          .select(s.selectDesc)
          .map((e) => e.innerHtml())
          .join("\n"),
      );
      // The chapter list on the page itself, when it isn't loaded separately.
      let onPage = needsAsync ? undefined : pageChapterRows(doc);

      let chapters: ChapterInput[] = [];
      if (isZin) {
        // Its API failing still leaves the AJAX and rendered-page routes below.
        try {
          chapters = await loadZinChapters(ctx, href);
        } catch (e) {
          log.warn(`zinmanga chapter API failed: ${e instanceof Error ? e.message : String(e)} — trying the page`);
        }
      }
      if (chapters.length === 0) {
        if (onPage !== undefined) {
          const taken = onPage;
          onPage = undefined;
          chapters = await completeChapters(taken);
        } else {
          chapters = await loadChapters(href, postId);
        }
      }
      // Nothing from the page or AJAX usually means chapters render client-side.
      if (chapters.length === 0) {
        log.info(`no chapters in static/AJAX HTML host=${domain} — retrying with rendered page`);
        const renderUrl = ctx.absoluteUrl(href);
        let rendered: Document | null = null;
        try {
          rendered = await http.renderedHtml(renderUrl);
        } catch (_) {
          rendered = null;
        }
        if (rendered !== null) chapters = await completeChapters(pageChapterRows(rendered));
      }

      // Omitted fields keep the list values.
      const out: MangaInput = {
        url: manga.url,
        title: title ?? manga.title,
        publicUrl: ctx.absoluteUrl(href),
        isNsfw: adult || ctx.isNsfw,
        description: description ?? null,
        chapters,
      };
      if (altTitle !== undefined) out.altTitle = altTitle;
      if (tags.length > 0) out.tags = tags;
      if (state !== null) out.state = state;
      return out;
    },

    async getPages(chapter: Chapter): Promise<PageInput[]> {
      announceMirrors();
      return dex !== null ? dex.pages(chapter) : genericPages(chapter);
    },

    /**
     * Called just before each page loads (reader and downloads), so MadaraDex access is renewed
     * mid-chapter as it runs out. Never fails for it: a page Cloudflare has cached loads without access.
     */
    ...(dex !== null
      ? {
          async getPageUrl(page: Page): Promise<string> {
            await dex.ensure(false);
            return page.url;
          },
        }
      : {}),

    async getFilterOptions(): Promise<FilterOptions> {
      if (dex !== null) {
        return {
          availableTags: await dex.genreForm(),
          availableStates: DEX_STATES,
          availableContentTypes: DEX_CONTENT_TYPES,
        };
      }
      return { availableTags: await fetchAvailableTags(), availableStates: states() };
    },
  };
});

/** For label/value layouts: the second child of the nearest ancestor with exactly two children. */
function tableValue(el: Element): Element | null {
  let node: Element | null = el;
  while (node !== null) {
    const kids = node.children();
    if (kids.length === 2) return kids[1] ?? null;
    node = node.parent();
  }
  return null;
}
