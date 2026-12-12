/** Chapter and page list builders: ports of the Rust `SourceContext` helpers. */
import { errors, type ChapterInput, type Element, type PageInput } from "hondana";
import { toAbsoluteUrl } from "./url";
import { charCount, uniqueBy } from "./text";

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

/**
 * A text chapter's paragraphs: the `<p>` texts of `root`, or its whole text when it has none. Undefined
 * unless there are at least 200 characters (anything shorter is a chapter that failed to load, not prose).
 */
export function chapterParagraphs(root: Element): string[] | undefined {
  let paragraphs = root.select("p").map((p) => p.text()).filter((t) => t !== "");
  if (paragraphs.length === 0) {
    const whole = root.text();
    if (whole !== "") paragraphs = [whole];
  }
  const total = paragraphs.reduce((n, p) => n + charCount(p), 0);
  return total >= 200 ? paragraphs : undefined;
}
