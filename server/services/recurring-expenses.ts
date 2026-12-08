import { Prisma, RecurrenceFrequency, TransactionOrigin, TransactionStatus, TransactionType } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { ApiError, ForbiddenError, NotFoundError } from "../api/errors";
import type {
  CreateRecurringExpenseInput,
  ListRecurringExpensesInput,
  PayRecurringExpenseInput,
  UpdateRecurringExpenseInput,
} from "../schemas/recurring-expenses";
import { applyBalanceDeltas, computeTransactionBalanceDeltas } from "./financial-ledger";
import { assertHouseholdAccess } from "./households";

async function hasRecurringBillingColumn(db: Prisma.TransactionClient = prisma) {
  const [row] = await db.$queryRaw<{ available: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = to_regclass('"RecurringExpenseOccurrence"')
        AND attname = 'billedPeriod' AND NOT attisdropped
    ) AS available
  `;
  return row?.available ?? false;
}

function recurringInclude(billingPeriodsAvailable: boolean) {
  return {
    account: { select: { id: true, name: true } },
    category: { select: { id: true, name: true } },
    occurrences: {
      where: { status: "PAID" }, orderBy: { paidAt: "desc" }, take: 6,
      select: { id: true, billedPeriod: billingPeriodsAvailable, paidAt: true, finalAmount: true },
    },
  } satisfies Prisma.RecurringExpenseInclude;
}

type RecurringRecord = Prisma.RecurringExpenseGetPayload<{ include: ReturnType<typeof recurringInclude> }>;

function serializeRecurring(item: RecurringRecord) {
  const now = new Date();
  const due = new Date(item.nextDueDate);
  const daysUntilDue = Math.ceil((due.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

  return {
    id: item.id,
    householdId: item.householdId,
    name: item.name,
    currency: item.currency,
    amount: Number(item.amount),
    frequency: item.frequency,
    nextDueDate: item.nextDueDate.toISOString(),
    endDate: item.endDate?.toISOString() ?? null,
    isActive: item.isActive,
    notes: item.notes,
    daysUntilDue,
    isDueSoon: daysUntilDue <= 30,
    account: item.account,
    category: item.category,
    payments: item.occurrences.map((payment) => ({
      id: payment.id, billedPeriod: payment.billedPeriod ?? null, paidAt: payment.paidAt?.toISOString() ?? null,
      amount: payment.finalAmount == null ? null : Number(payment.finalAmount),
    })),
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export async function listRecurringExpenses(
  userProfileId: string,
  input: ListRecurringExpensesInput,
) {
  await assertHouseholdAccess(userProfileId, input.householdId);

  const billingPeriodsAvailable = await hasRecurringBillingColumn();
  const recurringExpenses = await prisma.recurringExpense.findMany({
    where: {
      householdId: input.householdId,
      deletedAt: null,
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
    },
    include: recurringInclude(billingPeriodsAvailable),
    orderBy: [{ isActive: "desc" }, { nextDueDate: "asc" }],
  });

  const serialized = recurringExpenses.map(serializeRecurring);
  const upcomingCount = serialized.filter((r) => r.isDueSoon && r.isActive).length;

  return { recurringExpenses: serialized, upcomingCount, billingPeriodsAvailable };
}

export async function createRecurringExpense(
  userProfileId: string,
  input: CreateRecurringExpenseInput,
) {
  await assertHouseholdAccess(userProfileId, input.householdId);
  await assertReferencesInHousehold(input.householdId, input.accountId, input.categoryId);

  const item = await prisma.recurringExpense.create({
    data: {
      householdId: input.householdId,
      createdById: userProfileId,
      accountId: input.accountId,
      categoryId: input.categoryId,
      name: input.name,
      currency: input.currency,
      amount: input.amount,
      frequency: input.frequency,
      nextDueDate: input.nextDueDate,
      endDate: input.endDate,
      notes: input.notes,
    },
    include: recurringInclude(await hasRecurringBillingColumn()),
  });

  return serializeRecurring(item);
}

export async function updateRecurringExpense(
  userProfileId: string,
  id: string,
  input: UpdateRecurringExpenseInput,
) {
  await assertRecurringExpenseAccess(userProfileId, id, input.householdId);
  await assertReferencesInHousehold(input.householdId, input.accountId ?? undefined, input.categoryId ?? undefined);

  const item = await prisma.recurringExpense.update({
    where: { id },
    data: {
      accountId: input.accountId,
      categoryId: input.categoryId,
      name: input.name,
      currency: input.currency,
      amount: input.amount,
      frequency: input.frequency,
      nextDueDate: input.nextDueDate,
      endDate: input.endDate,
      isActive: input.isActive,
      notes: input.notes,
    },
    include: recurringInclude(await hasRecurringBillingColumn()),
  });

  return serializeRecurring(item);
}

export async function deleteRecurringExpense(
  userProfileId: string,
  id: string,
  householdId: string,
) {
  await assertRecurringExpenseAccess(userProfileId, id, householdId);

  return prisma.recurringExpense.update({
    where: { id },
    data: { deletedAt: new Date() },
  });
}

export async function toggleRecurringExpense(
  userProfileId: string,
  id: string,
  householdId: string,
  isActive: boolean,
) {
  await assertRecurringExpenseAccess(userProfileId, id, householdId);

  const item = await prisma.recurringExpense.update({
    where: { id },
    data: { isActive },
    include: recurringInclude(await hasRecurringBillingColumn()),
  });

  return serializeRecurring(item);
}

async function assertRecurringExpenseAccess(
  userProfileId: string,
  id: string,
  householdId: string,
) {
  await assertHouseholdAccess(userProfileId, householdId);

  const item = await prisma.recurringExpense.findFirst({
    where: { id, householdId, deletedAt: null },
    select: { id: true },
  });

  if (!item) {
    throw new NotFoundError("Recurring expense not found");
  }

  return item;
}

export async function payRecurringExpense(
  userProfileId: string,
  id: string,
  input: PayRecurringExpenseInput,
) {
  await assertHouseholdAccess(userProfileId, input.householdId);

  const occurredAt = new Date(input.occurredAt);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "RecurringExpense" WHERE "id" = ${id} AND "householdId" = ${input.householdId} FOR UPDATE`;
    const item = await tx.recurringExpense.findFirst({
      where: { id, householdId: input.householdId, deletedAt: null, isActive: true },
    });
    if (!item) throw new NotFoundError("Recurrente no encontrado o inactivo.");
    if (input.expectedDueDate && item.nextDueDate.getTime() !== new Date(input.expectedDueDate).getTime()) {
      throw new ApiError(409, "El vencimiento cambió. Actualizá antes de registrar otro pago.");
    }

    const dueDay = item.nextDueDate.toISOString().slice(0, 10);
    const monthKey = item.frequency === "WEEKLY" || item.frequency === "BIWEEKLY"
      ? dueDay : dueDay.slice(0, 7);
    const existingOccurrence = await tx.recurringExpenseOccurrence.findUnique({
      where: { recurringExpenseId_monthKey: { recurringExpenseId: id, monthKey } },
      select: { status: true },
    });
    if (existingOccurrence?.status === "PAID") {
      throw new ApiError(409, "El vencimiento ya se registró como pagado.");
    }

    if (input.billedPeriod && !await hasRecurringBillingColumn(tx)) {
      throw new ApiError(409, "El período de factura estará disponible después de la actualización de la base de datos.");
    }

    const finalAmount = input.finalAmount ?? Number(item.amount);
    const nextDueDate = computeNextDueDate(item.nextDueDate, item.frequency);
    const account = await tx.account.findFirst({
      where: { id: input.accountId, householdId: input.householdId, deletedAt: null, isArchived: false },
      select: { currency: true },
    });
    if (!account) throw new ForbiddenError("La cuenta no está disponible en este espacio.");
    if (account.currency !== item.currency) {
      throw new ApiError(400, "La cuenta y el recurrente deben usar la misma moneda.");
    }

    const txRecord = await tx.transaction.create({
      data: {
        householdId: input.householdId,
        createdById: userProfileId,
        accountId: input.accountId,
        type: TransactionType.EXPENSE,
        status: TransactionStatus.CONFIRMED,
        currency: item.currency,
        amount: finalAmount,
        description: item.name,
        categoryId: item.categoryId ?? null,
        occurredAt,
        isRecurring: true,
        isInstallment: false,
        origin: TransactionOrigin.MANUAL,
      },
      select: { id: true },
    });

    await applyBalanceDeltas(
      tx,
      computeTransactionBalanceDeltas({
        type: TransactionType.EXPENSE,
        status: TransactionStatus.CONFIRMED,
        accountId: input.accountId,
        amount: finalAmount,
      }),
    );

    await tx.recurringExpenseOccurrence.upsert({
      select: { id: true },
      where: { recurringExpenseId_monthKey: { recurringExpenseId: id, monthKey } },
      update: { status: "PAID", paidAt: occurredAt, transactionId: txRecord.id, finalAmount, billedPeriod: input.billedPeriod },
      create: {
        recurringExpenseId: id,
        monthKey,
        status: "PAID",
        paidAt: occurredAt,
        billedPeriod: input.billedPeriod,
        transactionId: txRecord.id,
        finalAmount,
      },
    });

    await tx.recurringExpense.update({
      where: { id },
      data: { nextDueDate, lastGeneratedAt: new Date() },
    });

    return { transactionId: txRecord.id, nextDueDate: nextDueDate.toISOString() };
  });
}

function computeNextDueDate(current: Date, frequency: RecurrenceFrequency): Date {
  const next = new Date(current);
  if (frequency === RecurrenceFrequency.WEEKLY || frequency === RecurrenceFrequency.BIWEEKLY) {
    next.setUTCDate(next.getUTCDate() + (frequency === RecurrenceFrequency.WEEKLY ? 7 : 14));
    return next;
  }

  const months = frequency === RecurrenceFrequency.MONTHLY ? 1 : frequency === RecurrenceFrequency.QUARTERLY ? 3 : 12;
  const day = next.getUTCDate();
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(day, lastDay));
  return next;
}

async function assertReferencesInHousehold(
  householdId: string,
  accountId?: string,
  categoryId?: string,
) {
  const [account, category] = await Promise.all([
    accountId
      ? prisma.account.findFirst({ where: { id: accountId, householdId, deletedAt: null }, select: { id: true } })
      : null,
    categoryId
      ? prisma.category.findFirst({ where: { id: categoryId, householdId, deletedAt: null }, select: { id: true } })
      : null,
  ]);

  if (accountId && !account) {
    throw new ForbiddenError("Account does not belong to this household");
  }

  if (categoryId && !category) {
    throw new ForbiddenError("Category does not belong to this household");
  }
}
