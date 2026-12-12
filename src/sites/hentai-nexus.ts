import {
  crypto,
  dates,
  defineSource,
  errors,
  html,
  http,
  text,
  type Element,
  type FilterOptions,
  type MangaInput,
  type Tag,
} from "hondana";
import { capitalized, uniqueBy } from "../lib/text";
import { percentDecodeStrict, toAbsoluteUrl, urlEncode } from "../lib/url";

/**
 * hentainexus.com: a GalleryAdults-style site whose reader page list is encrypted with a home-grown
 * RC4 variant (`decrypt`).
 */

const PAGE_SIZE = 30;

const SELECT_GALLERY = "div.container div.columns div.column";
const SELECT_GALLERY_LINK = "a";
const SELECT_GALLERY_TITLE = ".card-header";
const SELECT_TITLE = ".title";
const SELECT_TAG = "tr:contains(Tags) td:nth-child(2)";
const SELECT_AUTHOR = "tr:contains(Artist) td:nth-child(2) a";

/**
 * The site has no tag index; common tags from its galleries (Nov 2026). Tags on a details page
 * work as filters too: ids are the tag names the site's own `tag:` links use.
 */
const COMMON_TAGS = [
  "ahegao", "anal", "big breasts", "big dick", "blowjob", "bondage", "booty", "bukkake", "bunny girl", "busty",
  "chubby", "co-workers", "color", "comedy", "condom", "cosplay", "creampie", "cunnilingus", "dark skin", "deity",
  "ecchi", "exhibitionism", "facial", "fangs", "fantasy", "femdom", "ffm threesome", "fingering", "first time",
  "glasses", "group", "gyaru", "handjob", "harem", "heart pupils", "huge boobs", "humiliation", "illustration",
  "impregnation", "isekai", "kemonomimi", "kimono", "kuudere", "leg lock", "light hair", "lingerie", "maid",
  "masturbation", "mating press", "monster girl", "muscles", "non-h", "ojousama", "older woman", "osananajimi",
  "outdoors", "paizuri", "pantyhose", "petite", "piercing", "ponytail", "pubic hair", "rimjob", "schoolgirl outfit",
  "short hair", "slice of life", "socks", "spirit", "sportswear", "squirting", "stockings", "story arc",
  "swallowing", "tanlines", "thicc", "thigh job", "threesome", "tomboy", "toys", "twintails", "uncensored",
  "university", "vanilla", "very long hair", "x-ray",
];

const SELECT_READ_URL = "a:contains(Read Online)";
const SELECT_PUBLISHER = "tr:contains(Publisher) td:nth-child(2)";
const SELECT_PUBLISHED_DATE = "tr:contains(Published) td:nth-child(2)";
const SELECT_DESCRIPTION = "tr:contains(Description) td:nth-child(2)";

const PUBLISHER_COUNT = / \([\d,]+\)/g;
const BRACKETED = /\[[^\]]+\]|\([^)]+\)/g;

const textOpt = (e: Element | null | undefined): string | undefined => {
  const t = e?.text() ?? "";
  return t === "" ? undefined : t;
};

/** "[Circle (Artist)] Title [English]" → "Title". */
function cleanTitle(raw: string): string {
  return raw.replace(BRACKETED, "").replace(/\s+/g, " ").trim();
}

/** `/?q=tag:"blow job"` → `blow job`. */
function searchValue(href: string): string {
  const value = href.split(":")[1];
  if (value === undefined) return "";
  const decoded = percentDecodeStrict(value);
  return decoded === null ? value : decoded.replace(/^"+|"+$/g, "");
}

/** The decrypted JSON: an array of objects (any other element voids it). */
function readerEntries(json: string): string[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  if (!parsed.every((e) => typeof e === "object" && e !== null && !Array.isArray(e))) return undefined;
  // AVIF last: it decodes slowly on older devices.
  const out: string[] = [];
  for (const e of parsed as Record<string, unknown>[]) {
    const pick = [e["image"], e["image_fallback"], e["image_avif"]].find((v): v is string => typeof v === "string");
    if (pick !== undefined) out.push(pick);
  }
  return out;
}

const PRIMES = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53];

/**
 * Faithful port of the site's cipher: base64, XOR the first 64 bytes with the domain (only its
 * 15 bytes reach), a 3-bit hash, then an RC4-style schedule.
 */
function decrypt(encoded: string): string {
  const XOR_KEY = "hentainexus.com";
  const data = crypto.base64Decode(encoded);
  if (data === null || data.length <= 64) return "";
  const bytes: number[] = Array.from(data);

  for (let i = 0; i < Math.min(XOR_KEY.length, 64); i++) {
    bytes[i] = (bytes[i] as number) ^ XOR_KEY.charCodeAt(i);
  }

  let hash = 0;
  for (let k = 0; k < 64; k++) {
    hash ^= bytes[k] as number;
    for (let n = 0; n < 8; n++) hash = hash & 1 ? (hash >> 1) ^ 12 : hash >> 1;
  }
  hash &= 7;

  const s: number[] = [];
  for (let i = 0; i < 256; i++) s.push(i);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + (s[i] as number) + (bytes[i % 64] as number)) % 256;
    const t = s[i] as number;
    s[i] = s[j] as number;
    s[j] = t;
  }

  const result = new Uint8Array(bytes.length - 64);
  let i = 0;
  let keyStream = 0;
  let rnd = 0;
  j = 0;
  const step = PRIMES[hash] as number;
  for (let n = 64; n < bytes.length; n++) {
    i = (i + step) % 256;
    j = (keyStream + (s[(j + (s[i] as number)) % 256] as number)) % 256;
    keyStream = (keyStream + i + (s[i] as number)) % 256;
    const t = s[i] as number;
    s[i] = s[j] as number;
    s[j] = t;
    rnd = s[(j + (s[(i + (s[(rnd + keyStream) % 256] as number)) % 256] as number)) % 256] as number;
    result[n - 64] = ((bytes[n] as number) ^ rnd) & 0xff;
  }
  return crypto.utf8Decode(result);
}

