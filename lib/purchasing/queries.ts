import { openPurchaseOrders } from "@/lib/purchasing/open-orders";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import type {
  BillOfLadingItemRow,
  BillOfLadingRow,
  PurchaseOrderItemRow,
  PurchaseOrderRow,
  PurchasingEventRow,
  ReceivingDiscrepancyRow,
  ReceivingReportItemRow,
  ReceivingReportRow,
  SupplierRow,
} from "@/types/database";

async function client() {
  return createServerSupabaseClient();
}

export async function listSuppliers(q = "", status = "all") {
  const supabase = await client();
  let query = supabase.from("suppliers").select("*").order("name");
  if (status === "active" || status === "inactive") query = query.eq("status", status);
  if (q.trim()) {
    const pattern = `%${q.trim().replaceAll("%", "")}%`;
    query = query.or(`name.ilike.${pattern},supplier_code.ilike.${pattern},contact_person.ilike.${pattern}`);
  }
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as SupplierRow[];
}

export async function getSupplier(id: string) {
  const supabase = await client();
  const { data } = await supabase.from("suppliers").select("*").eq("id", id).maybeSingle();
  return (data as SupplierRow | null) ?? null;
}

export async function listPurchaseOrders(q = "", status = "all", from = "", to = "") {
  const supabase = await client();
  let query = supabase.from("purchase_orders").select("*").order("created_at", { ascending: false });
  if (status !== "all") query = query.eq("status", status);
  if (from) query = query.gte("po_date", from);
  if (to) query = query.lte("po_date", to);
  if (q.trim()) {
    const pattern = `%${q.trim().replaceAll("%", "")}%`;
    query = query.or(`po_number.ilike.${pattern},supplier_name.ilike.${pattern},supplier_code.ilike.${pattern}`);
  }
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as PurchaseOrderRow[];
}

export async function getPurchaseOrder(id: string) {
  const supabase = await client();
  const { data } = await supabase
    .from("purchase_orders")
    .select("*, purchase_order_items(*)")
    .eq("id", id)
    .maybeSingle();
  if (!data) return null;
  const header = data as PurchaseOrderRow & { purchase_order_items?: PurchaseOrderItemRow[] };
  const { data: bols } = await supabase
    .from("bills_of_lading")
    .select("id, bol_number, shipment_date, status")
    .eq("purchase_order_id", id)
    .order("created_at");
  const { data: reports } = await supabase
    .from("receiving_reports")
    .select("id, rr_number, receiving_date, status, bill_of_lading_id")
    .eq("purchase_order_id", id)
    .order("created_at");
  const { data: events } = await supabase
    .from("purchasing_events")
    .select("*")
    .eq("document_type", "purchase_order")
    .eq("document_id", id)
    .order("created_at");
  return {
    ...header,
    purchase_order_items: [...(header.purchase_order_items ?? [])].sort((a, b) => a.sort_order - b.sort_order),
    bills: bols ?? [],
    reports: reports ?? [],
    events: (events ?? []) as PurchasingEventRow[],
  };
}

export async function listBillsOfLading(q = "", from = "", to = "") {
  const supabase = await client();
  const { data, error } = await supabase
    .from("bills_of_lading")
    .select("*, purchase_orders(po_number, supplier_name)")
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  let scoped = data;
  if (from || to) {
    scoped = (data ?? []).filter((row) => {
      const day = String((row as { shipment_date?: string }).shipment_date ?? "").slice(0, 10);
      if (from && day < from) return false;
      if (to && day > to) return false;
      return true;
    });
  }
  const rows = (scoped ?? []) as (BillOfLadingRow & {
    purchase_orders?: { po_number: string; supplier_name: string } | { po_number: string; supplier_name: string }[] | null;
  })[];
  const needle = q.trim().toLowerCase();
  return rows
    .map((row) => {
      const po = Array.isArray(row.purchase_orders) ? row.purchase_orders[0] : row.purchase_orders;
      return { ...row, po_number: po?.po_number ?? "", supplier_name: po?.supplier_name ?? "" };
    })
    .filter((row) => {
      if (!needle) return true;
      return [row.bol_number, row.po_number, row.supplier_name].join(" ").toLowerCase().includes(needle);
    });
}

