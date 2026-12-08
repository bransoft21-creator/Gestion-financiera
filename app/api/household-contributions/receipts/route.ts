import type { NextRequest } from "next/server";
import { handleApiError, ok } from "@/server/api/http";
import { getCurrentUser } from "@/server/auth/current-user";
import { householdMonthSchema } from "@/server/schemas/household-contributions";
import { findHouseholdReceipts } from "@/server/services/household-contributions";
import { getPrimaryHousehold } from "@/server/services/workspace";

export async function GET(request: NextRequest) {
  try {
    const { userProfile } = await getCurrentUser();
    const household = await getPrimaryHousehold(userProfile.id);
    const month = householdMonthSchema.parse(request.nextUrl.searchParams.get("month"));
    const search = (request.nextUrl.searchParams.get("search") ?? "").trim().slice(0, 100);
    return ok(await findHouseholdReceipts({ userProfileId: userProfile.id, householdId: household.id }, search, month));
  } catch (error) {
    return handleApiError(error);
  }
}
