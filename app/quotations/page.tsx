import { Card, PageHeader, PrimaryLink } from "@/components/page-header";
import { DataTable, EmptyState } from "@/components/data-table";
import { StatusBadge } from "@/components/status-badge";
import { Can } from "@/components/can";
import { inputClassName } from "@/components/form-field";
import { listQuotations } from "@/lib/quotations/queries";
import { hasQuotationFilters, parseQuotationListFilters } from "@/lib/quotations/filters";
import { formatDate, formatMoney } from "@/lib/utils";

export default async function QuotationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filters = parseQuotationListFilters(await searchParams);
  const rows = await listQuotations(filters);
  const filtered = hasQuotationFilters(filters);

  return (
    <>
      <PageHeader
        title="Proposal quotations"
        description="A quotation uses the same customer and line fields as a sales order. Saving it does not commit inventory."
        actions={
          <Can permission="quotations.write">
            <PrimaryLink href="/quotations/new">New proposal quotation</PrimaryLink>
          </Can>
        }
      />
      <Card>
        <form method="get" action="/quotations" className="flex flex-wrap items-end gap-3 border-b border-eq-line px-4 py-3">
          <label className="min-w-[12rem] flex-1">
            <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-eq-slate">Search</span>
            <input className={inputClassName} name="q" defaultValue={filters.q} placeholder="Number, customer, reference…" />
          </label>
          <label className="w-44">
            <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-eq-slate">Status</span>
            <select className={inputClassName} name="status" defaultValue={filters.status}>
              <option value="all">All statuses</option>
              <option value="draft">Draft</option>
              <option value="converted">Converted</option>
            </select>
          </label>
          <button type="submit" className="rounded-md bg-eq-navy px-4 py-2 text-sm font-medium text-white">Apply</button>
        </form>
        <DataTable headers={["Number", "Customer", "Date", "Status", "Total"]}>
          {rows.map((row) => (
            <tr key={row.id} className="hover:bg-eq-mist/60">
              <td className="px-4 py-3 font-mono text-xs">
                <a className="text-eq-navy underline" href={`/quotations/${row.id}`}>{row.quotation_number}</a>
              </td>
              <td className="px-4 py-3">{row.customer_name}</td>
              <td className="px-4 py-3">{formatDate(row.order_date)}</td>
              <td className="px-4 py-3"><StatusBadge status={row.status} /></td>
              <td className="px-4 py-3">{formatMoney(row.grand_total)}</td>
            </tr>
          ))}
        </DataTable>
        {rows.length === 0 ? (
          <EmptyState
            title={filtered ? "No matching quotations" : "No proposal quotations"}
            description={filtered ? "Try a different search or status filter." : "Create a quotation, then turn it into one sales order."}
          />
        ) : null}
      </Card>
    </>
  );
}
