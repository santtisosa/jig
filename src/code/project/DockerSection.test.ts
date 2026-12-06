import { describe, expect, it } from "vitest";

import type { Container, Project } from "../../api";
import { belongsTo } from "./DockerSection";

const c = (name: string, compose_dir: string | null = null): Container =>
  ({ id: "ef438029cfe7", name, image: "mysql", state: "running", status: "", ports: "", compose_dir, compose_service: null });
const project = { name: "Billing", path: "/Users/x/monorepo/billing" } as Project;

describe("belongsTo", () => {
  it("compose manda: carpeta del proyecto o una subcarpeta", () => {
    expect(belongsTo(c("otro", "/Users/x/monorepo/billing"), project)).toBe(true);
    expect(belongsTo(c("billing-db", "/Users/x/otro"), project)).toBe(false);
  });
  it("sin compose, por nombre", () => {
    expect(belongsTo(c("billing-dev"), project)).toBe(true);
    expect(belongsTo(c("romualdo-testdb"), project)).toBe(false);
  });
});
