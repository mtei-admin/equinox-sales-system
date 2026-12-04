import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { SalesOrderForm } from "@/components/forms/sales-order-form";
import { listActiveUsers, listCompanyStock, listCustomers, listItems } from "@/lib/data/queries";
import { requirePermission } from "@/lib/auth/guards";
import { saveQuotation } from "@/lib/quotations/actions";
import { getQuotation } from "@/lib/quotations/queries";

const footnote = "Unit price and UOM are entered on the line. Amount = quantity × unit price. Saving a proposal quotation does not commit inventory.";

export default async function EditQuotationPage({ params }: { params: Promise<{ id: string }> }) {
  const profile = await requirePermission("quotations.write");
  const { id } = await params;
  const quote = await getQuotation(id);
  if (!quote) notFound();
  if (quote.status !== "draft" || quote.sales_order_id) redirect(`/quotations/${quote.id}`);

  const [customers, items, employees, stock] = await Promise.all([
    listCustomers({ q: "", status: "active" }),
    listItems({ q: "", status: "active" }),
    listActiveUsers(),
    listCompanyStock(),
  ]);

  return (
    <>
      <PageHeader title={quote.quotation_number} description="Edit the draft quotation. This does not commit inventory." />
      <SalesOrderForm
        customers={customers}
        items={items}
        stock={stock}
        employees={employees}
        currentUserId={profile.id}
        order={{ ...quote, sales_order_items: quote.quotation_items }}
        persist={saveQuotation}
        savedPath={(savedId) => `/quotations/${savedId}`}
        footnote={footnote}
      />
    </>
  );
}
