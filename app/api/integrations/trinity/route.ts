import { handleApiError, ok } from "@/server/api/http";
import { NotFoundError, UnauthorizedError } from "@/server/api/errors";
import { integrationBatchSchema } from "@/server/schemas/integration";
import { isIntegrationEnabled, runIntegrationBatch } from "@/server/services/integration";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    if (!isIntegrationEnabled()) throw new NotFoundError();
    const authorization = request.headers.get("authorization");
    if (!authorization?.startsWith("Bearer ")) throw new UnauthorizedError();
    const { operations } = integrationBatchSchema.parse(await request.json());
    return ok(await runIntegrationBatch(authorization.slice(7), operations), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
