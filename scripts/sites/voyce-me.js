// src/sites/voyce-me.ts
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

// src/lib/json.ts
import { crypto as crypto2 } from "hondana";
function isObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function get(v, key) {
  return isObject(v) && Object.prototype.hasOwnProperty.call(v, key) ? v[key] : void 0;
}
function at(v, path) {
  let cur = v;
  for (const k of path) {
    cur = get(cur, k);
    if (cur === void 0) return void 0;
  }
  return cur;
}
function intOf(v, key) {
  const x = key === void 0 ? v : get(v, key);
  return typeof x === "number" && Number.isInteger(x) && Math.abs(x) < 9e15 ? x : void 0;
}
function arrOf(v, key) {
  const x = get(v, key);
  return Array.isArray(x) ? x : [];
}
function objects(v) {
  return Array.isArray(v) && v.every(isObject) ? v : [];
}
function sortedJson(value) {
  const sort = (v) => {
    if (Array.isArray(v)) return v.map(sort);
    if (isObject(v)) {
      const out = {};
      for (const k of Object.keys(v).sort()) out[k] = sort(v[k]);
      return out;
    }
    return v;
  };
  return JSON.stringify(sort(value));
}

// src/sites/voyce-me.ts
var PAGE_SIZE = 20;
var STATES = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
function statusValues(state) {
  switch (state) {
    case "ONGOING":
      return ["ongoing"];
    case "FINISHED":
      return ["completed"];
    case "PAUSED":
      return ["hiatus", "indefinite hiatus"];
    case "ABANDONED":
      return ["dropped"];
    default:
      return [];
  }
}
var GRAPHQL = "https://hasura.voyce.me/v1/graphql";
var STATIC_URL = "https://dlkfxmdtxtzpb.cloudfront.net/";
var SERIES_FILTER = "publish: { _eq: 1 }, type: { id: { _in: [2, 4] } }";
var CHAPTER_ID_PREFIX = "voyce-";
var voyce_me_default = defineSource((ctx) => {
  async function query(queryText, variables) {
    const domain = ctx.domain();
    const response = await http.post(GRAPHQL, sortedJson({ query: queryText, variables }), {
      "Content-Type": "application/json",
      Origin: `https://${domain}`,
      Referer: `https://${domain}/`
    });
    const root = response.json();
    const first = arrOf(root, "errors")[0];
    const message = get(first, "message");
    if (first !== null && typeof first === "object" && typeof message === "string") {
      throw errors2.parse(`Voyce.me: ${message}`);
    }
    const data = get(root, "data");
    return typeof data === "object" && data !== null && !Array.isArray(data) ? data : {};
  }
  function mangaFrom(row, base, domain) {
    const slug = get(row, "slug");
    const title = get(row, "title");
    if (typeof slug !== "string" || slug === "" || typeof title !== "string" || title === "") return null;
    const url = `/series/${slug}`;
    const tags = [];
    for (const entry of arrOf(row, "genres")) {
      const name = at(entry, ["genre", "title"]);
      if (typeof name === "string") tags.push({ id: name.toLowerCase(), title: name });
    }
    const unique = uniqueBy(tags, (t) => t.id);
    const thumbnail = get(row, "thumbnail");
    const status = get(row, "status");
    const author = at(row, ["author", "username"]);
    const description = get(row, "description");
    const described = typeof description === "string" ? text.stripHtml(text.decodeHtmlEntities(description)) : "";
    return {
      url,
      title,
      publicUrl: `https://${domain}${url}`,
      coverUrl: typeof thumbnail === "string" && thumbnail !== "" ? `${STATIC_URL}${thumbnail}` : base?.cover ?? null,
      tags: unique.length > 0 ? unique : base?.tags ?? [],
      state: (typeof status === "string" ? text.stateFromLabel(status) : null) ?? base?.state ?? null,
      author: typeof author === "string" && author !== "" ? author : base?.author ?? null,
      description: described !== "" ? described : base?.description ?? null
    };
  }
  function chaptersOf(series) {
    const seenNames = /* @__PURE__ */ new Set();
    const out = [];
    arrOf(series, "chapters").filter((r) => {
      const locks = get(r, "locks");
      return !Array.isArray(locks) || locks.length === 0;
    }).forEach((row, index) => {
      const id = intOf(row, "id");
      if (id === void 0) return;
      const titleRaw = get(row, "title");
      const trimmed = typeof titleRaw === "string" ? trimSpaces(titleRaw) : "";
      const name = trimmed !== "" ? trimmed : `Chapter ${index + 1}`;
      if (seenNames.has(name)) return;
      seenNames.add(name);
      const created = get(row, "created_at");
      out.push({
        id: `${CHAPTER_ID_PREFIX}${id}`,
        url: String(id),
        name,
        number: text.keyedChapterNumber(name) ?? index + 1,
        uploadDate: typeof created === "string" ? dates.parse("yyyy-MM-dd", Array.from(created).slice(0, 10).join("")) : 0
      });
    });
    return out;
  }
  return {
    sortOrders: ["POPULARITY", "UPDATED", "NEWEST", "ALPHABETICAL", "ALPHABETICAL_DESC"],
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
      let conditions = `${SERIES_FILTER}, chapters: { publish: { _eq: 1 } }`;
      const variables = { limit: PAGE_SIZE, offset };
      let parameters = "$limit: Int, $offset: Int";
      const term = trimSpaces(filter.query ?? "");
      if (term !== "") {
        conditions += ", title: { _ilike: $term }";
        parameters += ", $term: String!";
        variables["term"] = `%${term}%`;
      }
      const author = trimSpaces(filter.author ?? "");
      if (author !== "") {
        conditions += ", author: { username: { _ilike: $author } }";
        parameters += ", $author: String!";
        variables["author"] = `%${author}%`;
      }
      const included = [];
      filter.tags.forEach((tag, i) => {
        included.push(`{ genres: { genre: { title: { _ilike: $g${i} } } } }`);
        parameters += `, $g${i}: String!`;
        variables[`g${i}`] = tag.id;
      });
      if (included.length > 0) conditions += `, _and: [${included.join(", ")}]`;
      const excluded = [];
      filter.tagsExclude.forEach((tag, i) => {
        excluded.push(`{ genres: { genre: { title: { _ilike: $x${i} } } } }`);
        parameters += `, $x${i}: String!`;
        variables[`x${i}`] = tag.id;
      });
      if (excluded.length > 0) conditions += `, _not: { _or: [${excluded.join(", ")}] }`;
      const statuses = filter.states.flatMap(statusValues);
      if (statuses.length > 0) {
        conditions += ", status: { _in: $statuses }";
        parameters += ", $statuses: [String!]";
        variables["statuses"] = statuses;
      }
      let orderBy;
      switch (order) {
        case "UPDATED":
          orderBy = "[{ latest_chapter_publish: desc_nulls_last }]";
          break;
        case "NEWEST":
          orderBy = "[{ created_at: desc }]";
          break;
        case "ALPHABETICAL":
          orderBy = "[{ title: asc }]";
          break;
        case "ALPHABETICAL_DESC":
          orderBy = "[{ title: desc }]";
          break;
        default:
          orderBy = "[{ views_counts: { count: desc_nulls_last } }]";
      }
      const data = await query(
        `query(${parameters}) {
  voyce_series(where: { ${conditions} }, order_by: ${orderBy}, limit: $limit, offset: $offset) {
    id slug thumbnail title
  }
}`,
        variables
      );
      const domain = ctx.domain();
      return arrOf(data, "voyce_series").map((r) => mangaFrom(r, null, domain)).filter((m) => m !== null);
    },
    async getFilterOptions() {
      const data = await query("query {\n  voyce_genres(order_by: { title: asc }) { title }\n}", {});
      const tags = [];
      for (const g of arrOf(data, "voyce_genres")) {
        const title = get(g, "title");
        if (typeof title === "string" && title !== "") tags.push({ id: title.toLowerCase(), title });
      }
      return { availableTags: tags, availableStates: STATES };
    },
    async getDetails(manga) {
      const slug = manga.url.split("/").filter((s) => s !== "").pop() ?? "";
      const data = await query(
        `query($slug: String!) {
  voyce_series(where: { ${SERIES_FILTER}, slug: { _eq: $slug } }, limit: 1) {
    id slug thumbnail title description status
    author { username }
    genres(order_by: [{ genre: { title: asc } }]) { genre { title } }
    chapters(where: { publish: { _eq: 1 } }, order_by: [{ created_at: asc }]) {
      id title created_at locks { id }
    }
  }
}`,
        { slug }
      );
      const series = objects(arrOf(data, "voyce_series").slice(0, 1))[0];
      if (!series) throw errors2.notFound(manga.publicUrl);
      const chapters = chaptersOf(series);
      const base = {
        cover: manga.coverUrl,
        tags: manga.tags,
        state: manga.state,
        author: manga.author,
        description: manga.description
      };
      const details = mangaFrom(series, base, ctx.domain());
      return { ...details ?? { url: manga.url, title: manga.title }, chapters };
    },
    async getPages(chapter) {
      const raw = chapter.url;
      const id = /^[+-]?\d+$/.test(raw) ? Number(raw) : void 0;
      if (id === void 0) throw noImages(raw, ctx.domain());
      const data = await query(
        "query($chapterId: Int!) {\n  voyce_chapter_images(where: { chapter_id: { _eq: $chapterId } }, order_by: { sort_order: asc }) {\n    image\n  }\n}",
        { chapterId: id }
      );
      const pages = arrOf(data, "voyce_chapter_images").map((r) => get(r, "image")).filter((i) => typeof i === "string" && i !== "").map((i) => ({ url: `${STATIC_URL}${i}` }));
      if (pages.length === 0) throw noImages(raw, ctx.domain());
      return pages;
    }
  };
});
export {
  voyce_me_default as default
};
