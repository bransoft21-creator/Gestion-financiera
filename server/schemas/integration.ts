import { z } from "zod";
import { moneySchema } from "@/lib/money";
import { expenseScopes } from "@/lib/expense-scope";

export const integrationScopes = [
  "accounts.read", "expenses.read", "expenses.create", "expenses.update",
  "expenses.delete", "expenses.restore", "debts.create",
] as const;

const id = z.string().min(1).max(100);
const currency = z.enum(["ARS", "USD"]);
const date = z.iso.date();
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const mutation = { operationId: z.uuid() };
const confirmation = { phase: z.enum(["preview", "confirm"]) };

export const grantSchema = z.object({
  householdId: id,
  scopes: z.array(z.enum(integrationScopes)).min(1).max(integrationScopes.length),
});

export const integrationCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("accounts.read"), currency: currency.optional(), includeArchived: z.boolean().optional() }),
  z.strictObject({
    action: z.literal("expenses.read"),
    transactionId: id.optional(),
    accountId: id.optional(),
    categoryId: id.optional(),
    currency: currency.optional(),
    amount: moneySchema().optional(),
    search: z.string().trim().max(100).optional(),
    period: month.optional(),
    from: date.optional(),
    to: date.optional(),
    scope: z.enum(expenseScopes).optional(),
  }),
  z.strictObject({
    action: z.literal("expenses.create"), ...mutation,
    accountId: id, categoryId: id.optional(), currency, amount: moneySchema(), occurredAt: date,
    description: z.string().trim().min(1).max(160),
  }),
  z.strictObject({
    action: z.literal("expenses.update"), ...mutation, ...confirmation,
    transactionId: id, amount: moneySchema(),
  }),
  z.strictObject({ action: z.literal("expenses.delete"), ...mutation, ...confirmation, transactionId: id }),
  z.strictObject({ action: z.literal("expenses.restore"), ...mutation, ...confirmation, transactionId: id }),
  z.strictObject({
    action: z.literal("debts.create"), ...mutation,
    name: z.string().trim().min(2).max(100),
    type: z.enum(["LOAN", "INSTALLMENT", "OTHER"]), currency,
    originalAmount: moneySchema(), outstandingAmount: moneySchema({ allowZero: true }),
  }),
]);

export const integrationBatchSchema = z.object({
  operations: z.array(z.unknown()).min(1).max(10),
});

export type IntegrationScope = typeof integrationScopes[number];
export type IntegrationCommand = z.infer<typeof integrationCommandSchema>;
