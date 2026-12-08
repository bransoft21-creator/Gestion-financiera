import { type CurrencyCode, DebtStatus, DebtType, Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { ApiError, NotFoundError } from "../api/errors";
import type { CreateDebtInput, ListDebtsInput, UpdateDebtInput } from "../schemas/debts";
import { traceFinancialSource } from "./financial-debug";
import { assertHouseholdAccess } from "./households";

type DebtRecord = Prisma.DebtGetPayload<Record<string, never>>;
type NormalizedDebtState = {
  status?: DebtStatus;
  outstandingAmount?: number;
};

function serializeDebt(debt: DebtRecord) {
  const original = Number(debt.originalAmount);
  const outstanding = Number(debt.outstandingAmount);
  const paid = Math.max(original - outstanding, 0);
  const paidPercent = original > 0 ? Math.min((paid / original) * 100, 100) : 0;

  return {
    id: debt.id,
    householdId: debt.householdId,
    accountId: debt.accountId,
    name: debt.name,
    lender: debt.lender,
    type: debt.type,
    status: debt.status,
    currency: debt.currency,
    originalAmount: original,
    outstandingAmount: outstanding,
    minimumPayment: debt.minimumPayment != null ? Number(debt.minimumPayment) : null,
    interestRate: debt.interestRate != null ? Number(debt.interestRate) : null,
    nextDueDate: debt.nextDueDate?.toISOString() ?? null,
    dueDay: debt.dueDay,
    notes: debt.notes,
    paidPercent,
    createdAt: debt.createdAt.toISOString(),
    updatedAt: debt.updatedAt.toISOString(),
  };
}

export async function listDebts(userProfileId: string, input: ListDebtsInput) {
  await assertHouseholdAccess(userProfileId, input.householdId);

  const debts = await prisma.debt.findMany({
    where: {
      householdId: input.householdId,
      deletedAt: null,
      ...(input.status
        ? { status: input.status }
        : {
            status: { in: [DebtStatus.ACTIVE, DebtStatus.PAUSED, DebtStatus.DEFAULTED] },
            outstandingAmount: { gt: 0 },
          }),
    },
    orderBy: [{ status: "asc" }, { nextDueDate: "asc" }, { name: "asc" }],
  });

  const outstandingByCurrency: Partial<Record<CurrencyCode, number>> = {};
  for (const debt of debts) {
    const amount = Number(debt.outstandingAmount);
    if (isCurrentLiability(debt.status, amount)) {
      outstandingByCurrency[debt.currency] = (outstandingByCurrency[debt.currency] ?? 0) + amount;
    }
  }
  traceFinancialSource({
    endpoint: "/api/debts",
    householdId: input.householdId,
    source: "listDebts.outstandingByCurrency",
    computed: { ...outstandingByCurrency },
    debts,
  });

  return { debts: debts.map(serializeDebt), outstandingByCurrency };
}

export async function createDebt(userProfileId: string, input: CreateDebtInput, db: Prisma.TransactionClient = prisma) {
  await assertHouseholdAccess(userProfileId, input.householdId, db);

  // Debt.CREDIT_CARD records are managed automatically by syncLegacyCreditCards().
  // Manual creation would duplicate the liability already tracked via Account.currentBalance,
  // breaking the deduplication in computeRealLiabilitySummary(). Use a CC Account instead.
  if (input.type === DebtType.CREDIT_CARD) {
    throw new ApiError(400, "Las deudas de tarjeta de crédito se gestionan automáticamente. Usá una cuenta de tipo Tarjeta de crédito.");
  }

  const debtState = normalizeDebtState(undefined, input.outstandingAmount);

  if (input.accountId) {
    const account = await db.account.findFirst({
      where: {
        id: input.accountId, householdId: input.householdId, currency: input.currency,
        isArchived: false, deletedAt: null,
      },
      select: { id: true },
    });
    if (!account) throw new ApiError(400, "La cuenta debe estar activa y usar la moneda de la deuda.");
  }
  const debt = await db.debt.create({
    data: {
      householdId: input.householdId,
      createdById: userProfileId,
      accountId: input.accountId,
      name: input.name,
      lender: input.lender,
      type: input.type,
      currency: input.currency,
      originalAmount: input.originalAmount,
      outstandingAmount: debtState.outstandingAmount ?? input.outstandingAmount,
      status: debtState.status ?? DebtStatus.ACTIVE,
      minimumPayment: input.minimumPayment,
      interestRate: input.interestRate,
      nextDueDate: input.nextDueDate,
      dueDay: input.dueDay,
      notes: input.notes,
    },
  });

  return serializeDebt(debt);
}

export async function updateDebt(
  userProfileId: string,
  debtId: string,
  input: UpdateDebtInput,
) {
  await assertDebtAccess(userProfileId, debtId, input.householdId);
  const debtState: NormalizedDebtState =
    input.outstandingAmount !== undefined || input.status !== undefined
      ? normalizeDebtState(input.status, input.outstandingAmount)
      : {};

  const debt = await prisma.debt.update({
    where: { id: debtId },
    data: {
      accountId: input.accountId,
      name: input.name,
      lender: input.lender,
      type: input.type,
      ...(debtState.status !== undefined ? { status: debtState.status } : {}),
      currency: input.currency,
      originalAmount: input.originalAmount,
      ...(debtState.outstandingAmount !== undefined
        ? { outstandingAmount: debtState.outstandingAmount }
        : {}),
      minimumPayment: input.minimumPayment,
      interestRate: input.interestRate,
      nextDueDate: input.nextDueDate,
      dueDay: input.dueDay,
      notes: input.notes,
    },
  });

  return serializeDebt(debt);
}

export async function deleteDebt(
  userProfileId: string,
  debtId: string,
  householdId: string,
) {
  await assertDebtAccess(userProfileId, debtId, householdId);

  return prisma.debt.update({
    where: { id: debtId },
    data: { deletedAt: new Date() },
  });
}

function normalizeDebtState(
  status: DebtStatus | undefined,
  outstandingAmount: Prisma.Decimal | number | undefined,
): NormalizedDebtState {
  if (outstandingAmount === undefined) {
    return { status };
  }

  const amount = Math.max(Number(outstandingAmount), 0);

  if (amount === 0) {
    return {
      outstandingAmount: 0,
      status: DebtStatus.PAID,
    };
  }

  if (status === DebtStatus.PAID || status === DebtStatus.CANCELED) {
    return {
      outstandingAmount: amount,
      status: DebtStatus.ACTIVE,
    };
  }

  return {
    outstandingAmount: amount,
    status,
  };
}

function isCurrentLiability(status: DebtStatus, outstandingAmount: number) {
  const currentStatuses = [DebtStatus.ACTIVE, DebtStatus.PAUSED, DebtStatus.DEFAULTED];

  return (
    outstandingAmount > 0 &&
    currentStatuses.some((currentStatus) => currentStatus === status)
  );
}

async function assertDebtAccess(
  userProfileId: string,
  debtId: string,
  householdId: string,
) {
  await assertHouseholdAccess(userProfileId, householdId);

  const debt = await prisma.debt.findFirst({
    where: { id: debtId, householdId, deletedAt: null },
    select: { id: true },
  });

  if (!debt) {
    throw new NotFoundError("Debt not found");
  }

  return debt;
}
