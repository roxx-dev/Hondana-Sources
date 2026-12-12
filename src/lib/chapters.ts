/** Chapter and page list builders: ports of the Rust `SourceContext` helpers. */
import { errors, type ChapterInput, type PageInput } from "hondana";
import { toAbsoluteUrl } from "./url";
import { uniqueBy } from "./text";

export interface ChapterRow {
  url: string;
  name: string;
  date: number;
}

/**
 * `SourceContext::chapters_oldest_first`: rows listed newest first become chapters oldest first,
 * numbered by `number(url, name)` or else their position, an empty name becoming "<label> <position>".
 */
export function chaptersOldestFirst(
  rows: ChapterRow[],
  label: string,
  number: (url: string, name: string) => number | null | undefined,
): ChapterInput[] {
  return [...rows].reverse().map((row, index) => {
    const position = index + 1;
    return {
      url: row.url,
      name: row.name === "" ? `${label} ${position}` : row.name,
      number: number(row.url, row.name) ?? position,
      uploadDate: row.date,
    };
  });
}

/** `SourceContext::require_pages`' error: what built-in sources raise for a chapter with no images. */
export function noImages(chapterUrl: string, domain: string): Error {
  return errors.parse(`No images for ${toAbsoluteUrl(chapterUrl, domain)}`);
}

/** Image URLs as pages, each once, in order; a parse error when there are none (`ctx.pages`). */
export function requirePages(urls: string[], chapterUrl: string, domain: string): PageInput[] {
  const unique = uniqueBy(urls, (u) => u);
  if (unique.length === 0) throw noImages(chapterUrl, domain);
  return unique.map((url) => ({ url }));
}
