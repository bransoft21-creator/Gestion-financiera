import { TransactionStatus, TransactionType, type Prisma } from "@prisma/client";
import { toFiniteNumber } from "./financial-ledger";

export const confirmedTransactionWhere = {
  deletedAt: null,
  status: TransactionStatus.CONFIRMED,
} satisfies Prisma.TransactionWhereInput;

export const excludingHouseholdReceipts = {
  householdContributions: { none: {} },
} satisfies Prisma.TransactionWhereInput;

export function getConsumptionAmount(transaction: {
  amount: Prisma.Decimal | number;
  isHouseholdPayment: boolean;
  userShareAmount: Prisma.Decimal | number | null;
}) {
  return toFiniteNumber(
    transaction.isHouseholdPayment && transaction.userShareAmount !== null
      ? transaction.userShareAmount
      : transaction.amount,
  );
}

export function isConsumption(transaction: { type: TransactionType }) {
  return transaction.type === TransactionType.EXPENSE;
}
