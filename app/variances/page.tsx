import { Card, PageHeader } from "@/components/page-header";
import { DataTable, EmptyState } from "@/components/data-table";
import { StatusBadge } from "@/components/status-badge";
import { Can } from "@/components/can";
import { OutstandingShortagePanel } from "@/components/outstanding-shortage";
import { ApproveShortageSettlementForm } from "@/components/forms/variance-actions";
import { listOutstandingShortageLines, listVariances } from "@/lib/purchasing/queries";
import { formatQty } from "@/lib/utils";

export default async function VariancesPage() {
  const [rows, shortages] = await Promise.all([listVariances(), listOutstandingShortageLines()]);

  return (
    <>
      <PageHeader
        title="Variances"
        description="Short, damaged, and excess quantities against a bill of lading line. An open shortage stays incoming. Approve Shortage Settlement settles only the quantity entered. Damaged is the reason a unit is on hold. Voided rows stay here for audit and are left out of active totals."
      />
      <OutstandingShortagePanel rows={shortages.ok ? shortages.rows : []} unavailable={!shortages.ok} />
      <Card>
        <DataTable headers={["Bill of lading", "Receiving report", "Item", "Reason", "Type", "Qty", "Shipped", "Received", "Good", "Damaged", "Status"]}>
          {rows.map((row) => (
            <tr key={row.id}>
              <td className="px-4 py-3 font-mono text-xs">{row.bol_number}</td>
              <td className="px-4 py-3 font-mono text-xs">
                {row.receiving_report_id && row.rr_number ? (
                  <a className="text-eq-navy underline" href={`/receiving-reports/${row.receiving_report_id}`}>{row.rr_number}</a>
                ) : "—"}
              </td>
              <td className="px-4 py-3">{row.item_name}</td>
              <td className="px-4 py-3">{row.reason}</td>
              <td className="px-4 py-3 uppercase">{row.discrepancy_type}</td>
              <td className="px-4 py-3">{formatQty(row.quantity)}</td>
              <td className="px-4 py-3">{formatQty(row.shipped_qty)}</td>
              <td className="px-4 py-3">{formatQty(row.actual_received_qty)}</td>
              <td className="px-4 py-3">{formatQty(row.good_qty)}</td>
              <td className="px-4 py-3">{formatQty(row.damaged_qty)}</td>
              <td className="px-4 py-3">
                <StatusBadge status={row.voided_at ? "voided" : row.status} />
                {row.discrepancy_type === "short" && row.status === "open" && !row.voided_at ? (
                  <Can permission="variances.write">
                    <ApproveShortageSettlementForm id={row.id} outstanding={row.quantity} reportId={row.receiving_report_id ?? undefined} />
                  </Can>
                ) : null}
              </td>
            </tr>
          ))}
        </DataTable>
        {rows.length === 0 ? (
          <EmptyState title="No variances" description="Posted receiving differences appear here. A partial receipt without Record shortage is unfinished delivery, not a confirmed shortage." />
        ) : null}
      </Card>
    </>
  );
}