export default defineSource((ctx) => {
  /** The last reader's images: (reader path, image URLs). */
  let cache: { path: string; images: string[] } | null = null;

  function parseList(page: string, base: string): MangaInput[] {
    const doc = html.parse(page, base);
    const domain = ctx.domain();
    const out: MangaInput[] = [];
    for (const div of doc.select(SELECT_GALLERY)) {
      const href = div.first(SELECT_GALLERY_LINK)?.attr("href") ?? "";
      if (href === "") continue;
      const title = cleanTitle(
        div
          .select(SELECT_GALLERY_TITLE)
          .map((e) => e.text())
          .join(" "),
      );
      if (title === "") continue;
      const img = div.first("img")?.imageSrc();
      out.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        isNsfw: true,
        coverUrl: img === null || img === undefined ? null : toAbsoluteUrl(img, domain),
      });
    }
    return out;
  }

  async function readerImages(readerPath: string): Promise<string[]> {
    if (cache !== null && cache.path === readerPath && cache.images.length > 0) return cache.images;
    const url = toAbsoluteUrl(readerPath, ctx.domain());
    const page = await http.getText(url);
    const doc = html.parse(page, url);
    const scripts = doc.select("script:not([src])").map((s) => s.data());
    for (const data of scripts) {
      const start = data.indexOf('initReader("');
      if (start < 0) continue;
      const from = start + 'initReader("'.length;
      const end = data.indexOf('",', from);
      if (end < 0) continue;
      const decrypted = decrypt(data.slice(from, end)).split("\\/").join("/");
      const images = readerEntries(decrypted);
      if (images === undefined) continue;
      if (images.length > 0) {
        cache = { path: readerPath, images };
        return images;
      }
    }
    throw errors.parse(`No reader payload at ${readerPath}`);
  }

  return {
    sortOrders: ["UPDATED"],
    // Filters are search terms (`tag:"x" artist:"y"`); several tags must all match.
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isAuthorSupported: true,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, _order, filter) {
      const terms: string[] = [];
      const query = filter.query?.trim();
      if (query) terms.push(query);
      for (const t of filter.tags) terms.push(`tag:"${t.id}"`);
      const author = filter.author?.trim();
      if (author) terms.push(`artist:"${author}"`);
      // Pages are `/page/N`: the site ignores `?page=`.
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      let url = `https://${ctx.domain()}/`;
      if (page > 1) url += `page/${page}`;
      if (terms.length > 0) url += `?q=${urlEncode(terms.join(" "))}`;
      const body = await http.getText(url);
      return parseList(body, url);
    },

    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const body = await http.getText(url);
      const doc = html.parse(body, url);

      const tags: Tag[] = [];
      for (const a of doc.select(`${SELECT_TAG} span.tag a`)) {
        const value = searchValue(a.attr("href"));
        if (value === "") continue;
        tags.push({ id: value, title: text.titleCase(value) });
      }
      const authorLink = doc.select(SELECT_AUTHOR)[0];
      const author = authorLink === undefined ? undefined : searchValue(authorLink.attr("href"));
      const readUrl = doc.first(SELECT_READ_URL)?.attr("href");
      const readerUrl = readUrl ? readUrl : manga.url;
      // Drops the publisher's "(count)".
      const publisherText = textOpt(doc.first(SELECT_PUBLISHER));
      const publisher = publisherText === undefined ? undefined : publisherText.replace(PUBLISHER_COUNT, "");
      const publishedText = textOpt(doc.first(SELECT_PUBLISHED_DATE));
      const uploadDate = publishedText === undefined ? 0 : dates.parse("dd MMMM yyyy", publishedText);
      const title = textOpt(doc.first(SELECT_TITLE));

      return {
        url: manga.url,
        title: title === undefined ? manga.title : cleanTitle(title),
        isNsfw: true,
        tags: uniqueBy(tags, (t) => t.id),
        ...(author ? { author } : {}),
        chapters: [
          {
            url: readerUrl,
            name: manga.title,
            number: 1,
            volume: 0,
            scanlator: publisher ? publisher : null,
            uploadDate,
          },
        ],
        description: textOpt(doc.first(SELECT_DESCRIPTION)) ?? null,
      };
    },

    async getPages(chapter) {
      return (await readerImages(chapter.url)).map((u) => ({ url: u }));
    },

    // The reader's image URLs are already images; `getPageUrl` keeps the default (`page.url`).

    async getFilterOptions(): Promise<FilterOptions> {
      return { availableTags: COMMON_TAGS.map((t) => ({ id: t, title: capitalized(t) })) };
    },
  };
});
