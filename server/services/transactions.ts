import { AccountType, CardStatementStatus, type CurrencyCode, DebtStatus, DebtType, HouseholdKind, HouseholdMemberStatus, Prisma, TransactionStatus, TransactionType } from "@prisma/client";
import { argentinaMonthKey, nextArgentinaDayStart } from "@/lib/dates";
import { getExpenseCategoryScopes, type ExpenseScope } from "@/lib/expense-scope";
import { prisma } from "../../lib/prisma";
import { ApiError, FieldApiError, ForbiddenError, NotFoundError } from "../api/errors";
import type {
  CreateTransactionInput,
  ListTransactionsInput,
  UpdateTransactionInput,
} from "../schemas/transactions";
import {
  applyBalanceDeltas,
  applyLinkedEntityEffects,
  computeTransactionBalanceDeltas,
  computeTransactionLinkedEntityEffects,
  reverseBalanceDeltas,
  reduceLegacyLinkedCreditCardDebt,
  reverseLinkedEntityEffects,
  getDebtPaymentAmountError,
  toFiniteNumber,
} from "./financial-ledger";
import { excludingHouseholdReceipts } from "./consumption";
import { assertHouseholdAccess } from "./households";

// ---------------------------------------------------------------------------
// Public service functions
// ---------------------------------------------------------------------------

export async function createTransaction(
  userProfileId: string,
  input: CreateTransactionInput,
  db?: Prisma.TransactionClient,
) {
  await assertHouseholdAccess(userProfileId, input.householdId, db);

  if (input.clientRequestId) {
    const existing = await (db ?? prisma).transaction.findUnique({
      where: { clientRequestId: input.clientRequestId },
      include: transactionInclude,
    });

    if (existing) {
      if (existing.createdById !== userProfileId || existing.householdId !== input.householdId) {
        throw new ForbiddenError("clientRequestId belongs to another workspace");
      }

      return existing;
    }
  }

  if (input.sharedHouseholdId !== undefined || input.splitConfig !== undefined) {
    throw new ApiError(410, "La gestión de hogares compartidos está archivada.");
  }

  // Cross-field business rules (schema covers the simple cases; service covers
  // the merged-state cases that need current DB values in update/delete).
  if ((input.type === TransactionType.TRANSFER || input.type === TransactionType.CARD_PAYMENT) && !input.transferAccountId) {
    throw new ApiError(400, "transferAccountId es requerido para este movimiento");
  }
  if (input.transferAccountId && input.accountId === input.transferAccountId) {
    throw new ApiError(400, "La cuenta destino no puede ser igual a la cuenta origen");
  }
  if (input.type === TransactionType.DEBT_PAYMENT && !input.debtId) {
    throw new ApiError(400, "debtId es requerido para pagos de deuda");
  }
  if (input.type === TransactionType.GOAL_CONTRIBUTION && !input.goalId) {
    throw new ApiError(400, "goalId es requerido para contribuciones a meta");
  }

  await assertTransactionReferencesBelongToHousehold(input.householdId, input, db);

  const create = async (tx: Prisma.TransactionClient) => {
    if (input.type === TransactionType.DEBT_PAYMENT) {
      await assertDebtPaymentAllowed(tx, input);
    }

    const accounts = await validatePostingAccounts(tx, input.householdId, input);
    const resolvedType = input.type === TransactionType.TRANSFER && accounts.destination?.type === AccountType.CREDIT_CARD
      ? TransactionType.CARD_PAYMENT
      : input.type;

    const transaction = await tx.transaction.create({
      data: {
        householdId: input.householdId,
        createdById: userProfileId,
        accountId: input.accountId,
        transferAccountId: input.transferAccountId,
        categoryId: input.categoryId,
        goalId: input.goalId,
        debtId: input.debtId,
        investmentTransactionId: input.investmentTransactionId,
        clientRequestId: input.clientRequestId,
        type: resolvedType,
        status: input.status,
        currency: input.currency,
        amount: input.amount,
        transferAmount: input.transferAmount,
        description: input.description,
        notes: input.notes,
        expenseType: input.expenseType,
        origin: input.origin,
        paymentMethod: input.paymentMethod,
        isInstallment: input.isInstallment,
        installmentNumber: input.installmentNumber,
        totalInstallments: input.totalInstallments,
        isRecurring: input.isRecurring,
        occurredAt: input.occurredAt,
      },
      include: transactionInclude,
    });

    await applyBalanceDeltas(
      tx,
      computeTransactionBalanceDeltas({
        type: transaction.type,
        status: transaction.status,
        accountId: transaction.accountId,
        transferAccountId: transaction.transferAccountId,
        amount: transaction.amount,
        transferAmount: transaction.transferAmount,
      }),
    );

    await applyLinkedEntityEffects(
      tx,
      computeTransactionLinkedEntityEffects({
        type: transaction.type,
        status: transaction.status,
        debtId: transaction.debtId,
        goalId: transaction.goalId,
        amount: transaction.amount,
      }),
    );

    await applyAccountLinkedDebtCharge(tx, transaction.accountId, transaction.type, transaction.status, transaction.amount, 1);

    if (
      transaction.type === TransactionType.CARD_PAYMENT &&
      transaction.transferAccountId &&
      transaction.status === TransactionStatus.CONFIRMED
    ) {
      await applyCardStatementPaymentFromTransfer(tx, {
        ccAccountId: transaction.transferAccountId,
        householdId: transaction.householdId,
        sourceAccountId: transaction.accountId,
        transactionId: transaction.id,
        currency: transaction.currency,
        amount: toFiniteNumber(transaction.amount),
        now: transaction.occurredAt,
      });
      await reduceLegacyLinkedCreditCardDebt(tx, {
        accountId: transaction.transferAccountId,
        amount: toFiniteNumber(transaction.amount),
      });
    }

    // When the user marks a transaction as recurring and it has a category,
    // auto-create a RecurringExpenseOccurrence so the recurring expense is
    // excluded from upcomingObligations in the dashboard. This prevents the
    // double-counting bug where a manually-entered payment still shows as an
    // upcoming obligation because no occurrence record was created.
    if (
      transaction.type === TransactionType.EXPENSE &&
      transaction.status === TransactionStatus.CONFIRMED &&
      input.isRecurring &&
      transaction.categoryId
    ) {
      await autoLinkRecurringOccurrence(tx, {
        householdId: transaction.householdId,
        categoryId: transaction.categoryId,
        transactionId: transaction.id,
        amount: toFiniteNumber(transaction.amount),
        occurredAt: transaction.occurredAt,
      });
    }

    return transaction;
  };
  if (db) return create(db);

  try {
    return await prisma.$transaction(create);
  } catch (error) {
    if (
      input.clientRequestId &&
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      const existing = await prisma.transaction.findUnique({
        where: { clientRequestId: input.clientRequestId },
        include: transactionInclude,
      });

      if (existing && existing.createdById === userProfileId && existing.householdId === input.householdId) {
        return existing;
      }
    }

    throw error;
  }
}

