// src/sites/manga-ck.ts
import {
  dates,
  defineSource,
  errors as errors2,
  html as html2,
  http as http2,
  text as text2
} from "hondana";

// src/lib/json.ts
import { crypto } from "hondana";
function isObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function get(v, key) {
  return isObject(v) && Object.prototype.hasOwnProperty.call(v, key) ? v[key] : void 0;
}
function strOf(v, key) {
  const x = get(v, key);
  return typeof x === "string" ? x : void 0;
}
function intOf(v, key) {
  const x = key === void 0 ? v : get(v, key);
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9e15 ? x : void 0;
}

// src/lib/chapters.ts
import { errors } from "hondana";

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
      for (const b of crypto2.utf8Encode(ch)) bytes.push(b);
      i += ch.length;
    }
  }
  return crypto2.utf8Decode(Uint8Array.from(bytes));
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
function urlPath(link) {
  if (!link) return void 0;
  const parsed = link.startsWith("//") ? linkParts(`https://${link.slice(2)}`) : linkParts(link);
  return parsed && parsed.path !== "" ? parsed.path : link;
}

// src/lib/text.ts
var BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
var TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");
function nonEmpty(s) {
  return s === void 0 || s === null || s === "" ? void 0 : s;
}
function trimNonEmpty(s) {
  const t = s?.trim() ?? "";
  return t === "" ? void 0 : t;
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
function capitalized(s) {
  let out = "";
  let prev;
  for (const c of s) {
    const startsWord = prev === void 0 || !(/\p{L}/u.test(prev) || prev === "'" || prev === "\u2019");
    out += startsWord ? c.toUpperCase() : c.toLowerCase();
    prev = c;
  }
  return out;
}

// src/lib/chapters.ts
function noImages(chapterUrl, domain) {
  return errors.parse(`No images for ${toAbsoluteUrl(chapterUrl, domain)}`);
}
function requirePages(urls, chapterUrl, domain) {
  const unique = uniqueBy(urls, (u) => u);
  if (unique.length === 0) throw noImages(chapterUrl, domain);
  return unique.map((url) => ({ url }));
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

// src/sites/manga-ck.ts
var PAGE_SIZE = 24;
var STATES = ["ONGOING", "FINISHED", "PAUSED"];
var TYPES = ["MANGA", "MANHWA", "MANHUA"];
var stateTerm = (s) => s === "ONGOING" ? 34 : s === "FINISHED" ? 35 : s === "PAUSED" ? 347 : void 0;
var typeTerm = (t) => t === "MANGA" ? 30 : t === "MANHWA" ? 32 : t === "MANHUA" ? 31 : void 0;
var idList = (ids) => ids.map(String).join(",");
function termId(id) {
  return /^[+-]?\d+$/.test(id) && Number.isSafeInteger(Number(id)) ? Number(id) : void 0;
}
function embeddedTerms(row) {
  const groups = get(get(row, "_embedded"), "wp:term");
  if (!Array.isArray(groups)) return [];
  const terms = [];
  for (const group of groups) {
    if (!Array.isArray(group)) return [];
    for (const term of group) {
      if (!isObject(term)) return [];
      terms.push(term);
    }
  }
  return terms;
}
var manga_ck_default = defineSource((ctx) => {
  const api = () => `https://${ctx.domain()}/wp-json/wp/v2`;
  async function coverUrls(ids) {
    const wanted = ids.filter((id) => id > 0);
    const result = /* @__PURE__ */ new Map();
    if (wanted.length === 0) return result;
    const url = `${api()}/media?include=${idList(wanted)}&per_page=${wanted.length}&_fields=id,source_url`;
    let rows;
    try {
      rows = await http2.getJson(url);
    } catch {
      return result;
    }
    for (const row of Array.isArray(rows) ? rows : []) {
      const id = intOf(row, "id");
      const src = strOf(row, "source_url");
      if (id !== void 0 && src !== void 0) result.set(id, src);
    }
    return result;
  }
  async function termIds(taxonomy, query) {
    const json = await http2.getJson(`${api()}/${taxonomy}?${query}&per_page=100&_fields=id`);
    return (Array.isArray(json) ? json : []).map((r) => intOf(r, "id")).filter((i) => i !== void 0);
  }
  function mangaOf(row, cover) {
    const link = strOf(row, "link");
    if (link === void 0) return void 0;
    const rendered = strOf(get(row, "title"), "rendered");
    const title = nonEmpty(rendered === void 0 ? void 0 : text2.decodeHtmlEntities(rendered));
    if (title === void 0) return void 0;
    return { url: urlPath(link) ?? "", title, publicUrl: link, coverUrl: cover ?? null };
  }
  return {
    sortOrders: ["UPDATED", "NEWEST", "NEWEST_ASC", "ALPHABETICAL", "ALPHABETICAL_DESC", "RELEVANCE"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isYearSupported: true,
      isAuthorSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      let url = `${api()}/manga?per_page=${PAGE_SIZE}&page=${page}&_fields=id,link,title,featured_media`;
      const query = trimNonEmpty(filter.query);
      if (query !== void 0) url += `&search=${urlEncode(query)}`;
      url += order === "RELEVANCE" && query !== void 0 ? "" : order === "NEWEST" ? "&orderby=date&order=desc" : order === "NEWEST_ASC" ? "&orderby=date&order=asc" : order === "ALPHABETICAL" ? "&orderby=title&order=asc" : order === "ALPHABETICAL_DESC" ? "&orderby=title&order=desc" : "&orderby=modified&order=desc";
      if (filter.tags.length > 0) {
        const ids = idList(filter.tags.map((t) => termId(t.id)).filter((i) => i !== void 0));
        url += `&Genres%5Bterms%5D=${ids}&Genres%5Boperator%5D=AND`;
      }
      if (filter.tagsExclude.length > 0) {
        const ids = idList(filter.tagsExclude.map((t) => termId(t.id)).filter((i) => i !== void 0));
        url += `&Genres_exclude=${ids}`;
      }
      const states = filter.states.map(stateTerm).filter((i) => i !== void 0);
      if (states.length > 0) url += `&manga-status=${idList(states)}`;
      const types = filter.contentTypes.map(typeTerm).filter((i) => i !== void 0);
      if (types.length > 0) url += `&comic-type=${idList(types)}`;
      if (filter.year !== void 0 && filter.year !== null && filter.year > 0) {
        const ids = await termIds("realised", `slug=${filter.year}`);
        if (ids.length === 0) return [];
        url += `&realised=${idList(ids)}`;
      }
      const author = trimNonEmpty(filter.author);
      if (author !== void 0) {
        const ids = await termIds("authors", `search=${urlEncode(author)}`);
        if (ids.length === 0) return [];
        url += `&authors=${idList(ids)}`;
      }
      let json;
      try {
        json = await http2.getJson(url);
      } catch (e) {
        if (errors2.httpStatus(e) === 400 && page > 1) return [];
        throw e;
      }
      const rows = Array.isArray(json) ? json : [];
      const covers = await coverUrls(rows.map((r) => intOf(r, "featured_media")).filter((i) => i !== void 0));
      const out = [];
      for (const row of rows) {
        const media = intOf(row, "featured_media");
        const m = mangaOf(row, media === void 0 ? void 0 : covers.get(media));
        if (m !== void 0) out.push(m);
      }
      return out;
    },
    async getDetails(manga) {
      const segments = manga.url.split("/").filter((s) => s !== "");
      const slug = segments[segments.length - 1] ?? "";
      const pageUrl = toAbsoluteUrl(manga.url, ctx.domain());
      const infoUrl = `${api()}/manga?slug=${urlEncode(slug)}&_embed=wp:term&_fields=id,title,content,_links,_embedded`;
      const [info, page] = await Promise.allSettled([http2.getJson(infoUrl), http2.getText(pageUrl)]);
      if (page.status === "rejected") throw page.reason;
      const infoRows = info.status === "fulfilled" ? info.value : void 0;
      const row = Array.isArray(infoRows) ? infoRows[0] : void 0;
      const terms = embeddedTerms(row);
      const names = (taxonomy) => terms.filter((t) => strOf(t, "taxonomy") === taxonomy).map((t) => {
        const n = strOf(t, "name");
        return n === void 0 ? void 0 : nonEmpty(text2.decodeHtmlEntities(n));
      }).filter((n) => n !== void 0);
      const genreTags = [];
      for (const t of terms) {
        if (strOf(t, "taxonomy") !== "Genres") continue;
        const id = intOf(t, "id");
        const name = strOf(t, "name");
        if (id === void 0 || name === void 0) continue;
        genreTags.push({ id: String(id), title: text2.decodeHtmlEntities(name) });
      }
      const tags = uniqueBy(genreTags, (t) => t.id);
      const doc = html2.parse(page.value, pageUrl);
      const content = strOf(get(row, "content"), "rendered");
      const description = (content === void 0 ? void 0 : textOpt(html2.parse(content, pageUrl).first("p"))) ?? textOpt(doc.first("td.manga-description p"));
      const rows = [];
      for (const li of doc.select("ul.chapterslist li")) {
        const a = li.first("a");
        const href = attrOpt(a, "href");
        if (a === null || href === void 0) continue;
        rows.push({ href, name: a.ownText(), date: dates.parseRelativeEnglish(textOpt(li.first(".entry-date"))) });
      }
      const chapters = uniqueBy([...rows].reverse(), (r) => r.href).map((r, index) => {
        const number = text2.chapterNumberInUrl(r.href);
        const name = nonEmpty(r.name);
        return {
          url: r.href,
          name: name !== void 0 ? capitalized(name) : `Chapter ${index + 1}`,
          number: number === 0 ? index + 1 : number,
          uploadDate: r.date
        };
      });
      const rendered = strOf(get(row, "title"), "rendered");
      const title = nonEmpty(rendered === void 0 ? void 0 : text2.decodeHtmlEntities(rendered));
      const authors = names("authors");
      const status = names("manga-status")[0];
      return {
        url: manga.url,
        title: title ?? textOpt(doc.first("h1.entry-title")) ?? manga.title,
        altTitle: names("alternative")[0] ?? manga.altTitle ?? null,
        coverUrl: doc.first(".manga-cover img, .ifenzi-cover img")?.imageSrc() ?? manga.coverUrl ?? null,
        tags: tags.length === 0 ? manga.tags : tags,
        state: (status === void 0 ? null : text2.stateFromLabel(status)) ?? manga.state ?? null,
        author: authors.length === 0 ? manga.author ?? null : authors.join(", "),
        chapters,
        description: description ?? manga.description ?? null
      };
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = await fetchDoc(url);
      const srcs = (css) => doc.select(css).map((i) => i.imageSrc()).filter((s) => s !== null);
      let found = srcs("img.aligncenter");
      if (found.length === 0) found = srcs("img[alt*=' - chapter ']");
      if (found.length === 0) found = srcs(".entry-content img");
      return requirePages(found.map((s) => toAbsoluteUrl(s, domain)), chapter.url, domain);
    },
    async getFilterOptions() {
      const json = await http2.getJson(`${api()}/Genres?per_page=100&_fields=id,name,count`);
      const tags = [];
      for (const row of Array.isArray(json) ? json : []) {
        const id = intOf(row, "id");
        const name = strOf(row, "name");
        if (id === void 0 || name === void 0) continue;
        if ((intOf(row, "count") ?? 0) <= 0) continue;
        tags.push({ id: String(id), title: text2.decodeHtmlEntities(name) });
      }
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  manga_ck_default as default
};
