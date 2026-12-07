import { archivedHouseholdResponse } from "@/server/api/archived-household";
import { NextRequest } from "next/server";
import { handleApiError, ok } from "@/server/api/http";
import { getCurrentUser } from "@/server/auth/current-user";
import { listRecurringPaymentsSchema } from "@/server/schemas/households";
import { listHouseholdRecurringPayments } from "@/server/services/recurring-payments";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    const { userProfile } = await getCurrentUser();
    const input = listRecurringPaymentsSchema.parse(
      Object.fromEntries(request.nextUrl.searchParams.entries()),
    );
    const result = await listHouseholdRecurringPayments(
      userProfile.id,
      input.householdId,
      input.monthKey,
    );
    return ok(result);
  } catch (error) {
    return handleApiError(error);
  }
}

export const POST = archivedHouseholdResponse;
