import { PageHeader, SecondaryLink } from "@/components/page-header";
import { MasterImportForm } from "@/components/forms/master-import-form";
import { commitItemImport, previewItemImport } from "@/lib/imports/actions";

export default function ItemImportPage() {
  return (
    <>
      <PageHeader
        title="Import items"
        description="Admin only. Download the template, preview every row, then save. The import does not change stock, inventory serials, or warehouse balances."
        actions={<SecondaryLink href="/items">Back to items</SecondaryLink>}
      />
      <MasterImportForm
        kindLabel="Item"
        templateHref="/items/import/template"
        listHref="/items"
        previewAction={previewItemImport}
        commitAction={commitItemImport}
      />
    </>
  );
}
