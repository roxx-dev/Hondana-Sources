// src/sites/weeb-central.ts
import {
  dates,
  defineSource,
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
function trimSpaces(s) {
  return s.replace(TRIM_SPACES, "");
}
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

// src/sites/weeb-central.ts
var PAGE_SIZE = 32;
var STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
var TYPES = ["MANGA", "MANHWA", "MANHUA", "COMICS"];
function statusLabel(state) {
  switch (state) {
    case "ONGOING":
      return "Ongoing";
    case "FINISHED":
      return "Complete";
    case "PAUSED":
      return "Hiatus";
    case "ABANDONED":
      return "Canceled";
    default:
      return void 0;
  }
}
function typeLabel(t) {
  switch (t) {
    case "MANGA":
      return "Manga";
    case "MANHWA":
      return "Manhwa";
    case "MANHUA":
      return "Manhua";
    case "COMICS":
      return "OEL";
    default:
      return void 0;
  }
}
function metaValue(doc, label) {
  for (const li of doc.select("li")) {
    const strong = li.first("strong");
    if (!strong) continue;
    const strongText = strong.text();
    if (!strongText.startsWith(label)) continue;
    const value = trimSpaces(li.text().split(strongText).join(""));
    return value === "" ? null : value;
  }
  return null;
}
var weeb_central_default = defineSource((ctx) => {
  function listUrl(offset, order, filter) {
    const query = queryText(filter) ?? "";
    let sort;
    let ascending;
    switch (order) {
      case "UPDATED":
        [sort, ascending] = ["Latest Updates", false];
        break;
      case "UPDATED_ASC":
        [sort, ascending] = ["Latest Updates", true];
        break;
      case "NEWEST":
        [sort, ascending] = ["Recently Added", false];
        break;
      case "NEWEST_ASC":
        [sort, ascending] = ["Recently Added", true];
        break;
      case "ALPHABETICAL":
        [sort, ascending] = ["Alphabet", true];
        break;
      case "ALPHABETICAL_DESC":
        [sort, ascending] = ["Alphabet", false];
        break;
      case "POPULARITY_ASC":
        [sort, ascending] = ["Popularity", true];
        break;
      case "RELEVANCE":
        [sort, ascending] = query !== "" ? ["Best Match", false] : ["Popularity", false];
        break;
      default:
        [sort, ascending] = ["Popularity", false];
    }
    const author = trimSpaces(filter.author ?? "");
    let url = `https://${ctx.domain()}/search/data?limit=${PAGE_SIZE}&offset=${offset}&author=${urlEncode(author)}&official=Any&anime=Any&adult=Any&display_mode=Full%20Display&sort=${urlEncode(sort)}&order=${ascending ? "Ascending" : "Descending"}&text=${urlEncode(query)}`;
    for (const tag of filter.tags) url += `&included_tag=${urlEncode(tag.id)}`;
    for (const tag of filter.tagsExclude) url += `&excluded_tag=${urlEncode(tag.id)}`;
    for (const s of filter.states) {
      const label = statusLabel(s);
      if (label !== void 0) url += `&included_status=${label}`;
    }
    for (const t of filter.contentTypes) {
      const label = typeLabel(t);
      if (label !== void 0) url += `&included_type=${label}`;
    }
    return url;
  }
  function chapterListUrl(seriesUrl) {
    const domain = ctx.domain();
    const absolute = toAbsoluteUrl(seriesUrl, domain);
    const parts = absolute.split("/series/");
    const id = (parts[parts.length - 1] ?? "").split("/")[0] ?? "";
    if (id === "") return absolute;
    return `https://${domain}/series/${id}/full-chapter-list`;
  }
  return {
    sortOrders: [
      "POPULARITY",
      "POPULARITY_ASC",
      "UPDATED",
      "UPDATED_ASC",
      "NEWEST",
      "NEWEST_ASC",
      "ALPHABETICAL",
      "ALPHABETICAL_DESC"
    ],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isAuthorSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const url = listUrl(offset, order, filter);
      const doc = await fetchDoc(url);
      const domain = ctx.domain();
      const out = [];
      for (const article of doc.select("article")) {
        const link = article.first("a.line-clamp-1");
        const href = attrOpt(link, "href");
        const title = textOpt(link);
        if (href === void 0 || title === void 0) continue;
        out.push({
          url: href,
          title,
          publicUrl: toAbsoluteUrl(href, domain),
          // <source>s only carry srcset.
          coverUrl: article.first("img")?.absUrl("src") ?? null
        });
      }
      return out;
    },
    async getDetails(manga) {
      const detailsUrl = toAbsoluteUrl(manga.url, ctx.domain());
      const chaptersUrl = chapterListUrl(manga.url);
      const [page, chapterPage] = await joinAll([http2.getText(detailsUrl), http2.getText(chaptersUrl)]);
      const doc = html2.parse(page, detailsUrl);
      const chapterDoc = html2.parse(chapterPage, chaptersUrl);
      const tags = [...manga.tags];
      for (const a of doc.select("a[href*='included_tag=']")) {
        const t = textOpt(a);
        if (t !== void 0) tags.push({ id: t, title: t });
      }
      const links = chapterDoc.select("a[href*='/chapters/']").reverse();
      const chapters = links.flatMap((a, i) => {
        const href = attrOpt(a, "href");
        if (href === void 0) return [];
        const name = textOpt(a.first("span.grow span")) ?? a.text();
        return [
          {
            url: href,
            name: name === "" ? `Chapter ${i + 1}` : name,
            number: i + 1,
            uploadDate: dates.parseIso(attrOpt(a.first("time"), "datetime"))
          }
        ];
      });
      const out = {
        url: manga.url,
        title: textOpt(doc.first("h1")) ?? manga.title,
        isNsfw: metaValue(doc, "Adult Content")?.toLowerCase() === "yes",
        tags: uniqueBy(tags, (t) => t.id),
        state: text2.stateFromLabel(metaValue(doc, "Status") ?? ""),
        chapters,
        description: textOpt(doc.first("p.whitespace-pre-wrap"))
      };
      const cover = doc.first("picture img")?.absUrl("src");
      if (cover) out.coverUrl = cover;
      const author = metaValue(doc, "Author(s)");
      if (author !== null) out.author = author;
      return out;
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const rest = chapter.url.split("/chapters/");
      const id = (rest[rest.length - 1] ?? "").split("/")[0] ?? "";
      const url = `https://${domain}/chapters/${id}/images?is_prev=False&current_page=1&reading_style=long_strip`;
      const doc = await fetchDoc(url);
      const pages = doc.select("img").map((i) => i.absUrl("src")).filter((u) => u !== null);
      if (pages.length === 0) throw noImages(chapter.url, domain);
      return pages.map((u) => ({ url: u }));
    },
    async getFilterOptions() {
      const url = `https://${ctx.domain()}/search`;
      const doc = await fetchDoc(url);
      const names = doc.select("input[id^='tag-']").filter((i) => i.attr("id").endsWith("-value")).map((i) => attrOpt(i, "value")).filter((v) => v !== void 0);
      const tags = uniqueBy(names, (n) => n).map((n) => ({ id: n, title: n }));
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  weeb_central_default as default
};
