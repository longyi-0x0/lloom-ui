import { createSvgImage, mountLayerStack } from "./stage.js";
import type { GalleryCatalog, GalleryComponent, GalleryPreview, GalleryState } from "./gallery-catalog.js";
export type { GalleryCatalog, GalleryComponent, GalleryDiagnostic, GalleryPreview, GalleryState } from "./gallery-catalog.js";

export interface GalleryNavigation {
  read(): string;
  go(hash: string, replace: boolean): void;
  subscribe(listener: () => void): () => void;
  shareUrl?(hash: string): string;
  scroll?(content: HTMLElement): void;
}

export interface GalleryMessage {
  title: string;
  detail?: string;
  action?: HTMLElement;
  icon?: "grid" | "folder" | "refresh";
  busy?: boolean;
}

export interface GallerySelection {
  readonly component: Readonly<GalleryComponent>;
  readonly state?: Readonly<GalleryState>;
  readonly preview?: Readonly<GalleryPreview>;
}

export interface GalleryExtensionView {
  readonly id: string;
  readonly label: string;
  readonly summary?: boolean;
  available(selection: GallerySelection): boolean;
  mount(container: HTMLElement, selection: GallerySelection, signal: AbortSignal): () => void;
}

export interface GalleryOptions {
  views?: readonly GalleryExtensionView[];
  defaultView?: string;
  navigation?: GalleryNavigation;
  footer?: HTMLElement;
  emptyMessage?: GalleryMessage;
  diagnosticsLabel?: string;
  query?: string;
  onQueryChange?(query: string): void;
  loadPreview?(selection: GallerySelection, signal: AbortSignal): Promise<GalleryPreview>;
}

export interface GalleryView {
  showMessage(message: GalleryMessage, reset?: boolean): void;
  update(catalog: GalleryCatalog, options?: { resetMissingSelection?: boolean }): void;
  open(hash: string): void;
  back(): boolean;
  destroy(): void;
}

type GalleryGroup = { groups: Map<string, GalleryGroup>; entries: GalleryComponent[] };
type RouteParams = Record<string, string> | URLSearchParams;
type Label = string | Node | (string | Node)[];

const icons = {
  logo: '<path fill="#4933d3" d="m1 16 11-6 11 6-11 6z"/><path fill="#7864ff" d="m1 11 11-6 11 6-11 6z"/><path fill="#a99bff" d="m1 6 11-6 11 6-11 6z"/>',
  search: '<circle cx="10" cy="10" r="6"/><path d="m14.5 14.5 5 5"/>',
  grid: '<path d="M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z"/>',
  folder: '<path d="M3 6h7l3 3h8v10H3z"/>',
  region: '<path d="m12 4 8 8-8 8-8-8z"/>',
  state: '<path d="M6 4h12v16l-6-4-6 4z"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  warning: '<path d="m12 3 10 17H2zm0 6v5m0 2v1"/>',
  refresh: '<path d="M20 10a8 8 0 1 0-1 7m1-13v6h-6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
};

const route = (component: Pick<GalleryComponent, "path" | "id">, state?: GalleryState) => ({ file: component.path, region: component.id, ...(state && { state: state.id }) });
const groupRoute = (path: readonly string[]) => ({ group: JSON.stringify(path) });
const href = (params: RouteParams) => "#" + new URLSearchParams(params);
const groupKey = (path: readonly string[]) => JSON.stringify(path);
const dimensions = (w: number, h: number) => w + " × " + h;
const rootLabel = "未分组";
const emptyGroup = (): GalleryGroup => ({ groups: new Map(), entries: [] });

function tree(components: readonly GalleryComponent[]) {
  const root = emptyGroup();
  for (const component of components) {
    let group = root;
    for (const segment of component.group) {
      if (!group.groups.has(segment)) group.groups.set(segment, emptyGroup());
      group = group.groups.get(segment)!;
    }
    group.entries.push(component);
  }
  return root;
}

