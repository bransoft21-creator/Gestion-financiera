import { AccountType, HouseholdKind, Prisma } from "@prisma/client";
import { argentinaMonthKey, argentinaMonthRangeUtc, formatArgentinaDateInput } from "@/lib/dates";
import { getExpenseCategoryScopes } from "@/lib/expense-scope";
import { prisma } from "@/lib/prisma";
import { ApiError, ForbiddenError, NotFoundError } from "../api/errors";
import { createTransactionSchema } from "../schemas/transactions";
import type { HouseholdContributionInput } from "../schemas/household-contributions";
import { confirmedTransactionWhere } from "./consumption";
import { allocateHouseholdMonth, type HouseholdExpense } from "./household-allocation";
import { assertHouseholdAccess } from "./households";
import {
  assertTransactionCanBeChanged,
  createTransaction,
  deleteTransaction,
  lockTransaction,
  updateTransaction,
} from "./transactions";

type Workspace = { userProfileId: string; householdId: string };
type Db = Prisma.TransactionClient;

const intakeWhere = {
  ...confirmedTransactionWhere,
  amount: { gt: 0 },
  type: { in: ["INCOME", "ADJUSTMENT"] },
  transferAccountId: null,
  investmentTransactionId: null,
  goalId: null,
  debtId: null,
  account: { type: { not: AccountType.CREDIT_CARD } },
  householdContributions: { none: { voidedAt: null } },
} satisfies Prisma.TransactionWhereInput;

const contributionInclude = {
  receipt: { select: { id: true, accountId: true, account: { select: { name: true } } } },
} satisfies Prisma.HouseholdContributionInclude;

function monthRange(monthKey: string) {
  const [year, month] = monthKey.split("-").map(Number);
  return argentinaMonthRangeUtc(year, month);
}

function expenseWhere(householdId: string) {
  return {
    householdId,
    ...confirmedTransactionWhere,
    type: "EXPENSE",
    cardPayments: { none: { deletedAt: null } },
    amount: { gt: 0 },
  } satisfies Prisma.TransactionWhereInput;
}

async function householdCategories(db: Db, householdId: string) {
  const categories = await db.category.findMany({
    where: { householdId, type: "EXPENSE", deletedAt: null },
    select: { id: true, name: true, parentId: true },
    orderBy: { name: "asc" },
  });
  const scopes = getExpenseCategoryScopes(categories);
  return categories.filter(({ id }) => scopes.get(id) === "hogar");
}

async function assertPersonalWorkspace(db: Db, { userProfileId, householdId }: Workspace) {
  await assertHouseholdAccess(userProfileId, householdId, db);
  const household = await db.household.findFirst({
    where: { id: householdId, kind: HouseholdKind.PERSONAL, createdById: userProfileId },
    select: { id: true },
  });
  if (!household) throw new ForbiddenError();
}

function serializeContribution(row: Prisma.HouseholdContributionGetPayload<{ include: typeof contributionInclude }>) {
  return {
    id: row.id,
    source: row.receiptId ? (row.createdReceipt ? "new" : "linked") : "direct",
    contributor: row.contributor,
    notes: row.notes,
    amount: Number(row.amount),
    currency: row.currency,
    receivedAt: formatArgentinaDateInput(row.receivedAt),
    monthKey: row.monthKey,
    receiptId: row.receiptId,
    accountId: row.receipt?.accountId ?? null,
    accountName: row.receipt?.account.name ?? null,
    targetExpenseId: row.targetExpenseId,
    directCategoryId: row.directCategoryId,
    directDescription: row.directDescription,
  } as const;
}

async function loadMonths({ householdId, userProfileId }: Workspace, monthKeys: string[], db: Db) {
  const categories = await householdCategories(db, householdId);
  const categoriesById = new Map(categories.map(({ id, name }) => [id, name]));
  const [expenses, contributions] = await Promise.all([
    db.transaction.findMany({
      where: {
        ...expenseWhere(householdId),
        categoryId: { in: categories.map(({ id }) => id) },
        occurredAt: { gte: monthRange(monthKeys[0]).start, lt: monthRange(monthKeys[monthKeys.length - 1]).end },
      },
      select: {
        id: true, categoryId: true, description: true, occurredAt: true, amount: true, currency: true,
        isHouseholdPayment: true, userShareAmount: true,
      },
    }),
    db.householdContribution.findMany({
      where: { householdId, createdById: userProfileId, monthKey: { in: monthKeys }, voidedAt: null },
      include: { ...contributionInclude, directCategory: { select: { name: true } } },
      orderBy: [{ receivedAt: "desc" }, { id: "asc" }],
    }),
  ]);

  const expensesByMonth = new Map<string, HouseholdExpense[]>();
  for (const expense of expenses) {
    const monthKey = argentinaMonthKey(expense.occurredAt);
    const group = expensesByMonth.get(monthKey) ?? [];
    group.push({
      ...expense,
      categoryId: expense.categoryId!,
      categoryName: categoriesById.get(expense.categoryId!)!,
      occurredAt: formatArgentinaDateInput(expense.occurredAt),
      historicalNet: expense.isHouseholdPayment ? expense.userShareAmount : null,
    });
    expensesByMonth.set(monthKey, group);
  }

  return monthKeys.map((monthKey) => {
    const monthContributions = contributions.filter((row) => row.monthKey === monthKey);
    const directPayments = monthContributions.flatMap((row) => row.directCategoryId ? [{
      id: row.id,
      categoryId: row.directCategoryId,
      categoryName: row.directCategory!.name,
      description: row.directDescription,
      occurredAt: formatArgentinaDateInput(row.receivedAt),
      currency: row.currency,
      amount: row.amount,
    }] : []);
    return {
      monthKey,
      totals: allocateHouseholdMonth(
        expensesByMonth.get(monthKey) ?? [],
        monthContributions.filter((row) => row.receiptId),
        directPayments,
      ),
      contributions: monthContributions.map(serializeContribution),
      categories,
    };
  });
}

