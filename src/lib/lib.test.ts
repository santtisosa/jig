import { describe, expect, it, vi } from "vitest";

import type { FileChange, PullRequest, RepoChanges } from "../api";
import { parseFileRefs } from "../terminal/fileLinks";
import { gutterMarks } from "./lineDiff";
import { prGroups, prTransition, useGithub, withSiblings } from "../github";
import { fileIconId, folderIconId } from "./fileIcons";
import { fuzzyMatch, fuzzyRank } from "./fuzzy";
import { buildStatusIndex, pickCommitRepo, totals } from "./gitStatus";
import { relative, tildify } from "./paths";
import { portsOf } from "../ports";
import { reviewPrompt } from "../code/review";
import { describeActivity, elapsed } from "./activity";
import { compact, dailyTotals, modelName, money, streak, weekGrid } from "../claude/aggregate";
import { branchForIssue } from "../code/project/IssuesSection";
import { isClaudeProcess, isShellProcess, sanitizeForPaste } from "../terminal/registry";
import { parseInstant, shortAgo } from "./time";

describe("fuzzy", () => {
  it("exige las letras en orden", () => {
    expect(fuzzyMatch("abc", "a/b/c")).not.toBeNull();
    expect(fuzzyMatch("cba", "a/b/c")).toBeNull();
  });

  it("prefiere el nombre del archivo y los matches consecutivos", () => {
    const ranked = fuzzyRank(["src/app/main.tsx", "docs/mapa.md", "src/main.rs"], "main", (s) => s);
    expect(ranked[0].item).toBe("src/main.rs");
    expect(ranked.map((r) => r.item)).not.toContain("docs/mapa.md");
  });

  it("no deja que una letra de la carpeta le gane al nombre", () => {
    const ranked = fuzzyRank(["Ocultar barra lateral", "src/components/Table.tsx"], "tab", (s) => s);
    expect(ranked[0].item).toBe("src/components/Table.tsx");
    expect(ranked[0].match.indices).toEqual([15, 16, 17]);
  });
});

describe("gitStatus", () => {
  const file = (rel: string, status: string, added: number | null, removed: number | null): FileChange => ({
    path: `/p/api/${rel}`,
    rel,
    status,
    added,
    removed,
    orig_path: null,
    staged: { added: null, removed: null },
    unstaged: { added, removed },
    is_binary: added === null,
    is_staged: false,
    is_unstaged: true,
    version: "1",
  });
  const repos: RepoChanges[] = [
    {
      root: "/p/api",
      branch: { head: "main", upstream: null, ahead: 0, behind: 0 },
      files: [file("src/a.rs", "M", 3, 1), file("src/new.rs", "?", 10, 0), file("x.png", "A", null, null)],
    },
  ];

  it("el commit va al repo elegido, y si ese falla no salta a otro", () => {
    const [b] = repos;
    const a: RepoChanges = { ...b, root: "/p/web", files: [] };
    expect(pickCommitRepo([a, b], null)).toBe(b); // el primero con cambios
    const dirtyA = { ...a, files: b.files };
    expect(pickCommitRepo([dirtyA, b], b.root)).toBe(b); // cambió otro repo: no se mueve
    expect(pickCommitRepo([dirtyA, { ...b, error: "index.lock" }], b.root)).toBeUndefined();
    expect(pickCommitRepo([dirtyA], b.root)).toBe(dirtyA); // el elegido quedó limpio
  });

  it("propaga el estado más importante a las carpetas", () => {
    const index = buildStatusIndex(repos, "/p");
    expect(index.files.get("/p/api/src/new.rs")).toBe("untracked");
    expect(index.dirs.get("/p/api/src")).toEqual({ kind: "modified", count: 2 });
    expect(index.dirs.get("/p")?.count).toBe(3);
    expect(index.dirs.has("/")).toBe(false);
  });

  it("suma +/- ignorando binarios", () => {
    expect(totals(repos)).toEqual({ files: 3, added: 13, removed: 1 });
  });
});

