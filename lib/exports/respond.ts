import { AuthError, assertPermission } from "@/lib/auth/guards";
import { workbookFor } from "@/lib/exports/excel";
import { pdfFor } from "@/lib/exports/pdf";
import type { ExportDocument } from "@/lib/exports/document";
import type { Permission } from "@/lib/permissions/policies";

export function exportFormat(value: string | null) {
  return value === "xlsx" || value === "pdf" ? value : null;
}

export async function requireExport(permission: Permission) {
  try {
    return { profile: await assertPermission(permission), error: null };
  } catch (err) {
    if (err instanceof AuthError) {
      return { profile: null, error: new Response(err.message, { status: err.status }) };
    }
    throw err;
  }
}

export async function exportResponse(document: ExportDocument, format: "xlsx" | "pdf", filename: string) {
  const body = format === "xlsx" ? await workbookFor(document) : await pdfFor(document);
  const type = format === "xlsx"
    ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    : "application/pdf";
  return new Response(new Uint8Array(body), {
    headers: {
      "Content-Type": type,
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
