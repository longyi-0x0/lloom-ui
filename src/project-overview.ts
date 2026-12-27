import { action, append } from "./review.js";

interface BoardSpace { platform: string; surface: string }

export function mountBoardGroups<Board extends { page: string }>(parent: HTMLElement, boards: readonly Board[], options: {
  grouping: "page" | "platform";
  space(board: Board): BoardSpace | undefined;
  mountCard(parent: HTMLElement, board: Board): void;
  empty?: string;
}) {
  parent.classList.add("application-groups");
  const name = (page: string) => page.split("/").at(-1)!;
  function row(parent: HTMLElement, boards: readonly Board[]) {
    const row = append(parent, "div");
    row.className = "application-board-row";
    for (const board of boards) options.mountCard(row, board);
  }
  if (!boards.length) {
    append(parent, "p", options.empty ?? "工程中没有标注 @page 的页面。");
    return;
  }
  if (options.grouping === "page") {
    for (const [page, items] of Map.groupBy(boards, board => board.page)) {
      const group = append(parent, "section");
      append(group, "h2", name(page));
      row(group, items);
    }
    return;
  }
  const platforms = new Map<string, Map<string, Board[]>>();
  for (const board of boards) {
    const space = options.space(board);
    if (!space) continue;
    if (!platforms.has(space.platform)) platforms.set(space.platform, new Map());
    const surfaces = platforms.get(space.platform)!;
    if (!surfaces.has(space.surface)) surfaces.set(space.surface, []);
    surfaces.get(space.surface)!.push(board);
  }
  for (const [platform, surfaces] of platforms) {
    const section = append(parent, "section");
    section.className = "application-platform-group";
    append(section, "h2", platform);
    const groups = append(section, "div");
    for (const [surface, items] of surfaces) {
      const group = surfaces.size > 1 ? append(groups, "section") : groups;
      if (group !== groups) append(group, "h3", surface);
      row(group, items);
    }
  }
}

export function mountBoardCard(parent: HTMLElement, options: {
  key: string;
  label: string;
  title: string;
  selected: boolean;
  width: number;
  select(card: HTMLButtonElement): void;
  open(): void;
}) {
  const item = append(parent, "article");
  append(item, "span", options.label);
  const card = action(item, "", event => {
    if (event.detail) options.select(card);
    else options.open();
  });
  card.ondblclick = options.open;
  card.className = "application-board";
  card.dataset.boardKey = options.key;
  card.setAttribute("aria-pressed", String(options.selected));
  card.setAttribute("aria-label", options.title);
  card.title = options.title;
  card.style.width = options.width + "px";
  return card;
}
