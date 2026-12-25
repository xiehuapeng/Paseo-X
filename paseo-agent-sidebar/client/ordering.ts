import type { Mode, TreeNode } from "./grouping.ts";

export type Groups = Record<string, string[]>;
export type Position = { scope: string; id: string };

export function move(groups: Groups, from: Position, to: Position, after: boolean): Groups {
  if (from.scope !== to.scope || from.id === to.id) return groups;
  const order = groups[from.scope];
  if (!order) return groups;
  const start = order.indexOf(from.id), end = order.indexOf(to.id);
  if (start < 0 || end < 0) return groups;
  const insert = end + Number(after) - Number(start < end);
  if (insert === start) return groups;
  const next = order.slice();
  next.splice(start, 1);
  next.splice(insert, 0, from.id);
  return { ...groups, [from.scope]: next };
}

export function orderTree(tree: TreeNode[], mode: Mode, groups: Groups) {
  const positions = new Map<string, Position>();
  let saved = groups;
  function remember(scope: string, ids: string[]) {
    if (saved === groups) saved = { ...groups };
    saved[scope] = ids;
  }

  function visit(nodes: TreeNode[], path: string[]): TreeNode[] {
    const siblings = new Map<string, { index: number; id: string }[]>();
    const links = new Set(nodes.filter(n => n.kind === "projectLink").map(n => n.key));
    const result = nodes.map((node, index) => {
      if (node.kind === "other" || node.kind === "workspace") return node;
      const kind = node.kind === "projectLink" ? "project" : node.kind;
      let id = "id" in node ? node.id : node.key;
      // A single host skips its header, but its projects must keep the same scope.
      let parent = path;
      if (mode === "provider" && path.length === 1 && kind === "project") {
        const host = node.kind === "projectLink" ? node.project.hostId
          : node.kind === "project" ? node.hostId ?? node.project?.hostId : undefined;
        if (host) parent = [...path, host];
      }
      const draggable = kind === "agent" || kind === "project";
      if (draggable || mode === "host" || mode === "project") {
        const scope = JSON.stringify([mode, kind, ...parent]);
        // Only the first alias that fills a shortcut inherits its slot, even after another alias arrives.
        if (node.kind === "project" && node.project && !node.casual) {
          const link = "link:" + node.project.key;
          const old = groups[scope];
          if (!links.has(link) && old?.includes(link) && !old.includes(id)) {
            const binding = JSON.stringify([mode, "link", ...parent, link]);
            if (!saved[binding]) remember(binding, [id]);
            if (saved[binding][0] === id) id = link;
          }
        }
        if (draggable) positions.set(node.key, { scope, id });
        if (!siblings.has(scope)) siblings.set(scope, []);
        siblings.get(scope)!.push({ index, id });
      }
      if (!("children" in node)) return node;
      return { ...node, children: visit(node.children, [...parent, id]) };
    });

    for (const [scope, rows] of siblings) {
      const previous = groups[scope] ?? [];
      const rank = new Map(previous.map((id, i) => [id, i]));
      const added: string[] = [];
      for (const { id } of rows) {
        if (!rank.has(id)) {
          rank.set(id, rank.size);
          added.push(id);
        }
      }
      // Keep the slots of offline hosts, hidden projects and archived sessions.
      if (added.length) remember(scope, previous.concat(added));
      const sorted = rows.slice().sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
      const items = sorted.map(row => result[row.index]);
      rows.forEach((row, i) => { result[row.index] = items[i]; });
    }
    return result;
  }

  const ordered = visit(tree, []);
  return { tree: ordered, groups: saved, positions };
}
