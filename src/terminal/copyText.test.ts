import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";

import { joinerOf, selectedText } from "./copyText";

let Xterm: typeof Terminal;
beforeAll(async () => {
  vi.stubGlobal("window", globalThis);
  Xterm = (await import("@xterm/xterm")).Terminal;
});

const COMMAND = [
  "gcloud auth print-access-token",
  "latest --secret=whatsapp-demostore",
  "-1234567890123456-verificacion",
  "--project=demostore-plataforma |",
  "pbcopy",
];

/** Pantalla real de xterm; sin DOM no hay selección, así que se le da el rango a mano. */
async function screen(rows: string[], { cols = 34, oldCols = 0, isAlternate = true } = {}) {
  const term = new Xterm({ cols: Math.max(cols, oldCols), rows: 12, allowProposedApi: true });
  const write = (s: string) => new Promise<void>((done) => term.write(s, done));
  if (isAlternate) await write("\x1b[?1049h");
  if (oldCols > cols) {
    for (let i = 1; i <= 12; i++) await write(`\x1b[${i};1H${"texto viejo que ya no se ve ".repeat(4).slice(0, oldCols)}`);
    term.resize(cols, 12);
  }
  for (const [i, row] of rows.entries()) await write(`\x1b[${i + 1};1H${row.padEnd(cols)}`);
  term.getSelectionPosition = () => ({ start: { x: 0, y: 0 }, end: { x: rows[rows.length - 1].length, y: rows.length - 1 } });
  return term;
}

describe("copiar de la terminal", () => {
  it("el caso real: xterm guarda texto oculto al angostar el panel y acá no se copia", async () => {
    const term = await screen(COMMAND, { oldCols: 75 });
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toContain("ya no se ve");
    expect(selectedText(term, true)).toBe(
      "gcloud auth print-access-token latest --secret=whatsapp-demostore-1234567890123456-verificacion --project=demostore-plataforma | pbcopy",
    );
  });

  it("no une líneas que entraban, ni párrafos, ni listas, ni código con más margen", async () => {
    const rows = ["git status", "git push", "", "- uno que llega casi hasta el borde", "- dos", "if (condicion && otraCondicion) {", "  seguir();"];
    expect(selectedText(await screen(rows, { cols: 36 }), true)).toBe(rows.join("\n"));
  });

  it("en un shell une solo las filas llenas, y conserva sus espacios", async () => {
    expect(selectedText(await screen(["echo uno d", "os tres", "fin"], { cols: 10 }), false)).toBe("echo uno dos tres\nfin");
    expect(selectedText(await screen(["echo unos", "dos"], { cols: 10 }), false)).toBe("echo unos\ndos");
  });

  it("fuera de la pantalla alternativa respeta los saltos de un shell", async () => {
    expect(selectedText(await screen(["0123456789", "abc"], { cols: 10, isAlternate: false }), false)).toBe("0123456789\nabc");
  });

  it("une una palabra cortada sin espacio y dos palabras con espacio", () => {
    expect(joinerOf("https://a.b/1234", "5678", 16, true)).toBe("");
    expect(joinerOf("hola a todos uds", "chau", 16, true)).toBe(" ");
    expect(joinerOf("│ a │ b │", "│ c │ d │", 9, true)).toBe("\n");
  });
});
