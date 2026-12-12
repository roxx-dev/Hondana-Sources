import {
  SINGLE_PAGE_LIST_SIZE,
  defineSource,
  errors,
  html,
  http,
  type ChapterInput,
  type MangaInput,
  type PageInput,
  type Tag,
} from "hondana";
import { get, intOf, numOf, strings, strOf } from "../lib/json";
import { join2 } from "../lib/async";
import { attrOpt, textOpt } from "../lib/dom";
import { trimSpaces, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

/**
 * Webtoons (www.webtoons.com). Lists the originals and canvas grids; genres and "completed" are
 * originals only (canvas genre tabs answer 500).
 */

const MOBILE_API_DOMAIN = "m.webtoons.com";
const STATIC_DOMAIN = "webtoon-phinf.pstatic.net";
const LANGUAGE = "en";
/** The genre tabs: [slug, label]. */
const GENRES: [string, string][] = [
  ["action", "Action"],
  ["comedy", "Comedy"],
  ["drama", "Drama"],
  ["fantasy", "Fantasy"],
  ["graphic_novel", "Graphic Novel"],
  ["heartwarming", "Heartwarming"],
  ["historical", "Historical"],
  ["horror", "Horror"],
  ["tiptoon", "Informative"],
  ["mystery", "Mystery"],
  ["romance", "Romance"],
  ["sf", "Sci-fi"],
  ["slice_of_life", "Slice of Life"],
  ["sports", "Sports"],
  ["super_hero", "Superhero"],
  ["supernatural", "Supernatural"],
  ["thriller", "Thriller"],
];

/** A tag id as the genre slug: grid and detail tags carry the lower-cased label ("sci-fi"). */
function genreSlug(id: string): string {
  const slug = id.trim().toLowerCase().replace(/[ -]/g, "_");
  return slug === "sci_fi" ? "sf" : slug === "superhero" ? "super_hero" : slug === "informative" ? "tiptoon" : slug;
}

function titleNo(url: string): number | undefined {
  const key = "title_no=";
  const i = url.indexOf(key);
  if (i < 0) return undefined;
  const digits = /^\p{N}*/u.exec(url.slice(i + key.length))![0];
  const n = Number(digits);
  return digits === "" || !Number.isFinite(n) ? undefined : n;
}

export default defineSource((ctx) => {
  const referer = () => `https://${ctx.domain()}/`;
  const getHtmlText = (url: string) => http.getText(url, { Referer: referer() });

  function parseGrid(source: string, base: string): MangaInput[] {
    const doc = html.parse(source, base);
    const domain = ctx.domain();
    let links = doc.select(".webtoon_list li a, .card_wrap .card_item a");
    if (links.length === 0) links = doc.select("a[href*=title_no=]");
    const out: MangaInput[] = [];
    for (const a of links) {
      const href = a.attr("href");
      const no = titleNo(href);
      if (no === undefined) continue;
      const title =
        textOpt(a.first(".title, .card_title, strong.title, p.subj")) ??
        attrOpt(a, "title") ??
        attrOpt(a.first("img"), "alt");
      if (title === undefined) continue;
      const genre = textOpt(a.first(".genre"));
      out.push({
        // A title's id is its `title_no`; a chapter's, the hash of `<title_no>-<episode>`.
        id: no,
        url: String(no),
        title,
        // A real page: hosts derive the hotlink Referer from it. Grid links point at
        // m.webtoons.com; the desktop page has the details markup.
        publicUrl: href.includes(MOBILE_API_DOMAIN)
          ? href.split(MOBILE_API_DOMAIN).join(domain)
          : toAbsoluteUrl(href, domain),
        coverUrl: a.first("img")?.imageSrc() ?? null,
        tags: genre === undefined ? [] : [{ id: genre.toLowerCase(), title: genre }],
      });
    }
    return out;
  }

  /** The search page renders nothing; this is its JSON endpoint. */
  async function search(query: string): Promise<MangaInput[]> {
    const domain = ctx.domain();
    const root = await http.getJson(`https://${domain}/${LANGUAGE}/search/immediate?keyword=${urlEncode(query)}`, {
      Referer: referer(),
    });
    const list = get(get(root, "result"), "searchedList");
    const results: unknown[] = Array.isArray(list) ? list : [];
    const out: MangaInput[] = [];
    for (const entry of results) {
      const no = intOf(entry, "titleNo");
      const title = strOf(entry, "title");
      if (no === undefined || title === undefined) continue;
      const thumb = strOf(entry, "thumbnailMobile") ?? strOf(entry, "thumbnail");
      const names = strings(get(entry, "authorNameList"));
      out.push({
        id: no,
        url: String(no),
        title,
        publicUrl: `https://${domain}/${LANGUAGE}/list?title_no=${no}`,
        coverUrl: thumb === undefined ? null : thumb.startsWith("http") ? thumb : `https://${STATIC_DOMAIN}${thumb}`,
        author: names === undefined ? null : names.join(", "),
      });
    }
    return out;
  }

  async function episodeList(no: string, kind: string): Promise<unknown[]> {
    const root = await http.getJson(`https://${MOBILE_API_DOMAIN}/api/v1/${kind}/${no}/episodes?pageSize=99999`, {
      Referer: referer(),
    });
    const list = get(get(root, "result"), "episodeList");
    return Array.isArray(list) ? list : [];
  }

  /** Canvas titles need the `canvas` endpoint; if the guess comes back empty, the other is tried. */
  async function fetchEpisodes(no: string, canvas: boolean): Promise<ChapterInput[]> {
    let list = await episodeList(no, canvas ? "canvas" : "webtoon");
    if (list.length === 0) list = await episodeList(no, canvas ? "webtoon" : "canvas");
    const out: ChapterInput[] = [];
    for (const entry of list) {
      const number = intOf(entry, "episodeNo");
      const link = strOf(entry, "viewerLink");
      if (number === undefined || link === undefined) continue;
      const released = numOf(entry, "exposureDateMillis");
      const title = strOf(entry, "episodeTitle");
      out.push({
        id: `${no}-${number}`,
        url: link,
        name: title !== undefined && title !== "" ? title : `Episode ${number}`,
        number: Math.fround(number),
        uploadDate: released === undefined ? 0 : Math.trunc(released),
      });
    }
    return out;
  }

  return {
    sortOrders: ["POPULARITY", "UPDATED", "RATING"],
    filterCapabilities: { isSearchSupported: true, availableStates: ["FINISHED"] },
    listPageSize: SINGLE_PAGE_LIST_SIZE,

    async getFilterOptions() {
      return {
        availableTags: GENRES.map(([id, title]) => ({ id, title })),
        availableStates: ["FINISHED"],
      };
    },

    async getList(offset, order, filter) {
      if (offset !== 0) return [];
      const q = filter.query === undefined || filter.query === null ? "" : trimSpaces(filter.query);
      if (q !== "") return search(q);
      const domain = ctx.domain();
      const sort = order === "UPDATED" ? "UPDATE" : order === "RATING" ? "LIKEIT" : undefined; // MANA, the default
      const finished = filter.states.includes("FINISHED");
      // Genre and "completed" pages are single, full lists of originals.
      let single: string | undefined;
      const tag = filter.tags[0];
      if (tag !== undefined) {
        if (finished) throw errors.unsupported("Webtoons can't combine a genre with Completed.");
        single = `https://${domain}/${LANGUAGE}/genres/${genreSlug(tag.id)}?sortOrder=${sort ?? "MANA"}`;
      } else if (finished) {
        single = `https://${domain}/${LANGUAGE}/originals/complete?sortOrder=${sort ?? "MANA"}`;
      }
      if (single !== undefined) {
        const source = await getHtmlText(single);
        return uniqueBy(parseGrid(source, single), (m) => m.url);
      }
      const [originalsUrl, canvasUrl] =
        sort !== undefined
          ? [
              `https://${domain}/${LANGUAGE}/originals?sortOrder=${sort}`,
              `https://${domain}/${LANGUAGE}/canvas/list?genreTab=ALL&sortOrder=${sort}`,
            ]
          : [`https://${domain}/${LANGUAGE}/originals`, `https://${domain}/${LANGUAGE}/canvas`];
      const [originals, canvas] = await join2(getHtmlText(originalsUrl), getHtmlText(canvasUrl));
      const all = [...parseGrid(originals, originalsUrl), ...parseGrid(canvas, canvasUrl)];
      return uniqueBy(all, (m) => m.url);
    },

    async getDetails(manga) {
      const canvas = manga.publicUrl.includes("/canvas/");
      const [chapters, source] = await join2(fetchEpisodes(manga.url, canvas), getHtmlText(manga.publicUrl));
      const doc = html.parse(source, manga.publicUrl);

      const dayInfo = textOpt(doc.first("#_asideDetail p.day_info")) ?? textOpt(doc.first(".day_info"));
      const tags: Tag[] = [...manga.tags];
      for (const e of doc.select(".detail_header .info .genre, h2.genre")) {
        const t = textOpt(e);
        if (t !== undefined) tags.push({ id: t.toLowerCase(), title: t });
      }
      return {
        url: manga.url,
        title: doc.meta("og:title") ?? manga.title,
        coverUrl: doc.meta("og:image") ?? manga.coverUrl ?? null,
        tags: uniqueBy(tags, (t) => t.id),
        // No status field; the schedule line says "Completed".
        state: dayInfo === undefined ? null : dayInfo.toLowerCase().includes("completed") ? "FINISHED" : "ONGOING",
        author:
          doc.meta("com-linewebtoon:webtoon:author") ??
          textOpt(doc.first(".detail_header .info .author")) ??
          textOpt(doc.first(".author_area")) ??
          manga.author ??
          null,
        chapters,
        description:
          doc.meta("og:description") ??
          textOpt(doc.first("#_asideDetail p.summary")) ??
          textOpt(doc.first(".detail_header .summary")) ??
          null,
        largeCoverUrl: null,
      };
    },

    async getPages(chapter) {
      // Without the Referer the viewer answers with an empty image list.
      const url = toAbsoluteUrl(chapter.url, ctx.domain());
      const source = await getHtmlText(url);
      const doc = html.parse(source, url);
      const selectors = ["div#_imageList img", "canvas[data-url]", `img[data-url*=${STATIC_DOMAIN}]`];
      for (const selector of selectors) {
        const pages: PageInput[] = [];
        for (const e of doc.select(selector)) {
          const u = attrOpt(e, "data-url") ?? e.imageSrc();
          if (u === null || u === undefined) continue;
          if (u.includes(STATIC_DOMAIN) || u.startsWith("http")) pages.push({ url: u });
        }
        if (pages.length > 0) return pages;
      }
      throw errors.parse(`No images in ${url}`);
    },
  };
});
