import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
import { argentinaMonthKey, argentinaMonthRangeUtc } from "../lib/dates";
import { allocateHouseholdMonth, type HouseholdExpense, type HouseholdMonthTotals } from "../server/services/household-allocation";
import { householdContributionSchema } from "../server/schemas/household-contributions";

function expense(id: string, amount: number, extra: Partial<HouseholdExpense> = {}): HouseholdExpense {
  return { id, amount, currency: "ARS", categoryId: "luz", categoryName: "Luz", description: id, occurredAt: "2026-01-10", ...extra };
}

function assertReconciles(total: HouseholdMonthTotals) {
  for (const rows of [total.items, total.categories]) {
    for (const key of ["original", "assigned", "direct", "historical", "net"] as const) {
      assert.equal(rows.reduce((sum, row) => sum + Math.round(row[key] * 100), 0), Math.round(total[key] * 100), key);
    }
    for (const row of rows) {
      assert.equal(Math.round(row.net * 100), Math.round(row.original * 100) -
        Math.round(row.assigned * 100) - Math.round(row.direct * 100) - Math.round(row.historical * 100));
    }
  }
}

it("prorratea aportes múltiples, aplica primero los puntuales y separa pagos directos y monedas", () => {
  const luz = expense("luz", 100);
  const gas = expense("gas", 200, { categoryId: "gas", categoryName: "Gas" });
  const usd = expense("usd", 10, { currency: "USD" });
  const transfers = [
    { id: "1", currency: "ARS", amount: 70, targetExpenseId: "luz" },
    { id: "2", currency: "ARS", amount: 80, targetExpenseId: "luz" },
    { id: "3", currency: "ARS", amount: 40, targetExpenseId: null },
    { id: "4", currency: "ARS", amount: 60, targetExpenseId: null },
    { id: "5", currency: "USD", amount: 15, targetExpenseId: null },
  ] as const;
  const [ars, dollars] = allocateHouseholdMonth([luz, gas, usd], [...transfers], [expense("internet", 50)]);
  assert.deepEqual([ars.original, ars.received, ars.assigned, ars.direct, ars.unapplied, ars.net], [350, 250, 200, 50, 50, 100]);
  const items = Object.fromEntries(ars.items.map(({ id, assigned, net }) => [id, [assigned, net]]));
  assert.deepEqual(items, { gas: [100, 100], luz: [100, 0], internet: [0, 0] });
  assert.deepEqual([dollars.original, dollars.assigned, dollars.unapplied, dollars.net], [10, 10, 5, 0]);
  assertReconciles(ars);
  assertReconciles(dollars);
});

it("reparte cada centavo en orden estable y preserva la cobertura histórica", () => {
  const expenses = [expense("c", 0.01), expense("b", 0.01), expense("a", 0.02, { historicalNet: 0.01 })];
  const contributions = [{ id: "payment", currency: "ARS", amount: 0.02, targetExpenseId: null }] as const;
  const [total] = allocateHouseholdMonth(expenses, [...contributions], []);
  assert.deepEqual(total, allocateHouseholdMonth([...expenses].reverse(), [...contributions], [])[0]);
  assert.deepEqual(total.items.map(({ id, assigned }) => [id, assigned]), [["a", 0.01], ["b", 0.01], ["c", 0]]);
  assertReconciles(total);
});

it("deja sin aplicar aportes sin gastos o con una factura que dejó de ser elegible", () => {
  const [empty] = allocateHouseholdMonth([], [{ id: "1", currency: "ARS", amount: 40, targetExpenseId: null }], []);
  const [missingTarget] = allocateHouseholdMonth(
    [expense("otro", 35)],
    [{ id: "1", currency: "ARS", amount: 40, targetExpenseId: "factura-que-cambio-de-mes" }],
    [],
  );
  assert.deepEqual([empty.original, empty.unapplied, empty.net], [0, 40, 0]);
  assert.deepEqual([missingTarget.assigned, missingTarget.unapplied, missingTarget.net], [0, 40, 35]);
  assertReconciles(empty);
  assertReconciles(missingTarget);
});

