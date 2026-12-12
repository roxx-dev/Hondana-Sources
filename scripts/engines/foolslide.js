// src/engines/foolslide/index.ts
import {
  dates,
  defineSource,
  errors,
  html as html2,
  http as http2
} from "hondana";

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

// src/lib/url.ts
import { crypto } from "hondana";
function toAbsoluteUrl(path, host) {
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https://${path.slice(2)}`;
  return `https://${host}${path.startsWith("/") ? "" : "/"}${path}`;
}

// src/engines/foolslide/index.ts
var PAGE_SIZE = 30;
function splitInfo(infoText, isLabelled) {
  if (infoText === void 0) return {};
  if (!isLabelled) return { description: infoText };
  const description = infoText.split(": ").pop();
  const author = infoText.split(": ")[1]?.split("Art")[0]?.trim();
  return { description, author };
}
function pagesFromScripts(scripts) {
  const key = "var pages = ";
  for (const data of scripts) {
    const at = data.indexOf(key);
    if (at < 0) continue;
    const tail = data.slice(at + key.length);
    const end = tail.indexOf(";");
    if (end < 0) continue;
    let entries;
    try {
      entries = JSON.parse(tail.slice(0, end));
    } catch {
      continue;
    }
    if (!Array.isArray(entries)) continue;
    if (!entries.every((e) => typeof e === "object" && e !== null && !Array.isArray(e))) continue;
    const urls = entries.map((e) => e.url).filter((u) => typeof u === "string");
    if (urls.length > 0) return urls;
  }
  return void 0;
}
var index_default = defineSource((ctx) => {
  const paginated = ctx.params.paginated !== false;
  function parseList(source, base) {
    const doc = html2.parse(source, base);
    const domain = ctx.domain();
    const out = [];
    for (const group of doc.select("div.list div.group")) {
      const a = group.first("a");
      const href = attrOpt(a, "href");
      if (a === null || href === void 0) continue;
      const title = textOpt(group.first(".title a")) ?? a.text();
      if (title === "") continue;
      const img = group.first("img")?.imageSrc();
      out.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: img == null ? null : toAbsoluteUrl(img, domain)
      });
    }
    return out;
  }
  function detailsFrom(doc, manga) {
    const domain = ctx.domain();
    const info = doc.first("div.info");
    const { description, author } = splitInfo(info?.text(), info !== null && info.innerHtml().includes("</b>"));
    const rows = doc.select("div.list div.element").reverse();
    const chapters = [];
    rows.forEach((div, i) => {
      const a = div.first(".title a");
      const href = attrOpt(a, "href");
      if (a === null || href === void 0) return;
      const meta = textOpt(div.first(".meta_r"));
      let date = 0;
      if (meta !== void 0 && meta.includes(", ")) {
        const pieces = meta.split(", ");
        date = dates.parse("yyyy.MM.dd", pieces[pieces.length - 1] ?? "");
      }
      chapters.push({
        url: href,
        name: textOpt(a) ?? `Chapter ${i + 1}`,
        number: i + 1,
        scanlator: meta === void 0 ? null : meta.split(", ")[0] ?? null,
        uploadDate: date
      });
    });
    const cover = doc.first(".thumbnail img")?.imageSrc();
    return {
      url: manga.url,
      title: manga.title,
      coverUrl: cover == null ? void 0 : toAbsoluteUrl(cover, domain),
      author: author === void 0 || author === "" ? void 0 : author,
      chapters,
      description: description === void 0 || description === "" ? null : description
    };
  }
  return {
    sortOrders: ["ALPHABETICAL"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: PAGE_SIZE,
    async getList(offset, _order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      const query = filter.query?.trim() ?? "";
      if (query !== "") {
        if (page !== 1) return [];
        const response = await http2.post(`https://${domain}/search/`, { form: { search: query } });
        return parseList(response.text(), `https://${domain}/`);
      }
      if (!paginated && page !== 1) return [];
      const url = `https://${domain}/directory/${paginated ? page : ""}`;
      return parseList(await http2.getText(url), url);
    },
    async getDetails(manga) {
      const fullUrl = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = await http2.getHtml(fullUrl);
      if (!doc.exists("div.info form")) return detailsFrom(doc, manga);
      const confirmed = await http2.post(fullUrl, { form: { adult: "true" } });
      return detailsFrom(confirmed.html(), manga);
    },
    async getPages(chapter) {
      const url = toAbsoluteUrl(chapter.url, ctx.domain());
      const doc = await http2.getHtml(url);
      const urls = pagesFromScripts(doc.scripts());
      if (urls === void 0) throw errors.parse(`No page list in ${url}`);
      return urls.map((u) => ({ url: u }));
    }
  };
});
export {
  index_default as default
};