describe("paths", () => {
  it("relativiza y acorta el home", () => {
    expect(relative("/a/b/c", "/a")).toBe("b/c");
    expect(relative("/ab/c", "/a")).toBe("/ab/c");
    expect(tildify("/Users/x/Documents", "/Users/x")).toBe("~/Documents");
  });
});

describe("íconos por lenguaje", () => {
  it("resuelve como VS Code: nombre exacto, extensión compuesta, extensión, genérico", () => {
    expect(fileIconId("main.go")).toBe("go");
    expect(fileIconId("index.js")).toBe("javascript");
    expect(fileIconId("App.tsx")).toBe("react_ts");
    expect(fileIconId("package.json")).toBe("nodejs");
    expect(fileIconId("format.test.ts")).not.toBe(fileIconId("format.ts"));
    expect(fileIconId("sin-extension")).toBe("file");
  });

  it("carpetas conocidas tienen su ícono y cambian al abrirse", () => {
    expect(folderIconId("src", false)).toBe("folder-src");
    expect(folderIconId("src", true)).toBe("folder-src-open");
    expect(folderIconId("cualquier-cosa", false)).toBe("folder");
  });
});

describe("archivo:línea en la terminal", () => {
  it("detecta rutas con línea y columna, y descarta URLs y dominios", () => {
    const refs = parseFileRefs("error en src/lib/format.ts:12:5 y ./main.go(30), ver https://github.com/x y github.com");
    expect(refs.map((r) => [r.path, r.line])).toEqual([
      ["src/lib/format.ts", 12],
      ["./main.go", 30],
    ]);
  });

  it("acepta rutas absolutas sin línea", () => {
    expect(parseFileRefs("guardado en /Users/x/app/config.toml")[0]).toMatchObject({
      path: "/Users/x/app/config.toml",
      line: undefined,
    });
  });
});

describe("marcas del margen", () => {
  it("distingue agregadas, modificadas y borradas", () => {
    const before = ["a", "b", "c", "d", "e"].join("\n");
    const after = ["a", "B", "c", "nueva", "e"].join("\n").replace("\nd", "");
    // a, B (mod b), c, nueva (en lugar de d → mod), e
    expect(gutterMarks(before, after)).toEqual([
      { kind: "modified", startLine: 2, endLine: 2 },
      { kind: "modified", startLine: 4, endLine: 4 },
    ]);
    expect(gutterMarks("a\nb", "a\nx\ny\nb")).toEqual([{ kind: "added", startLine: 2, endLine: 3 }]);
    expect(gutterMarks("a\nb\nc", "a\nc")).toEqual([{ kind: "deleted", startLine: 1, endLine: 1 }]);
    expect(gutterMarks("igual", "igual")).toEqual([]);
  });
});

describe("vigía de PRs", () => {
  const pr = (checks: "passing" | "failing" | "pending", review = "") =>
    ({ number: 7, title: "x", url: "", state: "OPEN" as const, is_draft: false, review, checks });

  it("avisa solo en las transiciones", () => {
    expect(prTransition(pr("pending"), pr("failing"))).toBe("#7: falló el CI");
    expect(prTransition(pr("failing"), pr("failing"))).toBeNull();
    expect(prTransition(pr("pending"), pr("passing"))).toBe("#7: CI en verde");
    expect(prTransition(pr("passing", ""), pr("passing", "APPROVED"))).toBe("#7: aprobado");
    expect(prTransition(undefined, pr("failing"))).toBeNull();
  });
});

