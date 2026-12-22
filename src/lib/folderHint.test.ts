import { expect, it } from "vitest";

import { folderHint } from "./paths";

it("suma la carpeta solo si el nombre se repite", () => {
  const paths = ["/p/api/index.ts", "/p/web/index.ts", "/p/web/main.ts"];
  expect(folderHint("/p/api/index.ts", paths)).toBe("api");
  expect(folderHint("/p/web/main.ts", paths)).toBeNull();
});
