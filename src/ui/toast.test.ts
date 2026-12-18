import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/notify", () => ({ notify: vi.fn(() => Promise.resolve()) }));

import { notify } from "../lib/notify";
import { toast, useToasts } from "./toast";

describe("toast", () => {
  afterEach(() => {
    useToasts.setState({ toasts: [] });
    vi.unstubAllGlobals();
  });

  it("un progreso se cambia en el lugar por su resultado", () => {
    vi.stubGlobal("document", { hasFocus: () => true });
    const progress = toast.progress("Subiendo…");
    expect(useToasts.getState().toasts).toMatchObject([{ kind: "progress", title: "Subiendo…" }]);
    progress.ok("Subido");
    expect(useToasts.getState().toasts).toMatchObject([{ kind: "ok", title: "Subido" }]);
  });

  it("un error con detalle trae «Copiar error»", () => {
    vi.stubGlobal("document", { hasFocus: () => true });
    toast.error("Falló", "stack");
    expect(useToasts.getState().toasts[0].actions?.map((a) => a.label)).toEqual(["Copiar error"]);
  });

  it("si el progreso se cerró, el resultado entra como aviso nuevo", () => {
    vi.stubGlobal("document", { hasFocus: () => true });
    const progress = toast.progress("Subiendo…");
    useToasts.setState({ toasts: [] });
    progress.error("Falló");
    expect(useToasts.getState().toasts).toMatchObject([{ kind: "error", title: "Falló" }]);
  });

  it("con la ventana sin foco, el resultado va también como notificación", () => {
    vi.stubGlobal("document", { hasFocus: () => false });
    toast.progress("Subiendo…").ok("Subido", "main");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith("Subido", "main");
  });
});
