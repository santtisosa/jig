import { describe, expect, it } from "vitest";

import type { RunSpec } from "../api";
import { cappedSpec, isDue, lastSlot, loadAutomations, type Automation } from "./automations";

const spec: RunSpec = {
  title: "t",
  prompt: "p",
  project_name: "a",
  project_path: "/a",
  repo_root: "/a",
  model: "haiku",
  mode: "plan",
  budget_usd: 5,
  max_turns: 40,
  use_user_settings: false,
};
const base: Automation = { id: "x", spec, cadence: "daily", hour: 9, weekday: 1, isEnabled: true, lastRunMs: 0, lastRunId: null };
// Miércoles 16/12/2026.
const wed = (h: number, m = 0) => new Date(2026, 11, 16, h, m);

describe("automatizaciones", () => {
  it("diaria: el último horario es hoy si ya pasó, si no ayer", () => {
    expect(lastSlot(base, wed(10))).toBe(wed(9).getTime());
    expect(lastSlot(base, wed(8))).toBe(new Date(2026, 11, 15, 9).getTime());
  });

  it("días hábiles saltea el fin de semana", () => {
    const monday = new Date(2026, 11, 14, 8);
    expect(lastSlot({ ...base, cadence: "weekdays" }, monday)).toBe(new Date(2026, 11, 11, 9).getTime());
  });

  it("semanal cae en su día", () => {
    expect(lastSlot({ ...base, cadence: "weekly", weekday: 1 }, wed(10))).toBe(new Date(2026, 11, 14, 9).getTime());
  });

  it("corre una sola vez por horario y nunca si está pausada", () => {
    expect(isDue({ ...base, lastRunMs: wed(8).getTime() }, wed(10))).toBe(true);
    expect(isDue({ ...base, lastRunMs: wed(9, 1).getTime() }, wed(10))).toBe(false);
    expect(isDue({ ...base, isEnabled: false }, wed(10))).toBe(false);
  });

  it("recién creada no corre hasta su próximo horario", () => {
    expect(isDue({ ...base, lastRunMs: wed(10).getTime() }, wed(11))).toBe(false);
  });

  it("tope de presupuesto", () => {
    expect(cappedSpec(spec).budget_usd).toBe(2);
  });

  it("ignora basura guardada", () => {
    const storage = { getItem: () => JSON.stringify([base, { id: 3 }, null]) };
    expect(loadAutomations(storage)).toHaveLength(1);
    expect(loadAutomations({ getItem: () => "{roto" })).toEqual([]);
  });
});
