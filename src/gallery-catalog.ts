import { readDocuments, readSourceRegions, referenceMap, resolveStateLayers } from "@lonyi/lloom-core";
import { stackedFrames } from "@lonyi/lloom-renderer-svg";

import type { Annotation, Document, DocumentOptions, RegionSizeResolver, SourceRegion } from "@lonyi/lloom-core";
import { buildRegionPreview, type LayerStack } from "./preview.js";

export interface GalleryPreview {
  width: number;
  height: number;
  markup: string;
  hasPortals?: boolean;
  stack?: LayerStack;
}

export interface GalleryState {
  default?: true;
  annotations?: readonly Annotation[];
  id: string;
  name: string;
  firstLine?: number;
  lastLine?: number;
  preview?: GalleryPreview;
  comparison?: GalleryPreview;
  problem?: string;
}

interface ComponentReference {
  path: string;
  id: string;
}

export interface GalleryComponent extends ComponentReference {
  annotations?: readonly Annotation[];
  name: string;
  group: readonly string[];
  references?: readonly ComponentReference[];
  description?: string;
  width?: number;
  height?: number;
  line: number;
  source: string;
  problem?: string;
  preview?: GalleryPreview;
  states: readonly GalleryState[];
}

export interface GalleryDiagnostic {
  path: string;
  line?: number;
  message: string;
}

export interface GalleryCatalog {
  components: readonly GalleryComponent[];
  diagnostics: readonly GalleryDiagnostic[];
}

export interface GalleryFile {
  path: string;
  source: string;
  dependency?: true;
}

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

const root = "https://gallery.invalid/project/";
const fileUrl = (path: string, base = root) => new URL(path.split("/").map(encodeURIComponent).join("/"), base).href;
const lineAt = (source: string, offset: number) => source.slice(0, offset).split("\n").length;

function parseGalleryAnnotation(region: SourceRegion) {
  const matches = (region.annotations ?? []).filter(item => !item.conditional && item.name === "gallery");
  if (!matches.length) return undefined;
  if (matches.length > 1) throw new Error("重复注解 @gallery");
  const { argument } = matches[0];
  if (argument === undefined) return [];
  if (typeof argument !== "string") throw new Error("@gallery 参数必须是分组路径字符串");
  const path = argument.split("/").map(segment => segment.trim());
  if (path.some(segment => !segment)) throw new Error("@gallery 路径段不能为空");
  return path;
}

export const isRegionFile = (name: string) => name.toLowerCase().endsWith(".lloom");

function componentReferences(document: Document | undefined, origins: ReadonlyMap<string, ComponentReference>) {
  const byRegion = new Map<string, Map<string, ComponentReference>>();
  if (!document) return byRegion;
  for (const { from, to } of referenceMap(document).references) {
    const target = origins.get(to);
    if (!target) continue;
    if (!byRegion.has(from)) byRegion.set(from, new Map());
    byRegion.get(from)!.set(to, target);
  }
  return byRegion;
}

export function scanProject(files: readonly GalleryFile[], readErrors: readonly GalleryDiagnostic[] = [],
  options: {
    resolveRegionSize?: RegionSizeResolver;
    conditions?: DocumentOptions["conditions"];
    include?: (region: SourceRegion, path: string) => boolean;
    imports?: ReadonlyMap<string, string>;
  } = {}): GalleryCatalog {
  const diagnostics = [...readErrors];
  const components: GalleryComponent[] = [];
  const modules = new Map<string, GalleryFile & { regions?: SourceRegion[] }>();
  for (const file of files) {
    if (isRegionFile(file.path)) modules.set(fileUrl(file.path), { ...file });
  }
  for (const file of modules.values()) {
    try {
      file.regions = readSourceRegions(file.source);
    } catch (error) {
      const message = messageOf(error);
      const line = Number(/^第(\d+)行/.exec(message)?.[1]) || undefined;
      diagnostics.push({ path: file.path, line, message });
    }
  }

  function resolveImport(specifier: string, importer: string) {
    if (specifier.startsWith("/")) return;
    const packageFile = options.imports?.get(specifier);
    const id = packageFile === undefined ? fileUrl(specifier, importer) : fileUrl(packageFile);
    const file = modules.get(id);
    if (file && !file.regions) throw new Error("依赖文件有语法错误：" + file.path);
    if (file) return { id, source: file.source };
  }

  for (const [id, { path, source, regions, dependency }] of modules) {
    if (!regions || dependency) continue;
    const origins = new Map(regions.map(({ id }) => [id, { id, path }]));
    let documents: Map<string, Document> | undefined;
    let problem;
    try {
      const { resolveRegionSize } = options;
      documents = new Map(readDocuments(source, {
        id, resolveImport, conditions: options.conditions,
        onRegionLinked(linked, moduleId, id) {
          origins.set(linked, { id, path: modules.get(moduleId)!.path });
        },
        resolveRegionSize: resolveRegionSize && ((region, moduleId) => resolveRegionSize(region, modules.get(moduleId)!.path)),
      }).map(doc => [doc.id, doc]));
    } catch (error) {
      problem = messageOf(error);
      diagnostics.push({ path, message: problem });
    }
    const references = componentReferences(documents?.values().next().value, origins);
    for (const region of regions) {
      let group;
      try {
        group = parseGalleryAnnotation(region);
      } catch (error) {
        diagnostics.push({ path, line: lineAt(source, region.range[0]), message: messageOf(error) });
        continue;
      }
      if (!group && !options.include?.(region, path)) continue;
      const doc = documents?.get(region.id);
      if (!activeDeclaration(region, doc)) continue;
      const result = buildRegionPreview(source, region, doc, problem);
      const component: GalleryComponent = { ...result.component, path, group: group ?? [] };
      const targets = references.get(region.id);
      if (targets?.size) component.references = [...targets.values()];
      diagnostics.push(...result.diagnostics.map(issue => ({ path, ...issue })));
      setComparison(component, doc);
      components.push(component);
    }
  }
  return { components, diagnostics };
}

