import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rmdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { PrismaClient } from "@prisma/client";

const purchaseAmount = 35_000;
const openingBankBalance = 100_000;
const schemaPath = fileURLToPath(new URL("../prisma/schema.prisma", import.meta.url));
const configPath = fileURLToPath(new URL("../prisma.config.ts", import.meta.url));
const require = createRequire(import.meta.url);
const prismaCli = join(dirname(require.resolve("prisma/package.json")), "build/index.js");
const exec = promisify(execFile);

async function createWorkspace(prisma: PrismaClient, scenario: string) {
  const user = await prisma.userProfile.create({
    data: { supabaseId: `fixture-${scenario}`, email: `${scenario}@example.invalid` },
  });
  const household = await prisma.household.create({
    data: {
      name: `Prueba ${scenario}`,
      createdById: user.id,
      members: { create: { userProfileId: user.id, role: "OWNER", status: "ACTIVE" } },
    },
  });
  const scope = { householdId: household.id, createdById: user.id };
  const bank = await prisma.account.create({
    data: { ...scope, name: "Banco ficticio", type: "BANK", openingBalance: openingBankBalance, currentBalance: openingBankBalance },
  });
  const card = await prisma.account.create({
    data: { ...scope, name: "Tarjeta ficticia", type: "CREDIT_CARD" },
  });
  const category = await prisma.category.create({
    data: { ...scope, name: "Supermercado", type: "EXPENSE" },
  });
  return { user, household, bank, card, category };
}

