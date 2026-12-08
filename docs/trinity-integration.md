# Integración privada de Meridian

En una instancia de pruebas, aplicá la migración de integración y ejecutá Meridian con `MERIDIAN_TRINITY_ENABLED=1`. En **Ajustes → Datos y privacidad → Acceso de Trinity**, elegí el espacio por su ID, marcá los permisos y generá un acceso. El token se muestra una vez, dura siete días y se puede revocar desde la misma pantalla. Usá HTTPS fuera de loopback.

El cliente envía `POST /api/integrations/trinity` con `Authorization: Bearer <token>`, `Content-Type: application/json` y un arreglo `operations` de hasta diez operaciones. Los permisos y el espacio se toman del acceso emitido por Meridian.

| Acción | Campos |
| --- | --- |
| `accounts.read` | `currency` e `includeArchived` opcionales |
| `expenses.read` | `transactionId`, `search`, `accountId`, `categoryId`, `currency`, `amount`, `scope`, `period` o `from`/`to`, todos opcionales |
| `expenses.create` | `operationId`, `accountId`, `currency`, `amount`, `description`, `occurredAt` y `categoryId` opcional |
| `expenses.update` | `operationId`, `transactionId`, `amount`, `phase` |
| `expenses.delete`, `expenses.restore` | `operationId`, `transactionId`, `phase` |
| `debts.create` | `operationId`, `name`, `type` (`LOAN`, `INSTALLMENT` u `OTHER`), `currency`, `originalAmount`, `outstandingAmount` |

Las fechas usan `AAAA-MM-DD` y el período usa `AAAA-MM`. Si la búsqueda devuelve varias coincidencias, mostralas y solicitá el ID correcto antes de armar una modificación. Cada escritura lleva un UUID estable. El cliente envía `phase: "preview"` antes de corregir, eliminar o restaurar. Tras la aprobación del titular en Ajustes, reenvía la misma operación con `phase: "confirm"`. Una vista previa caduca a los diez minutos y se invalida si el gasto cambia.

Cada operación devuelve su estado y, cuando se guardó, su `resourceId`. Un reintento con el mismo ID y los mismos datos devuelve el resultado anterior. Un lote puede guardar una operación y rechazar otra. Los gastos vinculados quedan bloqueados para cambios genéricos. El conector de chat o voz y un canal para enviar borradores de llamadas requieren verificación del lado de Trinity.

## Prueba local

Ejecutá la regresión con las dependencias del proyecto instaladas.

```sh
MERIDIAN_TEST_CARD_DASHBOARD=1 node --import tsx --test tests/card-dashboard-regression.test.ts
```

La prueba usa Prisma y Postgres en memoria con datos ficticios. Cubre consumo, resumen, caja, cuentas archivadas, facturas recurrentes y el cliente de integración.
