"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/page-header";
import { FormField, inputClassName } from "@/components/form-field";
import { headerTotals, soLineTotals } from "@/lib/business/totals";
import { saveWithdrawalSlip, type WsSourceLine } from "@/lib/withdrawal-slips/actions";
import { updateWithdrawalSlipSchema, withdrawalSlipSchema } from "@/lib/validation/schemas";
import { formatMoney, formatQty } from "@/lib/utils";

export function WithdrawalSlipForm({
  atwId,
  atwNumber,
  documentType,
  customerName,
  lines,
  slipId,
  remarks = "",
  warehouses = [],
  warehouseId = "",
}: {
  atwId: string;
  atwNumber: string;
  documentType: string;
  customerName: string;
  lines: WsSourceLine[];
  slipId?: string;
  remarks?: string;
  warehouses?: { id: string; name: string }[];
  warehouseId?: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [quantities, setQuantities] = useState<Record<string, number>>(() =>
    Object.fromEntries(lines.map((line) => [line.atw_item_id, line.quantity])),
  );
  const editing = Boolean(slipId);
  const typeLabel = documentType === "dr" ? "Delivery Receipt" : "ATW";
  const warehouseChoices = warehouses.filter((warehouse) =>
    lines.some((line) => (line.warehouse_id || warehouseId) === warehouse.id),
  );
  const [selectedWarehouse, setSelectedWarehouse] = useState(warehouseId || warehouseChoices[0]?.id || "");
  const visibleLines = lines.filter((line) => (line.warehouse_id || warehouseId) === selectedWarehouse);
  const totals = useMemo(
    () =>
      headerTotals(
        visibleLines.map((line) => ({
          quantity: quantities[line.atw_item_id] ?? line.quantity,
          total_amount: soLineTotals(quantities[line.atw_item_id] ?? line.quantity, line.unit_price).total_amount,
        })),
      ),
    [quantities, visibleLines],
  );

  async function onSubmit(formData: FormData) {
    setPending(true);
    setError(null);
    const payload = {
      id: slipId,
      atw_id: atwId,
      warehouse_id: String(formData.get("warehouse_id") || selectedWarehouse || warehouseId || ""),
      remarks: String(formData.get("remarks") || ""),
      lines: (editing ? lines : visibleLines).map((line) => ({
        atw_item_id: line.atw_item_id,
        quantity: quantities[line.atw_item_id] ?? line.quantity,
      })),
    };
    const parsed = editing ? updateWithdrawalSlipSchema.safeParse(payload) : withdrawalSlipSchema.safeParse(payload);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Invalid withdrawal slip");
      setPending(false);
      return;
    }
    const body = new FormData();
    body.set("payload", JSON.stringify(parsed.data));
    const result = await saveWithdrawalSlip(body);
    if (!result.ok) {
      setError(result.error);
      setPending(false);
      return;
    }
    router.push(`/withdrawal-slips/${result.id}`);
    router.refresh();
  }

  return (
    <Card className="p-5">
      <form action={onSubmit} className="space-y-5">
        <p className="text-sm text-eq-slate">
          {typeLabel} <span className="font-mono text-eq-ink">{atwNumber}</span> · {customerName}
        </p>
        <FormField label="Warehouse">
          <select
            className={inputClassName}
            name="warehouse_id"
            value={selectedWarehouse}
            required
            disabled={editing || warehouseChoices.length < 2}
            onChange={(event) => setSelectedWarehouse(event.target.value)}
          >
            {(warehouseChoices.length > 0 ? warehouseChoices : warehouses).map((warehouse) => (
              <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>
            ))}
          </select>
        </FormField>
        <p className="text-xs text-eq-slate">
          This slip uses one warehouse. Quantity can be less than the ATW/DR line. Issue posts a negative movement and
          releases that quantity once. A later slip can take what remains. Posting the same slip again is rejected.
        </p>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-eq-slate">
              <tr>
                <th className="pb-2 pr-2">Item</th>
                <th className="pb-2 pr-2">Qty</th>
                <th className="pb-2">Amount</th>
              </tr>
            </thead>
            <tbody>
              {visibleLines.map((line) => {
                const quantity = quantities[line.atw_item_id] ?? line.quantity;
                return (
                <tr key={line.atw_item_id} className="border-t border-eq-line">
                  <td className="py-2 pr-2">
                    <p>{line.description ?? line.model ?? "Item"}</p>
                    <p className="text-xs text-eq-slate">
                      {formatMoney(line.unit_price)} / {line.uom}
                    </p>
                  </td>
                  <td className="py-2 pr-2 w-28">
                    {editing ? (
                      <span>{formatQty(quantity)} {line.uom}</span>
                    ) : (
                      <input
                        className={inputClassName}
                        type="number"
                        min="0.01"
                        max={line.quantity}
                        step="0.01"
                        value={quantity}
                        onChange={(event) =>
                          setQuantities((current) => ({ ...current, [line.atw_item_id]: Number(event.target.value) }))
                        }
                      />
                    )}
                  </td>
                  <td className="py-2">{formatMoney(soLineTotals(quantity, line.unit_price).amount)}</td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <FormField label="Remarks">
          <textarea className={inputClassName} name="remarks" rows={2} defaultValue={remarks} />
        </FormField>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-eq-line pt-4">
          <div className="text-sm">
            <p>Slip qty {formatQty(totals.total_quantity)}</p>
            <p className="font-semibold text-eq-ink">Grand total {formatMoney(totals.grand_total)}</p>
          </div>
          {error ? <p className="text-sm text-rose-700">{error}</p> : null}
          <button type="submit" disabled={pending || lines.length === 0} className="rounded-md bg-eq-navy px-4 py-2 text-sm text-white disabled:opacity-60">
            {pending ? "Saving…" : editing ? "Save" : "Save draft"}
          </button>
        </div>
      </form>
    </Card>
  );
}
