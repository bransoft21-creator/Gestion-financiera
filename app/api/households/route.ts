import { archivedHouseholdResponse } from "@/server/api/archived-household";
import { handleApiError, ok } from "@/server/api/http";
import { getCurrentUser } from "@/server/auth/current-user";
import { listHouseholds } from "@/server/services/households";

export const runtime = "nodejs";

export async function GET() {
  try {
    const { userProfile } = await getCurrentUser();
    const households = await listHouseholds(userProfile.id);

    return ok(households);
  } catch (error) {
    return handleApiError(error);
  }
}

export const POST = archivedHouseholdResponse;