export async function getBillOfLading(id: string) {
  const supabase = await client();
  const { data } = await supabase
    .from("bills_of_lading")
    .select("*, bill_of_lading_items(*), purchase_orders(id, po_number, supplier_id, supplier_name, supplier_code, status)")
    .eq("id", id)
    .maybeSingle();
  if (!data) return null;
  const header = data as BillOfLadingRow & {
    bill_of_lading_items?: BillOfLadingItemRow[];
    purchase_orders?: { id: string; po_number: string; supplier_id: string; supplier_name: string; supplier_code: string; status: string } | null;
  };
  const { data: reports } = await supabase
    .from("receiving_reports")
    .select("id, rr_number, receiving_date, status")
    .eq("bill_of_lading_id", id)
    .order("created_at");
  const { data: events } = await supabase
    .from("purchasing_events")
    .select("*")
    .eq("document_type", "bill_of_lading")
    .eq("document_id", id)
    .order("created_at");
  return {
    ...header,
    bill_of_lading_items: [...(header.bill_of_lading_items ?? [])].sort((a, b) => a.sort_order - b.sort_order),
    reports: reports ?? [],
    events: (events ?? []) as PurchasingEventRow[],
  };
}

export async function listReceivingReports(q = "", from = "", to = "") {
  const supabase = await client();
  const { data, error } = await supabase
    .from("receiving_reports")
    .select("*, bills_of_lading(bol_number), purchase_orders(po_number, supplier_name)")
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as (ReceivingReportRow & {
    bills_of_lading?: { bol_number: string } | null;
    purchase_orders?: { po_number: string; supplier_name: string } | null;
  })[];
  const needle = q.trim().toLowerCase();
  return rows
    .map((row) => ({
      ...row,
      bol_number: row.bills_of_lading?.bol_number ?? "",
      po_number: row.purchase_orders?.po_number ?? "",
      supplier_name: row.purchase_orders?.supplier_name ?? "",
    }))
    .filter((row) => {
      const day = String(row.receiving_date ?? "").slice(0, 10);
      if (from && day < from) return false;
      if (to && day > to) return false;
      if (!needle) return true;
      return [row.rr_number, row.bol_number, row.po_number, row.supplier_name].join(" ").toLowerCase().includes(needle);
    });
}

export async function listWorkbenchPurchaseOrders() {
  try {
    return openPurchaseOrders(await listPurchaseOrders());
  } catch {
    return [];
  }
}

export async function purchasingIndicators() {
  const empty = { awaiting: 0, openPo: 0, inTransit: 0, openShort: 0 };
  try {
    const supabase = await client();
    const { data: orders, error } = await supabase.from("purchase_orders").select("status");
    if (error || !orders) return empty;
    const { data: bols } = await supabase.from("bills_of_lading").select("status");
    const { count } = await supabase
      .from("receiving_discrepancies")
      .select("id", { count: "exact", head: true })
      .eq("status", "open")
      .eq("discrepancy_type", "short");
    const openStatuses = new Set(["approved", "partially_shipped", "fully_shipped", "partially_received", "for_approval"]);
    return {
      awaiting: orders.filter((row) => row.status === "for_approval").length,
      openPo: orders.filter((row) => openStatuses.has(String(row.status)) && row.status !== "for_approval").length,
      inTransit: (bols ?? []).filter((row) => ["posted", "in_transit", "arrived", "partially_received"].includes(String(row.status))).length,
      openShort: count ?? 0,
    };
  } catch {
    return empty;
  }
}

export async function listRecentReceiptMovements() {
  try {
    const supabase = await client();
    const { data, error } = await supabase
      .from("inventory_movements")
      .select("id, item_id, quantity, source_id, reverses_movement_id, occurred_at")
      .eq("source_type", "receiving_report")
      .order("occurred_at", { ascending: false })
      .limit(8);
    if (error || !data?.length) return [];
    const reportIds = [...new Set(data.map((row) => String(row.source_id)))];
    const itemIds = [...new Set(data.map((row) => String(row.item_id)))];
    const { data: reports } = await supabase.from("receiving_reports").select("id, rr_number").in("id", reportIds);
    const { data: items } = await supabase.from("items").select("id, name").in("id", itemIds);
    const reportName = new Map((reports ?? []).map((row) => [row.id, row.rr_number]));
    const itemName = new Map((items ?? []).map((row) => [row.id, row.name]));
    return data.map((row) => ({
      id: String(row.id),
      quantity: Number(row.quantity),
      reversal: Boolean(row.reverses_movement_id),
      rrId: String(row.source_id),
      rrNumber: reportName.get(String(row.source_id)) ?? "Receiving report",
      itemName: itemName.get(String(row.item_id)) ?? "Item",
      occurredAt: String(row.occurred_at),
    }));
  } catch {
    return [];
  }
}

