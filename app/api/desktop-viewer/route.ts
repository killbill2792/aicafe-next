import { desktopViewer } from "../../../src/integration/desktop-viewer";

// Screen Relay's maintained viewer, served from this app so the chat can show it. The viewer
// pass arrives in the page's fragment, which never reaches this server.
export async function GET() {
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
