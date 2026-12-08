import type { RecurrenceFrequency } from "@prisma/client";

const monthlyMultiplier: Record<RecurrenceFrequency, number> = {
  WEEKLY: 52 / 12,
  BIWEEKLY: 26 / 12,
  MONTHLY: 1,
  QUARTERLY: 1 / 3,
  YEARLY: 1 / 12,
};

export function monthlyRecurringAmount(amount: number, frequency: RecurrenceFrequency) {
  return amount * monthlyMultiplier[frequency];
}
