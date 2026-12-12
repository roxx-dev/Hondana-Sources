/** HTML reads: ports of the Rust `html` helpers (`text_opt`, `attr_opt`, …) and tag builders. */
import { html, http, text, type Document, type Element, type Tag } from "hondana";

/** Element text, or undefined when there is no element or no text (`El::text_opt`). */
export function textOpt(el: { text(): string } | null | undefined): string | undefined {
  const t = el?.text() ?? "";
  return t === "" ? undefined : t;
}

/** Own text, or undefined when empty (`El::own_text_opt`). */
export function ownTextOpt(el: { ownText(): string } | null | undefined): string | undefined {
  const t = el?.ownText() ?? "";
  return t === "" ? undefined : t;
}

/** Attribute value, or undefined when missing or empty (`El::attr_opt`). */
export function attrOpt(el: { attr(name: string): string } | null | undefined, name: string): string | undefined {
  const v = el?.attr(name) ?? "";
  return v === "" ? undefined : v;
}

export function tag(id: string, title: string): Tag {
  return { id, title };
}

/** A genre-style link: the last path segment as the id and the link text as the title (neither empty). */
export function linkTag(a: { attr(name: string): string; text(): string }): Tag | null {
  const key = text.lastPathSegment(a.attr("href"));
  if (key === "") return null;
  const title = a.text();
  return title === "" ? null : { id: key, title };
}

/** `linkTag` of each link, skipping the ones that give none. */
export function linkTags(links: Element[]): Tag[] {
  return links.flatMap((a) => linkTag(a) ?? []);
}

/** `html.parse` of a fetched page with the requested URL as its base (what `Html::parse(&body, &url)` did). */
export async function fetchDoc(url: string, headers?: Record<string, string>): Promise<Document> {
  return html.parse(await http.getText(url, headers), url);
}
