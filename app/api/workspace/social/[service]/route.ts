import { socialConnectionRequest } from "../../../../../src/application/social-http";
export const runtime = "nodejs";
type Context = { params: Promise<{ service: string }> };
const handle = async (request: Request, { params }: Context) => socialConnectionRequest(request, (await params).service);
export { handle as GET, handle as POST, handle as DELETE };
