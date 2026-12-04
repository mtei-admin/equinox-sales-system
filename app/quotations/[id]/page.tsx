import { notFound } from "next/navigation";
import { Card, PageHeader, PrimaryLink, SecondaryLink } from "@/components/page-header";
import { StatusBadge } from "@/components/status-badge";
import { Can } from "@/components/can";
import { CreateSalesOrderFromQuotation } from "@/components/forms/quotation-actions";
import { getQuotation } from "@/lib/quotations/queries";
import { formatDate, formatMoney, formatQty } from "@/lib/utils";

export default async function QuotationDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const quote = await getQuotation(id);
  if (!quote) notFound();
  const editable = quote.status === "draft" && !quote.sales_order_id;

  return (
    <>
      <PageHeader
        title={quote.quotation_number}
        description={quote.customer_name}
        actions={
          <>
            {editable ? (
              <Can permission="quotations.write">
                <PrimaryLink href={`/quotations/${quote.id}/edit`}>Edit</PrimaryLink>
              </Can>
            ) : null}
            <Can permission="quotations.write">
              <CreateSalesOrderFromQuotation quotationId={quote.id} />
            </Can>
            {quote.sales_order_id ? (
              <SecondaryLink href={`/sales-orders/${quote.sales_order_id}`}>Open sales order</SecondaryLink>
            ) : null}
            <SecondaryLink href="/quotations">Back</SecondaryLink>
          </>
        }
      />
      <Card className="p-5">
        <div className="mb-4 flex flex-wrap items-center gap-3 text-sm text-eq-slate">
          <StatusBadge status={quote.status} />
          <span>{formatDate(quote.order_date)}</span>
          <span>Total qty {formatQty(quote.total_quantity)}</span>
          <span>Grand total {formatMoney(quote.grand_total)}</span>
        </div>
        <p className="mb-4 text-sm text-eq-slate">This quotation does not commit inventory. Create sales order copies it once, and the sales order follows the normal draft and open rules.</p>
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <dt className="text-xs uppercase tracking-wide text-eq-slate">Customer</dt>
            <dd className="mt-1 text-sm">{quote.customer_name}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-eq-slate">Delivery address</dt>
            <dd className="mt-1 text-sm">{quote.delivery_address ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-eq-slate">Sales employee</dt>
            <dd className="mt-1 text-sm">{quote.sales_employee_name ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-eq-slate">Term</dt>
            <dd className="mt-1 text-sm">{quote.term ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-eq-slate">Order type</dt>
            <dd className="mt-1 text-sm">{quote.order_type ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-eq-slate">Reference</dt>
            <dd className="mt-1 text-sm">{quote.reference_no ?? "—"}</dd>
          </div>
        </dl>
        {quote.remarks ? <p className="mt-4 text-sm text-eq-slate">{quote.remarks}</p> : null}
        <h2 className="mt-6 text-sm font-semibold text-eq-ink">Lines</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="text-left text-xs uppercase text-eq-slate">
              <tr>
                <th className="py-2 pr-3">Item</th>
                <th className="py-2 pr-3">Qty</th>
                <th className="py-2 pr-3">Price</th>
                <th className="py-2">Amount</th>
              </tr>
            </thead>
            <tbody>
              {quote.quotation_items.map((line) => (
                <tr key={line.id} className="border-t border-eq-line">
                  <td className="py-2 pr-3">
                    <p>{line.description ?? line.model ?? "Item"}</p>
                    <p className="text-xs text-eq-slate">{[line.model, line.barcode].filter(Boolean).join(" · ") || line.uom}</p>
                  </td>
                  <td className="py-2 pr-3">{formatQty(line.quantity)} {line.uom}</td>
                  <td className="py-2 pr-3">{formatMoney(line.unit_price)}</td>
                  <td className="py-2">{formatMoney(line.total_amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
