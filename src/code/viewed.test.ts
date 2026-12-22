import { describe, expect, it } from "vitest";

import type { FileChange, RepoChanges } from "../api";
import { isViewed, neighbor, reviewItems, useViewed } from "./viewed";

const change = (path: string, over: Partial<FileChange> = {}): FileChange => ({
  path,
  rel: path,
  status: "M",
  orig_path: null,
  added: 1,
  removed: 0,
  staged: { added: null, removed: null },
  unstaged: { added: 1, removed: 0 },
  is_binary: false,
  is_staged: false,
  is_unstaged: true,
  version: "1",
  ...over,
});

const repo = (files: FileChange[]): RepoChanges => ({
  root: "/r",
  branch: { head: "main", upstream: null, ahead: 0, behind: 0 },
  files,
});

describe("archivos vistos", () => {
  it("si el archivo cambia después de marcarlo, deja de estar visto", () => {
    const { toggle } = useViewed.getState();
    toggle(change("/r/a"));
    expect(isViewed(useViewed.getState().seen, change("/r/a"))).toBe(true);
    expect(isViewed(useViewed.getState().seen, change("/r/a", { version: "2" }))).toBe(false);
    toggle(change("/r/a", { version: "2" })); // se marca la versión nueva, no se desmarca
    expect(isViewed(useViewed.getState().seen, change("/r/a", { version: "2" }))).toBe(true);
    toggle(change("/r/a", { version: "2" }));
    expect(useViewed.getState().seen["/r/a"]).toBeUndefined();
  });

  it("un archivo con partes en stage y sin stagear se recorre dos veces, cada una con su diff", () => {
    const split = change("/r/b", { is_staged: true, is_unstaged: true });
    const items = reviewItems([repo([change("/r/a"), split, change("/r/c", { is_staged: true, is_unstaged: false })])]);
    expect(items.map((i) => [i.change.path, i.side])).toEqual([
      ["/r/b", "staged"],
      ["/r/c", undefined],
      ["/r/a", undefined],
      ["/r/b", "unstaged"],
    ]);
    expect(neighbor(items, "/r/b", "staged", 1)?.change.path).toBe("/r/c");
    expect(neighbor(items, "/r/b", "unstaged", 1)).toBeNull();
    expect(neighbor(items, "/r/b", "staged", -1)).toBeNull();
  });
});
