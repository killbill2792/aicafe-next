import { managedLifecycleRequest } from "../../../../src/application/managed-lifecycle";

export async function POST(request: Request, { params }: { params: Promise<{ source: string }> }) {
  return managedLifecycleRequest(request, (await params).source);
}

export async function GET(request: Request, { params }: { params: Promise<{ source: string }> }) {
  return managedLifecycleRequest(request, (await params).source);
}