export async function getHouseholdAllocationMonths(workspace: Workspace, monthKeys: string[]) {
  if (monthKeys.length === 0) return [];
  return prisma.$transaction((db) => loadMonths(workspace, monthKeys, db), {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
  });
}

export async function getHouseholdContributionWorkspace(workspace: Workspace, monthKey: string) {
  await assertPersonalWorkspace(prisma, workspace);
  const [[month], accounts] = await Promise.all([
    getHouseholdAllocationMonths(workspace, [monthKey]),
    prisma.account.findMany({
      where: { householdId: workspace.householdId, deletedAt: null, isArchived: false, type: { not: AccountType.CREDIT_CARD } },
      select: { id: true, name: true, currency: true },
      orderBy: { name: "asc" },
    }),
  ]);
  return { ...month, accounts };
}

export async function findHouseholdReceipts(workspace: Workspace, search: string, receiptMonth: string) {
  await assertPersonalWorkspace(prisma, workspace);
  const { start, end } = monthRange(receiptMonth);
  const receipts = await prisma.transaction.findMany({
    where: {
      ...intakeWhere,
      householdId: workspace.householdId,
      occurredAt: { gte: start, lt: end },
      ...(search ? { OR: [
        { description: { contains: search, mode: "insensitive" } },
        { account: { name: { contains: search, mode: "insensitive" } } },
      ] } : {}),
    },
    select: {
      id: true, description: true, amount: true, currency: true, occurredAt: true,
      account: { select: { name: true } },
    },
    orderBy: [{ occurredAt: "desc" }, { id: "asc" }],
    take: 50,
  });
  return receipts.map((receipt) => ({
    ...receipt,
    amount: Number(receipt.amount),
    occurredAt: formatArgentinaDateInput(receipt.occurredAt),
  }));
}

async function validateTarget(db: Db, householdId: string, input: HouseholdContributionInput, currency: string, priorTarget?: string | null) {
  const categories = await householdCategories(db, householdId);
  if (input.source === "direct") {
    if (!categories.some(({ id }) => id === input.directCategoryId)) {
      throw new ApiError(400, "Elegí una categoría de Hogar.");
    }
    return;
  }

  if (!input.targetExpenseId) return;
  const { start, end } = monthRange(input.monthKey);
  const target = await db.transaction.findFirst({
    where: {
      ...expenseWhere(householdId),
      id: input.targetExpenseId,
      categoryId: { in: categories.map(({ id }) => id) },
      occurredAt: { gte: start, lt: end },
      currency: currency as "ARS" | "USD",
    },
    select: { id: true },
  });
  if (!target && input.targetExpenseId !== priorTarget) {
    throw new ApiError(400, "Elegí un gasto de Hogar de la misma moneda y del mes cubierto.");
  }
}

async function validateReceivingAccount(db: Db, householdId: string, input: Extract<HouseholdContributionInput, { source: "new" }>, priorAccount?: string) {
  const account = await db.account.findFirst({
    where: {
      id: input.accountId, householdId, currency: input.currency, deletedAt: null,
      type: { not: AccountType.CREDIT_CARD },
      ...(input.accountId === priorAccount ? {} : { isArchived: false }),
    },
    select: { id: true },
  });
  if (!account) throw new ApiError(400, "Elegí una cuenta receptora de la misma moneda.");
}

function contributionData(input: HouseholdContributionInput) {
  return {
    monthKey: input.monthKey,
    contributor: input.contributor,
    notes: input.notes || null,
    targetExpenseId: input.source === "direct" ? null : input.targetExpenseId,
    directCategoryId: input.source === "direct" ? input.directCategoryId : null,
    directDescription: input.source === "direct" ? input.directDescription : null,
  };
}

async function getLinkableReceipt(db: Db, householdId: string, receiptId: string) {
  await lockTransaction(db, householdId, receiptId);
  const receipt = await db.transaction.findFirst({
    where: { ...intakeWhere, id: receiptId, householdId },
  });
  if (!receipt) throw new ApiError(409, "El abono elegido ya está vinculado o no está disponible.");
  await assertTransactionCanBeChanged(db, receiptId, true);
  return receipt;
}