describe("time", () => {
  it("hace cuánto, corto", () => {
    const now = 1_000_000_000_000;
    expect(shortAgo(now - 20_000, now)).toBe("ahora");
    expect(shortAgo(now - 59 * 60_000, now)).toBe("59 min");
    expect(shortAgo(now - 2.6 * 3_600_000, now)).toBe("2 h");
    expect(shortAgo(now - 8 * 86_400_000, now)).toBe("1 sem");
    expect(shortAgo(now + 5_000, now)).toBe("ahora");
  });

  it("parsea resets_at en segundos, ms o ISO", () => {
    expect(parseInstant("1796519993")).toBe(1796519993000);
    expect(parseInstant("1796519993000")).toBe(1796519993000);
    expect(parseInstant("2026-12-05T10:00:00Z")).toBe(Date.parse("2026-12-05T10:00:00Z"));
    expect(parseInstant("mañana")).toBeNull();
    expect(parseInstant(null)).toBeNull();
  });
});

describe("ports", () => {
  it("asocia puertos a su proyecto por carpeta y descarta los que no son dev servers", () => {
    const all = [
      { port: 5173, pid: 1, command: "node", cwd: "/p/web" },
      { port: 3000, pid: 2, command: "node", cwd: "/p/web/app" },
      { port: 8080, pid: 3, command: "go", cwd: "/p/webapp" },
      { port: 64073, pid: 4, command: "claude.exe", cwd: "/p/web" },
      { port: 9, pid: 5, command: "x", cwd: null },
    ];
    expect(portsOf(all, "/p/web").map((p) => p.port)).toEqual([3000, 5173]);
  });
});

describe("issues y paste", () => {
  it("arma ramas ASCII cortas a partir del issue", () => {
    expect(branchForIssue({ number: 12, title: "Login roto en Safari (¡urgente!)" })).toBe("issue-12-login-roto-en-safari-urgente");
    expect(branchForIssue({ number: 3, title: "¿¿??" })).toBe("issue-3");
    expect(branchForIssue({ number: 7, title: "a".repeat(80) }).length).toBeLessThanOrEqual(48);
  });

  it("limpia ANSI y controles pero deja saltos y tabs", () => {
    expect(sanitizeForPaste("\x1b[31mrojo\x1b[0m\tok\nfin")).toBe("rojo\tok\nfin");
    expect(sanitizeForPaste("antes\x1b[201~; echo pwned\rdespués")).toBe("antes; echo pwneddespués");
    expect(sanitizeForPaste("a\x07b\x00c")).toBe("abc");
  });

  it("reconoce a Claude en primer plano", () => {
    expect(isClaudeProcess("claude")).toBe(true);
    expect(isClaudeProcess("node")).toBe(true);
    expect(isClaudeProcess("zsh")).toBe(false);
    expect(isShellProcess("-zsh")).toBe(true);
    expect(isShellProcess("/bin/zsh")).toBe(true);
    expect(isShellProcess("vim")).toBe(false);
    expect(isShellProcess(null)).toBe(false);
    expect(isClaudeProcess(null)).toBe(false);
  });
});

describe("uso de Claude", () => {
  const t = (messages: number, cost = 1) => ({ input: 0, output: 10, cache_read: 0, cache_write: 0, cost, messages });
  const now = new Date(2026, 11, 5, 18, 0);
  it("agrupa por día local y cuenta la racha", () => {
    const hours = {
      [new Date(2026, 11, 5, 10).toISOString().slice(0, 13)]: t(2),
      [new Date(2026, 11, 4, 23).toISOString().slice(0, 13)]: t(1),
      [new Date(2026, 11, 2, 9).toISOString().slice(0, 13)]: t(5),
    };
    const days = dailyTotals(hours, 7, now);
    expect(days).toHaveLength(7);
    expect(days[6].t.messages).toBe(2);
    expect(days[5].t.messages).toBe(1);
    expect(streak(hours, now)).toBe(2);
    expect(weekGrid(hours).flat().reduce((a, b) => a + b, 0)).toBe(8);
  });
  it("nombra modelos y formatea", () => {
    expect(modelName("claude-opus-5-5")).toBe("Opus 5.5");
    expect(modelName("claude-sonnet-4-6")).toBe("Sonnet 4.6");
    expect(modelName("claude-haiku-5-5-20260101")).toBe("Haiku 5.5");
    expect(compact(1_250_000)).toBe("1,3 M");
    expect(money(4335.2)).toBe("US$ 4.335");
    expect(money(1.5)).toBe("US$ 1,50");
  });
});

