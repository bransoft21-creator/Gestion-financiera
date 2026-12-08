-- CreateTable
CREATE TABLE "HouseholdContribution" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "monthKey" TEXT NOT NULL,
    "contributor" TEXT NOT NULL,
    "notes" TEXT,
    "amount" DECIMAL(18,2) NOT NULL,
    "currency" "CurrencyCode" NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "receiptId" TEXT,
    "createdReceipt" BOOLEAN NOT NULL DEFAULT false,
    "targetExpenseId" TEXT,
    "directCategoryId" TEXT,
    "directDescription" TEXT,
    "voidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HouseholdContribution_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HouseholdContribution_householdId_createdById_monthKey_void_idx" ON "HouseholdContribution"("householdId", "createdById", "monthKey", "voidedAt");

-- CreateIndex
CREATE INDEX "HouseholdContribution_receiptId_idx" ON "HouseholdContribution"("receiptId");

-- CreateIndex
CREATE INDEX "HouseholdContribution_targetExpenseId_idx" ON "HouseholdContribution"("targetExpenseId");

-- CreateIndex
CREATE INDEX "HouseholdContribution_directCategoryId_idx" ON "HouseholdContribution"("directCategoryId");

-- AddForeignKey
ALTER TABLE "HouseholdContribution" ADD CONSTRAINT "HouseholdContribution_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HouseholdContribution" ADD CONSTRAINT "HouseholdContribution_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "UserProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HouseholdContribution" ADD CONSTRAINT "HouseholdContribution_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "Transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HouseholdContribution" ADD CONSTRAINT "HouseholdContribution_targetExpenseId_fkey" FOREIGN KEY ("targetExpenseId") REFERENCES "Transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HouseholdContribution" ADD CONSTRAINT "HouseholdContribution_directCategoryId_fkey" FOREIGN KEY ("directCategoryId") REFERENCES "Category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "HouseholdContribution"
  ADD CONSTRAINT "HouseholdContribution_positive_amount" CHECK ("amount" > 0),
  ADD CONSTRAINT "HouseholdContribution_month_key" CHECK ("monthKey" ~ '^[1-9][0-9]{3}-(0[1-9]|1[0-2])$'),
  ADD CONSTRAINT "HouseholdContribution_source" CHECK (
    ("receiptId" IS NOT NULL AND "directCategoryId" IS NULL AND "directDescription" IS NULL)
    OR
    ("receiptId" IS NULL AND "directCategoryId" IS NOT NULL AND "directDescription" IS NOT NULL
      AND "targetExpenseId" IS NULL AND NOT "createdReceipt")
  );

CREATE UNIQUE INDEX "HouseholdContribution_active_receipt_key"
  ON "HouseholdContribution"("receiptId")
  WHERE "receiptId" IS NOT NULL AND "voidedAt" IS NULL;

ALTER TABLE "HouseholdContribution" ENABLE ROW LEVEL SECURITY;
