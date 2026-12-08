import { z } from "zod";
import { handleApiError, ok } from "@/server/api/http";
import { NotFoundError } from "@/server/api/errors";
import { getCurrentUser } from "@/server/auth/current-user";
import { grantSchema } from "@/server/schemas/integration";
import {
  approveIntegrationOperation, isIntegrationEnabled, issueIntegrationGrant, listIntegrationGrants,
  listPendingIntegrationOperations, revokeIntegrationGrant,
} from "@/server/services/integration";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    if (!isIntegrationEnabled()) throw new NotFoundError();
    const { userProfile } = await getCurrentUser();
    const householdId = z.string().min(1).parse(new URL(request.url).searchParams.get("householdId"));
    const [grants, pending] = await Promise.all([
      listIntegrationGrants(userProfile.id, householdId),
      listPendingIntegrationOperations(userProfile.id, householdId),
    ]);
    return ok({ grants, pending }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    if (!isIntegrationEnabled()) throw new NotFoundError();
    const { userProfile } = await getCurrentUser();
    const { householdId, scopes } = grantSchema.parse(await request.json());
    return ok(await issueIntegrationGrant(userProfile.id, householdId, scopes), {
      status: 201, headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request) {
  try {
    if (!isIntegrationEnabled()) throw new NotFoundError();
    const { userProfile } = await getCurrentUser();
    const { householdId, operationId } = z.object({
      householdId: z.string().min(1),
      operationId: z.uuid(),
    }).parse(await request.json());
    await approveIntegrationOperation(userProfile.id, householdId, operationId);
    return ok({ approved: true });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(request: Request) {
  try {
    if (!isIntegrationEnabled()) throw new NotFoundError();
    const { userProfile } = await getCurrentUser();
    const { grantId } = z.object({ grantId: z.string().min(1) }).parse(await request.json());
    await revokeIntegrationGrant(userProfile.id, grantId);
    return ok({ revoked: true });
  } catch (error) {
    return handleApiError(error);
  }
}
