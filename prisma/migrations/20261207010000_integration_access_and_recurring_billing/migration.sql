-- AlterTable
ALTER TABLE "RecurringExpenseOccurrence" ADD COLUMN     "billedPeriod" TEXT;

-- CreateTable
CREATE TABLE "IntegrationGrant" (
    "id" TEXT NOT NULL,
    "userProfileId" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "scopes" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "IntegrationGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntegrationOperation" (
    "userProfileId" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "resourceId" TEXT,
    "resourceVersion" TIMESTAMP(3),
    "previewGrantId" TEXT,
    "previewUntil" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "IntegrationOperation_pkey" PRIMARY KEY ("userProfileId","householdId","operationId")
);

-- CreateIndex
CREATE UNIQUE INDEX "IntegrationGrant_tokenHash_key" ON "IntegrationGrant"("tokenHash");

-- CreateIndex
CREATE INDEX "IntegrationGrant_userProfileId_householdId_idx" ON "IntegrationGrant"("userProfileId", "householdId");

-- AddForeignKey
ALTER TABLE "IntegrationGrant" ADD CONSTRAINT "IntegrationGrant_userProfileId_fkey" FOREIGN KEY ("userProfileId") REFERENCES "UserProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationGrant" ADD CONSTRAINT "IntegrationGrant_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationOperation" ADD CONSTRAINT "IntegrationOperation_userProfileId_fkey" FOREIGN KEY ("userProfileId") REFERENCES "UserProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationOperation" ADD CONSTRAINT "IntegrationOperation_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Integration credentials and operation receipts are accessible only through Meridian.
ALTER TABLE "IntegrationGrant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "IntegrationOperation" ENABLE ROW LEVEL SECURITY;
