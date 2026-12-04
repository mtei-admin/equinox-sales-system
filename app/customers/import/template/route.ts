import { requirePermission } from "@/lib/auth/guards";
import { workbookBuffer } from "@/lib/imports/workbook";

export async function GET() {
  await requirePermission("imports.manage");
  const body = await workbookBuffer("customer");
  return new Response(new Uint8Array(body), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": "attachment; filename=\"equinox-customers.xlsx\"",
    },
  });
}