export async function getReceivingReport(id: string) {
  const supabase = await client();
  const { data } = await supabase
    .from("receiving_reports")
    .select("*, receiving_report_items(*), bills_of_lading(id, bol_number), purchase_orders(id, po_number, supplier_id, supplier_name)")
    .eq("id", id)
    .maybeSingle();
  if (!data) return null;
  const header = data as ReceivingReportRow & {
    receiving_report_items?: ReceivingReportItemRow[];
    bills_of_lading?: { id: string; bol_number: string } | null;
    purchase_orders?: { id: string; po_number: string; supplier_id: string; supplier_name: string } | null;
  };
  const itemIds = (header.receiving_report_items ?? []).map((line) => line.id);
  const { data: discrepancies } = itemIds.length
    ? await supabase.from("receiving_discrepancies").select("*").in("receiving_report_item_id", itemIds)
    : { data: [] };
  const { data: movements } = await supabase
    .from("inventory_movements")
    .select("id, item_id, quantity, reverses_movement_id")
    .eq("source_type", "receiving_report")
    .eq("source_id", id);
  const { data: events } = await supabase
    .from("purchasing_events")
    .select("*")
    .eq("document_type", "receiving_report")
    .eq("document_id", id)
    .order("created_at");
  const unitResult = itemIds.length
    ? await supabase
      .from("inventory_units")
      .select("id, identifier, state, hold_reason, receiving_report_item_id")
      .in("receiving_report_item_id", itemIds)
    : { data: [], error: null };
  const units = unitResult.error ? [] : unitResult.data;
  return {
    ...header,
    receiving_report_items: [...(header.receiving_report_items ?? [])].sort((a, b) => a.sort_order - b.sort_order),
    discrepancies: (discrepancies ?? []) as ReceivingDiscrepancyRow[],
    movements: movements ?? [],
    events: (events ?? []) as PurchasingEventRow[],
    units: (units ?? []) as {
      id: string;
      identifier: string;
      state: string;
      hold_reason: string | null;
      receiving_report_item_id: string | null;
    }[],
  };
}

export type VarianceRow = {
  id: string;
  discrepancy_type: string;
  quantity: number;
  status: string;
  remarks: string | null;
  item_name: string;
  shipped_qty: number;
  actual_received_qty: number;
  good_qty: number;
  damaged_qty: number;
  short_qty: number;
  receiving_report_id: string | null;
  rr_number: string | null;
  bol_number: string;
  bill_of_lading_id: string;
  reason: string;
  voided_at: string | null;
};

export async function listVariances(): Promise<VarianceRow[]> {
  const supabase = await client();
  const { data, error } = await supabase.from("purchasing_variances").select("*").order("rr_number");
  if (error) return [];
  return (data ?? []).map((row) => ({
    id: String(row.id),
    discrepancy_type: String(row.discrepancy_type),
    quantity: Number(row.quantity),
    status: String(row.status),
    remarks: (row.remarks as string | null) ?? null,
    item_name: String(row.item_name),
    shipped_qty: Number(row.shipped_qty),
    actual_received_qty: Number(row.actual_received_qty),
    good_qty: Number(row.good_qty),
    damaged_qty: Number(row.damaged_qty),
    short_qty: Number(row.short_qty),
    receiving_report_id: row.receiving_report_id ? String(row.receiving_report_id) : null,
    rr_number: row.rr_number ? String(row.rr_number) : null,
    bol_number: String(row.bol_number),
    bill_of_lading_id: String(row.bill_of_lading_id),
    reason: String(row.reason ?? ""),
    voided_at: row.voided_at ? String(row.voided_at) : null,
  }));
}

const OPEN_BOL_STATUSES = ["posted", "in_transit", "arrived", "partially_received"];

