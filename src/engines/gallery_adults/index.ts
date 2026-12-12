import { defineSource } from "hondana";
import { DEFAULT_GALLERY_CONFIG, galleryAdults, type GalleryConfig } from "../../lib/engines-b-gallery";

/**
 * GalleryAdults engine: galleries where each one is a single chapter with numbered page URLs.
 * The Rust engine defines no sources of its own; a site passes its selectors as `params`
 * (`selectGallery`, `selectGalleryLink`, `selectGalleryTitle`, `selectTitle`, `selectTag`,
 * `selectAuthor`, `selectTotalPage`) and `pageSize` (default 30).
 */
export default defineSource((ctx) => {
  const cfg: GalleryConfig = { ...DEFAULT_GALLERY_CONFIG };
  for (const key of Object.keys(cfg) as (keyof GalleryConfig)[]) {
    const v = ctx.params[key];
    if (typeof v === "string") cfg[key] = v;
  }
  const pageSize = typeof ctx.params.pageSize === "number" && ctx.params.pageSize > 0 ? Math.floor(ctx.params.pageSize) : 30;
  const gallery = galleryAdults(ctx, cfg, pageSize);

  return {
    sortOrders: ["UPDATED"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: pageSize,

    getList: (offset, _order, filter) => gallery.list(offset, filter),
    getDetails: (manga) => gallery.details(manga),
    getPages: (chapter) => gallery.pages(chapter),
    getPageUrl: (page) => gallery.pageUrl(page),
    getFilterOptions: () => gallery.filterOptions(),
  };
});
