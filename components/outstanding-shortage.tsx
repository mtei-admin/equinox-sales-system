import { Card } from "@/components/page-header";
import { Can } from "@/components/can";
import { RecordShortageForm } from "@/components/forms/variance-actions";
import type { OutstandingShortageLine } from "@/lib/purchasing/queries";
import { formatQty } from "@/lib/utils";

export function OutstandingShortagePanel({
  rows,
  unavailable,
}: {
  rows: OutstandingShortageLine[];
  unavailable: boolean;
}) {
  return (
    <Card className="mb-4">
      <h2 className="border-b border-eq-line px-4 py-3 text-sm font-semibold">Record shortage</h2>
      <p className="px-4 pt-3 text-sm text-eq-slate">
        Record a bill of lading line that will not arrive, including when no further units are received and no receiving report is needed. The recorded quantity stays incoming until Approve Shortage Settlement.
      </p>
      {unavailable ? <p className="px-4 py-4 text-sm text-eq-slate">Shortage lines are unavailable.</p> : null}
      {!unavailable && rows.length === 0 ? <p className="px-4 py-4 text-sm text-eq-slate">No bill of lading line has an outstanding balance.</p> : null}
      {!unavailable && rows.length > 0 ? (
        <div className="mt-3 overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="text-left text-xs uppercase text-eq-slate">
              <tr>
                <th className="px-4 py-2">Bill of lading</th>
                <th className="px-4 py-2">Supplier</th>
                <th className="px-4 py-2">PO number</th>
                <th className="px-4 py-2">Item</th>
                <th className="px-4 py-2">Outstanding</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.bolItemId} className="border-t border-eq-line align-top">
                  <td className="px-4 py-3 font-mono text-xs">
                    {row.bolNumber}
                    {row.replacement ? <span className="mt-1 block font-sans text-eq-slate">Replacement</span> : null}
                  </td>
                  <td className="px-4 py-3">{row.supplierName || "—"}</td>
                  <td className="px-4 py-3 font-mono text-xs">{row.poNumber || "—"}</td>
                  <td className="px-4 py-3">
                    {row.itemName}
                    <p className="text-xs text-eq-slate">{row.uom}</p>
                    <Can permission="receiving-reports.write">
                      <RecordShortageForm bolItemId={row.bolItemId} billId={row.billId} outstanding={row.outstanding} />
                    </Can>
                  </td>
                  <td className="px-4 py-3">{formatQty(row.outstanding)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Card>
  );
}
