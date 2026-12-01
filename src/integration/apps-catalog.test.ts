import { describe, expect, it } from "vitest";
import { appById, appCatalog } from "./apps-catalog";

describe("app catalog", () => {
  it("lists each app once, with a safe id and an https official endpoint", () => {
    const ids = appCatalog.map((app) => app.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const app of appCatalog) {
      expect(app.id).toMatch(/^[a-z][a-z0-9-]{0,31}$/);
      const url = new URL(app.serverUrl);
      expect(url.protocol).toBe("https:");
      expect(url.username + url.password + url.search + url.hash).toBe("");
      expect(app.verified).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("names environment variables, never holds credentials, for vendors without automatic registration", () => {
    for (const app of appCatalog) {
      if (app.registration.mode === "dynamic") continue;
      expect(app.registration.clientIdEnv).toMatch(/^[A-Z][A-Z0-9_]+$/);
      if (app.registration.clientSecretEnv) expect(app.registration.clientSecretEnv).toMatch(/^[A-Z][A-Z0-9_]+$/);
      expect(JSON.stringify(app)).not.toMatch(/apps\.googleusercontent\.com|GOCSPX/);
    }
  });

  it("covers the owner's first apps and resolves them by id", () => {
    for (const id of ["square", "instagram", "meta-ads", "notion", "gmail", "drive"]) expect(appById(id)?.id).toBe(id);
    expect(appById("unknown")).toBeUndefined();
  });
});
