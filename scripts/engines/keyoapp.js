// src/engines/keyoapp/index.ts
import {
  SINGLE_PAGE_LIST_SIZE,
  defineSource,
  dates,
  errors,
  html,
  http,
  text
} from "hondana";

// src/lib/dates.ts
function startOfToday() {
  const d = /* @__PURE__ */ new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
function daysInMonth(year, month) {
  return new Date(year, month + 1, 0).getDate();
}
function ago(unit, n) {
  if (!Number.isFinite(n)) return void 0;
  const now = /* @__PURE__ */ new Date();
  let t;
  if (unit === "month" || unit === "year") {
    const months = unit === "year" ? n * 12 : n;
    if (!Number.isSafeInteger(months) || Math.abs(months) > 4e6) return void 0;
    const total = now.getFullYear() * 12 + now.getMonth() - months;
    const year = Math.floor(total / 12);
    const month = total - year * 12;
    const day = Math.min(now.getDate(), daysInMonth(year, month));
    const then = new Date(now.getTime());
    then.setFullYear(year, month, day);
    t = then.getTime();
  } else {
    const ms = unit === "second" ? 1e3 : unit === "minute" ? 6e4 : unit === "hour" ? 36e5 : unit === "day" ? 864e5 : 6048e5;
    t = now.getTime() - n * ms;
  }
  return Number.isFinite(t) && Math.abs(t) <= 864e13 ? t : void 0;
}
function parseRelativeWith(input, style) {
  const text2 = input.toLowerCase();
  let n;
  if (style.number === "digits") {
    const m = /\d+/.exec(text2);
    if (m === null) return void 0;
    n = Number(m[0]);
  } else {
    const first = text2.split(" ")[0] ?? "";
    n = /^[+-]?\d+$/.test(first) ? Number(first) : 1;
  }
  let unit;
  for (const [word, u] of style.units) {
    if (text2.includes(word)) {
      unit = u;
      break;
    }
  }
  if (unit === void 0 && style.shortSuffixes) {
    if (text2.endsWith(" h")) unit = "hour";
    else if (text2.endsWith(" d")) unit = "day";
  }
  unit ?? (unit = style.fallback);
  return unit === void 0 ? void 0 : ago(unit, n);
}

// src/lib/text.ts
var BLANKS = "[\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]";
var TRIM_SPACES = new RegExp(`^${BLANKS}+|${BLANKS}+$`, "g");
function nonEmpty(s) {
  return s === void 0 || s === null || s === "" ? void 0 : s;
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
function removeOrdinalSuffixes(s) {
  return s.replace(/(\d+)(st|nd|rd|th)/gi, "$1");
}

// src/engines/keyoapp/index.ts
var STATES = ["ONGOING", "FINISHED", "ABANDONED", "PAUSED"];
var TYPES = ["MANHWA", "MANHUA", "MANGA", "COMICS"];
var RELATIVE = {
  units: [
    ["sec", "second"],
    ["min", "minute"],
    ["hour", "hour"],
    ["week", "week"],
    ["month", "month"],
    ["year", "year"]
  ],
  shortSuffixes: false,
  fallback: "day",
  number: "word"
};
var DROPDOWN_ITEM = /value:\s*"([^"]*)"\s*,\s*displayName:\s*"([^"]*)"/g;
function cssBackgroundUrl(style) {
  const open = style.indexOf("url(");
  if (open < 0) return void 0;
  const from = open + "url(".length;
  const close = style.indexOf(")", from);
  if (close < 0) return void 0;
  const url = style.slice(from, close).replace(/^['" ]+|['" ]+$/g, "");
  return url === "" ? void 0 : url;
}
function cardTags(card) {
  const raw = nonEmpty(card.attr("tags"));
  if (raw !== void 0) {
    try {
      const parsed = JSON.parse(raw.split("___").join("'"));
      if (Array.isArray(parsed) && parsed.every((t) => typeof t === "string")) {
        return parsed.map((t) => t.trim().toLowerCase());
      }
    } catch {
    }
  }
  return card.select("div.gap-1 a").map((a) => a.text().trim().toLowerCase());
}
function contentType(value) {
  switch (value.trim().toLowerCase()) {
    case "manga":
      return "MANGA";
    case "manhwa":
      return "MANHWA";
    case "manhua":
      return "MANHUA";
    case "comic":
      return "COMICS";
    default:
      return void 0;
  }
}
function dropdownItems(scripts, kind) {
  const marker = `type: "${kind}"`;
  let body;
  for (const s of scripts) {
    const i = s.indexOf(marker);
    if (i >= 0) {
      body = s.slice(i);
      break;
    }
  }
  if (body === void 0) return [];
  const end = body.indexOf("]");
  if (end >= 0) body = body.slice(0, end);
  const out = [];
  for (const m of body.matchAll(DROPDOWN_ITEM)) {
    const value = (m[1] ?? "").trim();
    const name = (m[2] ?? "").trim();
    if (value !== "" && name !== "") out.push([value, name]);
  }
  return out;
}
function cdnHost(scripts) {
  for (const body of scripts) {
    const marker = body.indexOf("realUrl");
    if (marker < 0) continue;
    const tail = body.slice(marker + "realUrl".length);
    const scheme = tail.indexOf("//");
    if (scheme < 0) continue;
    const after = tail.slice(scheme + 2);
    let host = "";
    for (const c of after) {
      if (c === "/" || c === "`" || c === '"' || c === "'") break;
      host += c;
    }
    if (host === "") continue;
    return `https://${host}/uploads`;
  }
  return void 0;
}
function parseDate(input) {
  const raw = input?.trim();
  if (raw === void 0 || raw === "") return 0;
  const lower = raw.toLowerCase();
  if (lower === "today") return startOfToday();
  if (lower.endsWith("ago")) {
    return parseRelativeWith(lower, RELATIVE) ?? Date.now();
  }
  return dates.parse("MMM d, yyyy", removeOrdinalSuffixes(raw));
}
var index_default = defineSource((ctx) => {
  function tagFromLink(a) {
    const name = a.text();
    if (name === "") return void 0;
    const href = a.attr("href");
    const id = href.slice(href.lastIndexOf("=") + 1);
    return { id, title: text.titleCase(name) };
  }
  function mangaFrom(card) {
    const a = card.tag === "a" ? card : card.first("a");
    if (a === null) return void 0;
    const href = nonEmpty(a.attr("href"));
    if (href === void 0 || !href.includes("/series/")) return void 0;
    const title = nonEmpty(card.first("h3")?.text()) ?? nonEmpty(a.attr("title")) ?? nonEmpty(a.attr("alt")) ?? "";
    if (title === "") return void 0;
    const bg = card.first("div.bg-cover");
    const coverUrl = (bg === null ? void 0 : cssBackgroundUrl(bg.attr("style"))) ?? cssBackgroundUrl(a.attr("style")) ?? cssBackgroundUrl(card.attr("style")) ?? card.first("img")?.imageSrc() ?? void 0;
    const tags = card.select("div.gap-1 a").flatMap((t) => tagFromLink(t) ?? []);
    return { url: href, title, coverUrl: coverUrl ?? null, tags: uniqueBy(tags, (t) => t.id) };
  }
  function parseList(source, url, filter) {
    const doc = html.parse(source, url);
    let cards = doc.select("#searched_series_page button");
    for (const fallback of [
      "div.grid > div.group",
      "div.group:has(a[href*=/series/])",
      "a[href*=/series/]:has(h3)",
      "a[href*=/series/][title]"
    ]) {
      if (cards.length > 0) break;
      cards = doc.select(fallback);
    }
    const query = filter.query?.trim().toLowerCase() || void 0;
    const wantedTags = filter.tags.map((t) => t.id.trim().toLowerCase());
    const out = [];
    for (const card of cards) {
      const manga = mangaFrom(card);
      if (manga === void 0) continue;
      if (query !== void 0) {
        const haystack = (nonEmpty(card.attr("title")) ?? manga.title).toLowerCase();
        if (!haystack.includes(query) && !manga.title.toLowerCase().includes(query)) continue;
      }
      if (wantedTags.length > 0) {
        const tags = cardTags(card);
        if (!wantedTags.every((t) => tags.includes(t))) continue;
      }
      if (filter.states.length > 0) {
        const label = nonEmpty(card.attr("data-status"));
        const state = label === void 0 ? void 0 : text.stateFromLabel(label);
        if (!state || !filter.states.includes(state)) continue;
      }
      if (filter.contentTypes.length > 0) {
        const label = nonEmpty(card.attr("data-type"));
        const kind = label === void 0 ? void 0 : contentType(label);
        if (kind === void 0 || !filter.contentTypes.includes(kind)) continue;
      }
      out.push(manga);
    }
    return out;
  }
  function unreadable(source) {
    const site = ctx.title;
    if (source.includes("This is an early access chapter")) {
      return errors.unsupported(`This chapter is in paid early access on ${site} \u2014 it unlocks for free later.`);
    }
    if (source.includes("this chapter is not available to the public yet")) {
      return errors.pagesUnavailable(`This chapter isn't public on ${site} yet.`);
    }
    return void 0;
  }
  function readerPages(doc) {
    let candidates = doc.select("#pages img");
    if (candidates.length === 0) candidates = doc.select("section img, main img");
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const img of candidates) {
      const raw = img.imageSrc();
      if (raw === null) continue;
      const src = ctx.absoluteUrl(raw);
      const lower = src.toLowerCase();
      if (!(lower.includes("/uploads") || lower.includes("storage.") || lower.includes("/chapter"))) continue;
      if (seen.has(src)) continue;
      seen.add(src);
      out.push({ url: src });
    }
    return out;
  }
  return {
    sortOrders: ["UPDATED", "NEWEST"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES
    },
    listPageSize: SINGLE_PAGE_LIST_SIZE,
    async getList(offset, order, filter) {
      if (offset !== 0) return [];
      const filtered = filter.tags.length > 0 || filter.states.length > 0 || filter.contentTypes.length > 0;
      const paths = order === "UPDATED" && !filtered ? ["latest", "series/", ""] : ["series/", "latest", ""];
      for (const path of paths) {
        const url = `https://${ctx.domain()}/${path}`;
        let body;
        try {
          body = await http.getText(url);
        } catch (e) {
          if (errors.httpStatus(e) === 404) continue;
          throw e;
        }
        return parseList(body, url, filter);
      }
      return [];
    },
    async getDetails(manga) {
      const url = ctx.absoluteUrl(manga.url);
      const doc = await http.getHtml(url);
      let rowEls = doc.select("#chapters > a");
      if (rowEls.length === 0) {
        const seen = /* @__PURE__ */ new Set();
        rowEls = doc.select("a[href*=/chapter]").filter((a) => {
          const href = a.attr("href");
          if (!href.includes(manga.url)) return false;
          if (seen.has(href)) return false;
          seen.add(href);
          return true;
        });
      }
      const chapters = [];
      [...rowEls].reverse().forEach((a, i) => {
        const href = nonEmpty(a.attr("href"));
        if (href === void 0) return;
        if (a.text().toLowerCase().includes("upcoming") || a.first("img[src*=/lock.svg]") !== null) return;
        const name = nonEmpty(a.first("span.truncate")?.text()) ?? a.text();
        const dateText = nonEmpty(a.last("div.text-xs.w-fit")?.text());
        chapters.push({
          url: href,
          name: nonEmpty(name) ?? `Chapter ${i + 1}`,
          number: i + 1,
          uploadDate: parseDate(dateText)
        });
      });
      const tags = [...manga.tags];
      for (const a of doc.select("div.grid:has(>h1) > div > a")) {
        const tag = tagFromLink(a);
        if (tag !== void 0) tags.push(tag);
      }
      const statusLabel = nonEmpty(doc.first("div[alt=Status]")?.text());
      return {
        url: manga.url,
        title: manga.title,
        tags: uniqueBy(tags, (t) => t.id),
        state: (statusLabel === void 0 ? null : text.stateFromLabel(statusLabel)) ?? null,
        author: nonEmpty(doc.first("div[alt=Author]")?.text()) ?? manga.author,
        chapters,
        description: nonEmpty(doc.first("div.grid > div.overflow-hidden > p")?.text()) ?? null,
        largeCoverUrl: null
      };
    },
    async getPages(chapter) {
      const url = ctx.absoluteUrl(chapter.url);
      const body = await http.getText(url);
      const notice = unreadable(body);
      if (notice !== void 0) throw notice;
      const doc = html.parse(body, url);
      const imgs = doc.select("#pages > img");
      const cdn = cdnHost(doc.scripts());
      if (cdn !== void 0) {
        const pages2 = [];
        for (const img of imgs) {
          const uid = nonEmpty(img.attr("uid"));
          if (uid !== void 0) pages2.push({ url: `${cdn}/${uid}` });
        }
        if (pages2.length > 0) return pages2;
      }
      const pages = [];
      for (const img of imgs) {
        const src = img.imageSrc();
        if (src !== null) pages.push({ url: ctx.absoluteUrl(src) });
      }
      if (pages.length > 0) return pages;
      const rendered = await http.renderedHtml(url);
      if (rendered !== null) {
        const pages2 = readerPages(rendered);
        if (pages2.length > 0) return pages2;
      }
      throw errors.parse(`No images for ${url}`);
    },
    async getFilterOptions() {
      const url = `https://${ctx.domain()}/series/`;
      const body = await http.getText(url);
      const scripts = html.parse(body, url).scripts();
      const seen = /* @__PURE__ */ new Set();
      const tags = [];
      for (const [value, name] of dropdownItems(scripts, "genre")) {
        const key = value.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        tags.push({ id: key, title: text.titleCase(name) });
      }
      const states = uniqueBy(
        dropdownItems(scripts, "status").flatMap(([v]) => text.stateFromLabel(v) ?? []),
        (s) => s
      );
      const types = uniqueBy(
        dropdownItems(scripts, "type").flatMap(([v]) => contentType(v) ?? []),
        (t) => t
      );
      return {
        availableTags: tags,
        availableStates: states.length === 0 ? STATES : states,
        availableContentTypes: types.length === 0 ? TYPES : types
      };
    }
  };
});
export {
  index_default as default
};
