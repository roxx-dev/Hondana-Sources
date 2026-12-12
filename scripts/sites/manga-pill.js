// src/sites/manga-pill.ts
import {
  defineSource,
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

// src/sites/manga-pill.ts
var PAGE_SIZE = 50;
var STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED", "UPCOMING"];
var TYPES = ["MANGA", "MANHUA", "COMICS"];
function statusSlug(state) {
  switch (state) {
    case "FINISHED":
      return "finished";
    case "PAUSED":
      return "on hiatus";
    case "ABANDONED":
      return "discontinued";
    case "UPCOMING":
      return "not yet published";
    default:
      return "publishing";
  }
}
function typeSlug(kind) {
  switch (kind) {
    case "MANGA":
      return "manga";
    case "MANHUA":
      return "manhua";
    case "COMICS":
      return "oel";
    default:
      return void 0;
  }
}
function labelledValue(doc, label) {
  for (const l of doc.select("label")) {
    if (l.text() === label) {
      const value = l.nextSibling();
      if (value) return textOpt(value);
    }
  }
  return void 0;
}
function mergeCards(doc) {
  const order = [];
  const titles = /* @__PURE__ */ new Map();
  const covers = /* @__PURE__ */ new Map();
  for (const a of doc.select("a[href^='/manga/']")) {
    const href = attrOpt(a, "href");
    if (href === void 0) continue;
    if (!titles.has(href) && !covers.has(href)) order.push(href);
    const t = a.text().trim();
    if (t !== "" && !titles.has(href)) titles.set(href, t);
    if (!covers.has(href)) {
      const img = a.first("img");
      const src = img ? img.absUrl("data-src") ?? img.absUrl("src") : null;
      if (src !== null) covers.set(href, src);
    }
  }
  const out = [];
  for (const href of order) {
    const title = titles.get(href);
    if (title === void 0) continue;
    out.push({ href, title, cover: covers.get(href) ?? null });
  }
  return out;
}
var manga_pill_default = defineSource((ctx) => {
  function listUrl(offset, filter) {
    let url = `https://${ctx.domain()}/search?page=${Math.floor(offset / PAGE_SIZE) + 1}`;
    const query = queryText(filter);
    if (query !== void 0) url += `&q=${urlEncode(query)}`;
    for (const tag of filter.tags) url += `&genre=${urlEncode(tag.id)}`;
    const kind = filter.contentTypes.map(typeSlug).find((s) => s !== void 0);
    if (kind !== void 0) url += `&type=${kind}`;
    const state = filter.states[0];
    if (state !== void 0) url += `&status=${urlEncode(statusSlug(state))}`;
    return url;
  }
  function parseRecent(doc) {
    const domain = ctx.domain();
    const items = [];
    for (const card of doc.select("div.grid > div")) {
      const a = card.first("a[href^='/manga/']");
      const href = attrOpt(a, "href");
      if (!a || href === void 0) continue;
      const title = textOpt(a);
      if (title === void 0) continue;
      const img = card.first("img");
      items.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: img ? img.absUrl("data-src") ?? img.absUrl("src") : null
      });
    }
    return uniqueBy(items, (m) => m.url);
  }
  return {
    sortOrders: ["UPDATED"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, _order, filter) {
      const unfiltered = queryText(filter) === void 0 && filter.tags.length === 0 && filter.states.length === 0 && !filter.contentTypes.some((t) => typeSlug(t) !== void 0);
      if (unfiltered) {
        if (offset > 0) return [];
        const url2 = `https://${ctx.domain()}/chapters`;
        return parseRecent(await fetchDoc(url2));
      }
      const url = listUrl(offset, filter);
      const doc = await fetchDoc(url);
      const domain = ctx.domain();
      return mergeCards(doc).map(({ href, title, cover }) => ({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: cover
      }));
    },
    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = await fetchDoc(url);
      const tags = [...manga.tags];
      for (const a of doc.select("a[href*='genre=']")) {
        const name = a.text().trim();
        if (name !== "") tags.push({ id: name, title: name });
      }
      const links = doc.select("a[href^='/chapters/']").reverse();
      const chapters = links.flatMap((a, i) => {
        const href = attrOpt(a, "href");
        return href === void 0 ? [] : [{ url: href, name: textOpt(a) ?? `Chapter ${i + 1}`, number: i + 1 }];
      });
      const out = {
        url: manga.url,
        title: textOpt(doc.first("h1")) ?? manga.title,
        tags: uniqueBy(tags, (t) => t.id),
        state: text2.stateFromLabel(labelledValue(doc, "Status") ?? ""),
        chapters,
        description: textOpt(doc.first("p.text--secondary"))
      };
      const cover = doc.first("img[data-src]")?.absUrl("data-src");
      if (cover) out.coverUrl = cover;
      return out;
    },
    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = await fetchDoc(url);
      const pages = doc.select("img.js-page").map((i) => i.absUrl("data-src") ?? i.absUrl("src")).filter((u) => u !== null);
      if (pages.length === 0) throw noImages(chapter.url, domain);
      return pages.map((u) => ({ url: u }));
    },
    async getFilterOptions() {
      const url = `https://${ctx.domain()}/search?q=a`;
      const doc = await fetchDoc(url);
      const values = doc.select("input[name='genre']").map((i) => i.attr("value")).filter((v) => v !== "");
      const tags = uniqueBy(values, (v) => v).map((v) => ({ id: v, title: v }));
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  manga_pill_default as default
};
