import type { Rectangle } from "@lonyi/lloom-core";

// An SVG loaded as an image cannot inherit the host's font. Use the same
// default for browser thumbnails, the canvas renderer and pointer hit tests.
export const artworkFont = "system-ui, sans-serif";

export function svgImageUrl(markup: string) {
  const svg = markup.replace(/^<svg\b[^>]*>/, tag =>
    /\sfont-family\s*=/.test(tag) ? tag : tag.replace("<svg", `<svg font-family="${artworkFont}"`));
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg.toWellFormed());
}

const contexts = new WeakMap<Document, CanvasRenderingContext2D | null>();

export function artworkTextBounds(document: Document, coords: readonly number[], text: string,
  attrs: { size?: unknown; weight?: unknown; align?: unknown }): Rectangle {
  if (!contexts.has(document)) contexts.set(document, document.createElement("canvas").getContext("2d"));
  const measure = contexts.get(document);
  const [x, y] = coords;
  const size = Number(attrs.size) > 0 ? Number(attrs.size) : 16;
  if (measure) measure.font = `${Number(attrs.weight) || 400} ${size}px ${artworkFont}`;
  const line = text.replace(/[\t\n\r ]+/gu, " ").replace(/^ | $/gu, "");
  const width = Math.max(size / 2, measure?.measureText(line).width ?? size * line.length);
  const offset = attrs.align === "center" || attrs.align === "middle" ? width / 2 : attrs.align === "end" ? width : 0;
  return [x - offset, y - size, width, size * 1.2];
}