function activeDeclaration(region: SourceRegion, document?: Document) {
  const condition = region.annotations?.find(item => item.conditional);
  return !condition || !document || document.annotations?.some(item => item.conditional &&
    item.name === condition.name && item.argument === condition.argument);
}

function setComparison(component: GalleryComponent, document?: Document) {
  if (!document || component.states.length !== 2 || !component.states.every(state => state.preview) ||
      !component.states.some(state => state.preview?.hasPortals)) return;
  const { bounds: [, , width, height], markups } =
    stackedFrames(document, component.states.map(state => resolveStateLayers(document, state.id)!));
  component.states.forEach((state, index) => {
    state.comparison = { width, height, markup: markups[index] };
  });
}

function regionLine(source: string, start: number, definition: string) {
  // readSourceRegions also includes the leading doc comments and annotations.
  const tokens = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|[\p{L}_][\p{L}\p{N}_-]*|[@()]/gu;
  let previous;
  for (const match of definition.matchAll(tokens)) {
    const [token] = match;
    if (token.startsWith("//") || token.startsWith("/*")) continue;
    if (token === "region" && previous !== "@") return lineAt(source, start + match.index!);
    previous = token;
  }
  return lineAt(source, start);
}

function diagnosticLine(source: string, regions: SourceRegion[] | undefined, message: string) {
  if (!regions) {
    const match = message.match(/^第(\d+)行第\d+列：/);
    return match ? Number(match[1]) : undefined;
  }

  const missing = message.match(/^无法解析导入 (.+)$/);
  if (!missing) return;
  for (const match of source.matchAll(/^[ \t]*import\s+\{[^}]*\}\s*from\s*("(?:\\.|[^"\\])*")/gm)) {
    if (match[1] === JSON.stringify(missing[1])) return lineAt(source, match.index);
  }
}

export function buildFileCatalog(path: string, source: string, options?: DocumentOptions): GalleryCatalog {
  const diagnostics: GalleryDiagnostic[] = [];
  const sizeProblems = new Map<string, string>();
  let regions: SourceRegion[] | undefined;
  let documents: Map<string, Document> | undefined;
  let problem: string | undefined;
  const origins = new Map<string, ComponentReference>();

  try {
    regions = readSourceRegions(source);
    for (const { id } of regions) origins.set(id, { id, path });
    const parsed = readDocuments(source, {
      ...options,
      onRegionSizeError(error, moduleId) {
        const location = error.message.match(/^第(\d+)行：([^ ]+)/);
        const local = !moduleId || moduleId === options?.id || moduleId === path;
        diagnostics.push({ path: local ? path : moduleId,
          line: location ? Number(location[1]) : undefined, message: error.message });
        if (local && location) sizeProblems.set(location[2], error.message);
      },
    });
    documents = new Map(parsed.map(document => [document.id, document]));
  } catch (error) {
    problem = messageOf(error);
    diagnostics.push({ path, line: diagnosticLine(source, regions, problem), message: problem });
  }


  const components: GalleryComponent[] = [];
  const references = componentReferences(documents?.values().next().value, origins);
  const seen = new Set<string>();
  for (const region of regions ?? []) {
    const document = documents?.get(region.id);
    if (!activeDeclaration(region, document) || seen.has(region.id)) continue;
    seen.add(region.id);
    let group: string[] = [];
    try { group = parseGalleryAnnotation(region) ?? []; }
    catch (error) { diagnostics.push({ path, line: lineAt(source, region.range[0]), message: messageOf(error) }); }
    const result = buildRegionPreview(source, region, document, sizeProblems.get(region.id) ?? problem);
    diagnostics.push(...result.diagnostics.map(issue => ({ path, ...issue })));
    const component: GalleryComponent = { ...result.component, path, group };
    const targets = references.get(region.id);
    if (targets?.size) component.references = [...targets.values()];
    setComparison(component, document);
    components.push(component);
  }
  return { components, diagnostics };
}
