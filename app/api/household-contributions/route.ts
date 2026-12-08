import type { NextRequest } from "next/server";
import { created, handleApiError, ok } from "@/server/api/http";
import { getCurrentUser } from "@/server/auth/current-user";
import { createHouseholdContributionSchema, householdMonthSchema } from "@/server/schemas/household-contributions";
import { getHouseholdContributionWorkspace, registerHouseholdContribution } from "@/server/services/household-contributions";
import { getPrimaryHousehold } from "@/server/services/workspace";

async function getWorkspace() {
  const { userProfile } = await getCurrentUser();
  const household = await getPrimaryHousehold(userProfile.id);
  return { userProfileId: userProfile.id, householdId: household.id };
}

export async function GET(request: NextRequest) {
  try {
    const workspace = await getWorkspace();
    const monthKey = householdMonthSchema.parse(request.nextUrl.searchParams.get("month"));
    return ok(await getHouseholdContributionWorkspace(workspace, monthKey));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const workspace = await getWorkspace();
    const { requestId, contribution } = createHouseholdContributionSchema.parse(await request.json());
    return created(await registerHouseholdContribution(workspace, requestId, contribution));
  } catch (error) {
    return handleApiError(error);
  }
}
