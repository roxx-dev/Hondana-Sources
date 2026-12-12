// src/engines/manga18/index.ts
import {
  crypto as crypto3,
  dates,
  defineSource,
  errors,
  html as html2,
  http as http2,
  text as text2
} from "hondana";

// src/lib/codec.ts
import { crypto } from "hondana";
function utf8DecodeStrict(bytes) {
  const s = crypto.utf8Decode(bytes);
  return s.includes("\uFFFD") ? null : s;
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
function tag(id, title) {
  return { id, title };
}

// src/lib/text.ts
var BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
var TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");
function trimSpaces(s) {
  return s.replace(TRIM_SPACES, "");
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

// src/lib/url.ts
import { crypto as crypto2 } from "hondana";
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

// src/engines/manga18/index.ts
var PAGE_SIZE = 20;
function orderSlug(order) {
  switch (order) {
    case "POPULARITY":
      return "views";
    case "ALPHABETICAL":
      return "name";
    default:
      return "lastest";
  }
}
function slideUrls(data) {
  if (!data.includes("slides_p_path")) return void 0;
  const open = data.indexOf("[");
  if (open < 0) return void 0;
  const closeRel = data.slice(open).indexOf("]");
  if (closeRel < 0) return void 0;
  const close = open + closeRel;
  const out = [];
  for (const piece of data.slice(open + 1, close).replace(/["']/g, "").split(",")) {
    const token = piece.trim();
    if (token === "") continue;
    const decoded = crypto3.base64Decode(token);
    if (decoded === null) continue;
    const url = utf8DecodeStrict(decoded);
    if (url !== null && url !== "") out.push(url);
  }
  return out;
}
var index_default = defineSource((ctx) => {
  function listUrl(page, order, query, firstTag) {
    const domain = ctx.domain();
    const q = query === null || query === void 0 ? "" : trimSpaces(query);
    if (q !== "") return `https://${domain}/list-manga/${page}?search=${urlEncode(q)}&order_by=latest`;
    if (firstTag !== void 0) return `https://${domain}/manga-list/${firstTag.id}/${page}?order_by=${orderSlug(order)}`;
    return `https://${domain}/list-manga/${page}?order_by=${orderSlug(order)}`;
  }
  function parseList(source, base) {
    const doc = html2.parse(source, base);
    const domain = ctx.domain();
    const out = [];
    for (const div of doc.select("div.story_item")) {
      const a = div.first("a");
      const href = attrOpt(a, "href");
      if (a === null || href === void 0) continue;
      const title = textOpt(div.first("div.mg_info div.mg_name a")) ?? attrOpt(a, "title");
      if (title === void 0) continue;
      const img = div.first("img")?.imageSrc();
      out.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        isNsfw: true,
        coverUrl: img == null ? null : toAbsoluteUrl(img, domain)
      });
    }
    return out;
  }
  return {
    sortOrders: ["UPDATED", "POPULARITY", "ALPHABETICAL"],
    // The theme has no status filter; `?status=` is ignored.
    filterCapabilities: { isSearchSupported: true },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const url = listUrl(Math.floor(offset / PAGE_SIZE) + 1, order, filter.query, filter.tags[0]);
      return parseList(await http2.getText(url), url);
    },
    async getDetails(manga) {
      const doc = await http2.getHtml(toAbsoluteUrl(manga.url, ctx.domain()));
      const info = doc.first("div.detail_listInfo");
      const rows = doc.select("div.chapter_box li").reverse();
      const chapters = [];
      rows.forEach((li, i) => {
        const a = li.first("a");
        const href = attrOpt(a, "href");
        if (a === null || href === void 0) return;
        const dateText = textOpt(li.first("div.item p"));
        chapters.push({
          url: href,
          name: textOpt(a) ?? `Chapter ${i + 1}`,
          number: i + 1,
          uploadDate: dateText === void 0 ? 0 : dates.parse("dd-MM-yyyy", dateText)
        });
      });
      const infoText = (css) => textOpt(info?.first(css));
      const notUpdating = (v) => v === "Updating" ? void 0 : v;
      const alt = notUpdating(infoText("div.item:contains(Other name) div.info_value"));
      const author = notUpdating(infoText("div.info_label:contains(author) + div.info_value"));
      const tags = [...manga.tags];
      for (const a of doc.select("div.item:contains(Categories) div.info_value a")) {
        const key = text2.lastPathSegment(a.attr("href"));
        const name = a.text();
        if (key === "" || name === "") continue;
        tags.push(tag(key, text2.titleCase(name)));
      }
      const stateLabel = infoText("div.item:contains(Status) div.info_value");
      return {
        url: manga.url,
        title: manga.title,
        altTitle: alt,
        isNsfw: true,
        tags: uniqueBy(tags, (t) => t.id),
        state: stateLabel === void 0 ? null : text2.stateFromLabel(stateLabel),
        author,
        chapters,
        description: textOpt(doc.first("div.detail_reviewContent")) ?? null
      };
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = await http2.getHtml(url);
      for (const script of doc.select("script")) {
        const urls = slideUrls(script.data());
        if (urls === void 0) continue;
        const pages = urls.map((u) => ({ id: u, url: toAbsoluteUrl(u, domain) }));
        if (pages.length > 0) return pages;
      }
      throw errors.parse(`No page list in ${url}`);
    },
    async getFilterOptions() {
      const doc = await http2.getHtml(`https://${ctx.domain()}/list-manga/`);
      const tags = [];
      for (const a of doc.select("div.grid_cate li a")) {
        const key = text2.lastPathSegment(a.attr("href"));
        if (key !== "") tags.push(tag(key, text2.titleCase(a.text())));
      }
      return { availableTags: uniqueBy(tags, (t) => t.id) };
    }
  };
});
export {
  index_default as default
};
