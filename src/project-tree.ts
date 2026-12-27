import { action, append } from "./review.js";

export function renderProjectTree<Board extends { page: string }>(nav: HTMLElement, boards: readonly Board[], options: {
  grouping: "page" | "platform";
  platforms: readonly string[];
  space(board: Board): { platform: string; surface: string } | undefined;
  key(board: Board): string;
  label?(board: Board): string;
  current?: Board;
  query: string;
  collapsed: Set<string>;
  disabled?: boolean;
  select(board: Board, control: HTMLButtonElement): void;
  heading?: boolean;
}) {
  const { grouping, query, current } = options;
  const filter = query.trim().toLocaleLowerCase();
  const matches = (value: string) => value.toLocaleLowerCase().includes(filter);
  const pageName = (page: string) => page.split("/").at(-1)!;
  nav.replaceChildren();
  nav.classList.add("application-nav");
  nav.classList.toggle("application-platforms", grouping === "platform");
  if (options.heading) append(nav, "h2", grouping === "page" ? "页面" : "平台");

  function row(parent: HTMLElement, board: Board, key?: string, label = pageName(board.page), caption?: string) {
    const button = action(parent, label, () => options.select(board, button));
    const active = current?.page === board.page && (key === undefined || options.key(current) === key);
    button.dataset.navigation = JSON.stringify([board.page, key]);
    button.setAttribute("aria-pressed", String(active));
    if (active) button.setAttribute("aria-current", "page");
    if (caption) {
      append(button, "small", caption);
      button.className = "application-single-space";
    }
    const space = key !== undefined ? options.space(board) : undefined;
    button.title = space ? [space.platform, space.surface, board.page].join(" · ") : board.page;
    button.disabled = options.disabled ?? false;
  }

  function branch(parent: HTMLElement, key: string, label: string, count?: number) {
    const details = append(parent, "details");
    details.open = !!filter || !options.collapsed.has(key);
    const summary = append(details, "summary", label);
    if (count !== undefined) append(summary, "small", String(count));
    summary.onclick = event => {
      if (filter) event.preventDefault();
      else if (details.open) options.collapsed.add(key);
      else options.collapsed.delete(key);
    };
    return details;
  }

  if (grouping === "page") {
    const pages = Map.groupBy(boards.filter(board => matches(board.page)), board => board.page);
    const currentSpace = current && options.space(current);
    for (const [path, members] of Map.groupBy([...pages], ([page]) => page.slice(0, Math.max(0, page.lastIndexOf("/"))))) {
      const group = path ? branch(nav, "page:" + path, path) : nav;
      for (const [page, items] of members) {
        const board = current?.page === page ? current : currentSpace ?
          items.find(item => {
            const space = options.space(item);
            return space?.platform === currentSpace.platform && space.surface === currentSpace.surface;
          }) ?? items.find(item => options.space(item)?.platform === currentSpace.platform) ?? items[0] : items[0];
        row(group, board);
      }
    }
  } else {
    const byPlatform = Map.groupBy(boards, board => options.space(board)?.platform);
    for (const platform of options.platforms) {
      const items = byPlatform.get(platform) ?? [];
      const spaces = Map.groupBy(items, board => options.space(board)!.surface);
      const matching = [...spaces].map(([surface, boards]) => ({
        surface, boards, visible: boards.filter(board => matches(platform) || matches(surface) || matches(board.page)),
      })).filter(space => space.visible.length);
      if (!matching.length) continue;
      const section = branch(nav, "platform:" + platform, platform, items.length);
      for (const { surface, boards, visible } of matching) {
        if (spaces.size > 1 && boards.length === 1) {
          const board = boards[0];
          row(section, board, options.key(board), surface, options.label?.(board) ?? pageName(board.page));
          continue;
        }
        const group = spaces.size === 1 ? section : branch(section, "space:" + JSON.stringify([platform, surface]), surface, boards.length);
        for (const board of visible) row(group, board, options.key(board), options.label?.(board));
      }
    }
  }
  if (!nav.querySelector("button") && filter) append(nav, "p", "没有匹配的页面。");
}