const database = process.env.MERIDIAN_APORTES_TEST_DATABASE_URL;
it("verifica recálculo, fechas, saldos, duplicados, tarjeta, reportes y anulación en base aislada", {
  skip: database ? false : "Definí MERIDIAN_APORTES_TEST_DATABASE_URL para correr la integración local.",
}, async () => {
  const target = new URL(database!);
  assert.equal(target.protocol, "postgresql:");
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(target.hostname));
  assert.equal(target.pathname, "/meridian_aportes_test");
  process.env.DATABASE_URL = database;
  process.env.DIRECT_URL = database;
  const { prisma } = await import("../lib/prisma");
  const { createTransaction, listTransactions, updateTransaction } = await import("../server/services/transactions");
  const { createTransactionSchema } = await import("../server/schemas/transactions");
  const { payCardStatement } = await import("../server/services/credit-cards");
  const { getDashboardSummary } = await import("../server/services/dashboard");
  const { getMonthlyReport } = await import("../server/services/reports");
  const {
    registerHouseholdContribution, getHouseholdAllocationMonths, editHouseholdContribution, voidHouseholdContribution,
  } = await import("../server/services/household-contributions");

  try {
    const userProfileId = (await prisma.userProfile.create({
      data: { supabaseId: randomUUID(), email: `${randomUUID()}@example.test`, onboardingCompletedAt: new Date() },
    })).id;
    const householdId = (await prisma.household.create({
      data: { name: "Aportes de prueba", createdById: userProfileId, members: { create: { userProfileId, role: "OWNER", status: "ACTIVE" } } },
    })).id;
    const scope = { userProfileId, householdId };
    const workspace = { householdId, createdById: userProfileId };
    const bank = await prisma.account.create({
      data: { ...workspace, name: "Banco de prueba", type: "BANK", currency: "ARS", openingBalance: 2_000_000, currentBalance: 2_000_000 },
    });
    const cardAccount = await prisma.account.create({
      data: { ...workspace, name: "Tarjeta de prueba", type: "CREDIT_CARD", currency: "ARS" },
    });
    const card = await prisma.creditCard.create({ data: { ...workspace, name: cardAccount.name, accountId: cardAccount.id } });
    const light = await prisma.category.create({ data: { ...workspace, name: "Luz", type: "EXPENSE" } });
    const rent = await prisma.category.create({ data: { ...workspace, name: "Alquiler", type: "EXPENSE" } });
    const personal = await prisma.category.create({ data: { ...workspace, name: "Gimnasio", type: "EXPENSE" } });
    const monthKey = argentinaMonthKey(new Date());
    const [year, month] = monthKey.split("-").map(Number);
    const { start, end } = argentinaMonthRangeUtc(year, month);
    const receiptMonth = argentinaMonthKey(new Date(end.getTime() + 86_400_000));
    const receivedAt = `${receiptMonth}-04`;
    const occurredAt = `${monthKey}-03`;
    const balance = async (id = bank.id) => Number((await prisma.account.findUniqueOrThrow({ where: { id } })).currentBalance);
    const transaction = (fields: object) => createTransaction(userProfileId, createTransactionSchema.parse({
      householdId, accountId: bank.id, type: "EXPENSE", currency: "ARS", occurredAt, ...fields,
    }));
    const totals = async () => (await getHouseholdAllocationMonths(scope, [monthKey]))[0].totals[0];

    const lightBill = await transaction({ categoryId: light.id, amount: 100_000, description: "Factura de luz" });
    await transaction({ categoryId: rent.id, amount: 900_000 });
    await transaction({ categoryId: personal.id, amount: 15_000 });
    assert.equal(await balance(), 985_000);

    const incoming = await transaction({ type: "INCOME", amount: 300_000, occurredAt: receivedAt, description: "Transferencia de Zoi" });
    const linked = householdContributionSchema.parse({ source: "linked", contributor: "Zoi", monthKey, receiptId: incoming.id, targetExpenseId: null });
    const requestId = randomUUID();
    await registerHouseholdContribution(scope, requestId, linked);
    const retried = await registerHouseholdContribution(scope, requestId, linked);
    assert.equal(retried.id, requestId);
    await assert.rejects(registerHouseholdContribution(scope, randomUUID(), linked), { status: 409 });
    assert.equal(await prisma.transaction.count({ where: { householdId, type: "INCOME" } }), 1);
    assert.equal(await balance(), 1_285_000);
    const receiptMovements = await listTransactions(userProfileId, { householdId, limit: 50 });
    assert.ok(receiptMovements.data.find(({ id }) => id === incoming.id)?.householdContributions.length);
    assert.equal(receiptMovements.totals?.byCurrency.ARS.income, 0);
    assert.equal(argentinaMonthKey(incoming.occurredAt), receiptMonth);
    assert.deepEqual((await getHouseholdAllocationMonths(scope, [receiptMonth]))[0].totals, []);

    const initial = await totals();
    assert.deepEqual([initial.original, initial.assigned, initial.coverage, initial.net], [1_000_000, 300_000, 30, 700_000]);
    const lightInitial = initial.items.find(({ id }) => id === lightBill.id)!;
    assert.deepEqual([lightInitial.original, lightInitial.assigned, lightInitial.net], [100_000, 30_000, 70_000]);
    assertReconciles(initial);

    const statement = await prisma.cardStatement.create({
      data: { householdId, creditCardId: card.id, currency: "ARS", periodYear: year, periodMonth: month,
        cycleStartDate: start, cycleEndDate: end, status: "CLOSED_PENDING_PAYMENT", totalAmount: 200_000, pendingAmount: 200_000 },
    });
    await transaction({ accountId: cardAccount.id, categoryId: rent.id, amount: 200_000 });
    assert.equal(await balance(), 1_285_000);
    assert.equal(await balance(cardAccount.id), -200_000);
    await payCardStatement(userProfileId, statement.id, { householdId, sourceAccountId: bank.id, amount: 200_000, kind: "CUSTOM", paidAt: new Date(occurredAt) });
    assert.equal(await balance(), 1_085_000);
    assert.equal(await balance(cardAccount.id), 0);
    const updated = await totals();
    assert.deepEqual([updated.original, updated.assigned, updated.coverage, updated.net], [1_200_000, 300_000, 25, 900_000]);
    assert.equal(updated.items.find(({ id }) => id === lightBill.id)?.net, 75_000);
    assertReconciles(updated);

    const dashboard = await getDashboardSummary(userProfileId, householdId, year, month);
    const report = await getMonthlyReport(userProfileId, { householdId, months: 1 });
    assert.equal(dashboard.householdCosts[0].net, updated.net);
    assert.equal(report.householdCosts[0].totals[0].net, updated.net);
    assert.equal(report.householdCosts[0].totals[0].categories.find(({ id }) => id === light.id)?.net, 75_000);
    const receiptDashboard = await getDashboardSummary(userProfileId, householdId, end.getUTCFullYear(), end.getUTCMonth() + 1);
    assert.equal(receiptDashboard.metrics.income, 0);

    await updateTransaction(userProfileId, lightBill.id, { householdId, amount: 120_000 });
    assert.equal((await totals()).net, 920_000);
    assert.equal(await balance(), 1_065_000);

    const main = householdContributionSchema.parse({
      source: "new", contributor: "Zoi", monthKey, accountId: bank.id,
      currency: "ARS", receivedAt, amount: "50000", targetExpenseId: lightBill.id,
    });
    const mainId = randomUUID();
    await registerHouseholdContribution(scope, mainId, main);
    assert.equal(await balance(), 1_115_000);
    assert.equal(main.source, "new");
    await editHouseholdContribution(scope, mainId, { ...main, amount: 60_000 });
    assert.equal(await balance(), 1_125_000);

    const direct = householdContributionSchema.parse({
      source: "direct", contributor: "Zoi", monthKey, amount: "80000", currency: "ARS", receivedAt,
      directCategoryId: rent.id, directDescription: "Factura pagada por Zoi",
    });
    const directId = randomUUID();
    const payment = await registerHouseholdContribution(scope, directId, direct);
    assert.equal(payment.receiptId, null);
    assert.equal(await balance(), 1_125_000);
    const withDirect = await totals();
    assert.deepEqual([withDirect.original, withDirect.direct, withDirect.assigned, withDirect.net], [1_300_000, 80_000, 360_000, 860_000]);
    assertReconciles(withDirect);

    await voidHouseholdContribution(scope, directId, "keep");
    await voidHouseholdContribution(scope, mainId, "reverse");
    await voidHouseholdContribution(scope, mainId, "reverse");
    assert.equal(await balance(), 1_065_000);
    await voidHouseholdContribution(scope, requestId, "keep");
    assert.equal(await balance(), 1_065_000);
    assert.equal((await totals()).net, 1_220_000);
    const relinkId = randomUUID();
    await registerHouseholdContribution(scope, relinkId, linked);
    assert.equal(await balance(), 1_065_000);
    await voidHouseholdContribution(scope, relinkId, "reverse");
    assert.equal(await balance(), 765_000);
    assert.equal((await totals()).received, 0);
  } finally {
    await prisma.$disconnect();
  }
});
