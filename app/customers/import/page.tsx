import { PageHeader, SecondaryLink } from "@/components/page-header";
import { MasterImportForm } from "@/components/forms/master-import-form";
import { commitCustomerImport, previewCustomerImport } from "@/lib/imports/actions";

export default function CustomerImportPage() {
  return (
    <>
      <PageHeader
        title="Import customers"
        description="Admin only. Download the template, preview every row, then save. Sales continues to use the customer form."
        actions={<SecondaryLink href="/customers">Back to customers</SecondaryLink>}
      />
      <MasterImportForm
        kindLabel="Customer"
        templateHref="/customers/import/template"
        listHref="/customers"
        previewAction={previewCustomerImport}
        commitAction={commitCustomerImport}
      />
    </>
  );
}
