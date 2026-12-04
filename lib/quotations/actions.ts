"use server";

import { revalidatePath } from "next/cache";
import { AuthError, assertPermission } from "@/lib/auth/guards";
import { callRpc } from "@/lib/documents/rpc";
import { salesOrderSchema, updateSalesOrderSchema } from "@/lib/validation/schemas";
import type { z } from "zod";

type Result = { ok: true; id: string } | { ok: false; error: string };

function denied(err: unknown): Result {
  if (err instanceof AuthError) return { ok: false, error: err.message };
  if (err instanceof Error) return { ok: false, error: err.message.replace(/^.*ERROR:\s*/i, "").trim() || "Request failed" };
  return { ok: false, error: "Request failed" };
}

function toRpcPayload(data: z.infer<typeof salesOrderSchema>, actorId: string) {
  return {
    customer_id: data.customer_id,
    delivery_address: data.delivery_address || "",
    order_date: data.order_date,
    term: data.term || "",
    reference_no: data.reference_no || "",
    order_type: data.order_type || "",
    sales_employee_id: data.sales_employee_id || actorId,
    remarks: data.remarks || "",
    lines: data.lines.map((line) => ({
      item_id: line.item_id,
      quantity: line.quantity,
      unit_price: line.unit_price,
      uom: line.uom || "PCS",
      model: line.model || "",
      serial_no: line.serial_no || "",
      barcode: line.barcode || "",
      description: line.description || "",
    })),
  };
}

function revalidateQuotation(id?: string, salesOrderId?: string) {
  revalidatePath("/quotations");
  revalidatePath("/sales-orders");
  if (id) {
    revalidatePath(`/quotations/${id}`);
    revalidatePath(`/quotations/${id}/edit`);
  }
  if (salesOrderId) revalidatePath(`/sales-orders/${salesOrderId}`);
}

export async function saveQuotation(formData: FormData): Promise<Result> {
  let profile;
  try {
    profile = await assertPermission("quotations.write");
  } catch (err) {
    return denied(err);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(String(formData.get("payload") || ""));
  } catch {
    return { ok: false, error: "Invalid quotation" };
  }
  if (!payload || typeof payload !== "object") return { ok: false, error: "Invalid quotation" };
  const record = payload as Record<string, unknown>;
  const editing = typeof record.id === "string" && record.id.length > 0;
  const parsed = editing ? updateSalesOrderSchema.safeParse(payload) : salesOrderSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid quotation" };
  try {
    const rpcPayload = toRpcPayload(parsed.data, profile.id);
    const id = "id" in parsed.data
      ? await callRpc<string>("update_quotation", { p_id: parsed.data.id, payload: rpcPayload })
      : await callRpc<string>("create_quotation", { payload: rpcPayload });
    revalidateQuotation(id);
    return { ok: true, id };
  } catch (err) {
    return denied(err);
  }
}

export async function convertQuotation(formData: FormData): Promise<Result> {
  try {
    await assertPermission("quotations.write");
  } catch (err) {
    return denied(err);
  }
  const id = String(formData.get("id") || "");
  if (!id) return { ok: false, error: "Quotation not found" };
  try {
    const salesOrderId = await callRpc<string>("convert_quotation_to_sales_order", { p_id: id });
    revalidateQuotation(id, salesOrderId);
    return { ok: true, id: salesOrderId };
  } catch (err) {
    return denied(err);
  }
}
