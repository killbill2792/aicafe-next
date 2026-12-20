import { readFile } from "node:fs/promises";

function replaceOnce(source: string, before: string, after: string) {
  if (source.split(before).length !== 2) throw new Error("Screen Relay's viewer changed; update the desktop viewer adapter.");
  return source.replace(before, () => after);
}

// The smallest change to Screen Relay's built viewer (as its MCP App example does): the page is
// served from this app, so the stream connects to the café computer's relay address, which the
// owner's chat passes in the fragment with the viewer pass. Everything else is the maintained viewer.
export const relayAddress = /^(https:\/\/[a-z0-9-]+\.vercel\.run|http:\/\/(127\.0\.0\.1|localhost):[0-9]{2,5})$/;
export async function desktopViewer() {
  const base = process.cwd() + "/node_modules/screen-relay/dist/viewer/";
  const [html, bundle] = await Promise.all([readFile(base + "index.html", "utf8"), readFile(base + "viewer.js", "utf8")]);
  const script = replaceOnce(bundle, "new URL(`${location.protocol}//${location.host}`)", "new URL(relayOrigin)");
  // Read before the viewer clears the fragment. Anything but a relay address stops the page.
  const bootstrap = `const relayOrigin = (() => {
  const value = new URLSearchParams(location.hash.slice(1)).get("relay") ?? "";
  if (!${relayAddress}.test(value)) throw new Error("Unexpected desktop address.");
  return value;
})();
${script}`;
  return replaceOnce(html, '<script src="viewer.js"></script>', `<script>${bootstrap.replaceAll("</script", "<\\/script")}</script>`);
}

// Screen Relay's maintained viewer, served from this app so the chat can show it. The viewer
// pass arrives in the page's fragment, which never reaches this server.
export async function desktopViewerRequest() {
  return new Response(await desktopViewer(), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
        "connect-src wss://*.vercel.run ws://127.0.0.1:* ws://localhost:*; img-src data: blob:; media-src blob:; worker-src blob:; " +
        "frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
    },
  });
}
