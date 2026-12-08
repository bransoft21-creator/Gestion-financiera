import { argentinaMonthKey } from "@/lib/dates";
import { getCurrentUser } from "@/server/auth/current-user";
import { householdMonthSchema } from "@/server/schemas/household-contributions";
import { getHouseholdContributionWorkspace } from "@/server/services/household-contributions";
import { getPrimaryHousehold } from "@/server/services/workspace";
import { HouseholdContributionsClient } from "@/components/household-contributions/household-contributions-client";

export default async function HomeCostsPage({ searchParams }: {
  searchParams: Promise<{ month?: string; new?: string }>;
}) {
  const { month, new: newContribution } = await searchParams;
  const monthKey = householdMonthSchema.safeParse(month).data ?? argentinaMonthKey(new Date());
  const { userProfile } = await getCurrentUser();
  const household = await getPrimaryHousehold(userProfile.id);
  const workspace = await getHouseholdContributionWorkspace({ userProfileId: userProfile.id, householdId: household.id }, monthKey);
  return (
    <HouseholdContributionsClient
      key={monthKey}
      initialWorkspace={workspace}
      defaultCurrency={household.defaultCurrency}
      startOpen={newContribution === "1"}
    />
  );
}
