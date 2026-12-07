import { archivedHouseholdResponse } from "@/server/api/archived-household";
import { NextRequest } from "next/server";
import { handleApiError, ok } from "@/server/api/http";
import { getCurrentUser } from "@/server/auth/current-user";
import { listExternalParticipants } from "@/server/services/households";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    const { userProfile } = await getCurrentUser();
    const householdId = request.nextUrl.searchParams.get("householdId") ?? "";
    const participants = await listExternalParticipants(userProfile.id, householdId);
    return ok(participants);
  } catch (error) {
    return handleApiError(error);
  }
}

export const POST = archivedHouseholdResponse;
