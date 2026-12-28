import { renderProjectTree } from "./project-tree.js";
import { mountBoardCard, mountBoardGroups } from "./project-overview.js";
import { compileScene, createSceneIndex, transformRect, type Scene, type SceneNode } from "@lonyi/lloom-scene";
import { artworkTextBounds, mountArtwork } from "./artwork.js";
import { part, readSourceRegions, resolveEvents, resolveStateId, type Rectangle, type ResolvedEvent } from "@lonyi/lloom-core";
import { createPrototype } from "./prototype.js";
import { projectSpacePath, type ProjectSurface } from "@lonyi/lloom-project";
import { visibleLayers } from "@lonyi/lloom-editor";
import { indexProject, projectConditions, projectSvg, type Artboard, type ArtboardContent, type ProjectFiles } from "./project-data.js";
import { action, append, isTyping, reviewArtwork, reviewStates } from "./review.js";
import { mountMachine, mountMachineBindings, mountSceneLayers, mountSpatial, mountStateRail, sceneImage, stateGraph, type Camera, type GraphLayout } from "./page-workspace.js";

const hasHost = (surface?: ProjectSurface) => !!surface && (surface.viewportMode !== "full" || !!surface.background);
const sameBoard = (first: Artboard, second: Artboard) => first.page === second.page && first.space === second.space;
function boardStates(board: Artboard) {
  const states = new Map<string, { id: string; name: string }>();
  for (const area of [board, ...board.areas]) {
    for (const { id, name } of area.document.states) {
      if (!states.has(id)) states.set(id, { id, name });
    }
  }
  return states.size ? [...states.values()] : reviewStates(board.document);
}

function initialBoardState(board: Artboard) {
  return resolveStateId(board.document) ?? "";
}

function contentState(content: ArtboardContent, state: string) {
  const { document } = content;
  if (!state && !resolveStateId(document)) return "";
  return document.states.find(item => item.id === state)?.id ?? resolveStateId(document) ?? "";
}

type OpenBoard = { board: Artboard; state: string; mode: "preview" | "compare"; fromCompare?: boolean; area?: string };
type PageView = "overhead" | "spatial" | "machine";

interface ProjectAction {
  label: string;
  run: (openDirectory?: boolean) => void;
}

export interface ProjectGallerySelection {
  file: string;
  region: string;
  state?: string;
  instance?: string;
}

export interface ProjectHost {
  saveStatus?: () => string;
  downloads?: () => { path: string; download(): void }[];
  createPage?: (path: string, source: string) => Promise<void>;
  openProject?: () => void;
  gallery?: (input: {
    files: ProjectFiles; config: string; conditions: Record<string, string>;
    selection?: ProjectGallerySelection; from: HTMLElement;
  }) => void;
  configure: (project: { files: ProjectFiles; config: string; apply: (files: ProjectFiles, config: string) => void }) => ProjectAction;
  source: (board: ArtboardContent, state: string, layer?: string, object?: string) => ProjectAction & { disabled?: boolean };
}

