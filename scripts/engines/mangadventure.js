// src/engines/mangadventure/index.ts
import {
  defineSource,
  errors,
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
function numOf(v, key) {
  const x = get(v, key);
  return typeof x === "number" ? x : void 0;
}
function intOf(v, key) {
  const x = key === void 0 ? v : get(v, key);
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9e15 ? x : void 0;
}
function idKey(n) {
  return n !== void 0 && Number.isSafeInteger(n) && n >= 0 ? n : void 0;
}
function objects(v) {
  return Array.isArray(v) && v.every(isObject) ? v : [];
}
function strings(v) {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : void 0;
}

// src/lib/dom.ts
import { html, http, text } from "hondana";
function tag(id, title) {
  return { id, title };
}

// src/lib/text.ts
var BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
var TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");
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
function expandExponent(s) {
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/i.exec(s);
  if (!m) return s;
  const sign = m[1];
  const intPart = m[2];
  const digits = intPart + (m[3] ?? "");
  const point = intPart.length + Number(m[4]);
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${"0".repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}
function formatNumber(n) {
  const f = Math.fround(n);
  if (!Number.isFinite(f)) return String(f);
  if (Number.isInteger(f) && Math.abs(f) < 1e15) return String(f);
  for (let p = 1; p <= 9; p++) {
    const candidate = Number(f.toPrecision(p));
    if (Math.fround(candidate) === f) return expandExponent(String(candidate));
  }
  return expandExponent(String(f));
}
var FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
function parseF64(s) {
  return FLOAT.test(s) ? Number(s) : void 0;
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

// src/engines/mangadventure/index.ts
var PAGE_SIZE = 20;
var STATES = ["ONGOING", "FINISHED", "ABANDONED", "PAUSED"];
function sortSlug(order) {
  switch (order) {
    case "ALPHABETICAL":
      return "title";
    case "ALPHABETICAL_DESC":
      return "-title";
    case "POPULARITY":
      return "-views";
    case "POPULARITY_ASC":
      return "views";
    case "UPDATED_ASC":
      return "latest_upload";
    default:
      return "-latest_upload";
  }
}
function statusSlug(state) {
  switch (state) {
    case "FINISHED":
      return "completed";
    case "ABANDONED":
      return "canceled";
    case "PAUSED":
      return "hiatus";
    default:
      return "ongoing";
  }
}
function listParams(order, filter) {
  let params = "";
  const query = filter.query?.trim() ?? "";
  if (query !== "") params += `&title=${urlEncode(query)}`;
  const author = filter.author?.trim() ?? "";
  if (author !== "") params += `&author=${urlEncode(author)}`;
  const categories = [
    ...filter.tags.map((t) => urlEncode(t.id)),
    ...filter.tagsExclude.map((t) => `-${urlEncode(t.id)}`)
  ];
  if (categories.length > 0) params += `&categories=${categories.join(",")}`;
  const state = filter.states[0];
  params += `&status=${state === void 0 ? "any" : statusSlug(state)}`;
  return `${params}&sort=${sortSlug(order)}`;
}
function floatLabel(n) {
  return Number.isFinite(n) && Number.isInteger(n) && Math.abs(n) < 1e16 ? n.toFixed(1) : formatNumber(n);
}
var index_default = defineSource((ctx) => {
  const apiBase = () => `https://${ctx.domain()}/api/v2`;
  function mangaFrom(entry, domain) {
    const slug = strOf(entry, "slug");
    const title = strOf(entry, "title");
    if (slug === void 0 || title === void 0) return void 0;
    return {
      url: slug,
      title,
      publicUrl: toAbsoluteUrl(strOf(entry, "url") ?? `/reader/${slug}/`, domain),
      coverUrl: strOf(entry, "cover") ?? null
    };
  }
  function chaptersFrom(results) {
    const out = [];
    results.forEach((entry, i) => {
      const url = strOf(entry, "url");
      if (url === void 0) return;
      const number = Math.fround(numOf(entry, "number") ?? i + 1);
      const publishedText = strOf(entry, "published");
      const published = (publishedText === void 0 ? void 0 : parseF64(publishedText)) ?? numOf(entry, "published");
      const groups = strings(get(entry, "groups"));
      const fullTitle = strOf(entry, "full_title");
      const title = strOf(entry, "title");
      out.push({
        id: idKey(intOf(entry, "id")),
        url,
        name: (fullTitle !== void 0 && fullTitle !== "" ? fullTitle : void 0) ?? (title !== void 0 && title !== "" ? title : void 0) ?? `Chapter ${floatLabel(number)}`,
        number,
        volume: intOf(entry, "volume") ?? 0,
        scanlator: groups === void 0 ? null : groups.join(", "),
        uploadDate: published === void 0 ? 0 : Math.trunc(published)
      });
    });
    return out;
  }
  return {
    sortOrders: ["UPDATED", "UPDATED_ASC", "POPULARITY", "POPULARITY_ASC", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isAuthorSupported: true,
      availableStates: STATES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const params = listParams(order, filter);
      const api = apiBase();
      const pageUrl = (n) => `${api}/series?page=${n}${params}`;
      let root;
      try {
        root = await http2.getJson(pageUrl(page));
      } catch (error) {
        if (errors.httpStatus(error) === 404 && page > 1) {
          let previous;
          try {
            previous = await http2.getJson(pageUrl(page - 1));
          } catch {
            previous = void 0;
          }
          if (get(previous, "last") === true) return [];
        }
        throw error;
      }
      const domain = ctx.domain();
      const out = [];
      for (const e of objects(get(root, "results"))) {
        const m = mangaFrom(e, domain);
        if (m !== void 0) out.push(m);
      }
      return out;
    },
    async getDetails(manga) {
      const api = apiBase();
      const [detailsR, chaptersR] = await Promise.allSettled([
        http2.getJson(`${api}/series/${manga.url}`),
        http2.getJson(`${api}/series/${manga.url}/chapters?date_format=timestamp`)
      ]);
      if (detailsR.status === "rejected") throw detailsR.reason;
      if (chaptersR.status === "rejected") throw chaptersR.reason;
      const details = detailsR.value;
      const chapters = chaptersFrom(objects(get(chaptersR.value, "results")));
      const authors = [...strings(get(details, "authors")) ?? [], ...strings(get(details, "artists")) ?? []];
      const tags = (strings(get(details, "categories")) ?? []).map((c) => tag(c, text2.titleCase(c)));
      const stateLabel = strOf(details, "status");
      const description = strOf(details, "description");
      return {
        url: manga.url,
        title: strOf(details, "title") ?? manga.title,
        altTitle: strings(get(details, "aliases"))?.[0] ?? null,
        coverUrl: strOf(details, "cover") ?? void 0,
        tags: uniqueBy(tags, (t) => t.id),
        state: stateLabel === void 0 ? null : text2.stateFromLabel(stateLabel),
        author: authors[0] ?? null,
        chapters,
        description: description === void 0 ? null : text2.stripHtml(description)
      };
    },
    async getPages(chapter) {
      const path = chapter.url.replace(/^https?:\/\/[^/]+/, "");
      const parts = path.split("/").filter((p) => p !== "");
      const readerAt = parts.indexOf("reader");
      const series = readerAt >= 0 ? parts[readerAt + 1] : void 0;
      if (series === void 0) throw errors.parse(`Bad chapter URL ${chapter.url}`);
      const listing = await http2.getJson(`${apiBase()}/series/${series}/chapters?date_format=timestamp`);
      const wanted = parts.join("/");
      let id;
      for (const entry of objects(get(listing, "results"))) {
        const url = strOf(entry, "url");
        if (url === void 0 || url.replace(/^https?:\/\/[^/]+/, "").split("/").filter((p) => p !== "").join("/") !== wanted) continue;
        id = intOf(entry, "id");
        break;
      }
      if (id === void 0) throw errors.parse(`No chapter id for ${chapter.url}`);
      const root = await http2.getJson(`${apiBase()}/chapters/${id}/pages?track=true`);
      const pages = [];
      for (const e of objects(get(root, "results"))) {
        const image = strOf(e, "image");
        if (image !== void 0) pages.push({ url: image });
      }
      return pages;
    },
    async getFilterOptions() {
      const root = await http2.getJson(`${apiBase()}/categories`);
      const tags = [];
      for (const e of objects(get(root, "results"))) {
        const name = strOf(e, "name") ?? strOf(e, "id");
        if (name === void 0) continue;
        tags.push(tag(name.toLowerCase(), text2.titleCase(name)));
      }
      return { availableTags: tags, availableStates: STATES };
    }
  };
});
export {
  index_default as default
};
