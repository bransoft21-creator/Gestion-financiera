import { z } from "zod";
import { transactionDateFromInput } from "@/lib/dates";
import { moneySchema } from "@/lib/money";

export const householdMonthSchema = z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/, "Elegí un mes válido.");

const base = z.object({
  monthKey: householdMonthSchema,
  contributor: z.string().trim().min(1, "Ingresá quién hizo el aporte.").max(100),
  notes: z.string().trim().max(1000).optional(),
});

const cashFields = {
  amount: moneySchema(),
  currency: z.enum(["ARS", "USD"]),
  receivedAt: z.iso.date().transform((date) => transactionDateFromInput(date)!),
};

const targetFields = { targetExpenseId: z.string().min(1).nullable() };
export const householdContributionSchema = z.discriminatedUnion("source", [
  base.extend({ source: z.literal("new"), ...cashFields, ...targetFields, accountId: z.string().min(1) }),
  base.extend({ source: z.literal("linked"), ...targetFields, receiptId: z.string().min(1) }),
  base.extend({
    source: z.literal("direct"), ...cashFields,
    directCategoryId: z.string().min(1),
    directDescription: z.string().trim().min(1).max(160),
  }),
]);

export const createHouseholdContributionSchema = z.object({
  requestId: z.uuid(),
  contribution: householdContributionSchema,
});

export const voidHouseholdContributionSchema = z.object({
  receiptAction: z.enum(["keep", "reverse"]),
});

export type HouseholdContributionInput = z.infer<typeof householdContributionSchema>;
