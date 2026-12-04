"use server";

import { revalidatePath } from "next/cache";
import { AuthError, assertPermission } from "@/lib/auth/guards";
import { getAtw, getWithdrawalSlip, listOpenWithdrawalQty } from "@/lib/data/queries";
import {
  cancelWithdrawalSlip,
  createWithdrawalSlip,
  issueWithdrawalSlip,
  updateWithdrawalSlip,
} from "@/lib/documents/rpc";
import {
  assertCanCreateWithdrawalSlip,
  assertCanUpdateWithdrawalSlip,
} from "@/lib/withdrawal-slips/eligibility";
import { cancelDocumentSchema, updateWithdrawalSlipSchema, withdrawalSlipSchema } from "@/lib/validation/schemas";

export type WsActionResult = { ok: true; id: string } | { ok: false; error: string };
export type WsStatusResult = { ok: true } | { ok: false; error: string };

export type WsSourceLine = {
  atw_item_id: string;
  description: string | null;
  model: string | null;
  uom: string;
  unit_price: number;
  quantity: number;
  warehouse_id: string;
};

export type WsSource =
  | {
      ok: true;
      atw_id: string;
      atw_number: string;
      document_type: string;
      customer_name: string;
      warehouse_id: string;
      lines: WsSourceLine[];
    }
  | { ok: false; error: string; existingId?: string };

function denied(err: unknown): { ok: false; error: string } {
  if (err instanceof AuthError) return { ok: false, error: err.message };
  if (err instanceof Error) return { ok: false, error: err.message };
  return { ok: false, error: "Request failed" };
}

function parseJsonPayload(formData: FormData) {
  const raw = String(formData.get("payload") || "");
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function revalidateWs(id?: string, atwId?: string) {
  revalidatePath("/withdrawal-slips");
  if (id) {
    revalidatePath(`/withdrawal-slips/${id}`);
    revalidatePath(`/withdrawal-slips/${id}/edit`);
  }
  revalidatePath("/atw-dr");
  if (atwId) revalidatePath(`/atw-dr/${atwId}`);
}

export async function loadWsSource(atwId: string): Promise<WsSource> {
  try {
    await assertPermission("withdrawal-slips.write");
  } catch (err) {
    return denied(err);
  }
  if (!atwId) return { ok: false, error: "Select an ATW/DR" };
  const doc = await getAtw(atwId);
  if (!doc) return { ok: false, error: "ATW/DR not found" };
  const withdrawn = await listOpenWithdrawalQty(atwId);
  const sourceLines = doc.atw_document_items.map((line) => ({
    id: line.id,
    quantity: line.quantity,
    withdrawn: withdrawn[line.id] ?? 0,
    warehouse_id: line.warehouse_id || doc.warehouse_id,
  }));
  try {
    assertCanCreateWithdrawalSlip(doc.status, sourceLines);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Cannot create withdrawal slip";
    return {
      ok: false,
      error: message,
      existingId: doc.active_withdrawal_slip_id ?? undefined,
    };
  }
  const lines = sourceLines
    .filter((line) => line.quantity - line.withdrawn > 0)
    .map((line) => {
      const source = doc.atw_document_items.find((row) => row.id === line.id);
      return {
        atw_item_id: line.id,
        description: source?.description ?? null,
        model: source?.model ?? null,
        uom: source?.uom ?? "",
        unit_price: source?.unit_price ?? 0,
        quantity: Math.round((line.quantity - line.withdrawn + Number.EPSILON) * 100) / 100,
        warehouse_id: line.warehouse_id,
      };
    });
  return {
    ok: true,
    atw_id: doc.id,
    atw_number: doc.atw_number,
    document_type: doc.document_type,
    customer_name: doc.customer_name,
    warehouse_id: lines[0]?.warehouse_id ?? doc.warehouse_id,
    lines,
  };
}

export async function saveWithdrawalSlip(formData: FormData): Promise<WsActionResult> {
  try {
    await assertPermission("withdrawal-slips.write");
  } catch (err) {
    return denied(err);
  }

  const payload = parseJsonPayload(formData);
  const record = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  const editing = Boolean(record && typeof record.id === "string" && record.id.length > 0);
  const parsed = editing ? updateWithdrawalSlipSchema.safeParse(payload) : withdrawalSlipSchema.safeParse(payload);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid withdrawal slip" };
  }

  try {
    if (editing && "id" in parsed.data) {
      const slip = await getWithdrawalSlip(parsed.data.id);
      if (!slip) return { ok: false, error: "Withdrawal slip not found" };
      assertCanUpdateWithdrawalSlip(slip.status);
      const id = await updateWithdrawalSlip(parsed.data.id, {
        remarks: parsed.data.remarks || "",
        lines: parsed.data.lines ?? [],
      });
      revalidateWs(id, slip.atw_id);
      return { ok: true, id };
    }

    if (!("atw_id" in parsed.data) || !("warehouse_id" in parsed.data)) {
      return { ok: false, error: "Select an ATW/DR" };
    }
    const created = parsed.data;
    const atw = await getAtw(created.atw_id);
    if (!atw) return { ok: false, error: "ATW/DR not found" };
    const withdrawn = await listOpenWithdrawalQty(atw.id);
    const sourceLines = atw.atw_document_items.map((line) => ({
      id: line.id,
      quantity: line.quantity,
      withdrawn: withdrawn[line.id] ?? 0,
      warehouse_id: line.warehouse_id || atw.warehouse_id,
    }));
    const lineWarehouse = sourceLines.find((line) => line.warehouse_id === created.warehouse_id);
    if (!lineWarehouse) {
      return { ok: false, error: "Withdrawal slip warehouse must match the ATW/DR line warehouse" };
    }
    assertCanCreateWithdrawalSlip(atw.status, sourceLines, created.lines, created.warehouse_id);
    const id = await createWithdrawalSlip({
      atw_id: created.atw_id,
      warehouse_id: created.warehouse_id,
      remarks: created.remarks || "",
      lines: created.lines ?? sourceLines
        .filter((line) => line.warehouse_id === created.warehouse_id && line.quantity - line.withdrawn > 0)
        .map((line) => ({
          atw_item_id: line.id,
          quantity: Math.round((line.quantity - line.withdrawn + Number.EPSILON) * 100) / 100,
        })),
    });
    revalidateWs(id, created.atw_id);
    return { ok: true, id };
  } catch (err) {
    return denied(err);
  }
}

export async function issueWithdrawalSlipAction(formData: FormData): Promise<WsStatusResult> {
  try {
    await assertPermission("withdrawal-slips.write");
  } catch (err) {
    return denied(err);
  }
  const id = String(formData.get("id") || "");
  if (!id) return { ok: false, error: "Withdrawal slip is required" };
  try {
    await issueWithdrawalSlip(id);
    revalidateWs(id);
    return { ok: true };
  } catch (err) {
    return denied(err);
  }
}

export async function cancelWithdrawalSlipAction(formData: FormData): Promise<WsStatusResult> {
  try {
    await assertPermission("withdrawal-slips.write");
  } catch (err) {
    return denied(err);
  }
  const parsed = cancelDocumentSchema.safeParse({
    id: formData.get("id"),
    reason: formData.get("reason"),
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid cancellation" };
  }
  try {
    await cancelWithdrawalSlip(parsed.data.id, parsed.data.reason);
    revalidateWs(parsed.data.id);
    return { ok: true };
  } catch (err) {
    return denied(err);
  }
}
