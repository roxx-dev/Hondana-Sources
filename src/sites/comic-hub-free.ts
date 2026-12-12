import {
  dates,
  defineSource,
  type Document,
  type Element,
  errors,
  html,
  http,
  type ListFilter,
  type MangaInput,
  type Tag,
  text,
} from "hondana";
import { joinAll } from "../lib/async";
import { chaptersOldestFirst, noImages } from "../lib/chapters";
import { attrOpt, textOpt } from "../lib/dom";
import { cmpStr, queryText, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

/**
 * ComicHubFree: Western comics. Only the popular and newest lists have covers, so only those
 * orders are offered.
 */

const PAGE_SIZE = 20;

/** Category links that are lists, not genres. */
const NON_GENRES = ["popular", "new", "hot", "completed", "ongoing", "follow"];

/** An issue row. */
type Row = { url: string; name: string; date: number };

const DATE_PATTERN = "d-MMM-yyyy";

function tagOf(a: Element): Tag | null {
  const key = text.lastPathSegment(a.attr("href")).split("-comic").join("");
  const name = a.text();
  if (key === "" || name === "") return null;
  return { id: key, title: name };
}

function rowsOf(doc: Document): Row[] {
  const out: Row[] = [];
  for (const tr of doc.select("tbody#list tr")) {
    const a = tr.first("a");
    const href = attrOpt(a, "href");
    if (!a || href === undefined) continue;
    const date = textOpt(tr.last("td"));
    out.push({ url: href, name: a.text(), date: date === undefined ? 0 : dates.parse(DATE_PATTERN, date) });
  }
  return out;
}

export default defineSource((ctx) => {
  /** The issue table is paged (48, newest first); pages load 4 at a time until one is empty. */
  async function loadIssues(baseUrl: string, first: Row[]) {
    let collected = first;
    const seen = new Set(collected.map((r) => r.url));
    let next = 2;
    const batch = 4;
    while (collected.length > 0 && next <= 80) {
      const fetches: Promise<Row[]>[] = [];
      for (let page = next; page < next + batch; page++) {
        const url = `${baseUrl}?page=${page}`;
        fetches.push(
          (async () => {
            // A page past the last one is a 404 now (was an empty table): the end of the list.
            let source: string;
            try {
              source = await http.getText(url);
            } catch (e) {
              if (errors.httpStatus(e) === 404) return [];
              throw e;
            }
            return rowsOf(html.parse(source, url));
          })(),
        );
      }
      // In page order; the first failure fails the whole load.
      const pages = await joinAll(fetches);
      let finished = false;
      for (const pageRows of pages) {
        const fresh = pageRows.filter((r) => {
          if (seen.has(r.url)) return false;
          seen.add(r.url);
          return true;
        });
        if (fresh.length === 0) {
          finished = true;
          break;
        }
        collected = collected.concat(fresh);
      }
      if (finished) break;
      next += batch;
    }
    return chaptersOldestFirst(collected, "Issue", () => null);
  }

  return {
    sortOrders: ["POPULARITY", "NEWEST"],
    filterCapabilities: { isSearchSupported: true, availableStates: ["ONGOING", "FINISHED"] },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter: ListFilter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      let url = `https://${domain}`;
      const query = queryText(filter);
      if (query !== undefined) {
        url += `/search-comic?key=${urlEncode(query)}&page=${page}`;
      } else {
        let list: string;
        const tag = filter.tags[0];
        const state = filter.states[0];
        if (tag) list = `${tag.id}-comic`;
        else if (state !== undefined) list = state === "FINISHED" ? "completed-comic" : "ongoing-comic";
        else list = order === "NEWEST" ? "new-comic" : "popular-comic";
        // Page 1 redirects to the bare list address.
        url += `/${list}`;
        if (page > 1) url += `?page=${page}`;
      }

      const doc = html.parse(await http.getText(url), url);
      const out: MangaInput[] = [];
      for (const bx of doc.select("div.cartoon-box")) {
        // Titles sit in an h3, except on the completed list (h2).
        const a = bx.first("h3 a") ?? bx.first("h2 a");
        const href = attrOpt(a, "href");
        const title = textOpt(a);
        if (href === undefined || title === undefined) continue;
        const statusText = bx
          .select("div.detail")
          .map((d) => d.text())
          .find((t) => t.startsWith("Status:"));
        const cover = bx.first("img")?.imageSrc();
        out.push({
          url: href,
          title,
          publicUrl: toAbsoluteUrl(href, domain),
          coverUrl: cover ? toAbsoluteUrl(cover, domain) : null,
          state: statusText === undefined ? null : text.stateFromLabel(statusText.split("Status:").join("")),
        });
      }
      return out;
    },

    async getDetails(manga) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(manga.url, domain);
      const doc = html.parse(await http.getText(url), url);

      const fields = new Map<string, Element>();
      for (const dt of doc.select("dl.movie-dl dt")) {
        const key = dt.text().split(":").join("").trim();
        const dd = dt.nextSibling();
        if (dd && dd.tag === "dd") fields.set(key.toLowerCase(), dd);
      }
      const tags: Tag[] = [];
      for (const a of fields.get("genres")?.select("a") ?? []) {
        const t = tagOf(a);
        if (t) tags.push(t);
      }
      const fieldText = (key: string) => textOpt(fields.get(key));
      const firstRows = rowsOf(doc);

      const out: MangaInput = {
        url: manga.url,
        title: manga.title,
        tags: uniqueBy(tags, (t) => t.id),
        author: fieldText("author"),
      };
      const cover = doc.first("div.movie-image img")?.imageSrc();
      if (cover) out.coverUrl = toAbsoluteUrl(cover, domain);
      const state = text.stateFromLabel(fieldText("status") ?? "");
      if (state !== null) out.state = state;
      const description = textOpt(doc.first("#film-content"));
      if (description !== undefined) out.description = description;

      out.chapters = await loadIssues(url, firstRows);
      return out;
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain) + "/all";
      const doc = html.parse(await http.getText(url), url);
      const srcs = doc
        .select("img.chapter_img")
        .map((i) => i.imageSrc())
        .filter((s): s is string => s !== null)
        .map((s) => s.trim())
        .filter((s) => s !== "")
        .map((s) => toAbsoluteUrl(s, domain));
      const unique = uniqueBy(srcs, (s) => s);
      if (unique.length === 0) throw noImages(chapter.url, domain);
      return unique.map((u) => ({ url: u }));
    },

    async getFilterOptions() {
      const url = `https://${ctx.domain()}/`;
      const doc = html.parse(await http.getText(url), url);
      const tags: Tag[] = [];
      for (const a of doc.select("a[href$=-comic]")) {
        const t = tagOf(a);
        if (t && !NON_GENRES.includes(t.id)) tags.push(t);
      }
      const unique = uniqueBy(tags, (t) => t.id).sort((a, b) => cmpStr(a.title, b.title));
      return { availableTags: unique, availableStates: ["ONGOING", "FINISHED"] };
    },
  };
});
