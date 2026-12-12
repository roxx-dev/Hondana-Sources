// src/sites/manga-demon.ts
import {
  dates,
  defineSource,
  html as html2,
  http as http2,
  text as text2
} from "hondana";

// src/lib/chapters.ts
import { errors } from "hondana";

// src/lib/url.ts
import { crypto } from "hondana";
function utf8Bytes(ch) {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp < 128) return [cp];
  if (cp < 2048) return [192 | cp >> 6, 128 | cp & 63];
  if (cp < 65536) return [224 | cp >> 12, 128 | cp >> 6 & 63, 128 | cp & 63];
  return [240 | cp >> 18, 128 | cp >> 12 & 63, 128 | cp >> 6 & 63, 128 | cp & 63];
}
function encodeWith(s, keep) {
  let out = "";
  for (const ch of s) {
    if (ch.length === 1 && keep(ch)) {
      out += ch;
      continue;
    }
    for (const b of utf8Bytes(ch)) out += "%" + (b < 16 ? "0" : "") + b.toString(16).toUpperCase();
  }
  return out;
}
function urlEncode(s) {
  try {
    return encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  } catch {
    return encodeWith(s, (c) => /[A-Za-z0-9\-._~]/.test(c));
  }
}
function toAbsoluteUrl(path, host) {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https://${path.slice(2)}`;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
}

// src/lib/text.ts
var BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
var TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");
function queryText(filter) {
  const q = filter.query?.trim();
  return q ? q : void 0;
}
function uniqueBy(items, key) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const item of items) {
    const k = key(item);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}
var FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
function parseF32(s) {
  return FLOAT.test(s) ? Math.fround(Number(s)) : void 0;
}

// src/lib/chapters.ts
function chaptersOldestFirst(rows, label, number) {
  return [...rows].reverse().map((row, index) => {
    const position = index + 1;
    return {
      url: row.url,
      name: row.name === "" ? `${label} ${position}` : row.name,
      number: number(row.url, row.name) ?? position,
      uploadDate: row.date
    };
  });
}
function noImages(chapterUrl, domain) {
  return errors.parse(`No images for ${toAbsoluteUrl(chapterUrl, domain)}`);
}

// src/lib/dom.ts
import { html, http, text } from "hondana";
function textOpt(el) {
  const t = el?.text() ?? "";
  return t === "" ? void 0 : t;
}
function attrOpt(el, name) {
  const v = el?.attr(name) ?? "";
  return v === "" ? void 0 : v;
}
async function fetchDoc(url, headers) {
  return html.parse(await http.getText(url, headers), url);
}

// src/sites/manga-demon.ts
var PAGE_SIZE = 30;
var PATH_ALLOWED = /^[A-Za-z0-9!$&'()*+,\-./:;=@_~%?]$/;
function encoded(url) {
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
function lossyDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch (_) {
    return s;
  }
}
function chapterNumberOf(url) {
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
var manga_demon_default = defineSource((ctx) => {
  function parseCards(links) {
    const domain = ctx.domain();
    const items = [];
    for (const a of links) {
      const href = attrOpt(a, "href");
      if (href === void 0) continue;
      const img = a.first("img");
      const title = attrOpt(a, "title") ?? attrOpt(img, "alt") ?? textOpt(a);
      if (title === void 0) continue;
      const src = attrOpt(img, "src");
      items.push({
        url: href,
        title: title.trim(),
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: src === void 0 ? null : encoded(src)
      });
    }
    return uniqueBy(items, (m) => m.url);
  }
  return {
    sortOrders: ["UPDATED", "POPULARITY", "NEWEST", "ALPHABETICAL"],
    filterCapabilities: {
      isSearchSupported: true,
      isMultipleTagsSupported: true,
      availableStates: ["ONGOING", "FINISHED"]
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      const query = queryText(filter);
      if (query !== void 0) {
        if (page !== 1) return [];
        const url2 = `https://${domain}/search.php?manga=${urlEncode(query)}`;
        const doc2 = await fetchDoc(url2);
        return parseCards(doc2.select("a[href^=/manga/]"));
      }
      if (order === "UPDATED" && filter.tags.length === 0 && filter.states.length === 0) {
        const url2 = `https://${domain}/lastupdates.php?list=${page}`;
        const doc2 = await fetchDoc(url2);
        return parseCards(doc2.select("div.updates-element div.thumb a[href^=/manga/]"));
      }
      const orderBy = order === "NEWEST" ? "ID DESC" : order === "ALPHABETICAL" ? "NAME ASC" : "VIEWS DESC";
      const state = filter.states[0];
      const status = state === "ONGOING" ? "ongoing" : state === "FINISHED" ? "completed" : "all";
      const fields = filter.tags.map((t) => ["genres[]", t.id]);
      fields.push(["status", status]);
      fields.push(["orderby", orderBy]);
      const url = `https://${domain}/advanced.php?list=${page}`;
      const response = await http2.postAjax(url, { form: fields });
      const doc = html2.parse(response.text(), url);
      return parseCards(doc.select("div.advanced-element > a[href^=/manga/]"));
    },
    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = await fetchDoc(url);
      const info = /* @__PURE__ */ new Map();
      for (const row of doc.select("#manga-info-stats > div")) {
        const cells = row.select("li");
        if (cells.length !== 2) continue;
        info.set(cells[0].text().toLowerCase(), cells[1].text().replace(/ /g, " ").trim());
      }
      const tags = [];
      for (const li of doc.select("div.genres-list li")) {
        const name = textOpt(li);
        if (name !== void 0) tags.push({ id: name.toLowerCase(), title: name });
      }
      const seen = /* @__PURE__ */ new Set();
      const rows = [];
      for (const a of doc.select("#chapters-list a.chplinks")) {
        const href = attrOpt(a, "href");
        if (href === void 0 || seen.has(href)) continue;
        seen.add(href);
        const date = textOpt(a.first("span"));
        rows.push({
          url: href.startsWith("/") ? href : `/${href}`,
          name: a.ownText(),
          date: date === void 0 ? 0 : dates.parse("yyyy-MM-dd", date)
        });
      }
      const chapters = chaptersOldestFirst(rows, "Chapter", (u) => chapterNumberOf(u));
      const field = (key) => {
        const v = info.get(key);
        return v === void 0 || v === "" ? null : v;
      };
      const out = {
        url: manga.url,
        title: textOpt(doc.first("h1.big-fat-titles")) ?? manga.title,
        tags: uniqueBy(tags, (t) => t.id),
        state: text2.stateFromLabel(info.get("status") ?? ""),
        author: field("author"),
        chapters,
        description: textOpt(doc.first("div.white-font"))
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
      const doc = await fetchDoc(url);
      const srcs = doc.select("img.imgholder").map((i) => i.attr("src").trim()).filter((s) => s.startsWith("http")).map(encoded);
      const unique = uniqueBy(srcs, (s) => s);
      if (unique.length === 0) throw noImages(chapter.url, domain);
      return unique.map((u) => ({ url: u }));
    },
    async getFilterOptions() {
      const url = `https://${ctx.domain()}/advanced.php`;
      const doc = await fetchDoc(url);
      const tags = [];
      for (const li of doc.select("#genres-container li")) {
        const value = attrOpt(li.first("input.genrespick"), "value");
        const label = textOpt(li);
        if (value === void 0 || label === void 0) continue;
        const name = label.replace(/ /g, " ").trim();
        if (name === "") continue;
        tags.push({ id: value, title: name });
      }
      return { availableTags: tags, availableStates: ["ONGOING", "FINISHED"] };
    }
  };
});
export {
  manga_demon_default as default
};
