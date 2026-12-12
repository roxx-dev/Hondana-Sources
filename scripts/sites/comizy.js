// src/sites/comizy.ts
import {
  dates,
  defineSource,
  errors as errors2,
  http,
  text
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

// src/lib/json.ts
import { crypto as crypto2 } from "hondana";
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
function trimmedStr(v, key) {
  const x = get(v, key);
  if (typeof x !== "string") return void 0;
  const t = x.trim();
  return t === "" ? void 0 : t;
}
function intOf(v, key) {
  const x = key === void 0 ? v : get(v, key);
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9e15 ? x : void 0;
}
function objects(v) {
  return Array.isArray(v) && v.every(isObject) ? v : [];
}
function strings(v) {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : void 0;
}

// src/sites/comizy.ts
var API = "https://api.comizy.io";
var PAGE_SIZE = 20;
var MAX_PAGE = 500;
var ADULT_GENRES = ["adult", "smut", "hentai"];
var STATES = ["ONGOING", "FINISHED"];
var TYPES = ["MANGA", "MANHWA", "MANHUA"];
function typeParam(kind) {
  switch (kind) {
    case "MANGA":
      return "manga";
    case "MANHWA":
      return "manhwa";
    case "MANHUA":
      return "manhua";
    default:
      return null;
  }
}
function segments(url) {
  return (urlPath(url) ?? url).split("/").filter((s) => s !== "");
}
function names(v) {
  return objects(v).flatMap((o) => trimmedStr(o, "name") ?? []);
}
function genreTags(v) {
  return objects(v).flatMap((g) => {
    const slug = strOf(g, "slug");
    const name = strOf(g, "name");
    return slug === void 0 || name === void 0 ? [] : [{ id: slug, title: text.titleCase(name) }];
  });
}
var comizy_default = defineSource((ctx) => {
  async function api(path) {
    const json = await http.getJson(`${API}/${path}`, {
      Accept: "application/json",
      Referer: `https://${ctx.domain()}/`
    });
    if (get(json, "success") === false) {
      throw errors2.parse(`Comizy: ${strOf(json, "message") ?? "request refused"}`);
    }
    const data = get(json, "data");
    return data === void 0 ? null : data;
  }
  function mangaFrom(row) {
    const slug = strOf(row, "slug");
    const rawName = trimmedStr(row, "name");
    if (!slug || rawName === void 0) return null;
    const title = text.decodeHtmlEntities(rawName);
    if (title === "") return null;
    const url = `/${slug}`;
    const state = text.stateFromLabel(strOf(row, "status") ?? "");
    return {
      url,
      title,
      altTitle: trimmedStr(row, "alt_name") ?? names(get(row, "alt_names"))[0] ?? null,
      publicUrl: `https://${ctx.domain()}${url}`,
      coverUrl: trimmedStr(row, "cover") ?? null,
      isNsfw: get(row, "is_adult") === true,
      state,
      tags: genreTags(get(row, "genres")),
      description: trimmedStr(row, "summary") ?? null
    };
  }
  return {
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY", "RATING", "RELEVANCE"],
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
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      if (page > MAX_PAGE) return [];
      let path = `titles/search?page=${page}&limit=${PAGE_SIZE}`;
      const query = queryText(filter);
      if (query !== void 0) path += `&q=${urlEncode(query)}`;
      if (order === "RELEVANCE" && query !== void 0) path += "";
      else if (order === "NEWEST") path += "&sort=newest";
      else if (order === "POPULARITY") path += "&sort=views";
      else if (order === "RATING") path += "&sort=rating";
      else path += "&sort=latest";
      if (filter.tags.length > 0) path += `&genres=${filter.tags.map((t) => urlEncode(t.id)).join(",")}`;
      let excluded = [...ADULT_GENRES, ...filter.tagsExclude.map((t) => t.id)];
      excluded = excluded.filter((g) => !filter.tags.some((t) => t.id === g));
      if (excluded.length > 0) path += `&exclude=${excluded.map((g) => urlEncode(g)).join(",")}`;
      if (filter.states.length === 1) {
        const state = filter.states[0];
        if (state === "ONGOING") path += "&status=ongoing";
        else if (state === "FINISHED") path += "&status=completed";
        else return [];
      }
      for (const t of filter.contentTypes) {
        const kind = typeParam(t);
        if (kind !== null) {
          path += `&type=${kind}`;
          break;
        }
      }
      const author = filter.author?.trim();
      if (author) path += `&author=${urlEncode(author)}`;
      let data;
      try {
        data = await api(path);
      } catch (e) {
        if (page > 1) return [];
        throw e;
      }
      const items = get(data, "items");
      return Array.isArray(items) ? items.flatMap((row) => mangaFrom(row) ?? []) : [];
    },
    async getDetails(manga) {
      const firstSlug = segments(manga.url)[0] ?? "";
      const data = await api(`titles/by-slug/${urlEncode(firstSlug)}?include=details`);
      const title = get(data, "title");
      if (!isObject(title)) throw errors2.parse(`Comizy: no title ${firstSlug}`);
      const id = strOf(title, "id") ?? "";
      const slug = strOf(title, "slug") || firstSlug;
      let full = null;
      if (id !== "") {
        try {
          full = await api(`titles/${urlEncode(id)}/chapters`);
        } catch {
          full = null;
        }
      }
      const fullRows = full === null ? void 0 : get(full, "chapters");
      const titleRows = get(title, "chapters");
      const rowsRaw = Array.isArray(fullRows) && fullRows.length > 0 ? fullRows : Array.isArray(titleRows) ? titleRows : [];
      const parsed = [];
      for (const c of rowsRaw) {
        const chapterSlug = strOf(c, "slug");
        if (!chapterSlug) continue;
        const dateRaw = strOf(c, "updated_at") ?? strOf(c, "updatedAt");
        parsed.push({
          url: `/${slug}/${chapterSlug}`,
          name: trimmedStr(c, "name") ?? "",
          date: dateRaw === void 0 ? 0 : dates.parseIso(dateRaw)
        });
      }
      const chapters = chaptersOldestFirst(uniqueBy(parsed, (r) => r.url), "Chapter", (url, name) => {
        const fromName = text.chapterNumberInUrl(name);
        const fromUrl = text.chapterNumberInUrl(url);
        return fromName > 0 ? fromName : fromUrl > 0 ? fromUrl : null;
      });
      const people = names(get(title, "authors")).filter((a) => a.toLowerCase() !== "updating");
      const typeSlug = strOf(get(title, "type"), "slug");
      const hasKind = typeSlug === "manga" || typeSlug === "manhwa" || typeSlug === "manhua";
      const tags = genreTags(get(title, "genres")).filter((t) => !hasKind || !["manga", "manhwa", "manhua"].includes(t.id));
      const base = mangaFrom(title);
      const state = text.stateFromLabel(strOf(title, "status") ?? "");
      const result = {
        url: manga.url,
        title: trimmedStr(title, "name") ?? manga.title,
        isNsfw: base !== null ? base.isNsfw : manga.isNsfw,
        chapters
      };
      if (base?.altTitle) result.altTitle = base.altTitle;
      if (base?.coverUrl) result.coverUrl = base.coverUrl;
      if (tags.length > 0) result.tags = tags;
      if (state !== null) result.state = state;
      if (people.length > 0) result.author = people.join(", ");
      const summary = trimmedStr(title, "summary");
      if (summary !== void 0) result.description = summary;
      return result;
    },
    async getPages(chapter) {
      const parts = segments(chapter.url);
      if (parts.length !== 2) throw errors2.parse(`Comizy: odd chapter url ${chapter.url}`);
      const [slug, chapterSlug] = parts;
      const data = await api(`titles/by-slug/${urlEncode(slug)}/chapters/${urlEncode(chapterSlug)}?include=details`);
      const chapterJson = get(data, "chapter");
      let urls = strings(get(chapterJson, "images")) ?? [];
      if (urls.length === 0) urls = objects(get(chapterJson, "pages")).flatMap((p) => trimmedStr(p, "url") ?? []);
      return uniqueBy(urls, (u) => u).map((url) => ({ url }));
    },
    async getFilterOptions() {
      const data = await api("genres");
      const items = get(data, "items");
      const tags = [];
      if (Array.isArray(items)) {
        for (const g of items) {
          if ((intOf(g, "titles_count") ?? 1) <= 0) continue;
          const slug = strOf(g, "slug");
          if (ADULT_GENRES.includes(slug ?? "")) continue;
          const name = strOf(g, "name");
          if (slug === void 0 || name === void 0) continue;
          tags.push({ id: slug, title: text.titleCase(name) });
        }
      }
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    }
  };
});
export {
  comizy_default as default
};
