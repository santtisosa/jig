import { describe, expect, it } from "vitest";

import type { Container, Project } from "../../api";
import { belongsTo } from "./DockerSection";

const c = (name: string, compose_dir: string | null = null): Container =>
  ({ id: "ef438029cfe7", name, image: "mysql", state: "running", status: "", ports: "", compose_dir, compose_service: null });
const project = { name: "Feedlot", path: "/Users/x/customERP/feedlot" } as Project;

describe("belongsTo", () => {
  it("compose manda: carpeta del proyecto o una subcarpeta", () => {
    expect(belongsTo(c("otro", "/Users/x/customERP/feedlot"), project)).toBe(true);
    expect(belongsTo(c("feedlot-db", "/Users/x/otro"), project)).toBe(false);
  });
  it("sin compose, por nombre", () => {
    expect(belongsTo(c("feedlot-dev"), project)).toBe(true);
    expect(belongsTo(c("romualdo-testdb"), project)).toBe(false);
  });
});
