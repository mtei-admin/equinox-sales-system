import { PageHeader } from "@/components/page-header";
import { SalesOrderForm } from "@/components/forms/sales-order-form";
import { listActiveUsers, listCompanyStock, listCustomers, listItems } from "@/lib/data/queries";
import { requirePermission } from "@/lib/auth/guards";
import { saveQuotation } from "@/lib/quotations/actions";

const footnote = "Unit price and UOM are entered on the line. Amount = quantity × unit price. Saving a proposal quotation does not commit inventory.";

export default async function NewQuotationPage() {
  const profile = await requirePermission("quotations.write");
  const [customers, items, employees, stock] = await Promise.all([
    listCustomers({ q: "", status: "active" }),
    listItems({ q: "", status: "active" }),
    listActiveUsers(),
    listCompanyStock(),
  ]);

  return (
    <>
      <PageHeader title="New proposal quotation" description="Customer, items, quantity, and unit price. This does not commit inventory." />
      <SalesOrderForm
        customers={customers}
        items={items}
        stock={stock}
        employees={employees}
        currentUserId={profile.id}
        persist={saveQuotation}
        savedPath={(id) => `/quotations/${id}`}
        footnote={footnote}
      />
    </>
  );
}
