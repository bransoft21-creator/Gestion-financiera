import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/server/auth/current-user";
import { isIntegrationEnabled } from "@/server/services/integration";
import { TrinityAccess } from "./trinity-access";

export default async function TrinitySettingsPage() {
  if (!isIntegrationEnabled()) notFound();
  const { userProfile } = await getCurrentUser();
  const households = await prisma.household.findMany({
    where: {
      kind: "PERSONAL", deletedAt: null, createdById: userProfile.id,
      members: { some: { userProfileId: userProfile.id, role: "OWNER", status: "ACTIVE", deletedAt: null } },
    },
    select: { id: true, name: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  return <TrinityAccess households={households} />;
}
