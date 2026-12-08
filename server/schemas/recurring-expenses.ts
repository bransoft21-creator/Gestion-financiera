import { CurrencyCode, RecurrenceFrequency } from "@prisma/client";
import { z } from "zod";
import { transactionDateFromInput } from "@/lib/dates";
import { moneySchema } from "@/lib/money";

const currencyValues = Object.values(CurrencyCode) as [CurrencyCode, ...CurrencyCode[]];
const frequencyValues = Object.values(RecurrenceFrequency) as [
  RecurrenceFrequency,
  ...RecurrenceFrequency[],
];

export const listRecurringExpensesSchema = z.object({
  householdId: z.string().min(1),
  isActive: z.coerce.boolean().optional(),
});

const createRecurringExpenseBaseSchema = z.object({
  householdId: z.string().min(1),
  accountId: z.string().min(1).optional(),
  categoryId: z.string().min(1).optional(),
  name: z.string().trim().min(2).max(100),
  currency: z.enum(currencyValues).default(CurrencyCode.ARS),
  amount: moneySchema(),
  frequency: z.enum(frequencyValues),
  nextDueDate: z.preprocess(transactionDateFromInput, z.date()),
  endDate: z.preprocess(transactionDateFromInput, z.date()).optional(),
  notes: z.string().trim().max(1000).optional(),
});

export const createRecurringExpenseSchema = createRecurringExpenseBaseSchema.superRefine((data, ctx) => {
  if (data.endDate && data.endDate <= data.nextDueDate) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "La fecha de fin debe ser posterior al próximo vencimiento.",
      path: ["endDate"],
    });
  }
});

export const updateRecurringExpenseSchema = createRecurringExpenseBaseSchema.partial().extend({
  householdId: z.string().min(1),
  accountId: z.string().min(1).nullable().optional(),
  categoryId: z.string().min(1).nullable().optional(),
  endDate: z.preprocess(transactionDateFromInput, z.date()).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  isActive: z.boolean().optional(),
});

export const toggleRecurringExpenseSchema = z.object({
  householdId: z.string().min(1),
  isActive: z.boolean(),
});

export const payRecurringExpenseSchema = z.object({
  householdId: z.string().min(1),
  accountId: z.string().min(1),
  finalAmount: moneySchema().optional(),
  billedPeriod: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
  expectedDueDate: z.iso.datetime({ offset: true }).optional(),
  occurredAt: z.string().datetime({ offset: true }),
});

export type ListRecurringExpensesInput = z.infer<typeof listRecurringExpensesSchema>;
export type CreateRecurringExpenseInput = z.infer<typeof createRecurringExpenseSchema>;
export type UpdateRecurringExpenseInput = z.infer<typeof updateRecurringExpenseSchema>;
export type ToggleRecurringExpenseInput = z.infer<typeof toggleRecurringExpenseSchema>;
export type PayRecurringExpenseInput = z.infer<typeof payRecurringExpenseSchema>;
