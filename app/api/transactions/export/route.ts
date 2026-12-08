import { NextRequest } from "next/server";
import { TransactionType } from "@prisma/client";
import { handleApiError } from "@/server/api/http";
import { getCurrentUser } from "@/server/auth/current-user";
import { listTransactionsSchema } from "@/server/schemas/transactions";
import { exportTransactions } from "@/server/services/transactions";

export const runtime = "nodejs";

const typeLabels: Record<TransactionType, string> = {
  INCOME: "Ingreso",
  EXPENSE: "Gasto",
  TRANSFER: "Transferencia",
  ADJUSTMENT: "Ajuste",
  DEBT_PAYMENT: "Pago de deuda",
  CARD_PAYMENT: "Pago de tarjeta",
  GOAL_CONTRIBUTION: "Aporte a meta",
  INVESTMENT: "Inversión",
  PERSONAL_LOAN_GIVEN: "Préstamo otorgado",
  PERSONAL_LOAN_RETURN: "Devolución recibida",
};

function escapeCsv(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}

export async function GET(request: NextRequest) {
  try {
    const { userProfile } = await getCurrentUser();
    const input = listTransactionsSchema.parse(Object.fromEntries(request.nextUrl.searchParams));
    const items = await exportTransactions(userProfile.id, input);

    const header = ["Fecha", "Tipo", "Descripción", "Categoría", "Cuenta", "Moneda", "Monto", "Notas"];
    const rows = items.map((t) => [
      t.occurredAt.toISOString().slice(0, 10),
      t.householdContributions.length ? "Aporte al hogar" : typeLabels[t.type],
      t.description ?? "",
      t.category?.name ?? "",
      t.account.name,
      t.currency,
      t.type === "INCOME" || t.householdContributions.length ? Number(t.amount).toFixed(2) : `-${Number(t.amount).toFixed(2)}`,
      t.notes ?? "",
    ]);

    const csv = [header, ...rows]
      .map((row) => row.map((cell) => escapeCsv(String(cell))).join(","))
      .join("\n");

    const filename = `transacciones-${new Date().toISOString().slice(0, 10)}.csv`;

    return new Response("﻿" + csv, {
      headers: {
        "Content-Type": "text/csv;charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
