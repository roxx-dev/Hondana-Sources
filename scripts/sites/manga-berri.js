// src/sites/manga-berri.ts
import { dates, defineSource, text as text2 } from "hondana";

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
async function fetchDoc(url, headers) {
  return html.parse(await http.getText(url, headers), url);
}

// src/sites/manga-berri.ts
var PAGE_SIZE = 24;
var STATES = ["ONGOING", "FINISHED", "ABANDONED"];
var manga_berri_default = defineSource((ctx) => {
  return {
    sortOrders: ["UPDATED", "POPULARITY", "ALPHABETICAL"],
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
        const status = state === "ONGOING" ? "Ongoing" : state === "FINISHED" ? "Finished" : state === "ABANDONED" ? "Discontinued" : void 0;
        if (status !== void 0) query.push(`status=${status}`);
      }
      const sort = order === "POPULARITY" ? "popular" : order === "ALPHABETICAL" ? "title" : "latest";
      query.push(`sort=${sort}`);
      query.push(`page=${Math.floor(offset / PAGE_SIZE) + 1}`);
      const domain = ctx.domain();
      const doc = await fetchDoc(`https://${domain}/browse?${query.join("&")}`);
      const seen = /* @__PURE__ */ new Set();
      const out = [];
      for (const card of doc.select("article.manga-card")) {
        const a = card.first("a[href*=/title/]");
        if (!a) continue;
        const href = pathIfAbsolute(a.attr("href"));
        if (href === void 0) continue;
        if (seen.has(href)) continue;
        seen.add(href);
        const title = textOpt(card.first("h3"));
        if (title === void 0) continue;
        const label = textOpt(card.first("span.cover-label"));
        out.push({
          url: href,
          title,
          publicUrl: toAbsoluteUrl(href, domain),
          coverUrl: card.first("img")?.absUrl("src") ?? null,
          state: label === void 0 ? null : text2.stateFromLabel(label)
        });
      }
      return out;
    },
    async getDetails(manga) {
      const doc = await fetchDoc(toAbsoluteUrl(manga.url, ctx.domain()));
      const detail = doc.first("section.detail");
      const tags = [];
      for (const a of detail?.select("div.tags a") ?? []) {
        const name = textOpt(a);
        if (name !== void 0) tags.push({ id: name, title: name });
      }
      const eyebrowText = textOpt(detail?.first("div.eyebrow"));
      const eyebrow = eyebrowText === void 0 ? void 0 : (eyebrowText.split("\xB7")[0] ?? "").trim();
      const seen = /* @__PURE__ */ new Set();
      const rows = [];
      for (const a of doc.select("a[data-chapter-group=chapters]")) {
        const href = pathIfAbsolute(a.attr("href"));
        if (href === void 0) continue;
        if (seen.has(href)) continue;
        seen.add(href);
        const name = textOpt(a.first("strong")) ?? "Chapter";
        const spanText = textOpt(a.first("span"));
        const stamp = spanText === void 0 ? void 0 : (spanText.split("\xB7").pop() ?? "").split("\u2197").join("").trim();
        rows.push({ url: href, name, date: stamp === void 0 ? 0 : dates.parse("MMM d, yyyy", stamp) });
      }
      const chapters = chaptersOldestFirst(rows, "Chapter", (_, name) => text2.chapterNumber(name));
      return {
        url: manga.url,
        title: textOpt(detail?.first("h1")) ?? manga.title,
        coverUrl: detail?.first("img.detail-cover")?.absUrl("src") ?? manga.coverUrl ?? null,
        tags: uniqueBy(tags, (t) => t.id),
        state: (eyebrow === void 0 ? null : text2.stateFromLabel(eyebrow)) ?? manga.state ?? null,
        author: textOpt(detail?.first("p.muted")) ?? null,
        chapters,
        description: textOpt(detail?.first("p.synopsis")) ?? null
      };
    },
    async getPages(chapter) {
      const doc = await fetchDoc(toAbsoluteUrl(chapter.url, ctx.domain()));
      const srcs = [];
      for (const i of doc.select("img[data-page-image], img[src*=/media/source/page/]")) {
        const src = i.absUrl("src");
        if (src && src.includes("/media/source/page/")) srcs.push(src);
      }
      return uniqueBy(srcs, (s) => s).map((u) => ({ url: u }));
    },
    async getFilterOptions() {
      const doc = await fetchDoc(`https://${ctx.domain()}/browse`);
      const seen = /* @__PURE__ */ new Set();
      const tags = [];
      for (const option of doc.select("select[name=genre] option")) {
        const name = textOpt(option);
        if (name === void 0) continue;
        if (name.startsWith("All genres") || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        tags.push({ id: name, title: name });
      }
      return { availableTags: tags, availableStates: STATES };
    }
  };
});
export {
  manga_berri_default as default
};
