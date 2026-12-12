// src/sites/manga-cherri.ts
import { defineSource, text as text2 } from "hondana";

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
function percentDecodeLossy(s) {
  if (!s.includes("%")) return s;
  const bytes = [];
  for (let i = 0; i < s.length; ) {
    const hex = s.charAt(i) === "%" ? s.slice(i + 1, i + 3) : "";
    if (/^[0-9a-fA-F]{2}$/.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 3;
    } else {
      const ch = String.fromCodePoint(s.codePointAt(i) ?? 0);
      for (const b of crypto.utf8Encode(ch)) bytes.push(b);
      i += ch.length;
    }
  }
  return crypto.utf8Decode(Uint8Array.from(bytes));
}
function toAbsoluteUrl(path, host) {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https://${path.slice(2)}`;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
}
function linkParts(link) {
  if (link === "") return null;
  let host = null;
  let rest = link;
  const i = link.indexOf("://");
  if (i >= 0 && /^[A-Za-z0-9+\-.]*$/.test(link.slice(0, i))) {
    const after = link.slice(i + 3);
    const cut = after.search(/[/?#]/);
    const end = cut < 0 ? after.length : cut;
    const authority = after.slice(0, end);
    const h = (authority.split("@").pop() ?? "").split(":")[0] ?? "";
    host = h === "" ? null : h;
    rest = after.slice(end);
  }
  const q = rest.search(/[?#]/);
  let path = percentDecodeLossy(q < 0 ? rest : rest.slice(0, q));
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return { host, path };
}
function pathIfAbsolute(url) {
  if (url === "") return void 0;
  const parsed = linkParts(url);
  if (parsed && parsed.host !== null) return parsed.path === "" ? void 0 : parsed.path;
  return url;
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
function parseF64(s) {
  return FLOAT.test(s) ? Number(s) : void 0;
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

// src/lib/dom.ts
import { html, http, text } from "hondana";
function textOpt(el) {
  const t = el?.text() ?? "";
  return t === "" ? void 0 : t;
}
function linkTag(a) {
  const key = text.lastPathSegment(a.attr("href"));
  if (key === "") return null;
  const title = a.text();
  return title === "" ? null : { id: key, title };
}
function linkTags(links) {
  return links.flatMap((a) => linkTag(a) ?? []);
}
async function fetchDoc(url, headers) {
  return html.parse(await http.getText(url, headers), url);
}

// src/sites/manga-cherri.ts
var PAGE_SIZE = 24;
var STATES = ["ONGOING", "FINISHED", "PAUSED"];
function chipTags(links) {
  return uniqueBy(linkTags(links), (t) => t.id);
}
var manga_cherri_default = defineSource((ctx) => {
  return {
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      availableStates: STATES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const query = [];
      const q = queryText(filter);
      if (q !== void 0) query.push(`q=${urlEncode(q)}`);
      const tag = filter.tags[0];
      if (tag !== void 0) query.push(`genre=${urlEncode(tag.id)}`);
      const state = filter.states[0];
      if (state !== void 0) {
        const status = state === "ONGOING" ? "ongoing" : state === "FINISHED" ? "completed" : state === "PAUSED" ? "hiatus" : void 0;
        if (status !== void 0) query.push(`status=${status}`);
      }
      const sort = order === "NEWEST" ? "added" : order === "POPULARITY" ? "popular" : order === "ALPHABETICAL" ? "title" : order === "ALPHABETICAL_DESC" ? "title_desc" : "updated";
      query.push(`sort=${sort}`);
      query.push(`page=${Math.floor(offset / PAGE_SIZE) + 1}`);
      const domain = ctx.domain();
      const doc = await fetchDoc(`https://${domain}/manga?${query.join("&")}`);
      const seen = /* @__PURE__ */ new Set();
      const out = [];
      for (const card of doc.select("article.cherri-list-card")) {
        const a = card.first("h2 a[href*=/title/]");
        if (!a) continue;
        const href = pathIfAbsolute(a.attr("href"));
        if (href === void 0) continue;
        if (seen.has(href)) continue;
        seen.add(href);
        const title = textOpt(a);
        if (title === void 0) continue;
        const label = textOpt(card.first("small.eyebrow"));
        out.push({
          url: href,
          title,
          publicUrl: toAbsoluteUrl(href, domain),
          coverUrl: card.first("img")?.absUrl("src") ?? null,
          tags: chipTags(card.select("div.cherri-detail__chips a")),
          state: label === void 0 ? null : text2.stateFromLabel(label),
          description: textOpt(card.first("div.cherri-list-card__body > p")) ?? null
        });
      }
      return out;
    },
    async getDetails(manga) {
      const doc = await fetchDoc(toAbsoluteUrl(manga.url, ctx.domain()));
      const detail = doc.first("section.cherri-detail");
      const copy = detail?.first("div.cherri-detail__copy") ?? null;
      const inCopy = (css) => textOpt(copy?.first(css));
      const seen = /* @__PURE__ */ new Set();
      const rows = [];
      for (const a of doc.select("a.cherri-chapter-row")) {
        const href = pathIfAbsolute(a.attr("href"));
        if (href === void 0) continue;
        if (seen.has(href)) continue;
        seen.add(href);
        const strong = a.first("strong");
        const name = strong?.ownText() || textOpt(strong) || "Chapter";
        const seconds = parseF64(a.attr("data-created-at"));
        rows.push({ url: href, name, date: seconds === void 0 ? 0 : Math.trunc(seconds * 1e3) });
      }
      const chapters = chaptersOldestFirst(rows, "Chapter", (_, name) => text2.chapterNumber(name));
      const eyebrow = inCopy("p.eyebrow");
      return {
        url: manga.url,
        title: inCopy("h1") ?? manga.title,
        altTitle: inCopy("p.cherri-detail__alt") ?? manga.altTitle ?? null,
        coverUrl: detail?.first("div.cherri-detail__cover img")?.absUrl("src") ?? manga.coverUrl ?? null,
        tags: chipTags(copy?.select("nav.cherri-detail__chips a") ?? []),
        state: (eyebrow === void 0 ? null : text2.stateFromLabel(eyebrow)) ?? manga.state ?? null,
        // The bold paragraph after the description.
        author: textOpt(copy?.first("p > strong")) ?? null,
        chapters,
        description: inCopy("div.cherri-detail__description") ?? manga.description ?? null,
        largeCoverUrl: null
      };
    },
    async getPages(chapter) {
      const doc = await fetchDoc(toAbsoluteUrl(chapter.url, ctx.domain()));
      const srcs = [];
      for (const i of doc.select("img[data-page]")) {
        const src = i.absUrl("src");
        if (src && src.includes("/mangas/")) srcs.push(src);
      }
      return uniqueBy(srcs, (s) => s).map((u) => ({ url: u }));
    },
    async getFilterOptions() {
      const doc = await fetchDoc(`https://${ctx.domain()}/manga`);
      const tags = [];
      for (const option of doc.select("select[name=genre] option")) {
        const key = option.attr("value");
        if (key === "") continue;
        const title = textOpt(option);
        if (title === void 0) continue;
        tags.push({ id: key, title });
      }
      return { availableTags: tags, availableStates: STATES };
    }
  };
});
export {
  manga_cherri_default as default
};