export async function registerHouseholdContribution(workspace: Workspace, requestId: string, input: HouseholdContributionInput) {
  const { userProfileId, householdId } = workspace;
  await assertPersonalWorkspace(prisma, workspace);
  try {
    return await prisma.$transaction(async (db) => {
      const existing = await db.householdContribution.findFirst({
        where: { id: requestId, householdId, createdById: userProfileId },
        include: contributionInclude,
      });
      if (existing) return serializeContribution(existing);

      let receiptId: string | null = null;
      let amount: number | Prisma.Decimal;
      let currency: "ARS" | "USD";
      let receivedAt: Date;
      if (input.source === "linked") {
        const receipt = await getLinkableReceipt(db, householdId, input.receiptId);
        ({ id: receiptId, amount, currency, occurredAt: receivedAt } = receipt);
      } else {
        ({ amount, currency, receivedAt } = input);
      }
      await validateTarget(db, householdId, input, currency);
      if (input.source === "new") {
        await validateReceivingAccount(db, householdId, input);
        const receipt = await createTransaction(userProfileId, createTransactionSchema.parse({
          householdId, accountId: input.accountId, amount, currency, occurredAt: receivedAt,
          type: "INCOME", description: `Aporte al hogar · ${input.contributor}`, paymentMethod: "TRANSFER",
        }), db);
        receiptId = receipt.id;
      }
      const row = await db.householdContribution.create({
        data: {
          id: requestId, householdId, createdById: userProfileId,
          ...contributionData(input),
          amount, currency, receivedAt, receiptId, createdReceipt: input.source === "new",
        },
        include: contributionInclude,
      });
      return serializeContribution(row);
    });
  } catch (error) {
    // Recover retries after a concurrent request committed, including a receipt already linked by that request.
    if (error instanceof ApiError && error.status === 409 ||
        error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const existing = await prisma.householdContribution.findFirst({
        where: { id: requestId, householdId, createdById: userProfileId },
        include: contributionInclude,
      });
      if (existing) return serializeContribution(existing);
    }
    throw error;
  }
}

async function lockContribution(db: Db, { userProfileId, householdId }: Workspace, id: string) {
  await db.$queryRaw`SELECT "id" FROM "HouseholdContribution"
    WHERE "id" = ${id} AND "householdId" = ${householdId} AND "createdById" = ${userProfileId}
    FOR UPDATE`;
  const row = await db.householdContribution.findFirst({
    where: { id, householdId, createdById: userProfileId },
    include: contributionInclude,
  });
  if (!row) throw new NotFoundError("No encontramos el aporte.");
  return row;
}

export async function editHouseholdContribution(workspace: Workspace, id: string, input: HouseholdContributionInput) {
  const { userProfileId, householdId } = workspace;
  await assertPersonalWorkspace(prisma, workspace);
  return prisma.$transaction(async (db) => {
    const current = await lockContribution(db, workspace, id);
    if (current.voidedAt) throw new ApiError(409, "El aporte ya fue anulado.");
    const prior = serializeContribution(current);
    if (input.source !== prior.source || (input.source === "linked" && input.receiptId !== current.receiptId)) {
      throw new ApiError(400, "El origen del aporte se define al registrarlo.");
    }

    const currency = input.source === "linked" ? current.currency : input.currency;
    await validateTarget(db, householdId, input, currency, current.targetExpenseId);
    if (input.source === "new" && current.receiptId) {
      await validateReceivingAccount(db, householdId, input, current.receipt?.accountId);
      await updateTransaction(userProfileId, current.receiptId, {
        householdId, accountId: input.accountId, amount: input.amount, currency: input.currency,
        occurredAt: input.receivedAt, description: `Aporte al hogar · ${input.contributor}`,
      }, db, true);
    }
    const row = await db.householdContribution.update({
      where: { id },
      data: {
        ...contributionData(input),
        ...(input.source !== "linked" ? { amount: input.amount, currency, receivedAt: input.receivedAt } : {}),
      },
      include: contributionInclude,
    });
    return serializeContribution(row);
  });
}

export async function voidHouseholdContribution(workspace: Workspace, id: string, receiptAction: "keep" | "reverse") {
  await assertPersonalWorkspace(prisma, workspace);
  await prisma.$transaction(async (db) => {
    const current = await lockContribution(db, workspace, id);
    if (current.voidedAt) return;
    if (current.receiptId && receiptAction === "reverse") {
      await deleteTransaction(workspace.userProfileId, current.receiptId, workspace.householdId, db, true);
    }
    await db.householdContribution.update({ where: { id }, data: { voidedAt: new Date() } });
  });
}

export type HouseholdContributionWorkspace = Awaited<ReturnType<typeof getHouseholdContributionWorkspace>>;
export type HouseholdContributionRecord = ReturnType<typeof serializeContribution>;
export type HouseholdReceipt = Awaited<ReturnType<typeof findHouseholdReceipts>>[number];