describe("actividad del agente", () => {
  it("describe la herramienta en curso", () => {
    expect(describeActivity({ tool: "Bash", target: "npm test" })).toBe("$ npm test");
    expect(describeActivity({ tool: "Edit", target: "/a/src/api.ts" })).toBe("Editando api.ts");
    expect(describeActivity({ tool: "mcp__context7__query_docs", target: null })).toBe("context7 · query docs");
    expect(describeActivity({ tool: "Raro", target: null })).toBe("Raro");
  });
  it("muestra el tiempo del turno", () => {
    expect(elapsed(0, 42_000)).toBe("42 s");
    expect(elapsed(0, 125_000)).toBe("2 min");
    expect(elapsed(0, 3_900_000)).toBe("1 h 5 min");
  });
});

describe("comentarios para Claude", () => {
  it("arma un solo mensaje ordenado por archivo y línea", () => {
    const c = (path: string, start: number, end: number, text: string) => ({ id: text, path, start, end, snippet: "", text });
    const prompt = reviewPrompt([c("/p/b.ts", 3, 3, "uno"), c("/p/a.ts", 20, 22, "dos")], (p) => p.replace("/p/", ""));
    expect(prompt).toContain("2 comentarios");
    expect(prompt.indexOf("a.ts:20-22 — dos")).toBeLessThan(prompt.indexOf("b.ts:3 — uno"));
  });
});

describe("prGroups", () => {
  it("las pestañas con el mismo repo y rama comparten una consulta", () => {
    const repo = (root: string, head: string | null) => [{ root, branch: { head } }];
    const groups = prGroups([
      { name: "web", repos: repo("/mono", "main") },
      { name: "api", repos: repo("/mono", "main") },
      { name: "otro", repos: repo("/otro", "feat") },
      { name: "sin-rama", repos: repo("/x", null) },
      { name: "sin-git", repos: undefined },
    ]);
    expect(groups).toEqual([
      { name: "web", path: "/mono", branch: "main", siblings: ["api"] },
      { name: "otro", path: "/otro", branch: "feat", siblings: [] },
    ]);
  });
});

describe("PR en pestañas hermanas", () => {
  it("withSiblings copia la entrada sin tocar las demás", () => {
    expect(withSiblings({ a: 1, z: 9 }, 2, ["a", "b"])).toEqual({ a: 2, b: 2, z: 9 });
  });

  it("con la entrada de la primera pestaña todavía fresca, las hermanas la reciben igual", () => {
    const entry = { pr: null, at: Date.now(), branch: "main" };
    useGithub.setState({ prs: { web: entry } });
    useGithub.getState().loadPr("web", "/mono", "main", ["api"]);
    expect(useGithub.getState().prs.api).toBe(entry);
  });

  it("si gh falla, el PR que se sabía queda marcado con el error y la hora del último dato bueno", async () => {
    const pr = { number: 7 } as PullRequest;
    useGithub.setState({ prs: { web: { pr, at: 0, branch: "main", okAt: 123 } } });
    // Fuera de Tauri `invoke` rechaza: es el camino de «gh no respondió».
    useGithub.getState().loadPr("web", "/mono", "main", ["api"]);
    await vi.waitFor(() => expect(useGithub.getState().prs.web.error).toBeTruthy());
    expect(useGithub.getState().prs.web).toMatchObject({ pr, okAt: 123 });
    expect(useGithub.getState().prs.api).toMatchObject({ pr, okAt: 123 });
  });
});
