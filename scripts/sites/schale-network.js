// src/sites/schale-network.ts
import {
  defineSource,
  errors as errors2,
  http,
  siteCheck,
  signals,
  storage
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
function hostOf(url) {
  const m = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/(?:[^/?#@]*@)?(\[[^\]]*\]|[^/?#:]*)/.exec(url);
  return m ? (m[1] ?? "").toLowerCase() : "";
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
function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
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

// src/lib/json.ts
import { crypto as crypto2 } from "hondana";
function isObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function get(v, key) {
  return isObject(v) && Object.prototype.hasOwnProperty.call(v, key) ? v[key] : void 0;
}
function intOf(v, key) {
  const x = key === void 0 ? v : get(v, key);
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9e15 ? x : void 0;
}
function arrOf(v, key) {
  const x = get(v, key);
  return Array.isArray(x) ? x : [];
}

// src/sites/schale-network.ts
var API = "https://api.schale.network";
var TOKEN_KEY = "clearance";
var STORED_TOKEN_KEY = "hondana.schale.crt";
var STORED_AGENT_KEY = "hondana.schale.ua";
var PAGE_SIZE = 40;
var TYPES = ["MANGA", "OTHER"];
var CAT_MANGA = 1 << 1;
var CAT_OTHER = 1 << 2 | 1 << 3;
var CHAPTER_ID_PREFIX = "schale-";
var schale_network_default = defineSource((ctx) => {
  function headers() {
    const domain = ctx.domain();
    const out = {
      Origin: `https://${domain}`,
      Referer: `https://${domain}/`,
      Accept: "application/json"
    };
    const agent = storage.get(STORED_AGENT_KEY);
    if (agent !== null) out["User-Agent"] = agent;
    return out;
  }
  const getJson = (url) => http.getJson(url, headers());
  async function pagesWith(galleryUrl, token) {
    const domain = ctx.domain();
    const response = await http.post(`${API}/books/detail/${galleryUrl}?crt=${urlEncode(token)}`, "", headers());
    const detail = response.json();
    const qualities = get(detail, "data");
    const usable = (q) => {
      const entry = get(qualities, q);
      return intOf(get(entry, "id")) !== void 0 && typeof get(entry, "key") === "string";
    };
    const quality = ["1280", "1600", "980", "780", "0"].find(usable);
    if (quality === void 0) throw noImages(galleryUrl, domain);
    const selected = get(qualities, quality);
    const id = intOf(selected, "id") ?? 0;
    const key = get(selected, "key") ?? "";
    const info = await getJson(`${API}/books/data/${galleryUrl}/${id}/${key}/${quality}?crt=${urlEncode(token)}`);
    const base = get(info, "base");
    if (typeof base !== "string") throw noImages(galleryUrl, domain);
    const imageHost = hostOf(base);
    if (imageHost !== "") signals.imageHeaders(imageHost, { Origin: `https://${ctx.domain()}` });
    const pages = arrOf(info, "entries").map((e) => get(e, "path")).filter((p) => typeof p === "string").map((path) => ({ url: `${base}${path}` }));
    if (pages.length === 0) throw noImages(galleryUrl, domain);
    return pages;
  }
  async function accessToken(galleryUrl, rejected) {
    if (rejected !== null && storage.get(STORED_TOKEN_KEY) === rejected) storage.set(STORED_TOKEN_KEY, null);
    const stored = storage.get(STORED_TOKEN_KEY);
    if (stored !== null && stored !== "") return stored;
    const domain = ctx.domain();
    const request = (silent) => ({
      url: `https://${domain}/g/${galleryUrl}/read/1`,
      storageKey: TOKEN_KEY,
      prompt: "Complete the site's check to read. The app keeps the access the site gives you.",
      useImageUserAgent: false,
      cookieDomains: ["schale.network", domain],
      refused: rejected,
      silent
    });
    const grant = await siteCheck(request(true)) ?? await siteCheck(request(false));
    const token = grant === null ? null : grant.token.replace(/^[" ]+|[" ]+$/g, "");
    if (token === null || token === "" || token === rejected) {
      throw errors2.unsupported("SchaleNetwork asks for a quick check before reading. Open the chapter again to do it.");
    }
    storage.set(STORED_TOKEN_KEY, token);
    if (grant?.userAgent) storage.set(STORED_AGENT_KEY, grant.userAgent);
    return token;
  }
  return {
    sortOrders: ["POPULARITY", "UPDATED", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isAuthorSupported: true,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const terms = [`language:"^english$"`];
      const title = trimSpaces(filter.query ?? "");
      if (title !== "") terms.push(`title:"${title.replace(/"/g, "")}"`);
      for (const tag of filter.tags) terms.push(`tag:"^${tag.id.replace(/"/g, "")}$"`);
      for (const tag of filter.tagsExclude) terms.push(`-tag:"^${tag.id.replace(/"/g, "")}$"`);
      const author = trimSpaces(filter.author ?? "");
      if (author !== "") terms.push(`artist:"${author.replace(/"/g, "")}"`);
      let url = `${API}/books?page=${Math.floor(offset / PAGE_SIZE) + 1}&s=${urlEncode(terms.join(" "))}`;
      if (order === "POPULARITY") url += "&sort=8";
      else if (order === "ALPHABETICAL_DESC") url += "&sort=2";
      let cat = 0;
      for (const t of filter.contentTypes) {
        if (t === "MANGA") cat |= CAT_MANGA;
        else if (t === "OTHER") cat |= CAT_OTHER;
      }
      if (cat !== 0) url += `&cat=${cat}`;
      const root = await getJson(url);
      const domain = ctx.domain();
      const out = [];
      for (const entry of arrOf(root, "entries")) {
        const id = intOf(entry, "id");
        const key = get(entry, "key");
        const title2 = get(entry, "title");
        if (id === void 0 || typeof key !== "string" || typeof title2 !== "string" || title2 === "") continue;
        const path = `${id}/${key}`;
        const thumb = get(get(entry, "thumbnail"), "path");
        out.push({
          url: path,
          title: title2,
          publicUrl: `https://${domain}/g/${path}`,
          isNsfw: true,
          coverUrl: typeof thumb === "string" ? thumb : null,
          state: "FINISHED"
        });
      }
      return out;
    },
    async getFilterOptions() {
      const root = await getJson(`${API}/books/tags`);
      const names = [];
      if (Array.isArray(root)) {
        for (const t of root) {
          const name = get(t, "name");
          if (typeof name === "string") names.push(name);
        }
      }
      const tags = uniqueBy(names, (n) => n).map((name) => ({ id: name, title: capitalized(name) }));
      tags.sort((a, b) => cmp(a.title.toLowerCase(), b.title.toLowerCase()));
      return { availableTags: tags, availableContentTypes: TYPES };
    },
    async getDetails(manga) {
      const root = await getJson(`${API}/books/detail/${manga.url}`);
      const tags = arrOf(root, "tags");
      const names = (namespace) => {
        const out2 = [];
        for (const t of tags) {
          const ns = intOf(t, "namespace") ?? 0;
          const name = get(t, "name");
          if (ns === namespace && typeof name === "string") out2.push(name);
        }
        return out2;
      };
      const circles = names(2);
      const people = circles.length === 0 ? names(1) : circles;
      const genre = [];
      for (const t of tags) {
        const ns = intOf(t, "namespace") ?? 0;
        const name = get(t, "name");
        if (typeof name !== "string") continue;
        if ([0, 3, 8, 9, 10, 12].includes(ns)) genre.push({ id: name, title: capitalized(name) });
      }
      const thumbnails = get(root, "thumbnails");
      const thumbBase = get(thumbnails, "base");
      const thumbMain = get(get(thumbnails, "main"), "path");
      const cover = typeof thumbBase === "string" && typeof thumbMain === "string" ? `${thumbBase}${thumbMain}` : null;
      const pageCount = arrOf(thumbnails, "entries").length;
      const updated = get(root, "updated_at");
      const created = get(root, "created_at");
      const millis = typeof updated === "number" ? updated : typeof created === "number" ? created : null;
      const chapter = {
        id: `${CHAPTER_ID_PREFIX}${manga.url}`,
        url: manga.url,
        name: pageCount > 0 ? `Gallery (${pageCount} pages)` : "Gallery",
        number: 1,
        uploadDate: millis === null ? 0 : Math.trunc(millis)
      };
      const parodies = names(3);
      const rootTitle = get(root, "title");
      const out = {
        url: manga.url,
        title: typeof rootTitle === "string" && rootTitle.trim() !== "" ? rootTitle.trim() : manga.title,
        isNsfw: true,
        state: "FINISHED",
        author: people.length > 0 ? people.map(capitalized).join(", ") : null,
        chapters: [chapter],
        description: parodies.length > 0 ? `Parodies: ${parodies.map(capitalized).join(", ")}` : null,
        largeCoverUrl: cover
      };
      if (!manga.coverUrl && cover !== null) out.coverUrl = cover;
      if (genre.length > 0) out.tags = uniqueBy(genre, (t) => t.id);
      return out;
    },
    async getPages(chapter) {
      const galleryUrl = chapter.url;
      const token = await accessToken(galleryUrl, null);
      try {
        return await pagesWith(galleryUrl, token);
      } catch (e) {
        const status = errors2.httpStatus(e);
        if (status !== 401 && status !== 403) throw e;
        const fresh = await accessToken(galleryUrl, token);
        return await pagesWith(galleryUrl, fresh);
      }
    }
  };
});
export {
  schale_network_default as default
};
