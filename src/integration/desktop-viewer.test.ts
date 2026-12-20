import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { GET } from "../../app/api/desktop-viewer/route";
import { desktopViewer, relayAddress } from "./desktop-viewer";

describe("Café computer viewer", () => {
  it("serves Screen Relay's packaged viewer with its socket aimed at the café computer's relay", async () => {
    const packaged = await readFile(process.cwd() + "/node_modules/screen-relay/dist/viewer/viewer.js", "utf8");
    expect(packaged).toContain("new URL(`${location.protocol}//${location.host}`)");
    const html = await desktopViewer();
    // The maintained viewer inline, with one change: the relay address from the fragment.
    expect(html).not.toContain('src="viewer.js"');
    expect(html).not.toContain("new URL(`${location.protocol}//${location.host}`)");
    expect(html).toContain("new URL(relayOrigin)");
    expect(html.indexOf("const relayOrigin")).toBeLessThan(html.indexOf("new URL(relayOrigin)"));
    expect(html.match(/<\/script/g)).toHaveLength(1);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const policy = response.headers.get("content-security-policy") ?? "";
    expect(policy).toContain("default-src 'none'");
    // The page can reach only a café computer's relay, and only the app can frame it.
    expect(policy.split("; ").find(part => part.startsWith("connect-src")))
      .toBe("connect-src wss://*.vercel.run ws://127.0.0.1:* ws://localhost:*");
    expect(policy).toContain("frame-ancestors 'self'");
    expect(policy).not.toMatch(/https?:\/\//);
  });

  it("accepts only a Vercel Sandbox relay or a local test relay as the viewer's address", () => {
    for (const ok of ["https://sb-47t77v5ghndl.vercel.run", "http://127.0.0.1:8080", "http://localhost:43123"])
      expect(relayAddress.test(ok)).toBe(true);
    for (const bad of ["https://evil.example", "https://sb-x.vercel.run.evil.example", "https://sb-x.vercel.run/path",
      "http://sb-x.vercel.run", "https://user@sb-x.vercel.run", "javascript:alert(1)", "http://10.0.0.1:8080", ""])
      expect(relayAddress.test(bad)).toBe(false);
  });
});
