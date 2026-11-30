import { after } from "next/server";
import { bearer, failure } from "../../../src/application/http";
import { configuredWorkforce } from "../../../src/application/workforce";
import { serveBusinessMcp } from "../../../src/integration/business-mcp";

export async function POST(request: Request) {
  try {
    const tools = await configuredWorkforce().workforce.tools(bearer(request));
    if (!tools) return new Response(null, { status: 401, headers: { "WWW-Authenticate": "Bearer", "Cache-Control": "no-store" } });
    return await serveBusinessMcp(request, {
      ...tools,
      query(sql, signal) {
        const pending = tools.query(sql, signal);
        // A cancelled HTTP response must not interrupt database cleanup.
        after(async () => { await pending.catch(() => {}); });
        return pending;
      },
    });
  } catch (error) {
    return failure(error);
  }
}
