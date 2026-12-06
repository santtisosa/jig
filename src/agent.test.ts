import { describe, expect, it } from "vitest";

import { reportActivity, reportScreen, useAgent } from "./agent";

describe("estado esperando tu respuesta", () => {
  it("un diálogo pone 'waiting' con su título y los redibujos no lo pisan", () => {
    reportScreen("p1", "This session belongs to another account");
    expect(useAgent.getState().status.p1).toBe("waiting");
    expect(useAgent.getState().reason.p1).toBe("This session belongs to another account");
    reportActivity("p1"); // el menú se redibuja
    expect(useAgent.getState().status.p1).toBe("waiting");
  });

  it("al contestar, sin turno en curso, vuelve a reposo", () => {
    reportScreen("p2", "Do you want to proceed?");
    reportScreen("p2", null);
    expect(useAgent.getState().status.p2).toBe("idle");
    expect(useAgent.getState().reason.p2).toBeUndefined();
  });

  it("sin diálogo no toca otros estados", () => {
    useAgent.getState().setStatus("p3", "attention");
    reportScreen("p3", null);
    expect(useAgent.getState().status.p3).toBe("attention");
  });
});
