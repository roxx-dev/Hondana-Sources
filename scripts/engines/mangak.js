// src/engines/mangak/index.ts
import {
  dates,
  defineSource,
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
function numOf(v, key) {
  const x = get(v, key);
  return typeof x === "number" ? x : void 0;
}
function intOf(v, key) {
  const x = key === void 0 ? v : get(v, key);
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9e15 ? x : void 0;
}
function objects(v) {
  return Array.isArray(v) && v.every(isObject) ? v : [];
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
function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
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

// src/engines/mangak/index.ts
var PAGE_SIZE = 24;
var TYPES = ["MANGA", "MANHWA", "MANHUA"];
var STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
function nonEmptyIn(row, key) {
  const v = get(row, key);
  return typeof v === "string" && v !== "" ? v : void 0;
}
function cleanSummary(s) {
  return (s.split("\n---")[0] ?? s).trim();
}
var index_default = defineSource((ctx) => {
  const referer = () => `https://${ctx.domain()}/`;
  function pagePropsIn(page, url) {
    const fail = () => errors.parse(`No page data at ${url}`);
    const start = page.indexOf('<script id="__NEXT_DATA__"');
    if (start < 0) throw fail();
    const gt = page.indexOf(">", start);
    if (gt < 0) throw fail();
    const open = gt + 1;
    const closeAt = page.indexOf("</script>", open);
    if (closeAt < 0) throw fail();
    let root;
    try {
      root = JSON.parse(page.slice(open, closeAt));
    } catch {
      throw fail();
    }
    const props = get(get(root, "props"), "pageProps");
    if (!isObject(props)) throw fail();
    return props;
  }
  async function pageProps(path) {
    const page = await http.getText(`https://${ctx.domain()}${path}`, { Referer: referer() });
    return pagePropsIn(page, path);
  }
  function tagOf(genre) {
    const id = nonEmptyIn(genre, "slug");
    const title = nonEmptyIn(genre, "name");
    return id !== void 0 && title !== void 0 ? { id, title } : null;
  }
  function mangaFrom(row, base, domain) {
    const slug = nonEmptyIn(row, "slug");
    const title = nonEmptyIn(row, "name");
    if (slug === void 0 || title === void 0) return null;
    if (get(row, "isDeleted") === true) return null;
    const url = `/${slug}`;
    const tags = uniqueBy(objects(get(row, "genres")).flatMap((g) => tagOf(g) ?? []), (t) => t.id);
    const authors = objects(get(row, "authors")).flatMap((a) => nonEmptyIn(a, "name") ?? []);
    const rating = numOf(row, "rating");
    const adult = get(row, "isAdult");
    const stateLabel = get(row, "status");
    const state = typeof stateLabel === "string" ? text.stateFromLabel(stateLabel) : null;
    const summary = get(row, "summary");
    const description = typeof summary === "string" ? cleanSummary(summary) : "";
    return {
      url,
      title,
      altTitle: nonEmptyIn(row, "altName") ?? base?.altTitle ?? null,
      publicUrl: `https://${domain}${url}`,
      rating: rating !== void 0 ? Math.fround(rating / 5) : base?.rating ?? -1,
      isNsfw: typeof adult === "boolean" ? adult : base?.isNsfw ?? false,
      coverUrl: nonEmptyIn(row, "cover") ?? base?.coverUrl ?? null,
      tags: tags.length === 0 ? base?.tags ?? [] : tags,
      state: state ?? base?.state ?? null,
      author: authors.length === 0 ? base?.author ?? null : authors.join(", "),
      description: description !== "" ? description : base?.description ?? null
    };
  }
  function chaptersOf(rows) {
    const ordered = rows.map((r, i) => ({ r, i })).sort((a, b) => (intOf(a.r, "number") ?? 0) - (intOf(b.r, "number") ?? 0) || a.i - b.i).map((x) => x.r);
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    ordered.forEach((row, index) => {
      const url = nonEmptyIn(row, "url");
      if (url === void 0) return;
      if (seen.has(url)) return;
      seen.add(url);
      const rawName = get(row, "name");
      const trimmed = typeof rawName === "string" ? trimSpaces(rawName) : "";
      const name = trimmed !== "" ? trimmed : `Chapter ${index + 1}`;
      const dateRaw = get(row, "updated_at");
      const date = typeof dateRaw === "string" ? dateRaw : get(row, "updatedAt");
      const group = get(row, "group");
      const scanlator = isObject(group) ? nonEmptyIn(group, "name") : void 0;
      out.push({
        url,
        name,
        number: text.chapterNumber(name) ?? index + 1,
        scanlator: scanlator ?? null,
        uploadDate: typeof date === "string" ? dates.parseIso(date) : 0
      });
    });
    return out;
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
      const query = [`page=${Math.floor(offset / PAGE_SIZE) + 1}`];
      const q = queryText(filter) ?? "";
      if (q !== "") query.push(`q=${urlEncode(q)}`);
      let sort;
      switch (order) {
        case "NEWEST":
          sort = "newest";
          break;
        case "POPULARITY":
          sort = "popular";
          break;
        case "RATING":
          sort = "rating";
          break;
        case "RELEVANCE":
          sort = q !== "" ? null : "latest";
          break;
        default:
          sort = "latest";
      }
      if (sort !== null) query.push(`sort=${sort}`);
      if (filter.tags.length > 0) query.push(`genres=${urlEncode(filter.tags.map((t) => t.id).sort(cmp).join(","))}`);
      if (filter.tagsExclude.length > 0) {
        query.push(`exclude=${urlEncode(filter.tagsExclude.map((t) => t.id).sort(cmp).join(","))}`);
      }
      for (const t of filter.contentTypes) {
        const kind = t === "MANGA" ? "manga" : t === "MANHWA" ? "manhwa" : t === "MANHUA" ? "manhua" : null;
        if (kind !== null) {
          query.push(`type=${kind}`);
          break;
        }
      }
      const author = filter.author?.trim();
      if (author) query.push(`author=${urlEncode(author)}`);
      const state = filter.states[0];
      if (state !== void 0) {
        const status = state === "ONGOING" ? "ongoing" : state === "FINISHED" ? "completed" : state === "PAUSED" ? "hiatus" : state === "ABANDONED" ? "cancelled" : null;
        if (status !== null) query.push(`status=${status}`);
      }
      const props = await pageProps(`/search?${query.join("&")}`);
      const domain = ctx.domain();
      return objects(get(props, "ssrItems")).flatMap((r) => mangaFrom(r, null, domain) ?? []);
    },
    async getDetails(manga) {
      const props = await pageProps(manga.url);
      const row = get(props, "initialManga");
      if (!isObject(row)) throw errors.notFound(manga.publicUrl);
      const domain = ctx.domain();
      const details = mangaFrom(row, manga, domain) ?? { url: manga.url, title: manga.title };
      const id = nonEmptyIn(row, "id");
      let rows = objects(get(row, "chapters"));
      if (id !== void 0) {
        let full = [];
        try {
          const api = await http.getJson(`https://api.${domain}/titles/${id}/chapters`, {
            Referer: referer(),
            Origin: `https://${domain}`
          });
          full = objects(get(get(api, "data"), "chapters"));
        } catch {
        }
        if (full.length >= rows.length) rows = full;
      }
      return { ...details, url: manga.url, chapters: chaptersOf(rows) };
    },
    async getPages(chapter) {
      const props = await pageProps(chapter.url);
      const images = get(get(props, "initialChapter"), "images");
      const pages = [];
      if (Array.isArray(images)) {
        for (const item of images) {
          const url = typeof item === "string" ? item : get(item, "url");
          if (typeof url === "string" && url !== "") pages.push({ url });
        }
      }
      return pages;
    },
    async getFilterOptions() {
      const props = await pageProps("/genres");
      return {
        availableTags: objects(get(props, "genres")).flatMap((g) => tagOf(g) ?? []),
        availableStates: STATES,
        availableContentTypes: TYPES
      };
    }
  };
});
export {
  index_default as default
};
