import { bearer, failure } from "../../../src/application/http";
import { configuredWorkforce } from "../../../src/application/workforce";
import { serveBusinessMcp } from "../../../src/integration/business-mcp";
import { presentationScopeHeader } from "../../../src/application/generative-ui";

export async function POST(request: Request) {
  try {
    const tools = await configuredWorkforce().workforce.tools(bearer(request), request.headers.get(presentationScopeHeader));
    if (!tools) return new Response(null, { status: 401, headers: { "WWW-Authenticate": "Bearer", "Cache-Control": "no-store" } });
    return await serveBusinessMcp(request, tools);
  } catch (error) {
    return failure(error);
  }
}
