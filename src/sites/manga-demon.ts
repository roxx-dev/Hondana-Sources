import {
  dates,
  defineSource,
  html,
  http,
  text,
  type Document,
  type Element,
  type MangaInput,
  type Tag,
} from "hondana";
import { chaptersOldestFirst, noImages } from "../lib/chapters";
import { attrOpt, textOpt } from "../lib/dom";
import { parseF32, queryText, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

/**
 * Manga Demon (demonicscans.org): plain PHP pages; all chapters free. Image paths contain the
 * title's spaces, so they're percent-encoded.
 */

const PAGE_SIZE = 30;

/** Left unescaped: RFC 3986 path characters plus `%?=&`. */
const PATH_ALLOWED = /^[A-Za-z0-9!$&'()*+,\-./:;=@_~%?]$/;

function encoded(url: string): string {
  let out = "";
  for (const c of url) {
    if (PATH_ALLOWED.test(c)) out += c;
    else {
      try {
        out += encodeURIComponent(c);
      } catch (_) {
        out += "%EF%BF%BD";
      }
    }
  }
  return out;
}

function lossyDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch (_) {
    return s;
  }
}

/** "/chaptered.php?manga=1149&chapter=59.2" → 59.2 (the percent-decoded `chapter` query item). */
function chapterNumberOf(url: string): number | null {
  const q = url.indexOf("?");
  if (q < 0) return null;
  let query = url.slice(q + 1);
  const hash = query.indexOf("#");
  if (hash >= 0) query = query.slice(0, hash);
  for (const item of query.split("&")) {
    const eq = item.indexOf("=");
    const name = eq < 0 ? item : item.slice(0, eq);
    const value = eq < 0 ? "" : item.slice(eq + 1);
    if (lossyDecode(name) !== "chapter") continue;
    return parseF32(lossyDecode(value)) ?? null;
  }
  return null;
}

export default defineSource((ctx) => {
  function parseCards(links: Element[]): MangaInput[] {
    const domain = ctx.domain();
    const items: MangaInput[] = [];
    for (const a of links) {
      const href = attrOpt(a, "href");
      if (href === undefined) continue;
      const img = a.first("img");
      const title = attrOpt(a, "title") ?? attrOpt(img, "alt") ?? textOpt(a);
      if (title === undefined) continue;
      const src = attrOpt(img, "src");
      items.push({
        url: href,
        title: title.trim(),
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: src === undefined ? null : encoded(src),
      });
    }
    return uniqueBy(items, (m) => m.url);
  }

  return {
    sortOrders: ["UPDATED", "POPULARITY", "NEWEST", "ALPHABETICAL"],
    filterCapabilities: {
      isSearchSupported: true,
      isMultipleTagsSupported: true,
      availableStates: ["ONGOING", "FINISHED"],
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();

      const query = queryText(filter);
      if (query !== undefined) {
        // Top matches only, one page.
        if (page !== 1) return [];
        const url = `https://${domain}/search.php?manga=${urlEncode(query)}`;
        const doc = html.parse(await http.getText(url), url);
        return parseCards(doc.select("a[href^=/manga/]"));
      }

      // Latest updates can't be filtered; filtered lists use the browse form.
      if (order === "UPDATED" && filter.tags.length === 0 && filter.states.length === 0) {
        const url = `https://${domain}/lastupdates.php?list=${page}`;
        const doc = html.parse(await http.getText(url), url);
        return parseCards(doc.select("div.updates-element div.thumb a[href^=/manga/]"));
      }

      const orderBy = order === "NEWEST" ? "ID DESC" : order === "ALPHABETICAL" ? "NAME ASC" : "VIEWS DESC";
      const state = filter.states[0];
      const status = state === "ONGOING" ? "ongoing" : state === "FINISHED" ? "completed" : "all";
      // Genres only take effect when posted.
      const fields: [string, string][] = filter.tags.map((t) => ["genres[]", t.id]);
      fields.push(["status", status]);
      fields.push(["orderby", orderBy]);
      const url = `https://${domain}/advanced.php?list=${page}`;
      const response = await http.postAjax(url, { form: fields });
      const doc = html.parse(response.text(), url);
      return parseCards(doc.select("div.advanced-element > a[href^=/manga/]"));
    },

    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc: Document = html.parse(await http.getText(url), url);

      const info = new Map<string, string>();
      for (const row of doc.select("#manga-info-stats > div")) {
        const cells = row.select("li");
        if (cells.length !== 2) continue;
        info.set(cells[0]!.text().toLowerCase(), cells[1]!.text().replace(/ /g, " ").trim());
      }

      const tags: Tag[] = [];
      for (const li of doc.select("div.genres-list li")) {
        const name = textOpt(li);
        if (name !== undefined) tags.push({ id: name.toLowerCase(), title: name });
      }
      const seen = new Set<string>();
      const rows: { url: string; name: string; date: number }[] = [];
      for (const a of doc.select("#chapters-list a.chplinks")) {
        const href = attrOpt(a, "href");
        if (href === undefined || seen.has(href)) continue;
        seen.add(href);
        const date = textOpt(a.first("span"));
        rows.push({
          url: href.startsWith("/") ? href : `/${href}`,
          name: a.ownText(),
          date: date === undefined ? 0 : dates.parse("yyyy-MM-dd", date),
        });
      }
      const chapters = chaptersOldestFirst(rows, "Chapter", (u) => chapterNumberOf(u));

      const field = (key: string): string | null => {
        const v = info.get(key);
        return v === undefined || v === "" ? null : v;
      };
      const out: MangaInput = {
        url: manga.url,
        title: textOpt(doc.first("h1.big-fat-titles")) ?? manga.title,
        tags: uniqueBy(tags, (t) => t.id),
        state: text.stateFromLabel(info.get("status") ?? ""),
        author: field("author"),
        chapters,
        description: textOpt(doc.first("div.white-font")),
      };
      const alt = field("alternatives");
      if (alt !== null) out.altTitle = alt;
      const cover = doc.meta("og:image");
      if (cover) out.coverUrl = encoded(cover);
      return out;
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = html.parse(await http.getText(url), url);
      // Relative srcs are the site's own banners.
      const srcs = doc
        .select("img.imgholder")
        .map((i) => i.attr("src").trim())
        .filter((s) => s.startsWith("http"))
        .map(encoded);
      const unique = uniqueBy(srcs, (s) => s);
      if (unique.length === 0) throw noImages(chapter.url, domain);
      return unique.map((u) => ({ url: u }));
    },

    async getFilterOptions() {
      const url = `https://${ctx.domain()}/advanced.php`;
      const doc = html.parse(await http.getText(url), url);
      const tags: Tag[] = [];
      for (const li of doc.select("#genres-container li")) {
        const value = attrOpt(li.first("input.genrespick"), "value");
        const label = textOpt(li);
        if (value === undefined || label === undefined) continue;
        const name = label.replace(/ /g, " ").trim();
        if (name === "") continue;
        tags.push({ id: value, title: name });
      }
      return { availableTags: tags, availableStates: ["ONGOING", "FINISHED"] };
    },
  };
});
