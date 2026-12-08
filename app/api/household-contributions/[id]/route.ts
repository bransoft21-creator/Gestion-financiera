import { handleApiError, noContent, ok } from "@/server/api/http";
import { getCurrentUser } from "@/server/auth/current-user";
import { householdContributionSchema, voidHouseholdContributionSchema } from "@/server/schemas/household-contributions";
import { editHouseholdContribution, voidHouseholdContribution } from "@/server/services/household-contributions";
import { getPrimaryHousehold } from "@/server/services/workspace";

type Context = { params: Promise<{ id: string }> };

async function getWorkspace() {
  const { userProfile } = await getCurrentUser();
  const household = await getPrimaryHousehold(userProfile.id);
  return { userProfileId: userProfile.id, householdId: household.id };
}

export async function PATCH(request: Request, { params }: Context) {
  try {
    const workspace = await getWorkspace();
    const { id } = await params;
    const input = householdContributionSchema.parse(await request.json());
    return ok(await editHouseholdContribution(workspace, id, input));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(request: Request, { params }: Context) {
  try {
    const workspace = await getWorkspace();
    const { id } = await params;
    const { receiptAction } = voidHouseholdContributionSchema.parse(await request.json());
    await voidHouseholdContribution(workspace, id, receiptAction);
    return noContent();
  } catch (error) {
    return handleApiError(error);
  }
}
