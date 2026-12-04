import { Card, PageHeader, SecondaryLink } from "@/components/page-header";
import { DataTable } from "@/components/data-table";
import { StatusBadge } from "@/components/status-badge";
import { listOpenReceivingBills } from "@/lib/purchasing/queries";
import { requirePermission } from "@/lib/auth/guards";
import { formatQty } from "@/lib/utils";

export default async function NewReceivingReportPage() {
  await requirePermission("receiving-reports.write");
  const bills = await listOpenReceivingBills();

  return (
    <>
      <PageHeader
        title="New receiving report"
        description="Choose an open bill of lading, including a linked replacement bill. The receipt uses exactly one warehouse."
        actions={<SecondaryLink href="/receiving-reports">Back</SecondaryLink>}
      />
      <Card>
        {bills.ok ? (
          <>
            <DataTable headers={["Bill of lading", "Supplier", "PO number", "Kind", "Remaining", "Status", ""]}>
              {bills.rows.map((row) => (
                <tr key={row.id}>
                  <td className="px-4 py-3 font-mono text-xs">{row.bolNumber}</td>
                  <td className="px-4 py-3">{row.supplierName || "—"}</td>
                  <td className="px-4 py-3 font-mono text-xs">{row.poNumber || "—"}</td>
                  <td className="px-4 py-3">{row.replacement ? "Replacement" : "Shipment"}</td>
                  <td className="px-4 py-3">{formatQty(row.remaining)}</td>
                  <td className="px-4 py-3"><StatusBadge status={row.status} /></td>
                  <td className="px-4 py-3">
                    <a className="text-eq-navy underline" href={`/receiving-reports/receive/${row.id}`}>Create receipt</a>
                  </td>
                </tr>
              ))}
            </DataTable>
            {bills.rows.length === 0 ? <p className="px-4 py-4 text-sm text-eq-slate">No open bill of lading has a remaining quantity.</p> : null}
          </>
        ) : (
          <p className="px-4 py-4 text-sm text-eq-slate">Open bills of lading are unavailable.</p>
        )}
      </Card>
    </>
  );
}
