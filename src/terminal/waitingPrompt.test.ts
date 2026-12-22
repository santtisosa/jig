import { describe, expect, it } from "vitest";

import { detectWaiting } from "./waitingPrompt";

describe("detectWaiting", () => {
  it("menú de cuenta de Claude: toma el título del diálogo", () => {
    const screen = [
      "Claude Code v2.1.337",
      "──────────────────────────────────────────",
      "This session belongs to another account",
      "",
      "Started as    santiago@a.com (A)",
      "Logged in as  yo@b.dev",
      "❯ Exit Claude Code",
      "  Change login",
      "Enter to confirm · Esc to exit",
    ];
    expect(detectWaiting(screen)).toBe("This session belongs to another account");
  });

  it("permiso: prefiere la pregunta", () => {
    const screen = [
      "────────────────────────────",
      "Bash command",
      "  go test ./...",
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. No, and tell Claude what to do differently (esc)",
    ];
    expect(detectWaiting(screen)).toBe("Do you want to proceed?");
  });

  it("una pregunta en la respuesta de Claude no es un diálogo", () => {
    expect(detectWaiting(["● Listo. Do you want to commit this now?", "──────────────", "❯ ", "──────────────"])).toBeNull();
    expect(detectWaiting(["● Would you like to:", "  1. Add tests", "  2. Ship it", "> "])).toBeNull();
  });

  it("sin diálogo: null (trabajando o input normal)", () => {
    expect(detectWaiting(["● Leyendo archivos…", "✻ Thinking… (esc to interrupt)", "> "])).toBeNull();
  });

  it("título largo se recorta", () => {
    const title = "x".repeat(200);
    expect(detectWaiting(["────────────", title, "Enter to confirm"])?.length).toBe(80);
  });
});
