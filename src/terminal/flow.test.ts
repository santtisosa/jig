import { describe, expect, it } from "vitest";

import { createFlow, FLOW_HIGH_BYTES, FLOW_LOW_BYTES } from "./flow";

describe("control de flujo", () => {
  it("frena al pasar la marca alta y suelta recién bajo la baja, una vez cada una", () => {
    const calls: boolean[] = [];
    const flow = createFlow((isPaused) => calls.push(isPaused));
    flow.received(FLOW_HIGH_BYTES);
    expect(calls).toEqual([]);
    flow.received(1);
    flow.received(1000);
    expect(calls).toEqual([true]);
    flow.written(1000);
    expect(calls).toEqual([true]);
    flow.written(FLOW_HIGH_BYTES - FLOW_LOW_BYTES + 2);
    expect(calls).toEqual([true, false]);
    flow.written(10);
    expect(calls).toEqual([true, false]);
  });

  it("una salida normal nunca toca el freno", () => {
    const calls: boolean[] = [];
    const flow = createFlow((isPaused) => calls.push(isPaused));
    for (let i = 0; i < 1000; i++) {
      flow.received(8192);
      flow.written(8192);
    }
    expect(calls).toEqual([]);
  });
});
