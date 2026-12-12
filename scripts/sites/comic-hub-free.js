// src/sites/comic-hub-free.ts
import {
  dates,
  defineSource,
  errors as errors2,
  html as html2,
  http as http2,
  text as text2
} from "hondana";

// src/lib/async.ts
async function settleAll(promises) {
  const results = await Promise.allSettled(promises);
  return results.map((r) => r.status === "fulfilled" ? { ok: true, value: r.value } : { ok: false, error: r.reason });
}
function unwrap(s) {
  if (!s.ok) throw s.error;
  return s.value;
}
async function joinAll(promises) {
  return (await settleAll(promises)).map(unwrap);
}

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
function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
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

// src/sites/comic-hub-free.ts
var PAGE_SIZE = 20;
var NON_GENRES = ["popular", "new", "hot", "completed", "ongoing", "follow"];
var DATE_PATTERN = "d-MMM-yyyy";
function tagOf(a) {
  const key = text2.lastPathSegment(a.attr("href")).split("-comic").join("");
  const name = a.text();
  if (key === "" || name === "") return null;
  return { id: key, title: name };
}
function rowsOf(doc) {
  const out = [];
  for (const tr of doc.select("tbody#list tr")) {
    const a = tr.first("a");
    const href = attrOpt(a, "href");
    if (!a || href === void 0) continue;
    const date = textOpt(tr.last("td"));
    out.push({ url: href, name: a.text(), date: date === void 0 ? 0 : dates.parse(DATE_PATTERN, date) });
  }
  return out;
}
var comic_hub_free_default = defineSource((ctx) => {
  async function loadIssues(baseUrl, first) {
    let collected = first;
    const seen = new Set(collected.map((r) => r.url));
    let next = 2;
    const batch = 4;
    while (collected.length > 0 && next <= 80) {
      const fetches = [];
      for (let page = next; page < next + batch; page++) {
        const url = `${baseUrl}?page=${page}`;
        fetches.push(
          (async () => {
            let source;
            try {
              source = await http2.getText(url);
            } catch (e) {
              if (errors2.httpStatus(e) === 404) return [];
              throw e;
            }
            return rowsOf(html2.parse(source, url));
          })()
        );
      }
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
    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      let url = `https://${domain}`;
      const query = queryText(filter);
      if (query !== void 0) {
        url += `/search-comic?key=${urlEncode(query)}&page=${page}`;
      } else {
        let list;
        const tag = filter.tags[0];
        const state = filter.states[0];
        if (tag) list = `${tag.id}-comic`;
        else if (state !== void 0) list = state === "FINISHED" ? "completed-comic" : "ongoing-comic";
        else list = order === "NEWEST" ? "new-comic" : "popular-comic";
        url += `/${list}`;
        if (page > 1) url += `?page=${page}`;
      }
      const doc = await fetchDoc(url);
      const out = [];
      for (const bx of doc.select("div.cartoon-box")) {
        const a = bx.first("h3 a") ?? bx.first("h2 a");
        const href = attrOpt(a, "href");
        const title = textOpt(a);
        if (href === void 0 || title === void 0) continue;
        const statusText = bx.select("div.detail").map((d) => d.text()).find((t) => t.startsWith("Status:"));
        const cover = bx.first("img")?.imageSrc();
        out.push({
          url: href,
          title,
          publicUrl: toAbsoluteUrl(href, domain),
          coverUrl: cover ? toAbsoluteUrl(cover, domain) : null,
          state: statusText === void 0 ? null : text2.stateFromLabel(statusText.split("Status:").join(""))
        });
      }
      return out;
    },
    async getDetails(manga) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(manga.url, domain);
      const doc = await fetchDoc(url);
      const fields = /* @__PURE__ */ new Map();
      for (const dt of doc.select("dl.movie-dl dt")) {
        const key = dt.text().split(":").join("").trim();
        const dd = dt.nextSibling();
        if (dd && dd.tag === "dd") fields.set(key.toLowerCase(), dd);
      }
      const tags = [];
      for (const a of fields.get("genres")?.select("a") ?? []) {
        const t = tagOf(a);
        if (t) tags.push(t);
      }
      const fieldText = (key) => textOpt(fields.get(key));
      const firstRows = rowsOf(doc);
      const out = {
        url: manga.url,
        title: manga.title,
        tags: uniqueBy(tags, (t) => t.id),
        author: fieldText("author")
      };
      const cover = doc.first("div.movie-image img")?.imageSrc();
      if (cover) out.coverUrl = toAbsoluteUrl(cover, domain);
      const state = text2.stateFromLabel(fieldText("status") ?? "");
      if (state !== null) out.state = state;
      const description = textOpt(doc.first("#film-content"));
      if (description !== void 0) out.description = description;
      out.chapters = await loadIssues(url, firstRows);
      return out;
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain) + "/all";
      const doc = await fetchDoc(url);
      const srcs = doc.select("img.chapter_img").map((i) => i.imageSrc()).filter((s) => s !== null).map((s) => s.trim()).filter((s) => s !== "").map((s) => toAbsoluteUrl(s, domain));
      const unique = uniqueBy(srcs, (s) => s);
      if (unique.length === 0) throw noImages(chapter.url, domain);
      return unique.map((u) => ({ url: u }));
    },
    async getFilterOptions() {
      const url = `https://${ctx.domain()}/`;
      const doc = await fetchDoc(url);
      const tags = [];
      for (const a of doc.select("a[href$=-comic]")) {
        const t = tagOf(a);
        if (t && !NON_GENRES.includes(t.id)) tags.push(t);
      }
      const unique = uniqueBy(tags, (t) => t.id).sort((a, b) => cmp(a.title, b.title));
      return { availableTags: unique, availableStates: ["ONGOING", "FINISHED"] };
    }
  };
});
export {
  comic_hub_free_default as default
};