function money(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function joined<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

export type OpenReceivingBill = {
  id: string;
  bolNumber: string;
  poNumber: string;
  supplierName: string;
  status: string;
  replacement: boolean;
  remaining: number;
};

export async function listOpenReceivingBills(): Promise<{ ok: true; rows: OpenReceivingBill[] } | { ok: false }> {
  try {
    const supabase = await client();
    const withSource = await supabase
      .from("bills_of_lading")
      .select("id, bol_number, status, source_discrepancy_id, purchase_orders(po_number, supplier_name), bill_of_lading_items(shipped_qty, received_qty)")
      .in("status", OPEN_BOL_STATUSES)
      .order("bol_number");
    const fallback = withSource.error
      ? await supabase
        .from("bills_of_lading")
        .select("id, bol_number, status, purchase_orders(po_number, supplier_name), bill_of_lading_items(shipped_qty, received_qty)")
        .in("status", OPEN_BOL_STATUSES)
        .order("bol_number")
      : null;
    const data = withSource.error ? fallback?.data : withSource.data;
    const error = withSource.error ? fallback?.error : null;
    if (error || !data) return { ok: false };
    const rows = (data as {
      id: string;
      bol_number: string;
      status: string;
      source_discrepancy_id: string | null;
      purchase_orders?: { po_number: string; supplier_name: string } | { po_number: string; supplier_name: string }[] | null;
      bill_of_lading_items?: { shipped_qty: number; received_qty: number }[] | null;
    }[])
      .map((row) => {
        const po = joined(row.purchase_orders);
        const remaining = money(
          (row.bill_of_lading_items ?? []).reduce((sum, line) => sum + Math.max(Number(line.shipped_qty) - Number(line.received_qty), 0), 0),
        );
        return {
          id: row.id,
          bolNumber: row.bol_number,
          poNumber: po?.po_number ?? "",
          supplierName: po?.supplier_name ?? "",
          status: row.status,
          replacement: Boolean(row.source_discrepancy_id),
          remaining,
        };
      })
      .filter((row) => row.remaining > 0);
    return { ok: true, rows };
  } catch {
    return { ok: false };
  }
}

export type OutstandingShortageLine = {
  bolItemId: string;
  billId: string;
  bolNumber: string;
  poNumber: string;
  supplierName: string;
  itemName: string;
  uom: string;
  outstanding: number;
  replacement: boolean;
};

export async function listOutstandingShortageLines(): Promise<{ ok: true; rows: OutstandingShortageLine[] } | { ok: false }> {
  try {
    const supabase = await client();
    const [billsResult, shortsResult] = await Promise.all([
      supabase
        .from("bills_of_lading")
        .select("id, bol_number, status, source_discrepancy_id, purchase_orders(po_number, supplier_name), bill_of_lading_items(id, item_name, uom, shipped_qty, received_qty)")
        .in("status", OPEN_BOL_STATUSES),
      supabase
        .from("receiving_discrepancies")
        .select("quantity, bol_item_id, receiving_report_items(bol_item_id)")
        .eq("discrepancy_type", "short")
        .is("voided_at", null),
    ]);
    if (billsResult.error || shortsResult.error) return { ok: false };
    const claimed = new Map<string, number>();
    for (const row of (shortsResult.data ?? []) as {
      quantity: number;
      bol_item_id: string | null;
      receiving_report_items?: { bol_item_id: string } | { bol_item_id: string }[] | null;
    }[]) {
      const linked = joined(row.receiving_report_items);
      const lineId = row.bol_item_id ?? linked?.bol_item_id ?? "";
      if (!lineId) continue;
      claimed.set(lineId, money((claimed.get(lineId) ?? 0) + Number(row.quantity)));
    }
    const rows: OutstandingShortageLine[] = [];
    for (const bill of (billsResult.data ?? []) as {
      id: string;
      bol_number: string;
      source_discrepancy_id: string | null;
      purchase_orders?: { po_number: string; supplier_name: string } | { po_number: string; supplier_name: string }[] | null;
      bill_of_lading_items?: { id: string; item_name: string; uom: string; shipped_qty: number; received_qty: number }[] | null;
    }[]) {
      const po = joined(bill.purchase_orders);
      for (const line of bill.bill_of_lading_items ?? []) {
        const outstanding = money(Number(line.shipped_qty) - Number(line.received_qty) - (claimed.get(line.id) ?? 0));
        if (outstanding <= 0) continue;
        rows.push({
          bolItemId: line.id,
          billId: bill.id,
          bolNumber: bill.bol_number,
          poNumber: po?.po_number ?? "",
          supplierName: po?.supplier_name ?? "",
          itemName: line.item_name,
          uom: line.uom,
          outstanding,
          replacement: Boolean(bill.source_discrepancy_id),
        });
      }
    }
    rows.sort((a, b) => a.bolNumber.localeCompare(b.bolNumber) || a.itemName.localeCompare(b.itemName));
    return { ok: true, rows };
  } catch {
    return { ok: false };
  }
}
