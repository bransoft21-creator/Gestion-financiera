import { createHash, randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { argentinaMonthRangeUtc, argentinaDayStartFromInput, nextArgentinaDayStart } from "@/lib/dates";
import { getExpenseCategoryScopes } from "@/lib/expense-scope";
import { sumByCurrency } from "@/lib/finance/currency-safe";
import { ApiError, ForbiddenError, NotFoundError, UnauthorizedError } from "@/server/api/errors";
import { createDebtSchema } from "@/server/schemas/debts";
import { integrationCommandSchema, type IntegrationCommand, type IntegrationScope } from "@/server/schemas/integration";
import { createTransactionSchema, updateTransactionSchema } from "@/server/schemas/transactions";
import { assertHouseholdAccess } from "./households";
import { confirmedTransactionWhere, getConsumptionAmount } from "./consumption";
import { assertTransactionCanBeChanged, createTransaction, deleteTransaction, lockTransaction, restoreDeletedExpense, updateTransaction } from "./transactions";
import { createDebt } from "./debts";

type Db = Prisma.TransactionClient;
type Grant = { id: string; userProfileId: string; householdId: string; scopes: string[] };
type WriteCommand = Extract<IntegrationCommand, { operationId: string }>;
type ExpenseEdit = Extract<WriteCommand, { transactionId: string }>;

const selectGrant = { id: true, scopes: true, createdAt: true, expiresAt: true, revokedAt: true } as const;
const selectExpense = {
  id: true, occurredAt: true, description: true, currency: true, amount: true, updatedAt: true,
  account: { select: { id: true, name: true } },
  category: { select: { id: true, name: true } },
  isHouseholdPayment: true, userShareAmount: true,
} as const;

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function isIntegrationEnabled() {
  return process.env.MERIDIAN_TRINITY_ENABLED === "1";
}

async function assertPersonalWorkspace(userProfileId: string, householdId: string, db: Db = prisma) {
  const membership = await assertHouseholdAccess(userProfileId, householdId, db);
  const household = await db.household.findFirst({
    where: { id: householdId, kind: "PERSONAL", createdById: userProfileId, deletedAt: null },
    select: { id: true },
  });
  if (!household || membership.role !== "OWNER") throw new ForbiddenError("El acceso requiere tu espacio personal.");
}

export async function issueIntegrationGrant(userProfileId: string, householdId: string, scopes: IntegrationScope[]) {
  await assertPersonalWorkspace(userProfileId, householdId);
  const token = `meridian_${randomBytes(32).toString("base64url")}`;
  const grant = await prisma.integrationGrant.create({
    data: {
      userProfileId, householdId, tokenHash: hash(token), scopes: [...new Set(scopes)],
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    },
    select: selectGrant,
  });
  return { ...grant, token };
}

export async function listIntegrationGrants(userProfileId: string, householdId: string) {
  await assertPersonalWorkspace(userProfileId, householdId);
  return prisma.integrationGrant.findMany({
    where: { userProfileId, householdId, revokedAt: null, expiresAt: { gt: new Date() } },
    select: selectGrant,
    orderBy: { createdAt: "desc" },
  });
}

export async function revokeIntegrationGrant(userProfileId: string, grantId: string) {
  const updated = await prisma.integrationGrant.updateMany({
    where: { id: grantId, userProfileId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (!updated.count) throw new NotFoundError("Acceso no encontrado.");
}

export async function listPendingIntegrationOperations(userProfileId: string, householdId: string) {
  await assertPersonalWorkspace(userProfileId, householdId);
  const now = new Date();
  const grants = await prisma.integrationGrant.findMany({
    where: { userProfileId, householdId, revokedAt: null, expiresAt: { gt: now } },
    select: { id: true },
  });
  return prisma.integrationOperation.findMany({
    where: {
      userProfileId, householdId, completedAt: null, approvedAt: null,
      previewUntil: { gt: now }, previewGrantId: { in: grants.map((grant) => grant.id) },
    },
    select: { operationId: true, action: true, result: true },
    orderBy: { createdAt: "desc" },
    take: 25,
  });
}

export async function approveIntegrationOperation(userProfileId: string, householdId: string, operationId: string) {
  await assertPersonalWorkspace(userProfileId, householdId);
  await prisma.$transaction(async (tx) => {
    const key = { userProfileId, householdId, operationId };
    const operation = await tx.integrationOperation.findUnique({ where: { userProfileId_householdId_operationId: key } });
    const now = new Date();
    if (!operation?.resourceId || !operation.previewGrantId || !operation.previewUntil ||
        operation.previewUntil <= now || operation.completedAt) {
      throw new ApiError(409, "La solicitud ya se procesó o venció.");
    }
    const grant = await tx.integrationGrant.findFirst({
      where: { id: operation.previewGrantId, userProfileId, householdId, revokedAt: null, expiresAt: { gt: now } },
      select: { id: true },
    });
    if (!grant) throw new ApiError(409, "El acceso revocado o vencido ya no puede usar esta aprobación.");
    await lockTransaction(tx, householdId, operation.resourceId);
    const expense = await tx.transaction.findFirst({
      where: { id: operation.resourceId, householdId, updatedAt: operation.resourceVersion ?? undefined },
      select: { id: true },
    });
    if (!expense) throw new ApiError(409, "El gasto cambió. Pedí una nueva vista previa.");
    const updated = await tx.integrationOperation.updateMany({
      where: { ...key, resourceVersion: operation.resourceVersion, completedAt: null, previewUntil: operation.previewUntil },
      data: { approvedAt: now },
    });
    if (!updated.count) throw new ApiError(409, "La solicitud cambió. Volvé a revisarla.");
  });
}

async function authenticate(token: string, db: Db) {
  if (!/^meridian_[\w-]{43}$/.test(token)) throw new UnauthorizedError("Acceso de Meridian inválido.");
  const grant = await db.integrationGrant.findUnique({ where: { tokenHash: hash(token), user: { deletedAt: null } } });
  if (!grant || grant.revokedAt || grant.expiresAt <= new Date()) {
    throw new UnauthorizedError("El acceso de Meridian venció, fue revocado o no existe.");
  }
  await assertPersonalWorkspace(grant.userProfileId, grant.householdId, db);
  return grant;
}

function requireScope(grant: Grant, action: IntegrationScope) {
  if (!grant.scopes.includes(action)) throw new ForbiddenError("El acceso no permite esta operación.");
}

export async function runIntegrationBatch(token: string, operations: unknown[]) {
  const grant = await authenticate(token, prisma);
  const results = [];
  for (const [index, candidate] of operations.entries()) {
    const parsed = integrationCommandSchema.safeParse(candidate);
    if (!parsed.success) {
      const reference = candidate !== null && typeof candidate === "object" && "operationId" in candidate &&
        typeof candidate.operationId === "string" && candidate.operationId.length <= 100 ? candidate.operationId : undefined;
      results.push({ index, operationId: reference, status: "failed", code: 400, error: "La operación contiene datos inválidos." });
      continue;
    }
    const command = parsed.data;
    const operationId = "operationId" in command ? command.operationId : undefined;
    try {
      requireScope(grant, command.action);
      const result = "operationId" in command
        ? await runWrite(token, grant, command)
        : await runRead(grant, command);
      results.push({ index, action: command.action, operationId, ...result });
    } catch (error) {
      const knownError = error instanceof ApiError;
      results.push({
        index, action: command.action, operationId, status: "failed",
        code: knownError ? error.status : 503,
        error: knownError ? error.message : "No se pudo confirmar el resultado. Reintentá esta operación con el mismo ID.",
        retryable: !knownError,
      });
    }
  }
  return results;
}

async function runRead(grant: Grant, command: Exclude<IntegrationCommand, WriteCommand>) {
  if (command.action === "accounts.read") {
    const accounts = await prisma.account.findMany({
      where: {
        householdId: grant.householdId, currency: command.currency, deletedAt: null,
        isArchived: command.includeArchived ? undefined : false,
      },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: { id: true, name: true, type: true, currency: true, currentBalance: true, isArchived: true },
    });
    return { status: "completed", accounts };
  }

  if (command.period && (command.from || command.to)) throw new ApiError(400, "Elegí un período o un rango de fechas.");
  if (command.from && command.to && command.from > command.to) throw new ApiError(400, "La fecha inicial debe preceder a la final.");

  const categoryIds = command.scope
    ? [...getExpenseCategoryScopes(await prisma.category.findMany({
        where: { householdId: grant.householdId, type: "EXPENSE", deletedAt: null },
        select: { id: true, name: true, parentId: true },
      }))].filter(([, scope]) => scope === command.scope).map(([id]) => id)
    : undefined;
  const [year, month] = command.period?.split("-").map(Number) ?? [];
  const period = command.period ? argentinaMonthRangeUtc(year, month) : undefined;
  const to = argentinaDayStartFromInput(command.to);
  const where: Prisma.TransactionWhereInput = {
    ...confirmedTransactionWhere,
    householdId: grant.householdId, id: command.transactionId,
    accountId: command.accountId, categoryId: command.categoryId,
    currency: command.currency, amount: command.amount, type: "EXPENSE",
    AND: categoryIds ? [{ categoryId: { in: categoryIds } }] : undefined,
    description: command.search ? { contains: command.search, mode: "insensitive" } : undefined,
    occurredAt: {
      gte: period?.start ?? (command.from ? argentinaDayStartFromInput(command.from) : undefined),
      lt: period?.end ?? (to ? nextArgentinaDayStart(to) : undefined),
    },
  };
  const share = { isHouseholdPayment: true, userShareAmount: { not: null } } satisfies Prisma.TransactionWhereInput;
  const [expenses, fullAmounts, shares] = await Promise.all([
    prisma.transaction.findMany({ where, select: selectExpense, take: 26, orderBy: [{ occurredAt: "desc" }, { id: "asc" }] }),
    prisma.transaction.groupBy({ where: { AND: [where, { NOT: share }] }, by: ["currency"], _sum: { amount: true } }),
    prisma.transaction.groupBy({ where: { AND: [where, share] }, by: ["currency"], _sum: { userShareAmount: true } }),
  ]);
  const matches = expenses.slice(0, 25).map((expense) => ({
    id: expense.id, description: expense.description, occurredAt: expense.occurredAt, amount: getConsumptionAmount(expense),
    currency: expense.currency, account: expense.account, category: expense.category,
  }));
  const totalByCurrency = sumByCurrency([
    ...fullAmounts.map((row) => ({ currency: row.currency, amount: row._sum.amount })),
    ...shares.map((row) => ({ currency: row.currency, amount: row._sum.userShareAmount })),
  ], (row) => row.currency, (row) => row.amount).map(({ currency, amount }) => ({ currency, amount }));
  return { status: "completed", matches, moreMatches: expenses.length > 25, totals: totalByCurrency };
}

async function runWrite(token: string, grant: Grant, command: WriteCommand) {
  return prisma.$transaction(async (tx) => {
    // Serialize receipts for the same principal even across reissued credentials.
    await tx.$queryRaw`SELECT "id" FROM "UserProfile" WHERE "id" = ${grant.userProfileId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "IntegrationGrant" WHERE "id" = ${grant.id} FOR UPDATE`;
    const currentGrant = await authenticate(token, tx);
    requireScope(currentGrant, command.action);
    const key = { userProfileId: grant.userProfileId, householdId: grant.householdId, operationId: command.operationId };
    const where = { userProfileId_householdId_operationId: key };
    const payload = { ...command, phase: undefined };
    const requestHash = hash(JSON.stringify(payload));
    const existing = await tx.integrationOperation.findUnique({ where });
    if (existing && existing.requestHash !== requestHash) throw new ApiError(409, "El ID de operación ya se usó con otros datos.");
    if (existing?.completedAt) return { status: "completed", resourceId: existing.resourceId, replayed: true };

    const receipt = { ...key, requestHash, action: command.action };
    let resourceId: string;
    if ("transactionId" in command) {
      await lockTransaction(tx, grant.householdId, command.transactionId);
      const expense = await findStandaloneExpense(tx, grant.householdId, command);
      resourceId = expense.id;
      if (command.phase === "preview") {
        const previewUntil = new Date(Date.now() + 10 * 60 * 1000);
        const details = {
          currency: expense.currency,
          before: command.action === "expenses.restore" ? null : Number(expense.amount),
          after: command.action === "expenses.delete" ? null : command.action === "expenses.update" ? command.amount : Number(expense.amount),
          accountId: expense.accountId, accountName: expense.account.name, description: expense.description,
          occurredAt: expense.occurredAt.toISOString(),
        };
        if (!existing?.previewUntil || existing.previewUntil <= new Date() ||
            existing.resourceVersion?.getTime() !== expense.updatedAt.getTime() || existing.previewGrantId !== grant.id) {
          const preview = { resourceId, resourceVersion: expense.updatedAt, previewGrantId: grant.id, previewUntil, approvedAt: null, result: details };
          await tx.integrationOperation.upsert({ where, create: { ...receipt, ...preview }, update: preview });
        }
        return {
          status: "confirmation_required", resourceId, ...details,
          approvalPath: "/settings/trinity",
        };
      }
      if (!existing?.previewUntil || existing.previewUntil <= new Date() || existing.previewGrantId !== grant.id ||
          existing.resourceVersion?.getTime() !== expense.updatedAt.getTime()) {
        throw new ApiError(409, "La vista previa venció o el gasto cambió. Volvé a revisarlo.");
      }
      if (!existing.approvedAt) {
        return { status: "confirmation_required", resourceId, approvalPath: "/settings/trinity" };
      }
      if (command.action === "expenses.update") {
        await updateTransaction(grant.userProfileId, resourceId, updateTransactionSchema.parse({
          householdId: grant.householdId, amount: command.amount,
        }), tx);
      } else if (command.action === "expenses.delete") {
        await deleteTransaction(grant.userProfileId, resourceId, grant.householdId, tx);
      } else {
        await restoreDeletedExpense(grant.userProfileId, grant.householdId, resourceId, tx);
      }
    } else if (command.action === "expenses.create") {
      const { account, category } = await findExpenseReferences(tx, grant.householdId, command);
      if (!account || (command.categoryId && !category)) throw new ApiError(400, "Elegí una cuenta y categoría de gasto válidas.");
      const expense = await createTransaction(grant.userProfileId, createTransactionSchema.parse({
        ...command, householdId: grant.householdId, type: "EXPENSE",
      }), tx);
      resourceId = expense.id;
    } else {
      if (command.outstandingAmount > command.originalAmount) throw new ApiError(400, "El saldo pendiente supera el monto original.");
      resourceId = (await createDebt(grant.userProfileId, createDebtSchema.parse({
        ...command, householdId: grant.householdId,
      }), tx)).id;
    }

    const completed = { resourceId, completedAt: new Date(), result: { status: "completed" } };
    await tx.integrationOperation.upsert({ where, create: { ...receipt, ...completed }, update: completed });
    return { status: "completed", resourceId, replayed: false };
  });
}

async function findStandaloneExpense(tx: Db, householdId: string, command: ExpenseEdit) {
  const expense = await tx.transaction.findFirst({
    where: {
      id: command.transactionId, householdId, type: "EXPENSE", status: "CONFIRMED",
      deletedAt: command.action === "expenses.restore" ? { not: null } : null,
    },
    include: { account: { select: { name: true } } },
  });
  if (!expense) throw new NotFoundError("Gasto no encontrado.");
  if (expense.debtId || expense.goalId || expense.isHouseholdPayment || expense.isInstallment ||
      expense.investmentTransactionId || expense.isRecurring) {
    throw new ApiError(409, "Este gasto tiene dependencias. Revisalo en Meridian.");
  }
  await assertTransactionCanBeChanged(tx, expense.id);
  if (command.action === "expenses.restore" && !await tx.account.findFirst({
    where: { id: expense.accountId, householdId, isArchived: false, deletedAt: null, currency: expense.currency },
    select: { id: true },
  })) throw new ApiError(409, "Restaurá primero la cuenta del gasto.");
  return expense;
}

async function findExpenseReferences(tx: Db, householdId: string, command: Extract<WriteCommand, { action: "expenses.create" }>) {
  const [account, category] = await Promise.all([
    tx.account.findFirst({
      where: { id: command.accountId, householdId, currency: command.currency, deletedAt: null, isArchived: false },
      select: { id: true },
    }),
    command.categoryId ? tx.category.findFirst({
      where: { id: command.categoryId, householdId, deletedAt: null, isArchived: false, type: "EXPENSE" },
      select: { id: true },
    }) : null,
  ]);
  return { account, category };
}