export function mountGallery(container: HTMLElement, options: GalleryOptions = {}): GalleryView {
  const { navigation, footer, emptyMessage, diagnosticsLabel = "诊断" } = options;
  const views = new Map<string, GalleryExtensionView>();
  for (const view of options.views ?? []) {
    if (!view.id.trim() || view.id !== view.id.trim() || !view.label.trim())
      throw new Error("画廊视图需要有效的 ID 和名称");
    if (view.id === "preview" || view.id === "source" || views.has(view.id))
      throw new Error("画廊视图 ID 重复或已保留：" + view.id);
    views.set(view.id, view);
  }
  const document = container.ownerDocument;
  const root = el("div", "lloom-gallery");
  function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", ...children: (string | Node)[]) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.append(...children);
    return node;
  }

  function icon(name: keyof typeof icons) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    node.setAttribute("viewBox", "0 0 24 24");
    node.setAttribute("aria-hidden", "true");
    node.setAttribute("class", "icon icon-" + name);
    node.innerHTML = icons[name];
    return node;
  }

  function button(label: string | Node, action: () => void, className = "control") {
    const node = el("button", className, label);
    node.type = "button";
    node.addEventListener("click", action);
    return node;
  }

  function previewImage(preview: GalleryPreview, label: string) {
    const img = createSvgImage(container.ownerDocument, preview.markup, label);
    img.width = preview.width;
    img.height = preview.height;
    img.loading = "lazy";
    return img;
  }

  function stage(component: GalleryComponent, state: GalleryState | undefined, label: string, className = "") {
    const item = state ?? component;
    const preview = item.preview;
    const frame = el("div", "stage " + className);
    if (preview) frame.append(previewImage(preview, label));
    else if (options.loadPreview && !item.problem && !component.problem) {
      deferPreview(frame, { component, state }, preview => frame.replaceChildren(previewImage(preview, label)));
    } else {
      frame.classList.add("unavailable");
      frame.textContent = item.problem ?? component.problem ?? "无法预览";
    }
    return frame;
  }

  const shell = el("div", "shell");
  const live = el("div", "sr-only");
  live.setAttribute("role", "status");
  const search = el("input");
  search.type = "search";
  search.value = options.query ?? "";
  search.placeholder = "搜索分组、组件或状态";
  search.setAttribute("aria-label", search.placeholder);
  const clear = button(icon("close"), () => {
    search.value = "";
    options.onQueryChange?.("");
    renderNav();
    search.focus();
  }, "clear");
  clear.setAttribute("aria-label", "清除搜索");
  clear.hidden = true;
  const searchBox = el("div", "search", icon("search"), search, clear);
  const brand = el("a", "brand", icon("logo"), el("strong", "", "lloom"), el("span", "", "画廊"));
  const mode = button("按分组", () => { modeMenu.hidden = !modeMenu.hidden; }, "catalog-mode");
  mode.setAttribute("aria-label", "组件目录组织方式");
  mode.dataset.mode = "groups";
  const modeMenu = el("div", "catalog-mode-menu");
  modeMenu.hidden = true;
  for (const [value, label] of [["groups", "按分组"], ["tree", "按组件树"]]) {
    const option = button(label, () => {
      mode.dataset.mode = value;
      mode.textContent = label;
      modeMenu.hidden = true;
      nav.scrollTop = 0;
      renderNav();
      nav.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
    }, "catalog-mode-option");
    option.dataset.catalogMode = value;
    modeMenu.append(option);
  }
  const modeWrap = el("div", "catalog-mode-wrap", mode, modeMenu);
  const nav = el("nav", "catalog");
  nav.setAttribute("aria-label", "组件目录");
  const diagnostics = el("nav", "diagnostics-link");
  diagnostics.setAttribute("aria-label", "扫描诊断");
  const sidebar = el("aside", "sidebar", el("header", "catalog-header", brand, modeWrap), searchBox, nav);
  const main = el("section", "content");
  if (footer) sidebar.append(footer);
  sidebar.append(diagnostics);
  shell.append(sidebar, main, live);
  root.append(shell);
  container.append(root);

  let catalog: GalleryCatalog = { components: [], diagnostics: [] };
  let groups = emptyGroup();
  let message: GalleryMessage | undefined;
  let currentHash = navigation?.read() || "#";
  let destroyed = false;
  let loads: AbortController | undefined;
  let observer: IntersectionObserver | undefined;
  let running = 0;
  const pending = new Map<HTMLElement, () => void>();
  const queue: (() => void)[] = [];

  function drain() {
    while (!destroyed && running < 3 && queue.length) queue.shift()!();
  }

  function deferPreview(frame: HTMLElement, selection: GallerySelection, render: (preview: GalleryPreview) => void,
    eager = false, retryHost?: HTMLElement) {
    loads ??= new AbortController();
    const { signal } = loads;
    function start() {
      queue.push(() => {
        running++;
        frame.setAttribute("aria-busy", "true");
        frame.textContent = "正在加载预览…";
        void Promise.resolve().then(() => options.loadPreview!(selection, signal)).then(preview => {
          if (!signal.aborted) render(preview);
        }).catch(error => {
          if (signal.aborted) return;
          frame.textContent = error instanceof Error ? error.message : String(error);
          if (retryHost) {
            const retry = button("重试", () => { retry.remove(); start(); });
            retryHost.append(retry);
          }
        }).finally(() => {
          frame.removeAttribute("aria-busy");
          running--;
          drain();
        });
      });
      drain();
    }
    const Observer = document.defaultView?.IntersectionObserver;
    if (eager || !Observer) { start(); return; }
    observer ??= new Observer(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const frame = entry.target as HTMLElement;
        observer?.unobserve(frame);
        pending.get(frame)?.();
        pending.delete(frame);
      }
    }, { rootMargin: "120px" });
    pending.set(frame, start);
    observer.observe(frame);
  }
  const folded = new Set<string>();
  const expanded = new Set<string>();
  const treeBranches = new Map<string, boolean>();
  const tab = () => new URLSearchParams(currentHash.slice(1));
  const selectedComponent = () => {
    const params = tab();
    return catalog.components.find(item => item.path === params.get("file") && item.id === params.get("region"));
  };

  function setRoute(hash: string, replace = false) {
    const next = hash || "#";
    if (next === currentHash) return;
    currentHash = next;
    navigation?.go(next, replace);
    navigate();
  }

  function bindLink(node: HTMLAnchorElement, hash: string) {
    node.href = hash;
    if (currentHash === hash) node.setAttribute("aria-current", "page");
    node.addEventListener("click", event => {
      if (event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      setRoute(hash);
    });
    return node;
  }

  function link(label: string | Node, params: RouteParams, className: string, ...children: (string | Node)[]) {
    return bindLink(el("a", className, label, ...children), href(params));
  }

  function navLink(label: Label, params: RouteParams, symbol?: keyof typeof icons, count?: string | number, hint?: Label) {
    const caption = el("span", "row-label", ...[label].flat());
    if (hint) caption.append(el("span", "result-id", ...[hint].flat()));
    const current = tab();
    const view = current.get("view");
    current.delete("view");
    const target = new URLSearchParams(params);
    if (view && (views.has(view) || (view === "preview" && options.defaultView)) && target.has("state") &&
        target.get("file") === current.get("file") && target.get("region") === current.get("region"))
      target.set("view", view);
    const node = link("", target, "row-link", ...(symbol ? [icon(symbol)] : []), caption);
    if (href(current) === href(params)) node.setAttribute("aria-current", "page");
    if (count) node.append(el("span", "count", String(count)));
    return node;
  }

  function toggle(label: string, isOpen: boolean, action: () => void) {
    const node = button(icon("chevron"), action, "toggle" + (isOpen ? " expanded" : ""));
    node.setAttribute("aria-label", label);
    node.setAttribute("aria-expanded", String(isOpen));
    return node;
  }

  function groupRow(group: GalleryGroup, path: readonly string[]) {
    const name = path.at(-1) ?? rootLabel;
    const key = groupKey(path);
    const isOpen = !folded.has(key);
    const item = el("div", "branch");
    const disclosure = toggle(name, isOpen, () => {
      if (isOpen) folded.add(key);
      else folded.delete(key);
      renderNav();
    });
    item.append(el("div", "row", disclosure,
      navLink(name, groupRoute(path), path.length > 1 ? "folder" : undefined)));
    if (isOpen) {
      const children = el("div", "children");
      for (const [segment, child] of group.groups) {
        children.append(groupRow(child, [...path, segment]));
      }
      for (const component of group.entries) children.append(componentRow(component));
      item.append(children);
    }
    return item;
  }

  function componentRow(component: GalleryComponent) {
    const key = href(route(component));
    const isOpen = expanded.has(key);
    const item = el("div", "branch");
    const disclosure = component.states.length ? toggle(component.name, isOpen, () => {
      if (isOpen) expanded.delete(key);
      else expanded.add(key);
      renderNav();
    }) : el("span", "toggle-spacer");
    const anchor = navLink(component.name, route(component), "region", component.problem ? "!" : component.states.length);
    item.append(el("div", "row", disclosure, anchor));
    if (isOpen && component.states.length) item.append(el("div", "children states",
      ...component.states.map(state => navLink(state.name, route(component, state), "state"))));
    return item;
  }

  function renderComponentTree() {
    const components = new Map(catalog.components.map(component => [href(route(component)), component]));
    const children = new Map([...components].map(([key, component]) => [key,
      [...new Set(component.references?.map(reference => href(route(reference))))]
        .filter(reference => reference !== key && components.has(reference)),
    ]));
    const referenced = new Set([...children.values()].flat());
    const current = selectedComponent();
    const currentKey = current && href(route(current));
    const parents = new Map<string, Set<string>>();
    for (const [parent, targets] of children) for (const child of targets) {
      if (!parents.has(child)) parents.set(child, new Set());
      parents.get(child)!.add(parent);
    }
    const ancestors = new Set(currentKey ? [currentKey] : []);
    for (const key of ancestors) for (const parent of parents.get(key) ?? []) ancestors.add(parent);

    function branch(key: string, path: readonly string[]): HTMLElement {
      const component = components.get(key)!;
      const next = [...path, key];
      const targets = children.get(key)!.filter(child => !next.includes(child));
      const branchKey = JSON.stringify(next);
      const open = treeBranches.get(branchKey) ?? targets.some(child => ancestors.has(child));
      const item = el("div", "branch");
      const disclosure = targets.length ? toggle(component.name, open, () => {
        treeBranches.set(branchKey, !open);
        renderNav();
      }) : el("span", "toggle-spacer");
      const anchor = navLink(component.name, route(component), "region", component.problem ? "!" : component.states.length);
      if (key === currentKey) anchor.setAttribute("aria-current", "page");
      item.append(el("div", "row", disclosure, anchor));
      if (open && targets.length) item.append(el("div", "children", ...targets.map(child => branch(child, next))));
      return item;
    }

    // Some catalog providers can supply cycles. Keep their components reachable.
    const roots = [...components.keys()].filter(key => !referenced.has(key));
    const reachable = new Set(roots);
    for (const key of reachable) for (const child of children.get(key)!) reachable.add(child);
    for (const key of components.keys()) {
      if (reachable.has(key)) continue;
      roots.push(key);
      reachable.add(key);
      for (const child of reachable) for (const target of children.get(child)!) reachable.add(target);
    }
    nav.append(...roots.map(key => branch(key, [])));
  }

  function searchResults(query: string) {
    const results: HTMLElement[] = [];
    const pattern = new RegExp(query.replace(/[|\\{}()[\]^$+*?.]/g, "\\$&"), "iu");
    const match = (text: string) => pattern.test(text);
    const highlight = (text: string) => {
      const hit = pattern.exec(text);
      return hit ? [
        text.slice(0, hit.index),
        el("mark", "", hit[0]),
        text.slice(hit.index + hit[0].length),
      ] : text;
    };
    function findGroups(group: GalleryGroup, path: string[] = []) {
      for (const [segment, child] of group.groups) {
        const next = [...path, segment];
        const label = next.join(" / ");
        if (match(label)) results.push(navLink(highlight(label), groupRoute(next), "folder"));
        findGroups(child, next);
      }
    }
    findGroups(groups);
    if (groups.entries.length && match(rootLabel)) results.push(navLink(highlight(rootLabel), groupRoute([]), "folder"));
    const groupedHits = new Map<string, { path: readonly string[]; hits: HTMLElement[] }>();
    for (const component of catalog.components) {
      const hits = [];
      if (match(component.name) || match(component.id)) hits.push(navLink(
        highlight(component.name), route(component), "region", undefined,
        component.name === component.id ? undefined : highlight(component.id),
      ));
      for (const state of component.states) {
        if (match(state.name) || match(state.id)) hits.push(navLink(
          highlight(state.name), route(component, state), "state", undefined,
          !match(state.name) && state.name !== state.id ? highlight(state.id) : undefined,
        ));
      }
      if (hits.length) {
        const key = groupKey(component.group);
        if (!groupedHits.has(key)) groupedHits.set(key, { path: component.group, hits: [] });
        groupedHits.get(key)!.hits.push(...hits);
      }
    }
    for (const { path, hits } of groupedHits.values()) {
      const heading = el("p", "", path.join(" › ") || rootLabel, el("span", "count", String(hits.length)));
      results.push(el("div", "search-group", heading, ...hits));
    }
    return results;
  }

  function renderNav() {
    const focus = !nav.contains(document.activeElement) ? -1 :
      [...nav.querySelectorAll("a,button")].findIndex(node => node === document.activeElement);
    nav.replaceChildren();
    diagnostics.replaceChildren();
    const query = search.value.trim();
    clear.hidden = !query;
    search.disabled = message !== undefined;
    mode.disabled = message !== undefined || !catalog.components.length;
    diagnostics.hidden = Boolean(message) || !catalog.diagnostics.length;
    nav.setAttribute("aria-busy", String(Boolean(message?.busy)));
    if (message) {
      if (message.busy) nav.append(el("p", "nav-message", message.title));
      return;
    }
    if (query) {
      const results = searchResults(query);
      nav.append(...(results.length ? results : [
        el("p", "nav-message", "没有找到“" + query + "”"),
        el("p", "search-hint", "试试更短的关键词"),
        button("清除搜索", () => clear.click(), "text-button"),
      ]));
    } else if (mode.dataset.mode === "tree") {
      renderComponentTree();
    } else {
      const single = !groups.groups.size && groups.entries.length === 1 && groups.entries[0];
      if (single && single.states.length) {
        nav.append(...single.states.map(state => navLink(state.name, route(single, state), "state")));
      } else {
        nav.append(navLink("全部组件", {}, "grid", catalog.components.length));
        if (!groups.groups.size) nav.append(...groups.entries.map(componentRow));
        else if (groups.entries.length) nav.append(groupRow({ ...groups, groups: new Map() }, []));
        for (const [name, group] of groups.groups) nav.append(groupRow(group, [name]));
      }
    }
    if (catalog.diagnostics.length)
      diagnostics.append(navLink(diagnosticsLabel, { diagnostics: "1" }, "warning", catalog.diagnostics.length));
    if (focus >= 0) nav.querySelectorAll<HTMLElement>("a,button")[focus]?.focus();
  }

  function galleryCard(component: GalleryComponent) {
    const state = component.states.find(state => state.default) ?? component.states[0];
    const preview = state?.preview ?? component.preview;
    const card = link("", route(component), "card");
    const thumb = preview && preview.width <= 32 && preview.height <= 32 ? "thumb thumb-icon" : "thumb";
    card.append(stage(component, state, component.name, thumb));
    const meta = [componentSize(component),
      component.states.length && component.states.length + " 个状态"].filter(Boolean).join(" · ");
    card.append(el("strong", "", component.name), el("span", "muted", meta || component.id));
    return card;
  }

  function breadcrumbs(path: readonly string[], component?: GalleryComponent) {
    const node = el("div", "breadcrumbs");
    for (let i = 0; i < path.length; i++) {
      if (i) node.append(" / ");
      node.append(link(path[i], groupRoute(path.slice(0, i + 1)), ""));
    }
    if (component) {
      if (path.length) node.append(" / ");
      node.append(link(component.name, route(component), ""));
    }
    return node;
  }

  function notice(title: string, detail = "", action?: HTMLElement, symbol: keyof typeof icons = "grid") {
    main.append(el("div", "notice", icon(symbol), el("h1", "", title), el("p", "muted", detail),
      ...(action ? [action] : [])));
  }

  function inGroup(path: readonly string[]) {
    return catalog.components.filter(component => path.length
      ? path.every((part, index) => component.group[index] === part)
      : !component.group.length);
  }

  function renderListing(params: URLSearchParams) {
    let path: string[] | undefined;
    if (params.has("group")) {
      try { path = JSON.parse(params.get("group")!); } catch { path = []; }
      if (!Array.isArray(path) || path.some(item => typeof item !== "string")) path = [];
    }
    const cards = path ? inGroup(path) : catalog.components;

    if (path) {
      main.append(el("header", "listing-header", el("h1", "", path.join(" / ") || rootLabel),
        el("span", "muted", cards.length + " 个组件")));
      if (cards.length) main.append(el("div", "cards", ...cards.map(galleryCard)));
      else notice("此分组没有组件", "", link("全部组件", {}, "control"));
      return;
    }
    if (!groups.groups.size) {
      main.append(el("div", "cards", ...cards.map(galleryCard)));
      return;
    }
    for (const group of [[], ...[...groups.groups.keys()].map(name => [name])]) {
      const items = group.length ? cards.filter(item => item.group[0] === group[0]) : groups.entries;
      if (items.length) main.append(el("section", "collection",
        el("h2", "", link(group[0] ?? rootLabel, groupRoute(group), "")),
        el("div", "cards", ...items.map(galleryCard))));
    }
  }

  async function copy(text: string) {
    try {
      const clipboard = document.defaultView?.navigator.clipboard;
      if (!clipboard) throw new Error("Clipboard unavailable");
      await clipboard.writeText(text);
      if (destroyed) return;
      live.textContent = "已复制";
      showToast("已复制");
    } catch {
      if (destroyed) return;
      const field = el("textarea", "clipboard");
      field.value = text;
      const dialog = el("dialog", "copy-dialog", el("p", "", "请手动复制选中的内容"), field);
      dialog.append(button("关闭", () => dialog.close()));
      dialog.addEventListener("close", () => dialog.remove());
      shell.append(dialog);
      dialog.showModal();
      field.select();
    }
  }

  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  function showToast(message: string) {
    const previous = shell.querySelector(".toast");
    previous?.remove();
    clearTimeout(toastTimer);
    const toast = el("div", "toast", message);
    shell.append(toast);
    toastTimer = setTimeout(() => toast.remove(), 1800);
  }

  function sourceView(component: GalleryComponent, state?: GalleryState) {
    const code = el("pre", "source");
    code.tabIndex = 0;
    code.setAttribute("aria-label", component.path + " 源码");
    component.source.split(/\r?\n/).forEach((text, index) => {
      const line = component.line + index;
      const highlighted = state?.firstLine !== undefined && state.lastLine !== undefined &&
        line >= state.firstLine && line <= state.lastLine;
      const start = text.trimStart();
      const color = start.startsWith("//") ? "comment" : start.startsWith("@") ? "annotation" :
        start.startsWith("region ") ? "declaration" : "";
      const number = el("span", "line-number", String(line));
      number.setAttribute("aria-hidden", "true");
      code.append(el("span", "source-line" + (highlighted ? " highlighted" : ""),
        number, el("code", color, text)));
    });
    return code;
  }

  function componentSize({ width, height }: GalleryComponent) {
    return width === undefined || height === undefined ? "" : dimensions(width, height);
  }

  function resolveDetail(component: GalleryComponent) {
    const params = tab();
    const state = component.states.find(item => item.id === params.get("state"));
    const selection: GallerySelection = { component, state, preview: (state ?? component).preview };
    const available: GalleryExtensionView[] = [];
    for (const view of views.values()) {
      if (!state && component.states.length && !view.summary) continue;
      try {
        if (view.available(selection)) available.push(view);
      } catch (error) {
        console.error("无法判断画廊视图是否可用", view.id, error);
      }
    }
    const requested = params.get("view");
    const source = requested === "source" && Boolean(component.source);
    const preview = requested === "preview";
    const defaultView = available.find(view => view.id === options.defaultView);
    const selected = available.find(view => view.id === requested);
    if (requested !== null && !source && !preview && !selected) {
      params.delete("view");
      currentHash = href(params);
      navigation?.go(currentHash, true);
    }
    const active = selected ?? (source || preview ? undefined : defaultView);
    return { component, state, selection, available, active, source, defaultView };
  }

  function renderComponent(detail: ReturnType<typeof resolveDetail>) {
    const { component, state, selection, available, active, source, defaultView } = detail;
    const title = state?.name ?? component.name;
    const summary = !state && component.states.length && !component.problem;
    const size = componentSize(component);
    const meta = state ? "" : [component.id, summary && size].filter(Boolean).join(" · ");
    const heading = el("div", "title-line", el("h1", "", title), el("span", "muted", meta));
    const top = el("div", "detail-top",
      el("div", "", breadcrumbs(component.group, state && component), heading));
    const shareUrl = navigation?.shareUrl?.(currentHash);
    if (shareUrl) top.append(button("复制链接", () => copy(shareUrl)));
    main.append(top);

    function renderSummary() {
      if (component.description) main.append(el("p", "description", component.description));
      const list = el("div", "cards state-list");
      for (const item of component.states) {
        const card = link("", route(component, item), "card");
        const size = item.preview ? dimensions(item.preview.width, item.preview.height) : componentSize(component);
        card.append(stage(component, item, "", "thumb"), el("strong", "", item.name),
          el("span", "muted", [item.id, size].filter(Boolean).join(" · ")));
        list.append(card);
      }
      main.append(list);
    }
    if (summary && !available.length) {
      renderSummary();
      return;
    }

    const item = state ?? component;
    const preview = item.preview;
    const problem = item.problem ?? component.problem;
    const routeParams = route(component, state);
    const previewTab = link(defaultView ? "设计稿" : "预览",
      defaultView ? { ...routeParams, view: "preview" } : routeParams, "tab" + (source || active ? "" : " active"));
    const extensionTabs = available.map(view =>
      link(view.label, { ...routeParams, view: view.id }, "tab" + (active === view ? " active" : "")));
    const tabs = el("div", "tabs",
      ...(defaultView ? [...extensionTabs, previewTab] : [previewTab, ...extensionTabs]),
      ...(component.source ? [link("源码", { ...routeParams, view: "source" }, "tab" + (source ? " active" : ""))] : []));
    const info = source ? component.path + " / " + component.id : size ?
      size + (preview?.hasPortals ?
        " · 可见范围 " + dimensions(preview.width, preview.height) : "") : "";
    const tools = el("div", "preview-tools", el("span", "muted", info));
    const toolbar = el("div", available.length ? "toolbar with-views" : "toolbar", tabs);
    if (!active) toolbar.append(tools);
    main.append(toolbar);

    if (active) {
      const host = el("div", "extension-view");
      host.dataset.view = active.id;
      main.append(host);
      const controller = new AbortController();
      try {
        const cleanup = active.mount(host, selection, controller.signal);
        disposeView = () => {
          controller.abort();
          cleanup();
        };
      } catch (error) {
        controller.abort();
        host.remove();
        notice("无法加载「" + active.label + "」", error instanceof Error ? error.message : String(error),
          link("返回预览", defaultView ? { ...routeParams, view: "preview" } : routeParams, "control"), "warning");
      }
    } else if (source) {
      tools.append(button("复制源码", () => copy(component.source)));
      const code = sourceView(component, state);
      main.append(code);
      const first = code.querySelector(".highlighted");
      if (first && first.getBoundingClientRect().bottom > code.getBoundingClientRect().bottom)
        code.scrollTop = first.getBoundingClientRect().top - code.getBoundingClientRect().top - code.clientHeight / 2;
    } else if (summary) {
      renderSummary();
    } else if (preview || (options.loadPreview && !problem)) {
      const frame = el("div", "stage full-preview");
      main.append(frame);
      if (preview) renderPreview(preview, frame);
      else deferPreview(frame, selection, value => renderPreview(value, frame), true, tools);
    } else {
      notice("无法预览 " + title, problem ?? "", catalog.diagnostics.length ?
        link("查看诊断", { diagnostics: "1" }, "control") : undefined, "warning");
    }

    function renderPreview(preview: GalleryPreview, frame: HTMLElement) {
      frame.replaceChildren(previewImage(preview, title));
      const scale = button("原始尺寸", () => {
        const natural = frame.classList.toggle("natural");
        scale.textContent = natural ? "适应画布" : "原始尺寸";
      });
      tools.append(scale);
      const stack = preview.stack;
      if (stack) {
        const reset = button("重置视角", () => activeStack?.reset());
        reset.hidden = true;
        const toggle = button("分层", () => {
          if (activeStack) {
            activeStack.destroy();
            activeStack = undefined;
            frame.replaceChildren(previewImage(preview, title));
          } else {
            frame.replaceChildren();
            activeStack = mountLayerStack(frame, stack, title + "分层视图");
          }
          const layered = Boolean(activeStack);
          frame.classList.toggle("layered", layered);
          toggle.setAttribute("aria-pressed", String(layered));
          scale.hidden = layered;
          reset.hidden = !layered;
        });
        toggle.setAttribute("aria-pressed", "false");
        tools.append(toggle, reset);
      }
    }
  }

  let activeStack: ReturnType<typeof mountLayerStack> | undefined;
  let disposeView: (() => void) | undefined;

  function clearView() {
    loads?.abort();
    loads = undefined;
    observer?.disconnect();
    observer = undefined;
    pending.clear();
    queue.length = 0;
    activeStack?.destroy();
    activeStack = undefined;
    const cleanup = disposeView;
    disposeView = undefined;
    try {
      cleanup?.();
    } catch (error) {
      console.error("无法清理画廊视图", error);
    }
  }

  function renderMain(detail?: ReturnType<typeof resolveDetail>) {
    main.replaceChildren();
    const params = tab();
    if (message) {
      notice(message.title, message.detail, message.action, message.icon);
    } else if (params.has("diagnostics") || (!catalog.components.length && catalog.diagnostics.length)) {
      main.append(el("h1", "", diagnosticsLabel), el("p", "muted", catalog.diagnostics.length + " 条诊断"));
      for (const diagnostic of catalog.diagnostics) main.append(el("article", "diagnostic",
        el("h2", "", diagnostic.path + (diagnostic.line ? " / 第 " + diagnostic.line + " 行" : "")),
        el("p", "", diagnostic.message)));
    } else {
      if (detail) renderComponent(detail);
      else if (!catalog.components.length) notice(emptyMessage?.title ?? "画廊里还没有组件",
        emptyMessage?.detail, emptyMessage?.action, emptyMessage?.icon);
      else if (params.has("region")) notice("未找到组件", "", link("全部组件", {}, "control"));
      else renderListing(params);
    }
  }

  function navigate() {
    if (destroyed) return;
    clearView();
    if (currentHash === "#") brand.setAttribute("aria-current", "page");
    else brand.removeAttribute("aria-current");
    const component = selectedComponent();
    if (component) {
      expanded.add(href(route(component)));
      for (let i = 0; i <= component.group.length; i++) folded.delete(groupKey(component.group.slice(0, i)));
    }
    const detail = component && !message && !tab().has("diagnostics") ? resolveDetail(component) : undefined;
    renderNav();
    renderMain(detail);
  }

  bindLink(brand, "#");
  search.addEventListener("input", () => {
    options.onQueryChange?.(search.value);
    nav.scrollTop = 0;
    renderNav();
  });
  const unsubscribe = navigation?.subscribe(() => {
    const next = navigation.read() || "#";
    if (next !== currentHash) {
      currentHash = next;
      navigate();
    }
    navigation.scroll?.(main);
  });
  navigate();

  return {
    showMessage(next, reset = false) {
      message = next;
      if (reset) {
        search.value = "";
        options.onQueryChange?.("");
        folded.clear();
        expanded.clear();
        treeBranches.clear();
        mode.dataset.mode = "groups";
        mode.textContent = "按分组";
        modeMenu.hidden = true;
        currentHash = "#";
        navigation?.go("#", true);
      }
      navigate();
    },
    update(result, { resetMissingSelection = false } = {}) {
      catalog = result;
      message = undefined;
      groups = tree(catalog.components);
      if (resetMissingSelection && tab().has("region") && !selectedComponent()) {
        currentHash = "#";
        navigation?.go("#", true);
      }
      const single = !groups.groups.size && groups.entries.length === 1 && groups.entries[0];
      if ((currentHash === "#" || !tab().size) && single && single.states.length) {
        currentHash = href(route(single, single.states.find(state => state.default) ?? single.states[0]));
        navigation?.go(currentHash, true);
      }
      navigate();
    },
    open: setRoute,
    back() {
      const params = tab();
      if (params.has("view")) params.delete("view");
      else if (params.has("state")) params.delete("state");
      else if (params.size) {
        setRoute("#");
        return true;
      }
      else return false;
      setRoute(href(params));
      return true;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearView();
      unsubscribe?.();
      clearTimeout(toastTimer);
      root.remove();
    },
  };
}