// Opt in to a Postgres instance in memory on a random loopback port.
test("monthly card consumption through the real Prisma services", {
  skip: process.env.MERIDIAN_TEST_CARD_DASHBOARD !== "1" && "enable the local PGlite regression explicitly",
}, async (t) => {
  const [{ PGlite }, { PGLiteSocketServer }, { PrismaPg }, { PrismaClient }] = await Promise.all([
    import("@electric-sql/pglite"),
    import("@electric-sql/pglite-socket"),
    import("@prisma/adapter-pg"),
    import("@prisma/client"),
  ]);
  const db = await PGlite.create();
  const socket = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1", maxConnections: 1 });
  let fixtureClient: PrismaClient | undefined;
  let socketStarted = false;
  const scratchDirectory = await mkdtemp(join(tmpdir(), "meridian-card-regression-"));
  t.after(async () => {
    await fixtureClient?.$disconnect();
    if (socketStarted) await socket.stop();
    await db.close();
    await rmdir(scratchDirectory);
  });

  await socket.start();
  socketStarted = true;
  const server = socket.getServerConn();
  assert.match(server, /^127\.0\.0\.1:\d+$/);
  const connectionString = `postgresql://postgres:fixture@${server}/postgres?sslmode=disable`;

  // Generate DDL from the schema in isolation. The migration history presumes
  // pre-existing tables and is outside the scope of this regression.
  const { stdout: schemaSql } = await exec(
    process.execPath,
    [prismaCli, "migrate", "diff", "--config", configPath, "--from-empty", "--to-schema", schemaPath, "--script"],
    {
      cwd: scratchDirectory,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "test",
        DATABASE_URL: connectionString,
        DOTENV_CONFIG_QUIET: "true",
        PRISMA_HIDE_UPDATE_MESSAGE: "1",
      },
    },
  );
  assert.match(schemaSql, /CREATE TABLE[\s\S]*"UserProfile"/);
  await db.exec(schemaSql);

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString, max: 1, ssl: false }) });
  fixtureClient = prisma;

  // Redirect the production services to this local adapter. An empty working
  // directory keeps their dotenv initialization away from workspace credentials.
  const globals = globalThis as typeof globalThis & { prisma?: PrismaClient };
  const previousClient = globals.prisma;
  const previousDatabaseUrl = process.env.DATABASE_URL;
  const previousDirectory = process.cwd();
  globals.prisma = prisma;
  process.env.DATABASE_URL = connectionString;
  process.chdir(scratchDirectory);
  const modules = await Promise.all([
    import("../lib/prisma"),
    import("../server/services/transactions"),
    import("../server/services/credit-cards"),
    import("../server/services/dashboard"),
    import("../server/schemas/transactions"),
    import("../server/schemas/credit-cards"),
    import("../lib/dates"),
    import("../server/services/accounts"),
    import("../server/services/budgets"),
    import("../server/services/reports"),
    import("../server/services/integration"),
    import("../server/services/debts"),
    import("../server/services/recurring-expenses"),
  ]).finally(() => {
    process.chdir(previousDirectory);
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    if (previousClient === undefined) delete globals.prisma;
    else globals.prisma = previousClient;
  });
  const [{ prisma: serviceClient }, { createTransaction }, cards, { getDashboardSummary }, { createTransactionSchema }, { payCardStatementSchema }, dates, accounts, budgets, reports, integration, debts, recurring] = modules;
  assert.equal(serviceClient, prisma);

  const now = new Date();
  const { year, month } = dates.argentinaMonthParts(now);
  const period = dates.argentinaMonthKey(now);
  const purchaseDate = `${period}-02`;
  const paymentDate = `${period}-06`;

  type Workspace = Awaited<ReturnType<typeof createWorkspace>>;

  async function readDashboard(fixture: Workspace) {
    const summary = await getDashboardSummary(fixture.user.id, fixture.household.id, year, month);
    const balances = await prisma.account.findMany({
      where: { householdId: fixture.household.id },
      select: { id: true, currentBalance: true },
    });
    const balancesById = new Map(balances.map(({ id, currentBalance }) => [id, Number(currentBalance)]));
    assert.equal(summary.metrics.currency, "ARS");
    return {
      expense: summary.metrics.expenses,
      groceries: summary.expensesByCategory.find(({ id }) => id === fixture.category.id)?.value ?? 0,
      cardPayment: summary.metrics.cardPayments,
      cashOutflows: summary.metrics.cashOutflows,
      available: summary.metrics.realAvailable,
      bank: balancesById.get(fixture.bank.id),
      card: balancesById.get(fixture.card.id),
    };
  }

  async function recordPurchase(fixture: Workspace) {
    return createTransaction(fixture.user.id, createTransactionSchema.parse({
      householdId: fixture.household.id,
      accountId: fixture.card.id,
      categoryId: fixture.category.id,
      type: "EXPENSE",
      paymentMethod: "CREDIT",
      currency: "ARS",
      amount: purchaseAmount,
      description: "Compra ficticia de supermercado",
      occurredAt: purchaseDate,
    }));
  }

  async function payStatement(fixture: Workspace, statementId: string) {
    return cards.payCardStatement(fixture.user.id, statementId, payCardStatementSchema.parse({
      householdId: fixture.household.id,
      sourceAccountId: fixture.bank.id,
      amount: purchaseAmount,
      kind: "FULL",
      paidAt: paymentDate,
    }));
  }

  for (const linked of [false, true]) {
    const scenario = linked ? "linked" : "unlinked";
    await t.test(scenario, async (caseTest) => {
      const fixture = await createWorkspace(prisma, scenario);
      const householdId = fixture.household.id;
      const before = await readDashboard(fixture);

      if (linked) {
        const creditCard = await prisma.creditCard.findUniqueOrThrow({ where: { accountId: fixture.card.id } });
        const cycle = dates.argentinaMonthRangeUtc(year, month);
        const statement = await prisma.cardStatement.create({
          data: {
            householdId, creditCardId: creditCard.id, currency: "ARS", periodYear: year, periodMonth: month,
            cycleStartDate: cycle.start, cycleEndDate: cycle.end, status: "CLOSED_PENDING_PAYMENT",
          },
        });
        await cards.addManualMovementToStatement(fixture.user.id, statement.id, {
          householdId, description: "Compra ficticia de supermercado", amount: purchaseAmount,
          categoryId: fixture.category.id, occurredAt: `${purchaseDate}T15:00:00Z`,
        });
        await cards.reconcileStatement(fixture.user.id, statement.id, { householdId });
      } else {
        await recordPurchase(fixture);
      }

      const afterPurchase = await readDashboard(fixture);
      const purchase = await prisma.transaction.findFirstOrThrow({
        where: { householdId, type: "EXPENSE" },
        include: { statementTransactions: true },
      });
      assert.equal(purchase.origin, linked ? "CARD_SUMMARY" : "MANUAL");
      assert.equal(purchase.statementTransactions.length, linked ? 1 : 0);
      const statement = await prisma.cardStatement.findFirstOrThrow({ where: { householdId } });
      assert.equal(Number(statement.pendingAmount), purchaseAmount);

      const payment = await payStatement(fixture, statement.id);
      assert.equal(Number(payment.statement.pendingAmount), 0);
      assert.equal(payment.statement.status, "PAID");
      assert.ok(payment.payment.transactionId);
      const paymentTransaction = await prisma.transaction.findUniqueOrThrow({
        where: { id: payment.payment.transactionId },
      });
      assert.equal(paymentTransaction.type, "CARD_PAYMENT");
      assert.equal(paymentTransaction.accountId, fixture.bank.id);
      assert.equal(paymentTransaction.transferAccountId, fixture.card.id);

      const afterPayment = await readDashboard(fixture);
      assert.equal(await prisma.statementTransaction.count({ where: { transactionId: purchase.id } }), linked ? 1 : 0);
      caseTest.diagnostic(JSON.stringify({ before, afterPurchase, afterPayment }));
      assert.deepEqual(
        [before, afterPurchase, afterPayment].map(({ bank, card }) => [bank, card]),
        [[openingBankBalance, 0], [openingBankBalance, -purchaseAmount], [openingBankBalance - purchaseAmount, 0]],
      );

      assert.deepEqual([before, afterPurchase, afterPayment].map(({ expense, groceries, cashOutflows }) =>
        [expense, groceries, cashOutflows]), [[0, 0, 0], [purchaseAmount, purchaseAmount, 0], [purchaseAmount, purchaseAmount, purchaseAmount]]);
      assert.equal(afterPayment.cardPayment, purchaseAmount);
      await budgets.createBudget(fixture.user.id, { householdId, categoryId: fixture.category.id, year, month,
        currency: "ARS", plannedAmount: 50_000 });
      const plan = await budgets.listBudgets(fixture.user.id, { householdId, year, month });
      assert.equal(plan[0]?.spentAmount, purchaseAmount);
      const report = await reports.getMonthlyReport(fixture.user.id, { householdId, months: 1 });
      assert.equal(report.trend[0]?.expenses, purchaseAmount);
      assert.equal(report.topCategories[0]?.total, purchaseAmount);
    });
  }

  await t.test("reconciliation keeps the unpaid balance and can link an existing purchase without a new debit", async () => {
    const fixture = await createWorkspace(prisma, "manual-reconciliation");
    const purchase = await recordPurchase(fixture);
    await readDashboard(fixture);
    const householdId = fixture.household.id;
    const statement = await prisma.cardStatement.findFirstOrThrow({ where: { householdId } });
    assert.equal(Number(statement.pendingAmount), purchaseAmount);
    await assert.rejects(cards.reconcileStatement(fixture.user.id, statement.id, { householdId }), { status: 409 });
    await assert.rejects(cards.markStatementAsPaid(fixture.user.id, statement.id, { householdId }), { status: 409 });
    const unpaid = await prisma.cardStatement.findUniqueOrThrow({ where: { id: statement.id } });
    assert.equal(Number(unpaid.pendingAmount), purchaseAmount);
    assert.notEqual(unpaid.status, "PAID");
    const link = () => cards.linkExistingMovementToStatement(fixture.user.id, statement.id, { householdId, transactionId: purchase.id });
    const first = await link();
    assert.equal((await link()).id, first.id);
    await cards.reconcileStatement(fixture.user.id, statement.id, { householdId });
    const balances = await readDashboard(fixture);
    assert.equal(balances.bank, openingBankBalance);
    assert.equal(balances.card, -purchaseAmount);
    assert.equal(balances.groceries, purchaseAmount);
    await payStatement(fixture, statement.id);
    assert.equal((await readDashboard(fixture)).card, 0);
  });

  await t.test("a payment registered in Movimientos creates a payment receipt and keeps currencies separate", async () => {
    const fixture = await createWorkspace(prisma, "movement-card-payment");
    const householdId = fixture.household.id;
    await recordPurchase(fixture);
    await readDashboard(fixture);
    const statement = await prisma.cardStatement.findFirstOrThrow({ where: { householdId } });
    await prisma.cardStatement.update({ where: { id: statement.id }, data: { dueDate: new Date(`${period}-24T15:00:00Z`) } });
    assert.equal((await readDashboard(fixture)).available, 65_000);
    const input = {
      householdId, accountId: fixture.bank.id, transferAccountId: fixture.card.id,
      type: "TRANSFER", amount: purchaseAmount, occurredAt: paymentDate,
    };
    await assert.rejects(createTransaction(fixture.user.id, createTransactionSchema.parse({ ...input, currency: "USD" })), { status: 400 });
    const payment = await createTransaction(fixture.user.id, createTransactionSchema.parse({ ...input, currency: "ARS" }));
    const receipt = await prisma.cardPayment.findFirstOrThrow({ where: { transactionId: payment.id } });
    assert.equal(receipt.statementId, statement.id);
    assert.equal(Number(receipt.amount), purchaseAmount);
    const end = await readDashboard(fixture);
    assert.equal(end.bank, 65_000);
    assert.equal(end.card, 0);
    assert.equal(end.available, 65_000);
    assert.equal(end.expense, purchaseAmount);
  });

  await t.test("accounts can be archived and restored with or without transactions", async () => {
    const fixture = await createWorkspace(prisma, "archive");
    await recordPurchase(fixture);
    for (const account of [fixture.bank, fixture.card]) {
      const key = { householdId: fixture.household.id };
      await accounts.archiveAccount(fixture.user.id, account.id, key.householdId);
      assert.ok(!(await accounts.listAccounts(fixture.user.id, { ...key, includeArchived: false })).accounts.some((a) => a.id === account.id));
      assert.ok((await accounts.listAccounts(fixture.user.id, { ...key, includeArchived: true })).accounts.some((a) => a.id === account.id && a.isArchived));
      await accounts.unarchiveAccount(fixture.user.id, account.id, key.householdId);
      assert.ok((await accounts.listAccounts(fixture.user.id, { ...key, includeArchived: false })).accounts.some((a) => a.id === account.id));
    }
  });

  await t.test("Trinity applies each approved change once, checks scopes and handles partial progress", async () => {
    const fixture = await createWorkspace(prisma, "trinity");
    const { user, household, bank, category } = fixture;
    const grant = await integration.issueIntegrationGrant(user.id, household.id, [
      "expenses.create", "expenses.read", "expenses.update", "expenses.delete", "expenses.restore", "debts.create",
    ]);
    const send = (...operations: unknown[]) => integration.runIntegrationBatch(grant.token, operations);
    const create = {
      action: "expenses.create", operationId: randomUUID(), accountId: bank.id, categoryId: category.id,
      currency: "ARS", amount: purchaseAmount, description: "Supermercado Trinity", occurredAt: purchaseDate,
    };
    const debt = {
      action: "debts.create", operationId: randomUUID(), name: "Préstamo ficticio", currency: "USD",
      type: "LOAN", originalAmount: 20, outstandingAmount: 30,
    };
    const [saved, failed] = await send(create, debt);
    assert.equal(saved.status, "completed");
    assert.equal(failed.status, "failed");
    const [retry, correctedDebt] = await send(create, { ...debt, outstandingAmount: 20 });
    assert.equal((retry as { resourceId?: string }).resourceId, (saved as { resourceId?: string }).resourceId);
    assert.equal(correctedDebt.status, "completed");
    assert.deepEqual((await debts.listDebts(user.id, { householdId: household.id })).outstandingByCurrency, { USD: 20 });
    assert.equal((await readDashboard(fixture)).bank, 65_000);
    const transactionId = (saved as { resourceId: string }).resourceId;
    const [blocked] = await send({ action: "accounts.read" });
    assert.equal((blocked as { code?: number }).code, 403);
    const second = { ...create, operationId: randomUUID(), amount: 10 };
    const [duplicateText] = await send(second);
    const [search] = await send({ action: "expenses.read", search: "Supermercado Trinity", currency: "ARS", period, scope: "hogar" });
    assert.equal((search as { matches: unknown[] }).matches.length, 2);
    assert.equal((await send({ action: "expenses.delete", operationId: randomUUID(), phase: "preview" }))[0].status, "failed");
    const otherId = (duplicateText as { resourceId: string }).resourceId;

    async function change(action: string, id: string, extra: Record<string, unknown> = {}) {
      const operationId = randomUUID();
      const command = { action, operationId, transactionId: id, ...extra };
      assert.equal((await send({ ...command, phase: "preview" }))[0].status, "confirmation_required");
      assert.equal((await send({ ...command, phase: "confirm" }))[0].status, "confirmation_required");
      await integration.approveIntegrationOperation(user.id, household.id, operationId);
      assert.equal((await send({ ...command, phase: "confirm" }))[0].status, "completed");
      assert.equal((await send({ ...command, phase: "confirm" }))[0].status, "completed");
    }

    await change("expenses.delete", otherId);
    await change("expenses.update", transactionId, { amount: 32_000 });
    assert.equal((await readDashboard(fixture)).bank, 68_000);
    assert.equal((await readDashboard(fixture)).groceries, 32_000);
    await change("expenses.delete", transactionId);
    assert.equal((await readDashboard(fixture)).bank, 100_000);
    assert.equal((await readDashboard(fixture)).groceries, 0);
    await change("expenses.restore", transactionId);
    assert.equal((await readDashboard(fixture)).bank, 68_000);

    const purchase = await recordPurchase(fixture);
    await readDashboard(fixture);
    const statement = await prisma.cardStatement.findFirstOrThrow({ where: { householdId: household.id } });
    await cards.linkExistingMovementToStatement(user.id, statement.id, { householdId: household.id, transactionId: purchase.id });
    const [linkedEdit] = await send({ action: "expenses.delete", operationId: randomUUID(), phase: "preview", transactionId: purchase.id });
    assert.equal((linkedEdit as { code?: number }).code, 409);
    const [differentPayload] = await send({ ...create, amount: 1 });
    assert.equal((differentPayload as { code?: number }).code, 409);
    await integration.revokeIntegrationGrant(user.id, grant.id);
    await assert.rejects(send(create), { status: 401 });
  });

  await t.test("a recurring invoice stores the billed period separately from the paid date", async () => {
    const fixture = await createWorkspace(prisma, "invoice");
    const householdId = fixture.household.id;
    const dueDate = new Date(`${period}-14T15:00:00Z`);
    const item = await recurring.createRecurringExpense(fixture.user.id, {
      householdId, accountId: fixture.bank.id, categoryId: fixture.category.id,
      name: "Internet ficticio", frequency: "MONTHLY", currency: "ARS", amount: 1_400, nextDueDate: dueDate,
    });
    const input = {
      householdId, accountId: fixture.bank.id, finalAmount: 1_200,
      occurredAt: `${period}-08T15:00:00Z`, billedPeriod: "2025-11", expectedDueDate: dueDate.toISOString(),
    };
    await recurring.payRecurringExpense(fixture.user.id, item.id, input);
    await assert.rejects(recurring.payRecurringExpense(fixture.user.id, item.id, input), { status: 409 });
    const listed = await recurring.listRecurringExpenses(fixture.user.id, { householdId });
    assert.equal(listed.recurringExpenses[0]?.payments[0]?.billedPeriod, input.billedPeriod);
    assert.equal(listed.recurringExpenses[0]?.payments[0]?.amount, 1_200);
    assert.equal(listed.recurringExpenses[0]?.payments[0]?.paidAt, new Date(input.occurredAt).toISOString());
    assert.equal(new Date(listed.recurringExpenses[0]!.nextDueDate).getUTCMonth(), (dueDate.getUTCMonth() + 1) % 12);
    assert.equal((await readDashboard(fixture)).bank, 98_800);
  });

  await t.test("existing workflows still work before the new migration is applied", async () => {
    const { deleteHouseholdFinancialData } = await import("../server/services/user-data");
    await db.exec(`
      DROP TABLE "IntegrationOperation", "IntegrationGrant";
      ALTER TABLE "RecurringExpenseOccurrence" DROP COLUMN "billedPeriod";
    `);
    const { user, household, bank } = await createWorkspace(prisma, "prerelease");
    const householdId = household.id;
    const nextDueDate = new Date(`${period}-14T15:00:00Z`);
    const item = await recurring.createRecurringExpense(user.id, {
      householdId, accountId: bank.id, name: "Servicio sin migrar", frequency: "MONTHLY", currency: "ARS",
      amount: 1_400, nextDueDate,
    });
    const payment = { householdId, accountId: bank.id, occurredAt: `${period}-08T15:00:00Z` };
    await assert.rejects(recurring.payRecurringExpense(user.id, item.id, { ...payment, billedPeriod: period }), { status: 409 });
    await recurring.payRecurringExpense(user.id, item.id, payment);
    const before = await recurring.listRecurringExpenses(user.id, { householdId });
    assert.equal(before.billingPeriodsAvailable, false);
    assert.equal(before.recurringExpenses[0]?.payments[0]?.amount, 1_400);
    await deleteHouseholdFinancialData(householdId, user.id);
    assert.equal(await prisma.transaction.count({ where: { householdId } }), 0);

    const migration = await readFile(new URL(
      "../prisma/migrations/20261207010000_integration_access_and_recurring_billing/migration.sql", import.meta.url,
    ), "utf8");
    await db.exec(migration);
    assert.equal((await recurring.listRecurringExpenses(user.id, { householdId })).billingPeriodsAvailable, true);
  });
});