export function mountProject(root: HTMLElement, files: ProjectFiles, config: string, host: ProjectHost) {
  let choices = new Map<string, string>();
  let index = indexProject(files, config);
  const view = append(root, "div");
  view.className = "design-project design-application";
  let showHost = true;
  let overviewScroll = { top: 0, left: 0 };
  let navigationScroll = 0;
  let layerScroll = 0;
  let showLayers = true;
  let opened: OpenBoard | undefined;
  let origin: string | undefined;
  let pageView: PageView = "overhead";
  let inspectorTab: "properties" | "constraints" | "interactions" = "properties";
  let selectedObject: string | undefined;
  let graphScope: string | undefined;
  let binding: ResolvedEvent | undefined;
  let crop = false;
  const cameras = new Map<string, Camera>();
  const graphs = new Map<string, GraphLayout>();
  const componentStates = new Map<string, Map<string, string>>();
  let chrome = false;
  let safe = false;
  let selectedLayer: string | undefined;
  const expanded = new Set<string>();
  let selectedBoard: Artboard | undefined;
  let running: Artboard | undefined;
  let grouping: "page" | "platform" = "page";
  let flow = false;
  let flowSpace = "";
  let zoom = 1 / 3;
  let navigationSearch = "";
  const collapsed = new Set<string>();
  let renderRevision = 0;
  const artwork: ReturnType<typeof mountArtwork>[] = [];

  const boardKey = (board: Artboard, type: string) => JSON.stringify([board.page, board.space, type]);
  const variants = (board: Artboard) => index.boards.filter(other => other.page === board.page);
  const focus = (key: string | undefined) => {
    if (key) view.querySelector<HTMLElement>(`[data-board-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  };
  function open(board: Artboard, mode: OpenBoard["mode"], key: string, created?: ArtboardContent) {
    const previousState = !created && opened?.board.page === board.page ? opened.state : undefined;
    origin = key;
    selectedBoard = board;
    flow = false;
    const state = created ? resolveStateId(created.document) ?? "" :
      previousState === undefined ? initialBoardState(board) : contentState(board, previousState);
    opened = { board, mode, state, area: created?.name };
    if (!previousState) safe = false;
    if (!previousState) chrome = showHost;
    resetLayers();
    if (created) {
      pageView = "overhead";
      selectedLayer = visibleLayers(created.document, state)[0]?.id;
    }
    render();
    view.querySelector<HTMLElement>(".project-back")?.focus({ preventScroll: true });
  }
  function resetLayers() {
    expanded.clear();
    showLayers = true;
    layerScroll = 0;
    selectedLayer = undefined;
    selectedObject = undefined;
    graphScope = undefined;
    binding = undefined;
    crop = false;
  }
  function closePreview() {
    if (!opened) return;
    const restore = crop ? ".page-crop-trigger" : binding ? '[data-page-view="machine"]' : ".project-back";
    if (crop) crop = false;
    else if (binding) binding = undefined;
    else if (opened.fromCompare) opened = { ...opened, mode: "compare", fromCompare: false };
    else {
      opened = undefined;
      pageView = "overhead";
    }
    render();
    if (!opened) focus(origin);
    else if (opened.mode === "compare") focus(boardKey(opened.board, opened.state));
    else view.querySelector<HTMLElement>(restore)?.focus({ preventScroll: true });
  }
  function update(nextFiles: ProjectFiles, draft: string) {
    choices.clear();
    cameras.clear();
    graphs.clear();
    componentStates.clear();
    resetLayers();
    pageView = "overhead";
    replaceIndex(nextFiles, draft);
    overviewScroll = { top: 0, left: 0 };
    navigationScroll = 0;
    selectedBoard = running = undefined;
    grouping = "page";
    flow = false;
    flowSpace = "";
    navigationSearch = "";
    collapsed.clear();
    opened = undefined;
    render();
  }
  function replaceIndex(nextFiles: ProjectFiles, draft: string) {
    index = indexProject(nextFiles, draft, Object.fromEntries(choices));
    files = nextFiles;
    config = draft;
  }

  function refresh(nextFiles: ProjectFiles, draft: string, selection?: { layer: string; target?: string }) {
    if (selection) {
      selectedLayer = selection.layer;
      selectedObject = selection.target;
      if (selectedObject) expanded.add(selectedObject.split(".").slice(0, 2).join("."));
    }
    replaceIndex(nextFiles, draft);
    const updated = (board?: Artboard) => board && index.boards.find(other => sameBoard(board, other));
    selectedBoard = updated(selectedBoard);
    running = updated(running);
    if (opened) {
      const active = opened;
      const board = index.boards.find(other => sameBoard(active.board, other));
      opened = board ? { ...active, board, state: contentState(board.areas.find(item => item.name === active.area) ?? board, active.state) } : undefined;
      if (opened) {
        const selectedArea = opened.area;
        const area = opened.board.areas.find(item => item.name === selectedArea) ?? opened.board;
        if (area.name !== opened.area) opened.area = area.name;
        if (!visibleLayers(area.document, contentState(area, opened.state)).some(layer => layer.id === selectedLayer)) resetLayers();
        else binding = undefined;
      } else resetLayers();
    }
    componentStates.clear();
    render();
  }

  function render(keepNavigation = false) {
    const reopen = keepNavigation && !!view.querySelector(".application-rail.is-open");
    renderRevision++;
    for (const item of artwork.splice(0)) item.destroy();
    const nav = view.querySelector(".application-nav");
    if (nav && !nav.hasAttribute("hidden")) navigationScroll = nav.scrollTop;
    const tree = view.querySelector(".application-rail .page-layer-tree:not([hidden])");
    if (tree && opened && selectedLayer) layerScroll = tree.scrollTop;
    view.replaceChildren();
    if (running) renderRuntime(running);
    else {
      renderApplicationShell();
      if (opened) renderPreview(opened);
      else renderApplicationOverview();
      const toolbar = view.querySelector<HTMLElement>(".page-workspace-chrome, .application-workspace > header")!;
      const rail = view.querySelector<HTMLElement>(".application-rail")!;
      const menu = action(toolbar, "☰", () => {
        rail.classList.add("is-open");
        shade.hidden = false;
        menu.setAttribute("aria-expanded", "true");
        (rail.querySelector<HTMLElement>('[aria-pressed="true"][data-layer-node]') ??
          rail.querySelector<HTMLElement>("select"))?.focus({ preventScroll: true });
      });
      menu.className = "application-menu";
      menu.setAttribute("aria-label", "项目导航");
      menu.setAttribute("aria-expanded", "false");
      toolbar.prepend(menu);
      const shade = action(view, "", () => {
        rail.classList.remove("is-open");
        shade.hidden = true;
        menu.setAttribute("aria-expanded", "false");
        menu.focus();
      });
      shade.className = "application-shade";
      shade.setAttribute("aria-label", "收起项目导航");
      shade.hidden = true;
      if (reopen) menu.click();
      rail.onkeydown = event => {
        if (event.key === "Escape" && !shade.hidden) {
          event.stopPropagation();
          shade.click();
        }
      };
    }
  }

  const pageName = (page: string) => page.slice(page.lastIndexOf("/") + 1) || page;
  const spaceLabel = (space: string) => space ? space.replace("/", " / ") : "通用";
  const cardSpace = (space: string) => Object.keys(index.config.platforms).length === 1
    ? index.spaces.get(space)?.surface || spaceLabel(space) : spaceLabel(space);
  const populatedSpaces = () => [...new Set(index.boards.map(board => board.space))];
  const flowSpaces = () => populatedSpaces().filter(Boolean);
  const boardsOn = (space: string) => index.boards.filter(board => board.space === space);

  function renderApplicationShell() {
    const rail = append(view, "aside");
    rail.className = "application-rail";
    const brand = append(rail, "header");
    brand.className = "application-brand";
    const mark = append(brand, "span");
    mark.className = "application-mark";
    mark.setAttribute("aria-hidden", "true");
    const name = append(brand, "strong", index.config.name);
    name.title = index.config.name;
    const picker = append(brand, "select");
    picker.setAttribute("aria-label", "分组方式");
    for (const [value, label] of [["page", "按页面"], ["platform", "按平台"]]) {
      append(picker, "option", label).value = value;
    }
    picker.value = grouping;
    picker.onchange = () => {
      grouping = picker.value === "platform" ? "platform" : "page";
      navigationScroll = 0;
      rail.querySelector("nav")?.scrollTo(0, 0);
      if (!opened && !flow && selectedBoard) revealBoard(selectedBoard);
      else render(true);
      view.querySelector<HTMLSelectElement>(".application-brand select")?.focus();
    };
    const tools = append(rail, "div");
    tools.className = "application-rail-tools";
    const search = append(tools, "input");
    search.type = "search";
    search.className = "application-search";
    search.placeholder = grouping === "page" ? "搜索页面" : "搜索平台、空间或页面";
    search.setAttribute("aria-label", search.placeholder);
    search.value = navigationSearch;
    search.oninput = () => {
      navigationSearch = search.value;
      renderTree();
    };
    const nav = append(rail, "nav");
    nav.className = "application-nav";
    nav.setAttribute("aria-label", "应用导航");

    function renderTree() {
      renderProjectTree(nav, index.boards, {
        grouping, current: opened?.board ?? selectedBoard, query: navigationSearch, collapsed, heading: true,
        platforms: Object.keys(index.config.platforms),
        space: board => index.spaces.get(board.space),
        key: board => board.space,
        select(board, button) {
          if (!flow) {
            open(board, "preview", boardKey(board, "preview"));
            return;
          }
          flowSpace = board.space;
          selectedBoard = board;
          render();
          view.querySelector<HTMLElement>(`[data-navigation="${CSS.escape(button.dataset.navigation!)}"]`)?.focus({ preventScroll: true });
        },
      });
    }

    renderTree();
    nav.scrollTop = navigationScroll;
    const configure = host.configure({ files, config, apply: update });
    const footer = append(rail, "footer");
    mountConditions(footer);
    if (host.createPage) {
      const create = action(footer, "＋  新建页面", () => mountCreatePage());
      create.className = "application-new-page";
    }
    action(footer, "打开工程…", () => host.openProject ? host.openProject() : configure.run(true)).className = "application-open";
    action(footer, configure.label, () => configure.run()).className = "application-config";
    if (host.gallery) {
      const trigger = action(footer, "画廊", () => {
        const board = opened?.board ?? selectedBoard;
        const area = board?.areas.find(item => item.name === opened?.area) ?? board;
        let selection: ProjectGallerySelection | undefined;
        if (area) {
          const state = opened ? contentState(area, opened.state) : resolveStateId(area.document);
          selection = { file: area.path, region: area.document.id, state: state || undefined };
          if (opened && selectedObject) {
            const states = componentStates.get(boardKey(opened.board, area.name));
            const scene = createSceneIndex(compileScene(area.document, {
              state: state || undefined, instanceState: path => states?.get(path),
            }));
            let path = selectedObject;
            while (path.includes(".")) {
              const object = scene.findById(path);
              if (object?.type === "instance" && !object.inline) {
                selection.instance = object.id;
                const source = files.sources.get(area.path);
                if (source && readSourceRegions(source).some(region => region.id === object.region)) {
                  selection.region = object.region;
                  selection.state = object.state ?? undefined;
                }
                break;
              }
              path = path.slice(0, path.lastIndexOf("."));
            }
          }
        }
        host.gallery?.({ files, config, conditions: Object.fromEntries(choices), selection, from: trigger });
      });
      trigger.className = "application-gallery";
    }
  }

  function mountConditions(footer: HTMLElement) {
    const groups = projectConditions(index.boards);
    const options = [...groups].filter(([, group]) => group.values.size > 1);
    if (!options.length && !choices.size) return;

    const summary = [...choices.values()];
    const remaining = summary.length > 2 ? " +" + (summary.length - 2) : "";
    const label = ["预览条件", ...summary.slice(0, 2)].join(" · ") + remaining;
    const trigger = action(footer, label, () => {
      const dialog = mountDialog("预览条件");
      dialog.classList.add("application-conditions");
      append(dialog, "p", "同名选择在工程内共享。模块缺少选项时使用首项。");
      const form = append(dialog, "form");
      const inputs = new Map<string, HTMLSelectElement>();
      for (const [name, { values, paths }] of options) {
        const field = append(form, "label", name);
        const select = append(field, "select");
        select.setAttribute("aria-label", name);
        append(select, "option", "按文件默认").value = "";
        for (const value of values) append(select, "option", value).value = value;
        const current = choices.get(name);
        if (current && values.has(current)) select.value = current;
        inputs.set(name, select);
        const details = append(form, "details");
        append(details, "summary", paths.size + " 个入口文件");
        for (const path of paths) append(details, "div", path);
      }
      action(form, "恢复默认", () => {
        for (const select of inputs.values()) select.selectedIndex = 0;
      });
      const apply = append(form, "button", "应用");
      apply.className = "project-primary";
      form.onsubmit = event => {
        event.preventDefault();
        choices = new Map();
        for (const [name, select] of inputs) if (select.selectedIndex > 0) choices.set(name, select.value);
        dialog.close();
        refresh(files, config);
        view.querySelector<HTMLButtonElement>(".application-condition-trigger")?.focus();
      };
      dialog.showModal();
    });
    trigger.className = "application-condition-trigger";
    trigger.title = label;
    trigger.setAttribute("aria-haspopup", "dialog");
  }

  function revealBoard(board: Artboard) {
    selectedBoard = board;
    render(true);
    view.querySelector<HTMLElement>(`[data-board-key="${CSS.escape(boardKey(board, "preview"))}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function mountSaveStatus(status: HTMLElement) {
    const files = host.downloads?.() ?? [];
    status.replaceChildren();
    if (!files.length) {
      status.textContent = host.saveStatus?.() ?? "";
      return;
    }
    const trigger = action(status, files.length + " 个文件待下载", () => {
      const dialog = mountDialog("下载修改");
      append(dialog, "p", "下载后请将文件放回工程中的对应位置。");
      for (const file of files) {
        const row = append(dialog, "div");
        row.className = "project-download-row";
        append(row, "span", file.path);
        const save = action(row, "下载", () => {
          file.download();
          save.textContent = "已下载";
          save.disabled = true;
          mountSaveStatus(status);
          if (!host.downloads?.().length) dialog.close();
        });
      }
      dialog.showModal();
    });
    trigger.className = "application-download";
  }

  function mountRunButton(parent: HTMLElement) {
    const controls = append(parent, "div");
    controls.className = "application-run-controls";
    if (host.downloads || host.saveStatus) {
      const status = append(controls, "div");
      status.className = "application-save-status";
      mountSaveStatus(status);
    }
    if (!opened && (flow || flowSpaces().length)) {
      const toggle = action(controls, flow ? "‹ 全景" : "查看流程", () => {
        flow = !flow;
        if (flow && selectedBoard) flowSpace = selectedBoard.space;
        render();
        view.querySelector<HTMLButtonElement>(".application-flow-action")?.focus();
      });
      toggle.className = "application-flow-action";
    }
    const run = action(controls, "运行", () => mountLaunch());
    run.className = "application-run";
    run.disabled = !index.boards.length;
  }

  function mountHostSwitch(parent: HTMLElement, active: boolean, select: (value: boolean) => void) {
    const toggle = append(parent, "div");
    toggle.className = "application-host-switch";
    toggle.setAttribute("role", "group");
    toggle.setAttribute("aria-label", "视窗显示方式");
    for (const [label, value] of [["显示宿主", true], ["仅看内容", false]] as const) {
      const button = action(toggle, label, () => {
        if (active === value) return;
        select(value);
        render();
        view.querySelector<HTMLElement>(`.application-host-switch button[data-host="${value}"]`)?.focus({ preventScroll: true });
      });
      button.dataset.host = String(value);
      button.setAttribute("aria-pressed", String(active === value));
    }
  }

  function defaultBoard(surface: string) {
    const boards = boardsOn(surface);
    return boards.find(board => board.entry) ?? boards[0];
  }

  function transitionsOn(space: string) {
    return index.flows.get(index.spaces.get(space)?.platform ?? "") ?? [];
  }

  function renderApplicationOverview() {
    view.onkeydown = view.onkeyup = null;
    const section = append(view, "section");
    section.className = "application-workspace";
    const header = append(section, "header");
    const title = append(header, "div");
    const available = flowSpaces();
    if (!available.includes(flowSpace)) flowSpace = available[0] ?? "";
    const pages = [...new Set(index.boards.map(board => board.page))];
    append(title, "h1", flow ? "页面流程" : "画板总览");
    if (flow) {
      const select = append(title, "select");
      select.setAttribute("aria-label", "流程平台与空间");
      for (const surface of available) append(select, "option", spaceLabel(surface)).value = surface;
      select.value = flowSpace;
      select.onchange = () => {
        flowSpace = select.value;
        render();
        view.querySelector<HTMLSelectElement>('[aria-label="流程平台与空间"]')?.focus();
      };
    } else if (grouping === "platform") {
      const count = index.boards.filter(board => board.space).length;
      append(title, "span", `${Object.keys(index.config.platforms).length} 个平台 / ${index.spaces.size} 个空间 / ${count} 张画板`);
    } else append(title, "span", `${pages.length} 个页面 / ${index.boards.length} 张画板`);
    mountRunButton(header);

    const scroll = append(section, "div");
    scroll.className = "application-canvas";
    scroll.tabIndex = 0;
    scroll.setAttribute("aria-label", flow ? "应用流程" : "应用画布");
    const gallery = append(scroll, "div");
    gallery.className = "application-groups";
    if (flow) renderFlow(gallery);
    else mountBoardGroups(gallery, index.boards, {
      grouping,
      space: board => index.spaces.get(board.space),
      mountCard: (parent, board) => renderBoardCard(parent, board, grouping === "page" ? cardSpace(board.space) : pageName(board.page)),
    });
    if (!flow) {
      scroll.scrollTo(overviewScroll);
      scroll.onscroll = () => { overviewScroll = { top: scroll.scrollTop, left: scroll.scrollLeft }; };
    }
    const dock = append(section, "footer");
    dock.className = "application-dock";
    if (index.boards.some(board => hasHost(index.spaces.get(board.space)?.definition))) {
      mountHostSwitch(dock, showHost, value => { showHost = value; });
    }
    const selection = append(dock, "div");
    selection.className = "application-board-selection";
    selection.setAttribute("aria-live", "polite");
    updateBoardSelection();
    const zoomControls = append(dock, "div");
    zoomControls.className = "application-zoom";
    for (const [label, name, change] of [["−", "缩小", -0.1], ["＋", "放大", 0.1], ["⛶", "重置缩放", 0]] as const) {
      if (change > 0) append(zoomControls, "output", Math.round(zoom * 100) + "%");
      const button = action(zoomControls, label, () => {
        zoom = change ? Math.min(1.5, Math.max(0.15, zoom + change)) : 1 / 3;
        render();
        view.querySelector<HTMLElement>(`[aria-label="${name}"]`)?.focus();
      });
      button.setAttribute("aria-label", name);
    }
    mountDiagnostics(section);
  }

  function updateBoardSelection() {
    const controls = view.querySelector<HTMLElement>(".application-board-selection");
    if (!controls) return;
    controls.replaceChildren();
    const board = selectedBoard;
    if (!board) {
      if (index.boards.length) append(controls, "span", "单击选中画板，双击打开");
      return;
    }
    append(controls, "strong", pageName(board.page));
    append(controls, "span", cardSpace(board.space) + " · " + board.document.width + " × " + board.document.height);
    action(controls, "打开画板", () => open(board, "preview", boardKey(board, "preview")));
  }

  function renderBoardCard(parent: HTMLElement, board: Artboard, label: string) {
    const key = boardKey(board, "preview");
    const device = index.spaces.get(board.space)?.definition;
    const size = frameSize(board, device, showHost);
    const card = mountBoardCard(parent, {
      key, label,
      title: `设计 ${board.page} · ${spaceLabel(board.space)} · ${board.document.width} × ${board.document.height}`,
      width: Math.min(size.width, size.width * (flow ? zoom * 1.26 : zoom), size.height * zoom * 2.4),
      selected: !!selectedBoard && sameBoard(board, selectedBoard),
      open: () => open(board, "preview", key),
      select(card) {
        selectedBoard = board;
        updateBoardSelection();
        for (const button of view.querySelectorAll(".application-board")) button.setAttribute("aria-pressed", String(button === card));
        for (const button of view.querySelectorAll<HTMLElement>("[data-navigation]")) {
          const [page, space] = JSON.parse(button.dataset.navigation!);
          const current = page === board.page && (space === null || space === board.space);
          button.setAttribute("aria-pressed", String(current));
          if (current) button.setAttribute("aria-current", "page");
          else button.removeAttribute("aria-current");
        }
      },
    });
    mountFrame(card, board, initialBoardState(board), device, { showHost }).frame.classList.add("application-thumbnail");
  }

  function renderFlow(parent: HTMLElement) {
    const entry = defaultBoard(flowSpace);
    if (!entry) return;
    const transitions = transitionsOn(flowSpace);
    const reachable = new Set(boardsOn(flowSpace));
    for (;;) {
      const count = reachable.size;
      for (const step of transitions) if (reachable.has(step.from)) reachable.add(step.to);
      if (reachable.size === count) break;
    }
    const steps = transitions.filter(step => reachable.has(step.from));
    const order = [...new Set([entry, ...steps.flatMap(step => [step.from, step.to])])];
    const map = append(parent, "section");
    map.className = "application-flow";
    const row = append(map, "div");
    row.className = "application-flow-row";
    row.style.gridTemplateColumns = order.map(() => "max-content").join(" 112px ");
    const column = (board: Artboard) => 2 * order.indexOf(board) + 1;
    function edgeLabel(step: (typeof steps)[number]) {
      return step.from.space === step.to.space ? step.label : `${step.label} · ${cardSpace(step.to.space)}`;
    }
    const inline = new Set<(typeof steps)[number]>();
    for (const [position, board] of order.entries()) {
      if (position) {
        const incoming = steps.find(step => step.from === order[position - 1] && step.to === board);
        const edge = append(row, "div");
        if (incoming) {
          inline.add(incoming);
          edge.className = "application-edge";
          append(edge, "span", edgeLabel(incoming));
        }
      }
      const label = board.space === flowSpace ? pageName(board.page) : `${pageName(board.page)} · ${cardSpace(board.space)}`;
      renderBoardCard(row, board, label);
      if (board === entry) append(row.lastElementChild as HTMLElement, "strong", "起始页面").className = "application-entry";
    }
    const branches = steps.filter(step => !inline.has(step));
    for (const [position, step] of branches.entries()) {
      if (step.from === step.to) {
        const loop = append(row, "p", `${step.label} ↻`);
        loop.className = "application-loop";
        loop.style.gridColumn = String(column(step.from));
        loop.style.gridRow = String(position + 2);
        continue;
      }
      const edge = append(row, "div");
      const from = column(step.from);
      const to = column(step.to);
      edge.className = "application-branch";
      edge.dataset.direction = from > to ? "back" : "forward";
      edge.style.gridColumn = `${Math.min(from, to)} / ${Math.max(from, to) + 1}`;
      edge.style.gridRow = String(position + 2);
      edge.setAttribute("aria-label", `${spaceLabel(step.from.space)} · ${pageName(step.from.page)} → ${spaceLabel(step.to.space)} · ${pageName(step.to.page)}`);
      append(edge, "span", edgeLabel(step));
    }
    if (!steps.length) append(parent, "p", "此空间尚未配置页面跳转。");
  }

  function mountDialog(title: string) {
    const dialog = append(view, "dialog");
    dialog.className = "application-dialog";
    dialog.setAttribute("aria-label", title);
    const heading = append(dialog, "header");
    append(heading, "h2", title);
    const close = action(heading, "×", () => dialog.close());
    close.setAttribute("aria-label", "关闭");
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    return dialog;
  }

  function mountCreatePage() {
    const create = host.createPage;
    if (!create) return;
    const dialog = mountDialog("新建页面");
    const form = append(dialog, "form");
    const name = append(append(form, "label", "页面名称"), "input");
    name.required = true;
    name.maxLength = 80;
    const viewport = append(append(form, "label", "视口"), "select");
    append(viewport, "option", "通用 · 360 × 720").value = "";
    const binding = (space: string, name: string) =>
      index.spaces.get(space)?.definition.viewportMode === "named" ? `${space}/${name}` : space;
    for (const [surface, { definition }] of index.spaces) {
      for (const name of Object.keys(definition.viewports)) {
        const value = binding(surface, name);
        append(viewport, "option", value).value = value;
      }
    }
    if (selectedBoard) viewport.value = binding(selectedBoard.space, selectedBoard.name);
    else viewport.selectedIndex = Math.min(1, viewport.options.length - 1);
    const status = append(form, "p");
    status.setAttribute("role", "alert");
    const submit = append(form, "button", "创建页面");
    submit.type = "submit";
    submit.className = "project-primary";
    form.onsubmit = async event => {
      event.preventDefault();
      const page = name.value.trim();
      if (!page || /[\u0000-\u001f/\\:*?"<>|]/.test(page)) {
        status.textContent = "请输入有效的页面名称。";
        return;
      }
      if (index.boards.some(board => board.page === page && board.areas.some(area => binding(board.space, area.name) === viewport.value))) {
        status.textContent = "该视口已有同名页面。";
        return;
      }
      const stem = page + (viewport.value ? "-" + viewport.value.replace(/[\u0000-\u001f/\\:*?"<>|]/g, "-") : "");
      let path = stem + ".lloom";
      for (let suffix = 2; files.sources.has(path); suffix++) path = stem + "-" + suffix + ".lloom";
      const reference = viewport.value;
      const source = [
        "@page(" + JSON.stringify(page) + ")",
        ...(reference ? ["@viewport(" + JSON.stringify(reference) + ")"] : []),
        "region Page" + (reference ? "" : " (360,720)") + " {",
        "  layer Content {",
        "    rect (0,0,100%,100%) { fill: #ffffff }",
        "  }",
        "}",
        "",
      ].join("\n");
      submit.disabled = true;
      try {
        await create(path, source);
        dialog.close();
        const board = index.boards.find(item => item.areas.some(area => area.path === path));
        if (board) open(board, "preview", boardKey(board, "preview"), board.areas.find(area => area.path === path));
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : String(error);
        submit.disabled = false;
      }
    };
    dialog.showModal();
  }

  function mountLaunch() {
    const dialog = mountDialog("运行 " + index.config.name);
    const current = flow ? undefined : (opened?.board ?? selectedBoard);
    const spaces = flow ? flowSpaces() : populatedSpaces();
    let selectedSpace = current?.space ?? (flow ? flowSpace : spaces[0]);
    const field = append(dialog, "fieldset");
    append(field, "legend", "平台与空间");
    for (const surface of spaces) {
      const row = append(field, "label");
      const radio = append(row, "input");
      radio.type = "radio";
      radio.name = "surface";
      radio.checked = surface === selectedSpace;
      append(row, "strong", spaceLabel(surface));
      append(row, "span", pageName(defaultBoard(surface)!.page));
      radio.onchange = () => {
        selectedSpace = surface;
        pageOptions();
      };
    }
    const page = append(append(dialog, "label", "起始页面"), "select");
    page.setAttribute("aria-label", "起始页面");
    const viewportLabel = append(dialog, "label", "视口");
    const viewport = append(viewportLabel, "select");
    viewport.setAttribute("aria-label", "运行视口");
    const startBoard = () => boardsOn(selectedSpace).find(board => board.page === page.value);
    function viewportOptions() {
      viewport.replaceChildren();
      const board = startBoard();
      viewportLabel.hidden = !board || board.areas.length < 2;
      if (!board) return;
      for (const area of board.areas)
        append(viewport, "option", `${area.name} · ${area.document.width} × ${area.document.height}`).value = area.name;
      viewport.value = board.name;
    }
    function pageOptions(preferred?: string) {
      page.replaceChildren();
      for (const name of new Set(boardsOn(selectedSpace).map(board => board.page))) append(page, "option", pageName(name)).value = name;
      page.value = preferred ?? defaultBoard(selectedSpace)!.page;
      viewportOptions();
    }
    page.onchange = viewportOptions;
    pageOptions(current?.page);
    if (opened?.area && !flow) viewport.value = opened.area;
    const run = action(dialog, "▶  开始运行", () => {
      const board = startBoard();
      if (!board) return;
      const area = viewport.value;
      dialog.close();
      running = board;
      render();
      view.querySelector<HTMLElement>(`[data-runtime-area="${CSS.escape(area)}"]`)?.focus();
    });
    run.className = "project-primary";
    dialog.showModal();
  }

  function renderRuntime(board: Artboard) {
    const stage = append(view, "section");
    stage.className = "application-runtime";
    const toolbar = append(stage, "header");
    const back = action(toolbar, "‹ 返回设计", () => {
      running = undefined;
      render();
      view.querySelector<HTMLElement>(".application-run")?.focus();
    });
    const device = index.spaces.get(board.space)?.definition;
    const size = frameSize(board, device, true);
    append(toolbar, "strong", `${index.config.name} / ${spaceLabel(board.space)} · ${size.width} × ${size.height}`);
    const canvas = append(stage, "div");
    const steps = transitionsOn(board.space).filter(step => step.from === board);
    function go(destination: Artboard) {
      running = destination;
      render();
      view.querySelector<HTMLElement>(".application-runtime [data-prototype-state]")?.focus();
    }
    const status = append(stage, "footer");
    status.setAttribute("aria-live", "polite");
    const report = append(status, "span");
    report.hidden = true;
    const { frame } = mountFrame(canvas, board, opened?.board === board ? opened.state : "", device, {
      showHost: true,
      prototype: (name, diagnostics) => {
        report.textContent = diagnostics.join(" ");
        report.hidden = !diagnostics.length;
        const step = name && steps.find(step => step.event === name);
        if (step) go(step.to);
      },
    });
    frame.setAttribute("aria-label", board.page);
    for (const step of steps.filter(step => step.event === undefined)) {
      action(status, step.to.space === board.space ? step.label : `${step.label} · ${cardSpace(step.to.space)}`, () => go(step.to));
    }
    view.onkeyup = null;
    view.onkeydown = event => { if (event.key === "Escape") back.click(); };
  }

  function mountDiagnostics(parent: HTMLElement) {
    if (!index.diagnostics.length) return;
    const issues = append(parent, "details");
    issues.className = "project-diagnostics";
    append(issues, "summary", `${index.diagnostics.length} 条工程诊断`);
    const list = append(issues, "ul");
    for (const diagnostic of index.diagnostics) append(list, "li", diagnostic);
  }

  function renderPreview(active: OpenBoard) {
    const { board, state, mode } = active;
    const area = board.areas.find(item => item.name === active.area) ?? board;
    const document = area.document;
    const localState = contentState(area, state);
    const device = index.spaces.get(board.space)?.definition;
    const graph = stateGraph(document);
    const context = boardKey(board, area.name);
    const instanceStates = componentStates.get(context) ?? new Map<string, string>();
    const compile = (id: string, override?: { scope: string; state: string }) => compileScene(document, {
      state: id || undefined,
      instanceState: path => path === override?.scope ? override.state || undefined : instanceStates.get(path),
    });
    const scene = compile(localState);
    const sceneIndex = createSceneIndex(scene);
    const selected = selectedObject && sceneIndex.findById(selectedObject) || undefined;
    if (selectedObject && !selected) selectedObject = undefined;
    const layer = visibleLayers(document, localState).find(item => item.id === selectedLayer);
    if (!layer) selectedLayer = undefined;
    const textBounds = (node: NonNullable<ReturnType<typeof sceneIndex.findById>>) => {
      if (node.type !== "text") return node.bounds;
      return artworkTextBounds(view.ownerDocument, node.coords, node.content, node.attrs);
    };
    const bounds = selected?.type === "text" ? transformRect(sceneIndex.getParentTransform(selected.id)!, textBounds(selected)!) :
      selected ? sceneIndex.getVisibleBounds(selected.id) :
      selectedLayer ? layer?.portal ?? scene.frame : undefined;
    const canCrop = !!(selected && bounds && bounds[2] > 0 && bounds[3] > 0);
    if (!canCrop) crop = false;

    const surface = append(view, "section");
    surface.className = "application-detail";
    surface.dataset.view = mode === "compare" ? "compare" : pageView;
    const main = append(surface, "div");
    main.className = "application-design-canvas";
    const toolbar = append(main, "div");
    toolbar.className = "page-workspace-chrome";

    const back = action(toolbar, active.fromCompare ? "‹ 返回对照" : "‹ 全景", () => {
      crop = false;
      binding = undefined;
      closePreview();
    });
    back.className = "project-back";
    append(toolbar, "strong", board.page);
    mountRunButton(toolbar);
    const header = append(main, "header");
    header.className = "page-workspace-header";
    const trail = append(header, "div");
    append(trail, "strong", pageName(board.page));
    append(trail, "span", spaceLabel(board.space) + " · " + document.width + " × " + document.height);
    if (mode === "preview") {
      const tools = append(header, "div");
      tools.className = "page-view-tools";
      tools.setAttribute("role", "group");
      tools.setAttribute("aria-label", "画布视图");
      const addMode = (parent: HTMLElement, key: PageView, label: string) => {
        const button = action(parent, label, () => {
          pageView = key === "machine" && pageView === "machine" ? "overhead" : key;
          crop = false;
          binding = undefined;
          render();
          view.querySelector<HTMLElement>(`[data-page-view="${pageView}"]`)?.focus();
        });
        button.dataset.pageView = key;
        button.setAttribute("aria-pressed", String(pageView === key));
      };
      addMode(tools, "machine", "状态机");
      const modes = append(tools, "div");
      addMode(modes, "overhead", "俯瞰");
      addMode(modes, "spatial", "3D");
    }
    const inspector = append(surface, "aside");
    inspector.className = "application-inspector";
    if (mode === "preview") {
      const tabs = append(inspector, "nav");
      tabs.className = "page-inspector-tabs";
        for (const [label, value] of [["属性", "properties"], ["约束", "constraints"], ["交互", "interactions"]] as const) {
        const tab = action(tabs, label, () => {
            inspectorTab = value;
            if (value === "interactions") pageView = "machine";
            else if (pageView === "machine") pageView = "overhead";
          binding = undefined;
          crop = false;
          render();
          view.querySelector<HTMLElement>(".page-inspector-tabs [aria-pressed=true]")?.focus();
        });
          tab.dataset.inspectorTab = value;
          tab.setAttribute("aria-pressed", String(inspectorTab === value || (value === "interactions" && pageView === "machine")));
      }
    }
    const selectState = (id: string, focus?: string) => {
      opened = { ...active, state: id };
      crop = false;
      binding = undefined;
      render();
      if (focus) view.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
    };
    const stateSelector = (id: string, kind: string) => `[data-${kind}="${CSS.escape(id)}"]`;
    const states = graph.states;
    const stage = append(main, "section");
    stage.className = "project-preview page-workspace-stage";
    stage.dataset.mode = mode;
    const source = host.source(area, localState, selectedLayer, selectedObject);
    const inspect = (event: ResolvedEvent) => {
      binding = event;
      render();
      view.querySelector<HTMLElement>(".page-binding-back")?.focus();
    };
    if (mode === "compare") {
      const frames = append(stage, "div");
      frames.className = "project-preview-frames";
      for (const item of boardStates(board)) {
        const button = action(frames, "", () => {
          opened = { ...active, mode: "preview", state: item.id, fromCompare: true };
          pageView = "overhead";
          resetLayers();
          render();
          view.querySelector<HTMLElement>(".project-back")?.focus();
        });
        button.dataset.boardKey = boardKey(board, item.id);
        append(button, "strong", item.name);
        mountFrame(button, board, item.id, device, { showHost: chrome });
      }
      append(inspector, "h2", "状态对照");
      action(inspector, "退出状态对照", () => {
        opened = { ...active, mode: "preview", fromCompare: false };
        render();
      });
    } else if (pageView === "machine") {
      const candidate = graphScope ? sceneIndex.findById(graphScope) : undefined;
      const instance = candidate?.type === "instance" && !candidate.inline ? candidate : undefined;
      const region = instance && document.regions.find(item => item.id === instance.region);
      const initialInstance = instance && instanceStates.has(instance.id)
        ? createSceneIndex(compileScene(document, { state: localState || undefined })).findById(instance.id)
        : instance;
      const machine = region ? stateGraph(region, initialInstance?.type === "instance" ? initialInstance.state ?? "" : undefined) : graph;
      const graphKey = JSON.stringify([context, instance?.id]);
      const layout = graphs.get(graphKey) ?? { zoom: 1, left: 0, top: 0 };
      graphs.set(graphKey, layout);
      stage.classList.add("page-machine");
      mountMachine(stage, machine, id => {
        const preview = instance ? compile(localState, { scope: instance.id, state: id }) : compile(id);
        const box = instance && createSceneIndex(preview).getVisibleBounds(instance.id);
        return { scene: preview, box: box?.[2] && box[3] ? box : preview.frame };
      }, instance ? instance.state ?? "" : localState, layout, id => {
        pageView = "overhead";
        if (instance) {
          instanceStates.set(instance.id, id);
          componentStates.set(context, instanceStates);
        }
        selectState(instance ? state : id, stateSelector(instance ? localState : id, "rail-state"));
      }, inspect);
      if (instance) action(inspector, "‹ 返回页面状态机", () => {
        graphScope = undefined;
        binding = undefined;
        render();
        view.querySelector<HTMLElement>('[data-page-view="machine"]')?.focus();
      });
      mountMachineBindings(inspector, machine, {
        name: region?.name ?? region?.id.split(".").at(-1) ?? document.name ?? document.id,
        scope: instance ? "组件" : "页面",
        inspect,
        destination(name) {
          const step = !instance && transitionsOn(board.space).find(step => sameBoard(step.from, board) && step.event === name);
          return step ? pageName(step.to.page) : undefined;
        },
      });
      if (instance) {
        const path = instance.id.slice(scene.id.length + 1);
        const receivers = [...new Set([...(document.events ?? [])].filter(event => event.target === path &&
          machine.outputs.has(event.type)).map(event => event.state + " · " + event.type + " → " + (event.alias ?? event.type)))];
        if (receivers.length) {
          append(inspector, "h3", "父级接收");
          for (const receiver of receivers) append(inspector, "p", receiver);
        }
      } else {
        const paths = new Set(graph.states.flatMap(item => resolveEvents(document, item.id)).map(item => item.target));
        if (selected?.type === "instance" && !selected.inline) paths.add(selected.id.slice(scene.id.length + 1));
        const components = [...paths].flatMap(path => {
          const node = path && sceneIndex.findById(scene.id + "." + path);
          return node && node.type === "instance" && !node.inline ? [{ path, node }] : [];
        });
        if (components.length) {
          append(inspector, "h3", "组件实例");
          for (const { path, node } of components) action(inspector, path + " / " + node.region.split(".").at(-1) + " →", () => {
            graphScope = node.id;
            binding = undefined;
            render();
            view.querySelector<HTMLElement>(".page-machine-node")?.focus();
          });
        }
      }
      if (transitionsOn(board.space).length) {
        action(inspector, "查看页面流程", () => {
          flowSpace = board.space;
          flow = true;
          opened = undefined;
          render();
          view.querySelector<HTMLElement>(".application-flow-action")?.focus();
        });
      }
    } else {
      mountStateRail(stage, states, localState, id => selectState(id, stateSelector(id, "rail-state")));
      const planes = [...scene.children, ...scene.portals];
      const editable = new Set<string>();
      const collect = (nodes: SceneNode[]) => {
        for (const node of nodes) {
          editable.add(node.id);
          if (node.type === "group") collect(node.children);
        }
      };
      for (const plane of planes) if (document.layers.some(l => plane.id === scene.id + "." + part(l.id))) collect(plane.children);
      const choose = (id?: string, object?: string, focus?: string) => {
        selectedLayer = id;
        selectedObject = object;
        binding = undefined;
        crop = false;
        if (id) showLayers = true;
        if (id && object) expanded.add(scene.id + "." + part(id));
        render(!!focus && !object);
        if (focus) {
          const row = view.querySelector<HTMLElement>(focus);
          (row?.getClientRects().length ? row : view.querySelector<HTMLElement>(".application-menu"))?.focus({ preventScroll: true });
        }
      };
      const rowId = (key: string) => `[data-layer-node="${CSS.escape(key)}"]`;
      const selection = selectedObject ?? (layer && scene.id + "." + part(layer.id));
      const rail = view.querySelector<HTMLElement>(".application-rail")!;
      const nav = rail.querySelector<HTMLElement>(".application-nav")!;
      const tools = rail.querySelector<HTMLElement>(".application-rail-tools")!;
      const tabs = append(tools, "div");
      tabs.className = "application-side-tabs";
      tools.prepend(tabs);
      const tree = mountSceneLayers(rail, scene, {
        expanded, selected: new Set(selection ? [selection] : []),
        select(key, plane) {
          const path = plane.slice(scene.id.length + 1).split(".", 1)[0];
          const id = document.layers.find(item => part(item.id) === path)?.id;
          choose(id, key === scene.id + "." + path ? undefined : key, rowId(key));
        },
      });
      nav.after(tree);
      const search = tools.querySelector("input")!;
      const switchTab = (layers: boolean) => {
        showLayers = layers;
        nav.hidden = search.hidden = layers;
        tree.hidden = !layers;
        pages.setAttribute("aria-pressed", String(!layers));
        objects.setAttribute("aria-pressed", String(layers));
        if (layers) tree.scrollTop = layerScroll;
        else nav.scrollTop = navigationScroll;
      };
      const pages = action(tabs, "页面", () => { layerScroll = tree.scrollTop; switchTab(false); });
      const objects = action(tabs, "图层", () => { navigationScroll = nav.scrollTop; switchTab(true); });
      switchTab(showLayers);
      if (showLayers) tree.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
      const workspace = append(stage, "div");
      workspace.className = "page-artwork-space";
      if (pageView === "spatial") {
        const camera = cameras.get(context) ?? { pitch: 63, rotation: 0, distance: 38, x: 0, y: 0 };
        cameras.set(context, camera);
        mountSpatial(workspace, scene, camera, selection ? [selection] : []);
      } else if (crop && bounds) {
        workspace.classList.add("page-crop");
        sceneImage(workspace, scene, bounds);
        action(workspace, "返回画板", () => {
          crop = false;
          render();
          view.querySelector<HTMLElement>(".page-crop-trigger")?.focus();
        });
      } else {
        const { contents } = mountFrame(workspace, board, state, device, { showHost: chrome, live: true, guides: true,
          preview: item => item.name === area.name ? scene : undefined });
        const content = contents.get(area.name)!;
        const highlight = (box: Rectangle) => {
          const [x, y, width, height] = box;
          const outline = append(content, "div");
          outline.className = "project-highlight";
          Object.assign(outline.style, {
            left: x / document.width * 100 + "%", top: y / document.height * 100 + "%",
            width: width / document.width * 100 + "%", height: height / document.height * 100 + "%",
          });
        };
        if (bounds) highlight(bounds);
        for (const item of board.areas) {
          const target = contents.get(item.name)!;
          target.onclick = event => {
            if (event.detail > 1 && selectedLayer && !source.disabled) { source.run(); return; }
            if (item.name !== area.name) {
              opened = { ...active, area: item.name };
              resetLayers();
              render();
              return;
            }
            const box = target.getBoundingClientRect();
            const node = sceneIndex.hitTest([
              (event.clientX - box.left) / box.width * document.width,
              (event.clientY - box.top) / box.height * document.height,
            ], { include: node => editable.has(node.id), localBounds: textBounds });
            const path = node?.id.slice(scene.id.length + 1).split(".", 1)[0];
            choose(document.layers.find(item => part(item.id) === path)?.id, node?.id);
          };
        }
      }
      append(inspector, "h2", "预览状态");
      append(inspector, "p", graph.initial ? (states.find(item => item.id === graph.initial)?.name ?? graph.initial) + "为初态" : "普通图层");
      const list = append(inspector, "section");
      list.className = "application-states";
      for (const item of states) {
        const button = action(list, item.name, () => selectState(item.id, stateSelector(item.id, "thumbnail")));
        if (item.id) append(button, "code", item.id);
        button.dataset.thumbnail = item.id;
        button.setAttribute("aria-pressed", String(item.id === localState));
      }
      if (layer) {
        const properties = append(inspector, "section");
        properties.className = "page-selection";
        append(properties, "h3", selected?.type === "text" ? selected.content : selected ? "对象属性" : "图层属性");
        append(properties, "p", selected?.id ?? layer.name);
        if (bounds) {
          const measurements = append(properties, "dl");
          for (const [index, name] of ["X", "Y", "W", "H"].entries()) {
            append(measurements, "dt", name);
            append(measurements, "dd", String(Math.round(bounds[index] * 10) / 10));
          }
        }
        if (canCrop && pageView === "overhead" && !crop) {
          action(properties, "放大选区", () => {
            crop = true;
            render();
            view.querySelector<HTMLElement>(".page-crop button")?.focus();
          }).className = "page-crop-trigger";
        }
      }
      const definition = selected?.type === "instance" && !selected.inline ? document.regions.find(item => item.id === selected.region) : undefined;
      const constraints = [
        [document.name ?? document.id, document],
        [states.find(item => item.id === localState)?.name, document.states.find(item => item.id === localState)],
        [layer?.name, layer], [definition?.name ?? definition?.id, definition],
      ] as const;
      for (const [name, declaration] of constraints) {
        const notes = declaration?.annotations?.filter(note => ["layout", "behavior", "data", "motion", "a11y", "constraint"].includes(note.name));
        const description = declaration && "description" in declaration && declaration.description;
        if (!notes?.length && !description) continue;
        const details = append(inspector, "details");
        details.className = "design-constraint";
        append(details, "summary", "设计约束 · " + name);
        if (description) append(details, "p", description);
        for (const note of notes ?? []) append(details, "p", "@" + note.name + " · " + note.argument);
      }
    }

    if (binding) {
      const inspected = binding;
      const details = append(inspector, "section");
      details.className = "page-selection";
      append(details, "h3", "事件绑定");
      const instance = graphScope ? sceneIndex.findById(graphScope) : undefined;
      const regionId = instance?.type === "instance" ? instance.region : document.id;
      const file = files.sources.get(area.path);
      const declaration = file && readSourceRegions(file).find(item => item.id === regionId && (
        item.events?.some(event => event.type === inspected.type && event.target === inspected.target &&
          event.state === inspected.state && event.alias === inspected.alias)
      ));
      const offset = declaration && declaration.events?.find(event => event.type === inspected.type && event.target === inspected.target &&
        event.state === inspected.state && event.alias === inspected.alias)?.range;
      append(details, "pre", offset && file ? file.slice(...offset) : [
        ...(inspected.annotations ?? []).map(note => "@" + note.name + "(" + JSON.stringify(note.argument) + ")"),
        ["on", inspected.type, inspected.target, inspected.state && "in " + inspected.state,
          inspected.alias && "-> " + inspected.alias].filter(Boolean).join(" "),
      ].join("\n"));
      action(details, "返回状态机", () => {
        binding = undefined;
        render();
        view.querySelector<HTMLElement>('[data-page-view="machine"]')?.focus();
      }).className = "page-binding-back";
    }

    const options = append(inspector, "div");
    options.className = "page-workspace-options";
    const siblingBoards = variants(board);
    if (siblingBoards.length > 1) {
      const picker = append(append(options, "label", "平台与空间"), "select");
      for (const other of siblingBoards) append(picker, "option", spaceLabel(other.space)).value = other.space;
      picker.value = board.space;
      picker.onchange = () => {
        const other = siblingBoards.find(item => item.space === picker.value)!;
        opened = { ...active, board: other, area: undefined, state: contentState(other, state) };
        selectedBoard = other;
        origin = boardKey(other, "preview");
        resetLayers();
        render();
        view.querySelector<HTMLElement>(".page-workspace-options select")?.focus();
      };
    }
    if (board.areas.length > 1) {
      const viewport = append(append(options, "label", "视口"), "select");
      for (const item of board.areas) append(viewport, "option", item.name).value = item.name;
      viewport.value = area.name;
      viewport.className = "application-viewport-select";
      viewport.onchange = () => {
        opened = { ...active, area: viewport.value };
        resetLayers();
        render();
        view.querySelector<HTMLElement>(".application-viewport-select")?.focus();
      };
    }
    if (hasHost(device)) mountHostSwitch(options, chrome, value => { chrome = value; });
    if (device?.chrome || Object.values(device?.safeArea ?? {}).some(Boolean)) {
      const guides = action(options, "安全区", () => {
        safe = !safe;
        render();
        view.querySelector<HTMLElement>(".project-safe-toggle")?.focus();
      });
      guides.className = "project-safe-toggle";
      guides.setAttribute("aria-pressed", String(safe));
    }
    if (mode === "preview" && boardStates(board).length > 1) action(options, "对照全部状态", () => {
      opened = { ...active, mode: "compare" };
      render();
      view.querySelector<HTMLElement>(".project-back")?.focus();
    });
    const edit = action(options, source.label, () => source.run());
    edit.disabled = !!source.disabled;
    edit.className = "page-source-action";
    if (source.disabled && !layer && mode === "preview" && pageView !== "machine")
      append(options, "small", "在画布或图层列表中选择要编辑的对象。");

    const revision = renderRevision;
    view.onkeyup = null;
    view.onkeydown = event => {
      if (renderRevision !== revision || isTyping(event.target) || (event.target as HTMLElement).closest("dialog")) return;
      if (event.key === "Escape") { event.preventDefault(); closePreview(); }
      if (pageView === "machine" || states.length < 2) return;
      if (["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"].includes(event.key)) {
        const control = (event.target as HTMLElement).closest<HTMLElement>("[data-rail-state], [data-thumbnail]");
        if (!control) return;
        event.preventDefault();
        const offset = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
        const next = states[(states.findIndex(item => item.id === localState) + offset + states.length) % states.length].id;
        selectState(next, stateSelector(next, control.hasAttribute("data-rail-state") ? "rail-state" : "thumbnail"));
      }
    };
  }

  function frameSize(board: Artboard, device: ProjectSurface | undefined, showHost: boolean) {
    if (showHost && device && hasHost(device)) return { ...device, x: 0, y: 0 };
    if (board.areas.length === 1) return { width: board.document.width, height: board.document.height, x: 0, y: 0 };
    const rectangles = board.areas.map(area => area.viewport!);
    const x = Math.min(...rectangles.map(rect => rect.x));
    const y = Math.min(...rectangles.map(rect => rect.y));
    const width = Math.max(...rectangles.map(rect => rect.x + rect.width)) - x;
    const height = Math.max(...rectangles.map(rect => rect.y + rect.height)) - y;
    return { width, height, x, y };
  }

  function mountFrame(parent: HTMLElement, board: Artboard, state: string, device: ProjectSurface | undefined,
    { showHost, live = false, guides = false, prototype, preview }: {
      showHost: boolean; live?: boolean; guides?: boolean;
      prototype?: (name: string | undefined, diagnostics: string[]) => void;
      preview?: (item: ArtboardContent) => Scene | undefined;
    }) {
    const bounds = frameSize(board, device, showHost);
    const { width, height } = bounds;
    const frame = append(parent, "div");
    frame.className = "project-device-frame";
    frame.style.setProperty("--artboard-ratio", String(width / height));
    frame.style.setProperty("--artboard-width", String(width));
    if (showHost && device?.background) mountSvg(frame, device.background, "project-device-background");
    const contents = new Map<string, HTMLElement>();
    const outlines = [];
    for (const item of board.areas) {
      const { document } = item;
      const viewport = showHost || board.areas.length > 1 ? item.viewport : undefined;
      let content = frame;
      if (viewport || width !== document.width || height !== document.height) {
        const area = append(frame, "div");
        area.className = "project-device-viewport";
        area.dataset.viewport = item.name;
        const position = {
          left: ((viewport?.x ?? 0) - bounds.x) / width * 100 + "%",
          top: ((viewport?.y ?? 0) - bounds.y) / height * 100 + "%",
          width: (viewport?.width ?? width) / width * 100 + "%",
          height: (viewport?.height ?? height) / height * 100 + "%",
        };
        Object.assign(area.style, position);
        content = append(area, "div");
        content.className = "project-device-content";
        content.style.width = document.width / (viewport?.width ?? width) * 100 + "%";
        content.style.height = document.height / (viewport?.height ?? height) * 100 + "%";
        if (showHost && viewport && guides) outlines.push({ position, name: item.name });
      }
      contents.set(item.name, content);
      const localState = contentState(item, state);
      if (prototype) {
        content.dataset.runtimeArea = item.name;
        const session = createPrototype(document, { state: localState || undefined });
        const drawing = mountArtwork(content);
        const redraw = () => {
          drawing.update(session.scene, session.scene.frame);
          content.dataset.prototypeState = session.scene.state ?? "";
        };
        redraw();
        bindPrototype(content, session, redraw, prototype);
        artwork.push(drawing);
      } else if (live) {
        const scene = preview?.(item) ?? compileScene(document, { layers: visibleLayers(document, localState) });
        const drawing = mountArtwork(content);
        drawing.update(scene, scene.frame);
        artwork.push(drawing);
      } else reviewArtwork(content, document, localState);
      if (device && safe && item.name === "default") {
        const { top, right, bottom, left } = device.safeArea;
        const lines = append(content, "div");
        lines.className = "project-safe-area";
        lines.style.inset = `${top / document.height * 100}% ${right / document.width * 100}% ${bottom / document.height * 100}% ${left / document.width * 100}%`;
      }
    }
    if (showHost && device) {
      frame.style.borderRadius = `${device.radius / width * 100}% / ${device.radius / height * 100}%`;
      if (device.chrome === "phone") {
        const system = append(frame, "div");
        system.className = "project-phone-chrome";
        append(system, "span", "9:41");
        append(system, "span", "▮▮▮ ▱");
      }
      if (device.overlay) mountSvg(frame, device.overlay, "project-device-overlay");
    }
    for (const { position, name } of outlines) {
      const outline = append(frame, "div");
      outline.className = "project-viewport-guide";
      Object.assign(outline.style, position);
      if (board.areas.length > 1) append(outline, "span", name);
    }
    return { frame, contents };
  }

  function mountSvg(parent: HTMLElement, path: string, className: string) {
    const svg = projectSvg(files, path);
    if (!svg) return;
    const image = append(parent, "img");
    image.className = className;
    image.alt = "";
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg.toWellFormed());
  }

  render();
  function refreshStatus() {
    const status = view.querySelector<HTMLElement>(".application-save-status");
    if (status) mountSaveStatus(status);
  }
  return { refresh, refreshStatus, view, documentOptions: (path: string) => index.sizes.get(path) };
}

function bindPrototype(
  content: HTMLElement,
  session: ReturnType<typeof createPrototype>,
  redraw: () => void,
  emit: (name: string | undefined, diagnostics: string[]) => void,
) {
  content.tabIndex = 0;
  let focused: string | undefined;
  let hovered: { id: string; key: string } | undefined;

  const point = (event: MouseEvent): [number, number] => {
    const rect = content.getBoundingClientRect();
    const [x, y, width, height] = session.scene.frame;
    return [x + (event.clientX - rect.left) * width / rect.width, y + (event.clientY - rect.top) * height / rect.height];
  };
  function dispatch(type: string, id?: string) {
    const { changed, output, diagnostics } = session.dispatch(type, id);
    if (changed) redraw();
    if (output !== undefined || diagnostics.length) emit(output, diagnostics);
  }
  content.onclick = event => {
    const position = point(event);
    focused = session.hit(position, ["click", "keydown", "keyup"]);
    const id = session.hit(position, ["click"]);
    if (id) dispatch("click", id);
  };
  content.onpointermove = event => {
    if (event.pointerType === "touch") return;
    const id = session.hit(point(event), ["pointerEnter", "pointerLeave"]);
    const key = session.target("pointerEnter", id) ?? session.target("pointerLeave", id);
    if (key !== hovered?.key) {
      const previous = hovered;
      hovered = id && key ? { id, key } : undefined;
      if (previous) dispatch("pointerLeave", previous.id);
      if (hovered && content.isConnected) dispatch("pointerEnter", hovered.id);
    }
    if (content.isConnected)
      content.style.cursor = session.target("click", session.hit(point(event), ["click"])) ? "pointer" : "";
  };
  content.onpointerleave = () => {
    const previous = hovered;
    hovered = undefined;
    if (previous) dispatch("pointerLeave", previous.id);
    content.style.cursor = "";
  };
  content.onkeydown = event => {
    if (event.key !== "Escape") dispatch("keydown", focused);
  };
  content.onkeyup = event => {
    if (event.key !== "Escape") dispatch("keyup", focused);
  };
}
