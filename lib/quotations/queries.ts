import { createServerSupabaseClient } from "@/lib/supabase/server";
import { ilikeContains } from "@/lib/master-data/filters";
import { hasQuotationFilters, quotationSearchOr, type QuotationListFilters } from "@/lib/quotations/filters";
import type { QuotationItemRow, QuotationRow } from "@/types/database";

export type QuotationDetail = QuotationRow & { quotation_items: QuotationItemRow[] };

async function client() {
  return createServerSupabaseClient();
}

export async function listQuotations(filters: QuotationListFilters = { q: "", status: "all" }) {
  const supabase = await client();
  let query = supabase.from("quotations").select("*").order("created_at", { ascending: false });
  if (filters.status !== "all") query = query.eq("status", filters.status);
  const pattern = ilikeContains(filters.q);
  if (pattern) query = query.or(quotationSearchOr(pattern));
  const { data, error } = await query;
  if (error) return [] as QuotationRow[];
  return (data ?? []) as QuotationRow[];
}

export async function getQuotation(id: string): Promise<QuotationDetail | null> {
  const supabase = await client();
  const { data, error } = await supabase
    .from("quotations")
    .select("*, quotation_items(*)")
    .eq("id", id)
    .maybeSingle();
  if (error || !data) return null;
  const header = data as QuotationRow & { quotation_items?: QuotationItemRow[] };
  return {
    ...header,
    quotation_items: [...(header.quotation_items ?? [])].sort((a, b) => a.sort_order - b.sort_order),
  };
}

export async function getQuotationLabel(id: string) {
  const supabase = await client();
  const { data, error } = await supabase.from("quotations").select("quotation_number").eq("id", id).maybeSingle();
  if (error || !data) return null;
  return String(data.quotation_number);
}

export { hasQuotationFilters };
