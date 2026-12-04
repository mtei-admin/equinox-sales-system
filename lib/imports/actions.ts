"use server";

import { revalidatePath } from "next/cache";
import { AuthError, assertPermission } from "@/lib/auth/guards";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { parseWorkbook } from "@/lib/imports/workbook";
import {
  commitPayload,
  previewImport,
  type ExistingCustomer,
  type ExistingItem,
  type ImportKind,
  type ImportMode,
  type ImportPreview,
  type ParsedRow,
} from "@/lib/imports/preview";

type PreviewResult =
  | { ok: true; preview: ImportPreview; draft: ParsedRow[]; mode: ImportMode }
  | { ok: false; error: string };

type CommitResult =
  | { ok: true; created: number; updated: number; unchanged: number }
  | { ok: false; error: string; preview?: ImportPreview };

function denied(err: unknown): { ok: false; error: string } {
  if (err instanceof AuthError) return { ok: false, error: err.message };
  if (err instanceof Error) return { ok: false, error: err.message };
  return { ok: false, error: "Request failed" };
}

function modeFrom(value: FormDataEntryValue | null): ImportMode {
  return value === "upsert" ? "upsert" : "create";
}

async function existingCustomers(): Promise<ExistingCustomer[]> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("customers")
    .select("id, name, billing_address, delivery_address, tin_number, contact_person, contact_number, payment_term, payment_term_custom, status");
  if (error) throw new Error(error.message);
  const ids = (data ?? []).map((row) => String(row.id));
  const { data: contacts } = ids.length
    ? await supabase.from("customer_contact_numbers").select("customer_id, contact_number, sort_order").in("customer_id", ids)
    : { data: [] };
  const grouped = new Map<string, string[]>();
  for (const contact of [...(contacts ?? [])].sort((a, b) => Number(a.sort_order) - Number(b.sort_order))) {
    const list = grouped.get(String(contact.customer_id)) ?? [];
    list.push(String(contact.contact_number));
    grouped.set(String(contact.customer_id), list);
  }
  return (data ?? []).map((row) => {
    const record = row as ExistingCustomer & { contact_number: string | null };
    return {
      ...record,
      status: record.status === "inactive" ? "inactive" : "active",
      contact_numbers: grouped.get(record.id) ?? (record.contact_number ? [record.contact_number] : []),
    };
  });
}

async function existingItems(): Promise<ExistingItem[]> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("items")
    .select("id, name, description, brand, model, serial_no, barcode, status");
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => {
    const record = row as ExistingItem;
    return { ...record, status: record.status === "inactive" ? "inactive" : "active" };
  });
}

async function previewKind(kind: ImportKind, formData: FormData): Promise<PreviewResult> {
  try {
    await assertPermission("imports.manage");
  } catch (err) {
    return denied(err);
  }
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose an Excel workbook" };
  if (file.size > 4_000_000) return { ok: false, error: "The workbook must be 4 MB or smaller" };
  const parsed = await parseWorkbook(kind, await file.arrayBuffer());
  if ("error" in parsed) return { ok: false, error: parsed.error };
  try {
    const customers = kind === "customer" ? await existingCustomers() : [];
    const items = kind === "item" ? await existingItems() : [];
    const mode = modeFrom(formData.get("mode"));
    return { ok: true, preview: previewImport(kind, mode, parsed.rows, customers, items), draft: parsed.rows, mode };
  } catch (err) {
    return denied(err);
  }
}

async function commitKind(kind: ImportKind, formData: FormData): Promise<CommitResult> {
  try {
    await assertPermission("imports.manage");
  } catch (err) {
    return denied(err);
  }
  let draft: ParsedRow[];
  try {
    draft = JSON.parse(String(formData.get("draft") || "")) as ParsedRow[];
  } catch {
    return { ok: false, error: "Preview the workbook again before saving" };
  }
  if (!Array.isArray(draft)) return { ok: false, error: "Preview the workbook again before saving" };
  const mode = modeFrom(formData.get("mode"));
  try {
    const customers = kind === "customer" ? await existingCustomers() : [];
    const items = kind === "item" ? await existingItems() : [];
    const preview = previewImport(kind, mode, draft, customers, items);
    if (!preview.canCommit) {
      return { ok: false, error: preview.message ?? "Fix the rows marked Error before saving", preview };
    }
    const batch = commitPayload(kind, draft, preview);
    const supabase = await createServerSupabaseClient();
    const { data, error } = await supabase.rpc("commit_master_import", {
      p_kind: kind,
      p_mode: mode,
      p_batch: batch,
    });
    if (error) return { ok: false, error: error.message.replace(/^.*ERROR:\s*/i, "").trim() || error.message, preview };
    const result = data as { created: number; updated: number; unchanged: number };
    revalidatePath(kind === "customer" ? "/customers" : "/items");
    return {
      ok: true,
      created: result.created ?? 0,
      updated: result.updated ?? 0,
      unchanged: result.unchanged ?? 0,
    };
  } catch (err) {
    return denied(err);
  }
}

export async function previewCustomerImport(formData: FormData) {
  return previewKind("customer", formData);
}

export async function commitCustomerImport(formData: FormData) {
  return commitKind("customer", formData);
}

export async function previewItemImport(formData: FormData) {
  return previewKind("item", formData);
}

export async function commitItemImport(formData: FormData) {
  return commitKind("item", formData);
}