export async function listTransactions(
  userProfileId: string,
  input: ListTransactionsInput,
) {
  await assertHouseholdAccess(userProfileId, input.householdId);

  const where: Prisma.TransactionWhereInput = {
    householdId: input.householdId,
    accountId: input.accountId,
    currency: input.currency,
    amount: input.amount,
    categoryId: await getCategoryFilter(input.householdId, input.categoryId, input.scope),
    type: input.scope ? TransactionType.EXPENSE : input.type,
    ...(input.type === TransactionType.INCOME ? excludingHouseholdReceipts : {}),
    status: input.status ?? { not: TransactionStatus.CANCELED },
    expenseType: input.expenseType,
    paymentMethod: input.paymentMethod,
    deletedAt: null,
    occurredAt: {
      gte: input.from,
      lt: input.to ? nextArgentinaDayStart(input.to) : undefined,
    },
    ...(input.search
      ? {
          OR: [
            { description: { contains: input.search, mode: "insensitive" } },
            { notes: { contains: input.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };

  const INCOME_TYPES = new Set(["INCOME", "PERSONAL_LOAN_RETURN"]);
  const EXPENSE_TYPES = new Set(["EXPENSE", "DEBT_PAYMENT", "GOAL_CONTRIBUTION", "INVESTMENT"]);

  const [items, groupedTotals, receiptCount] = await Promise.all([
    prisma.transaction.findMany({
      where,
      include: transactionInclude,
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    }),
    // Aggregate period totals only on first page — cursor pages skip this to save a query.
    input.cursor
      ? Promise.resolve(null)
      : prisma.transaction.groupBy({
          by: ["type", "currency"],
          where: { ...where, ...excludingHouseholdReceipts },
          _sum: { amount: true },
          _count: { id: true },
        }),
    input.cursor || (input.type && input.type !== TransactionType.ADJUSTMENT) || input.scope
      ? Promise.resolve(0)
      : prisma.transaction.count({ where: { ...where, householdContributions: { some: {} } } }),
  ]);

  const hasMore = items.length > input.limit;
  const data = hasMore ? items.slice(0, input.limit) : items;

  type CurrencyTotals = { income: number; expenses: number };
  let totals: { byCurrency: Record<string, CurrencyTotals>; count: number } | null = null;
  if (groupedTotals) {
    let count = receiptCount;
    const byCurrency: Record<string, CurrencyTotals> = {};
    for (const row of groupedTotals) {
      count += row._count.id;
      const amount = Number(row._sum.amount ?? 0);
      const cur = row.currency as string;
      if (!byCurrency[cur]) byCurrency[cur] = { income: 0, expenses: 0 };
      if (INCOME_TYPES.has(row.type)) byCurrency[cur].income += amount;
      else if (EXPENSE_TYPES.has(row.type)) byCurrency[cur].expenses += amount;
    }
    totals = { byCurrency, count };
  }

  return {
    data,
    hasMore,
    nextCursor: hasMore ? (data[data.length - 1]?.id ?? null) : null,
    totals,
  };
}

export async function updateTransaction(
  userProfileId: string,
  transactionId: string,
  input: UpdateTransactionInput,
  db?: Prisma.TransactionClient,
  manageHouseholdReceipt = false,
) {
  await assertHouseholdAccess(userProfileId, input.householdId, db);
  if (input.sharedHouseholdId !== undefined || input.splitConfig !== undefined) {
    throw new ApiError(410, "La gestión de hogares compartidos está archivada.");
  }
  await assertTransactionReferencesBelongToHousehold(input.householdId, input, db);

  const update = async (tx: Prisma.TransactionClient) => {
    await lockTransaction(tx, input.householdId, transactionId);
    const current = await tx.transaction.findFirst({
      where: { id: transactionId, householdId: input.householdId, deletedAt: null },
      include: {
        sharedTransaction: { select: { id: true, householdId: true } },
      },
    });

    if (!current) throw new NotFoundError("Transaction not found");
    await assertTransactionCanBeChanged(tx, transactionId, manageHouseholdReceipt);
    if (current.type === TransactionType.CARD_PAYMENT) {
      throw new ApiError(409, "Revisá este pago desde el resumen de la tarjeta.");
    }

    // Compute the fully-merged final state for cross-field validation.
    const newType = input.type ?? current.type;
    const newAccountId = input.accountId ?? current.accountId;
    const newTransferAccountId =
      input.transferAccountId !== undefined ? input.transferAccountId : current.transferAccountId;
    const newDebtId =
      input.debtId !== undefined ? input.debtId : current.debtId;
    const newGoalId =
      input.goalId !== undefined ? input.goalId : current.goalId;

    if ((newType === TransactionType.TRANSFER || newType === TransactionType.CARD_PAYMENT) && !newTransferAccountId) {
      throw new ApiError(400, "transferAccountId es requerido para este movimiento");
    }
    if (newTransferAccountId && newAccountId === newTransferAccountId) {
      throw new ApiError(400, "La cuenta destino no puede ser igual a la cuenta origen");
    }
    if (newType === TransactionType.DEBT_PAYMENT && !newDebtId) {
      throw new ApiError(400, "debtId es requerido para pagos de deuda");
    }
    if (newType === TransactionType.GOAL_CONTRIBUTION && !newGoalId) {
      throw new ApiError(400, "goalId es requerido para contribuciones a meta");
    }

    const accounts = await validatePostingAccounts(tx, input.householdId, {
      type: newType,
      accountId: newAccountId,
      transferAccountId: newTransferAccountId,
      currency: input.currency ?? current.currency,
      amount: input.amount ?? current.amount,
      transferAmount: input.transferAmount ?? current.transferAmount,
    });
    if (newType === TransactionType.CARD_PAYMENT ||
        (newType === TransactionType.TRANSFER && accounts.destination?.type === AccountType.CREDIT_CARD)) {
      throw new ApiError(409, "Registrá el pago desde el resumen de la tarjeta.");
    }

    if (newType === TransactionType.DEBT_PAYMENT) {
      const nextAmount = input.amount ?? current.amount;
      const previousDebtCredit =
        current.type === TransactionType.DEBT_PAYMENT && current.debtId === newDebtId
          ? current.amount
          : 0;

      await assertDebtPaymentAllowed(tx, {
        householdId: input.householdId,
        debtId: newDebtId,
        amount: nextAmount,
        currency: input.currency ?? current.currency,
      }, previousDebtCredit);
    }

    // 1. Revert old balance and side effects.
    await applyBalanceDeltas(
      tx,
      reverseBalanceDeltas(
        computeTransactionBalanceDeltas({
          type: current.type,
          status: current.status,
          accountId: current.accountId,
          transferAccountId: current.transferAccountId,
          amount: current.amount,
          transferAmount: current.transferAmount,
        }),
      ),
    );

    await applyLinkedEntityEffects(
      tx,
      reverseLinkedEntityEffects(
        computeTransactionLinkedEntityEffects({
          type: current.type,
          status: current.status,
          debtId: current.debtId,
          goalId: current.goalId,
          amount: current.amount,
        }),
      ),
    );

    await applyAccountLinkedDebtCharge(tx, current.accountId, current.type, current.status, current.amount, -1);

    // 2. Persist the update.
    const updated = await tx.transaction.update({
      where: { id: transactionId },
      data: {
        accountId: input.accountId,
        transferAccountId: input.transferAccountId,
        categoryId: input.categoryId,
        goalId: input.goalId,
        debtId: input.debtId,
        investmentTransactionId: input.investmentTransactionId,
        type: input.type,
        status: input.status,
        currency: input.currency,
        amount: input.amount,
        transferAmount: input.transferAmount,
        description: input.description,
        notes: input.notes,
        expenseType: input.expenseType,
        origin: input.origin,
        paymentMethod: input.paymentMethod,
        isInstallment: input.isInstallment,
        installmentNumber: input.installmentNumber,
        totalInstallments: input.totalInstallments,
        isRecurring: input.isRecurring,
        occurredAt: input.occurredAt,
      },
      include: transactionInclude,
    });

    // 3. Apply new balance and side effects from the persisted final state.
    await applyBalanceDeltas(
      tx,
      computeTransactionBalanceDeltas({
        type: updated.type,
        status: updated.status,
        accountId: updated.accountId,
        transferAccountId: updated.transferAccountId,
        amount: updated.amount,
        transferAmount: updated.transferAmount,
      }),
    );

    await applyLinkedEntityEffects(
      tx,
      computeTransactionLinkedEntityEffects({
        type: updated.type,
        status: updated.status,
        debtId: updated.debtId,
        goalId: updated.goalId,
        amount: updated.amount,
      }),
    );

    await applyAccountLinkedDebtCharge(tx, updated.accountId, updated.type, updated.status, updated.amount, 1);

    if (current.sharedTransaction) {
      if (updated.type !== TransactionType.EXPENSE || updated.status === TransactionStatus.CANCELED) {
        await removeSharedTransactionForTransaction(tx, transactionId);
        await tx.transaction.update({
          where: { id: updated.id },
          data: { isHouseholdPayment: false, userShareAmount: null },
        });
      } else if (!updated.amount.equals(current.amount)) {
        await syncSharedTransactionAfterUpdate(tx, updated);
      }
    }

    return updated;
  };
  return db ? update(db) : prisma.$transaction(update);
}

// ---------------------------------------------------------------------------
// Recurring expense auto-link
// ---------------------------------------------------------------------------

// When a user manually creates an EXPENSE with isRecurring=true and a category,
// find the matching active RecurringExpense and mark it as paid for the month.
// Matching criteria: same household + category + nextDueDate in the same month.
// Only links the first unmatched RecurringExpense found (prevents double-linking).
async function autoLinkRecurringOccurrence(
  tx: Prisma.TransactionClient,
  input: {
    householdId: string;
    categoryId: string;
    transactionId: string;
    amount: number;
    occurredAt: Date;
  },
): Promise<void> {
  const monthKey = argentinaMonthKey(input.occurredAt);
  const [year, month] = monthKey.split("-").map(Number);
  const monthStart = new Date(Date.UTC(year, month - 1, 1));
  const monthEnd = new Date(Date.UTC(year, month, 1));

  const match = await tx.recurringExpense.findFirst({
    where: {
      householdId: input.householdId,
      categoryId: input.categoryId,
      isActive: true,
      deletedAt: null,
      nextDueDate: { gte: monthStart, lt: monthEnd },
      occurrences: { none: { monthKey, status: "PAID" } },
    },
    select: { id: true, amount: true },
  });

  if (!match) return;

  await tx.recurringExpenseOccurrence.upsert({
    select: { id: true },
    where: { recurringExpenseId_monthKey: { recurringExpenseId: match.id, monthKey } },
    update: { status: "PAID", paidAt: new Date(), transactionId: input.transactionId, finalAmount: input.amount },
    create: {
      recurringExpenseId: match.id,
      monthKey,
      status: "PAID",
      paidAt: new Date(),
      transactionId: input.transactionId,
      finalAmount: input.amount,
    },
  });
}

async function assertDebtPaymentAllowed(
  tx: Prisma.TransactionClient,
  input: { householdId: string; debtId?: string | null; amount?: Prisma.Decimal | number | null; currency: CurrencyCode },
  previousDebtCredit: Prisma.Decimal | number = 0,
) {
  if (!input.debtId) {
    throw new FieldApiError(400, "Revisá los campos marcados.", {
      debtId: "Seleccioná una deuda.",
    });
  }

  if (input.amount == null) {
    throw new FieldApiError(400, "Revisá los campos marcados.", {
      amount: "Ingresá un monto.",
    });
  }

  const debt = await tx.debt.findFirst({
    where: {
      id: input.debtId,
      householdId: input.householdId,
      deletedAt: null,
    },
    select: {
      outstandingAmount: true,
      status: true,
      currency: true,
    },
  });

  if (!debt) {
    throw new FieldApiError(400, "Revisá los campos marcados.", {
      debtId: "La deuda seleccionada no existe.",
    });
  }

  if (debt.currency !== input.currency) {
    throw new FieldApiError(400, "Revisá los campos marcados.", {
      debtId: "La deuda y el pago deben usar la misma moneda.",
    });
  }

  const isEditingExistingPayment = toFiniteNumber(previousDebtCredit) > 0;

  if (debt.status !== "ACTIVE" && !(isEditingExistingPayment && debt.status === "PAID")) {
    throw new FieldApiError(400, "Revisá los campos marcados.", {
      debtId: "Solo se pueden pagar deudas activas.",
    });
  }

  const amount = toFiniteNumber(input.amount);
  const outstanding = toFiniteNumber(debt.outstandingAmount) + toFiniteNumber(previousDebtCredit);
  const amountError = getDebtPaymentAmountError(amount, outstanding);

  if (amountError) {
    throw new FieldApiError(400, "Revisá los campos marcados.", {
      amount: amountError,
    });
  }
}

export async function exportTransactions(
  userProfileId: string,
  input: Omit<ListTransactionsInput, "limit" | "cursor">,
) {
  await assertHouseholdAccess(userProfileId, input.householdId);

  return prisma.transaction.findMany({
    where: {
      householdId: input.householdId,
      accountId: input.accountId,
      categoryId: await getCategoryFilter(input.householdId, input.categoryId, input.scope),
      type: input.scope ? TransactionType.EXPENSE : input.type,
      ...(input.type === TransactionType.INCOME ? excludingHouseholdReceipts : {}),
      status: input.status ?? { not: TransactionStatus.CANCELED },
      expenseType: input.expenseType,
      paymentMethod: input.paymentMethod,
      deletedAt: null,
      occurredAt: {
        gte: input.from,
        lt: input.to ? nextArgentinaDayStart(input.to) : undefined,
      },
      ...(input.search
        ? {
            OR: [
              { description: { contains: input.search, mode: "insensitive" } },
              { notes: { contains: input.search, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    include: transactionInclude,
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
  });
}

async function getCategoryFilter(householdId: string, categoryId?: string, scope?: ExpenseScope) {
  if (!scope) return categoryId;

  const categories = await prisma.category.findMany({
    where: { householdId, type: "EXPENSE", deletedAt: null },
    select: { id: true, name: true, parentId: true },
  });
  const scopes = getExpenseCategoryScopes(categories);
  return { in: [...scopes].filter(([id, value]) => value === scope && (!categoryId || id === categoryId)).map(([id]) => id) };
}

export async function deleteTransaction(
  userProfileId: string,
  transactionId: string,
  householdId: string,
  db?: Prisma.TransactionClient,
  manageHouseholdReceipt = false,
) {
  await assertHouseholdAccess(userProfileId, householdId, db);

  const remove = async (tx: Prisma.TransactionClient) => {
    await lockTransaction(tx, householdId, transactionId);
    const current = await tx.transaction.findFirst({
      where: { id: transactionId, householdId, deletedAt: null },
    });

    if (!current) throw new NotFoundError("Transaction not found");
    await assertTransactionCanBeChanged(tx, transactionId, manageHouseholdReceipt);
    if (current.type === TransactionType.CARD_PAYMENT) {
      throw new ApiError(409, "Revisá este pago desde el resumen de la tarjeta.");
    }

    // 1. Revert balance and side effects.
    await applyBalanceDeltas(
      tx,
      reverseBalanceDeltas(
        computeTransactionBalanceDeltas({
          type: current.type,
          status: current.status,
          accountId: current.accountId,
          transferAccountId: current.transferAccountId,
          amount: current.amount,
          transferAmount: current.transferAmount,
        }),
      ),
    );

    await applyLinkedEntityEffects(
      tx,
      reverseLinkedEntityEffects(
        computeTransactionLinkedEntityEffects({
          type: current.type,
          status: current.status,
          debtId: current.debtId,
          goalId: current.goalId,
          amount: current.amount,
        }),
      ),
    );

    await applyAccountLinkedDebtCharge(tx, current.accountId, current.type, current.status, current.amount, -1);

    await removeSharedTransactionForTransaction(tx, transactionId);

    // 2. Soft-delete the transaction.
    return tx.transaction.update({
      where: { id: transactionId },
      data: { deletedAt: new Date() },
    });
  };
  return db ? remove(db) : prisma.$transaction(remove);
}

// ---------------------------------------------------------------------------
// CC account → linked debt auto-charge
// ---------------------------------------------------------------------------

async function applyAccountLinkedDebtCharge(
  tx: Prisma.TransactionClient,
  accountId: string,
  type: TransactionType,
  status: TransactionStatus,
  amount: Prisma.Decimal | number,
  direction: 1 | -1,
): Promise<void> {
  if (type !== TransactionType.EXPENSE || status === TransactionStatus.CANCELED) return;

  const debt = await tx.debt.findFirst({
    where: {
      accountId,
      type: DebtType.CREDIT_CARD,
      status: { in: [DebtStatus.ACTIVE, DebtStatus.DEFAULTED] },
      deletedAt: null,
    },
    select: { id: true, outstandingAmount: true },
  });

  if (!debt) return;

  const delta = direction * toFiniteNumber(amount);
  const newOutstanding = Math.max(0, toFiniteNumber(debt.outstandingAmount) + delta);

  await tx.debt.update({
    where: { id: debt.id },
    data: { outstandingAmount: newOutstanding },
  });
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const transactionInclude = {
  householdContributions: {
    select: { id: true, monthKey: true },
    orderBy: [{ voidedAt: { sort: "asc", nulls: "first" } }, { createdAt: "desc" }],
    take: 1,
  },
  statementTransactions: { where: { deletedAt: null }, select: { statementId: true } },
  account: true,
  transferAccount: true,
  category: true,
  goal: true,
  debt: true,
  sharedTransaction: {
    select: {
      id: true,
      householdId: true,
      paidByUserId: true,
      splitMode: true,
      household: { select: { id: true, name: true, avatar: true } },
      participants: {
        select: {
          userId: true,
          amount: true,
          percentage: true,
          status: true,
        },
      },
    },
  },
} satisfies Prisma.TransactionInclude;

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

export async function restoreDeletedExpense(
  userProfileId: string,
  householdId: string,
  transactionId: string,
  tx: Prisma.TransactionClient,
) {
  await assertHouseholdAccess(userProfileId, householdId, tx);
  await lockTransaction(tx, householdId, transactionId);
  const transaction = await tx.transaction.findFirst({
    where: { id: transactionId, householdId, type: TransactionType.EXPENSE, deletedAt: { not: null } },
  });
  if (!transaction) throw new NotFoundError("Gasto eliminado no encontrado.");
  await assertTransactionCanBeChanged(tx, transactionId);
  const restored = await tx.transaction.update({ where: { id: transactionId }, data: { deletedAt: null } });
  await applyBalanceDeltas(tx, computeTransactionBalanceDeltas(restored));
  await applyAccountLinkedDebtCharge(tx, restored.accountId, restored.type, restored.status, restored.amount, 1);
  return restored;
}

export async function lockTransaction(tx: Prisma.TransactionClient, householdId: string, transactionId: string) {
  await tx.$queryRaw`SELECT "id" FROM "Transaction" WHERE "id" = ${transactionId} AND "householdId" = ${householdId} FOR UPDATE`;
}

export async function assertTransactionCanBeChanged(
  tx: Prisma.TransactionClient,
  transactionId: string,
  manageHouseholdReceipt = false,
) {
  if (!manageHouseholdReceipt && await tx.householdContribution.findFirst({
    where: { receiptId: transactionId },
    select: { id: true },
  })) {
    throw new ApiError(409, "Gestioná este abono desde Hogar.");
  }
  const [statement, cardPayment, recurring, agreement] = await Promise.all([
    tx.statementTransaction.findFirst({ where: { transactionId, deletedAt: null }, select: { id: true } }),
    tx.cardPayment.findFirst({ where: { transactionId, deletedAt: null }, select: { id: true } }),
    tx.recurringExpenseOccurrence.findFirst({ where: { transactionId }, select: { id: true } }),
    tx.agreementEvent.findFirst({ where: { transactionId }, select: { id: true } }),
  ]);
  if (statement || cardPayment || recurring || agreement) {
    throw new ApiError(409, "Este movimiento está vinculado a un resumen, recurrente o acuerdo. Gestioná el vínculo antes de modificarlo.");
  }
}

async function validatePostingAccounts(tx: Prisma.TransactionClient, householdId: string, input: {
  type: TransactionType;
  accountId: string;
  transferAccountId?: string | null;
  currency: CurrencyCode;
  amount: Prisma.Decimal | number;
  transferAmount?: Prisma.Decimal | number | null;
}) {
  const transfers = input.type === TransactionType.TRANSFER || input.type === TransactionType.CARD_PAYMENT;
  const accounts = await tx.account.findMany({
    where: {
      householdId, deletedAt: null, id: { in: transfers && input.transferAccountId
        ? [input.accountId, input.transferAccountId] : [input.accountId] },
    },
    select: { id: true, currency: true, type: true },
  });
  const source = accounts.find((account) => account.id === input.accountId);
  const destination = transfers ? accounts.find((account) => account.id === input.transferAccountId) : undefined;
  if (source?.currency !== input.currency) {
    throw new FieldApiError(400, "Revisá los campos marcados.", { accountId: "La cuenta debe usar la moneda del movimiento." });
  }
  if (transfers && !destination) throw new ApiError(400, "Elegí una cuenta de destino válida.");
  if (input.type === TransactionType.CARD_PAYMENT && destination?.type !== AccountType.CREDIT_CARD) {
    throw new ApiError(400, "Elegí una tarjeta como cuenta de destino.");
  }
  if (destination?.type === AccountType.CREDIT_CARD && (source.type === AccountType.CREDIT_CARD ||
      source.currency !== destination.currency ||
      (input.transferAmount != null && toFiniteNumber(input.transferAmount) !== toFiniteNumber(input.amount)))) {
    throw new ApiError(400, "El pago debe salir de una cuenta que use la misma moneda que la tarjeta.");
  }
  if (destination && source.currency !== destination.currency && input.transferAmount == null) {
    throw new ApiError(400, "Ingresá explícitamente el importe en la moneda de destino.");
  }
  return { destination };
}

async function assertTransactionReferencesBelongToHousehold(
  householdId: string,
  input: CreateTransactionInput | UpdateTransactionInput,
  db: Prisma.TransactionClient = prisma,
) {
  const [account, transferAccount, category, goal, debt, investmentTransaction] =
    await Promise.all([
      input.accountId
        ? db.account.findFirst({
            where: { id: input.accountId, householdId, deletedAt: null },
            select: { id: true },
          })
        : null,
      input.transferAccountId
        ? db.account.findFirst({
            where: { id: input.transferAccountId, householdId, deletedAt: null },
            select: { id: true },
          })
        : null,
      input.categoryId
        ? db.category.findFirst({
            where: { id: input.categoryId, householdId, deletedAt: null },
            select: { id: true },
          })
        : null,
      input.goalId
        ? db.goal.findFirst({
            where: { id: input.goalId, householdId, deletedAt: null },
            select: { id: true },
          })
        : null,
      input.debtId
        ? db.debt.findFirst({
            where: { id: input.debtId, householdId, deletedAt: null },
            select: { id: true },
          })
        : null,
      input.investmentTransactionId
        ? db.investmentTransaction.findFirst({
            where: {
              id: input.investmentTransactionId,
              householdId,
              deletedAt: null,
            },
            select: { id: true },
          })
        : null,
    ]);

  if (input.accountId && !account) {
    throw new ForbiddenError("Account does not belong to this household");
  }
  if (input.transferAccountId && !transferAccount) {
    throw new ForbiddenError("Transfer account does not belong to this household");
  }
  if (input.categoryId && !category) {
    throw new ForbiddenError("Category does not belong to this household");
  }
  if (input.goalId && !goal) {
    throw new ForbiddenError("Goal does not belong to this household");
  }
  if (input.debtId && !debt) {
    throw new ForbiddenError("Debt does not belong to this household");
  }
  if (input.investmentTransactionId && !investmentTransaction) {
    throw new ForbiddenError("Investment transaction does not belong to this household");
  }
}

async function syncSharedTransactionAfterUpdate(
  tx: Prisma.TransactionClient,
  transaction: {
    id: string;
    type: TransactionType;
    amount: Prisma.Decimal;
    status: TransactionStatus;
    sharedTransaction?: {
      id: string;
      householdId: string;
      splitMode: string;
      paidByUserId: string;
      participants: Array<{
        userId: string | null;
        amount: Prisma.Decimal;
        percentage: Prisma.Decimal | null;
        status: string;
      }>;
    } | null;
  },
) {
  const shared = transaction.sharedTransaction;

  if (!shared) return;

  if (transaction.type !== TransactionType.EXPENSE || transaction.status === TransactionStatus.CANCELED) {
    await tx.sharedTransactionParticipant.deleteMany({
      where: { sharedTransactionId: shared.id },
    });
    await tx.sharedTransaction.delete({
      where: { id: shared.id },
    });
    return;
  }

  type ParticipantData = { userId: string | null; amount: Prisma.Decimal; percentage: Prisma.Decimal | null };
  let newParticipants: ParticipantData[];

  if (shared.splitMode === "PERCENTAGE" && shared.participants.length > 0) {
    newParticipants = shared.participants.map((p) => ({
      userId: p.userId,
      percentage: p.percentage,
      amount: p.percentage
        ? transaction.amount.mul(p.percentage).div(100).toDecimalPlaces(2)
        : transaction.amount.div(shared.participants.length).toDecimalPlaces(2),
    }));
  } else if (shared.splitMode === "CUSTOM_AMOUNT" && shared.participants.length > 0) {
    const oldTotal = shared.participants.reduce(
      (acc, p) => acc.add(p.amount),
      new Prisma.Decimal(0),
    );
    newParticipants = shared.participants.map((p) => ({
      userId: p.userId,
      percentage: null,
      amount: oldTotal.greaterThan(0)
        ? transaction.amount.mul(p.amount).div(oldTotal).toDecimalPlaces(2)
        : transaction.amount.div(shared.participants.length).toDecimalPlaces(2),
    }));
  } else {
    const household = await tx.household.findFirst({
      where: {
        id: shared.householdId,
        kind: HouseholdKind.HOUSEHOLD,
        deletedAt: null,
      },
      select: {
        members: {
          where: { status: HouseholdMemberStatus.ACTIVE, deletedAt: null },
          select: { userProfileId: true },
        },
      },
    });

    if (!household || household.members.length < 2) {
      await tx.sharedTransactionParticipant.deleteMany({
        where: { sharedTransactionId: shared.id },
      });
      await tx.sharedTransaction.delete({
        where: { id: shared.id },
      });
      return;
    }

    const share = transaction.amount.div(household.members.length).toDecimalPlaces(2);
    newParticipants = household.members.map((member) => ({
      userId: member.userProfileId,
      amount: share,
      percentage: null,
    }));
  }

  await tx.sharedTransactionParticipant.deleteMany({
    where: { sharedTransactionId: shared.id },
  });
  await tx.sharedTransaction.update({
    where: { id: shared.id },
    data: {
      participants: {
        create: newParticipants.map((p) => ({
          userId: p.userId,
          amount: p.amount,
          percentage: p.percentage,
          status: "OPEN",
        })),
      },
    },
  });

  const actorParticipant = newParticipants.find((p) => p.userId === shared.paidByUserId);
  const userShare = actorParticipant?.amount ?? transaction.amount;
  await tx.transaction.update({
    where: { id: transaction.id },
    data: { userShareAmount: userShare },
  });
}

async function removeSharedTransactionForTransaction(
  tx: Prisma.TransactionClient,
  transactionId: string,
) {
  const shared = await tx.sharedTransaction.findUnique({
    where: { transactionId },
    select: { id: true },
  });

  if (!shared) return;

  await tx.sharedTransactionParticipant.deleteMany({
    where: { sharedTransactionId: shared.id },
  });
  await tx.sharedTransaction.delete({
    where: { id: shared.id },
  });
}

async function applyCardStatementPaymentFromTransfer(
  tx: Prisma.TransactionClient,
  input: { ccAccountId: string; householdId: string; sourceAccountId: string; transactionId: string;
    currency: CurrencyCode; amount: number; now: Date },
) {
  const statement = await tx.cardStatement.findFirst({
    where: {
      householdId: input.householdId,
      currency: input.currency,
      pendingAmount: { gt: 0 },
      creditCard: { accountId: input.ccAccountId, deletedAt: null },
      status: {
        in: [
          CardStatementStatus.CLOSED_PENDING_PAYMENT,
          CardStatementStatus.PARTIALLY_PAID,
          CardStatementStatus.OVERDUE,
        ],
      },
      deletedAt: null,
    },
    orderBy: [{ dueDate: "asc" }, { cycleEndDate: "asc" }],
    select: { id: true, creditCardId: true, pendingAmount: true, paidAmount: true, status: true, dueDate: true, updatedAt: true },
  });
  if (!statement) return;

  const pendingAmount = toFiniteNumber(statement.pendingAmount);
  const paidAmount = toFiniteNumber(statement.paidAmount);
  const appliedAmount = Math.min(pendingAmount, input.amount);
  const newPaidAmount = paidAmount + appliedAmount;
  const newPendingAmount = pendingAmount - appliedAmount;

  let newStatus: CardStatementStatus = statement.status;
  if (newPendingAmount <= 0) {
    newStatus = CardStatementStatus.PAID;
  } else if (statement.dueDate && statement.dueDate < input.now) {
    newStatus = CardStatementStatus.OVERDUE;
  } else if (newPaidAmount > 0) {
    newStatus = CardStatementStatus.PARTIALLY_PAID;
  }

  await tx.cardStatement.update({
    where: { id: statement.id, pendingAmount: statement.pendingAmount, updatedAt: statement.updatedAt },
    data: { paidAmount: newPaidAmount, pendingAmount: newPendingAmount, status: newStatus },
  });
  await tx.cardPayment.create({
    data: {
      householdId: input.householdId, creditCardId: statement.creditCardId, statementId: statement.id,
      sourceAccountId: input.sourceAccountId, transactionId: input.transactionId,
      currency: input.currency, amount: appliedAmount, paidAt: input.now,
      kind: newPendingAmount === 0 ? "FULL" : "PARTIAL",
    },
  });
}
