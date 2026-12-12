// src/sites/web-dex-scans.ts
import {
  crypto as crypto3,
  defineSource,
  dates,
  errors,
  http,
  text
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

// src/sites/web-dex-scans.ts
var PAGE_SIZE = 24;
var MAX_ROWS = 1e3;
var STATES = ["ONGOING", "FINISHED", "PAUSED"];
var TYPES = ["MANGA", "MANHWA", "MANHUA"];
var typeKey = (t) => t === "MANGA" ? "manga" : t === "MANHWA" ? "manhwa" : t === "MANHUA" ? "manhua" : void 0;
var statusKey = (s) => s === "ONGOING" ? "ongoing" : s === "FINISHED" ? "completed" : s === "PAUSED" ? "hiatus" : void 0;
var SCRIPT = /\/_next\/static\/chunks\/[A-Za-z0-9_.~-]+\.js/g;
var API_BASE = /https:\/\/apidb\.[A-Za-z0-9.-]+/;
var JWT = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
function isAnonKey(jwt) {
  const parts = jwt.split(".");
  if (parts.length !== 3) return false;
  let payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
  payload += "=".repeat((4 - payload.length % 4) % 4);
  const data = crypto3.base64Decode(payload);
  if (data === null) return false;
  try {
    return strOf(JSON.parse(crypto3.utf8Decode(data)), "role") === "anon";
  } catch {
    return false;
  }
}
function assetUrl(raw, domain) {
  if (raw === "") return void 0;
  const prefix = "/wp-content/uploads/";
  if (raw.startsWith(prefix)) return `https://cdn.${domain}/${raw.slice(prefix.length)}`;
  return toAbsoluteUrl(raw, domain);
}
function dateOf(value) {
  return typeof value === "string" ? dates.parseIso(value) : 0;
}
function intoObjects(v) {
  return Array.isArray(v) && v.every(isObject) ? v : [];
}
var web_dex_scans_default = defineSource((ctx) => {
  let cached = null;
  async function endpoint() {
    if (cached) return cached;
    const domain = ctx.domain();
    const home = await http.getText(`https://${domain}/`);
    const scripts = uniqueBy(home.match(SCRIPT) ?? [], (s) => s);
    for (const script of scripts) {
      let js;
      try {
        js = await http.getText(`https://${domain}${script}`);
      } catch {
        continue;
      }
      const base = API_BASE.exec(js)?.[0];
      if (base === void 0) continue;
      const key = (js.match(JWT) ?? []).find(isAnonKey);
      if (key === void 0) continue;
      cached = { base: `${base}/rest/v1`, key };
      return cached;
    }
    throw errors.unsupported("WebDexScans changed how its site reaches its library, so the app can't read it right now.");
  }
  async function rows(table, query) {
    const api = await endpoint();
    const url = `${api.base}/${table}?${query.join("&")}`;
    try {
      const v = await http.getJson(url, {
        apikey: api.key,
        Authorization: `Bearer ${api.key}`,
        Accept: "application/json"
      });
      return intoObjects(v);
    } catch (e) {
      if (errors.httpStatus(e) === 401) {
        cached = null;
        throw errors.unsupported("WebDexScans refused the request. Try again.");
      }
      throw e;
    }
  }
  function tag(row) {
    const id = strOf(row, "slug");
    const title = strOf(row, "name");
    return id === void 0 || title === void 0 ? void 0 : { id, title };
  }
  function mangaFrom(row, base, domain) {
    const slug = strOf(row, "slug");
    if (slug === void 0 || slug === "") return void 0;
    const rawTitle = strOf(row, "title");
    const title = rawTitle === void 0 ? "" : text.decodeHtmlEntities(rawTitle);
    if (title === "") return void 0;
    const url = `/series/${slug}`;
    const genres = Array.isArray(row.genres) ? row.genres : [];
    const tags = uniqueBy(
      genres.map(tag).filter((t) => t !== void 0),
      (t) => t.id
    );
    const people = uniqueBy(
      ["author", "artist"].map((k) => strOf(row, k)).filter((s) => s !== void 0 && s !== ""),
      (s) => s
    );
    const ratingRaw = numOf(row, "rating") ?? (strOf(row, "rating") === void 0 ? void 0 : parseF64(strOf(row, "rating")));
    const alt = strOf(row, "alternative_titles");
    const cover = strOf(row, "cover_url");
    const status = strOf(row, "status");
    const descRaw = strOf(row, "description");
    const description = descRaw === void 0 ? "" : text.stripHtml(descRaw);
    return {
      url,
      title,
      altTitle: alt !== void 0 && alt !== "" ? alt : base?.altTitle ?? null,
      publicUrl: `https://${domain}${url}`,
      rating: ratingRaw !== void 0 ? Math.fround(ratingRaw / 10) : base?.rating ?? -1,
      coverUrl: (cover === void 0 ? void 0 : assetUrl(cover, domain)) ?? base?.coverUrl ?? null,
      tags: tags.length === 0 ? base?.tags ?? [] : tags,
      state: (status === void 0 ? null : text.stateFromLabel(status)) ?? base?.state ?? null,
      author: people.length === 0 ? base?.author ?? null : people.join(", "),
      description: description !== "" ? description : base?.description ?? null
    };
  }
  return {
    sortOrders: ["POPULARITY", "UPDATED", "NEWEST", "RATING", "ALPHABETICAL"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: PAGE_SIZE,
    async getList(offset, order, filter) {
      const first = filter.tags[0];
      const query = first !== void 0 ? ["select=id,title,slug,cover_url,genres!inner(slug)", `genres.slug=eq.${urlEncode(first.id)}`] : ["select=id,title,slug,cover_url"];
      const q = filter.query === void 0 || filter.query === null ? "" : trimSpaces(filter.query);
      if (q !== "") query.push(`title=ilike.*${urlEncode(q.replace(/\*/g, " "))}*`);
      const type = filter.contentTypes.map(typeKey).find((t) => t !== void 0);
      if (type !== void 0) query.push(`type=eq.${type}`);
      const status = filter.states.map(statusKey).find((s) => s !== void 0);
      query.push(status !== void 0 ? `status=eq.${status}` : "status=neq.draft");
      query.push(
        order === "POPULARITY" ? "order=view_count.desc" : order === "RATING" ? "order=rating.desc.nullslast" : order === "ALPHABETICAL" ? "order=title.asc" : order === "NEWEST" ? "order=created_at.desc" : "order=updated_at.desc"
      );
      query.push(`offset=${offset}`, `limit=${PAGE_SIZE}`);
      const found = await rows("series", query);
      const domain = ctx.domain();
      return found.map((r) => mangaFrom(r, void 0, domain)).filter((m) => m !== void 0);
    },
    async getDetails(manga) {
      const parts = manga.url.split("/").filter((s) => s !== "");
      const slug = parts[parts.length - 1] ?? "";
      const series = (await rows("series", [`slug=eq.${urlEncode(slug)}`, "select=*,genres(name,slug)"]))[0];
      const id = series === void 0 ? void 0 : strOf(series, "id");
      if (series === void 0 || id === void 0) throw errors.notFound(manga.publicUrl);
      const entries = [];
      for (; ; ) {
        const batch = await rows("chapters", [
          `series_id=eq.${id}`,
          "select=id,chapter_number,title,slug,created_at,is_premium,free_at",
          "order=chapter_number.asc",
          `offset=${entries.length}`,
          `limit=${MAX_ROWS}`
        ]);
        entries.push(...batch);
        if (batch.length !== MAX_ROWS) break;
      }
      const now = Date.now();
      const chapters = [];
      for (const entry of entries) {
        const chapterId = strOf(entry, "id");
        if (chapterId === void 0) continue;
        if (get(entry, "is_premium") === true) {
          const free = dateOf(get(entry, "free_at"));
          if (free === 0 || free > now) continue;
        }
        const number = Math.fround(numOf(entry, "chapter_number") ?? 0);
        const rawName = strOf(entry, "title");
        const name = rawName === void 0 ? "" : trimSpaces(rawName);
        chapters.push({
          url: chapterId,
          name: `Chapter ${formatNumber(number)}` + (name !== "" ? ` \u2013 ${name}` : ""),
          number,
          uploadDate: dateOf(get(entry, "created_at"))
        });
      }
      const details = mangaFrom(series, manga, ctx.domain()) ?? { url: manga.url, title: manga.title };
      return { ...details, chapters, largeCoverUrl: details.coverUrl ?? null };
    },
    async getPages(chapter) {
      const found = await rows("pages", [
        `chapter_id=eq.${chapter.url}`,
        "select=image_url,page_number",
        "order=page_number.asc"
      ]);
      const domain = ctx.domain();
      const pages = [];
      for (const r of found) {
        const raw = strOf(r, "image_url");
        const url = raw === void 0 ? void 0 : assetUrl(raw, domain);
        if (url !== void 0) pages.push({ url });
      }
      if (pages.length === 0) throw errors.unsupported("This chapter is paid on WebDexScans and isn't free yet.");
      return pages;
    },
    async getFilterOptions() {
      const found = await rows("genres", [
        "select=name,slug,series_genres!inner(series_id)",
        "series_genres.limit=1",
        "order=name.asc"
      ]);
      return {
        availableTags: found.map(tag).filter((t) => t !== void 0),
        availableStates: STATES,
        availableContentTypes: TYPES
      };
    }
  };
});
export {
  web_dex_scans_default as default
};
