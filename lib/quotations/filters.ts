import type { QuotationStatus } from "@/types/database";
import { orIlike } from "@/lib/master-data/filters";

export type QuotationListFilters = {
  q: string;
  status: "all" | QuotationStatus;
};

const STATUSES: QuotationStatus[] = ["draft", "converted"];

function firstParam(value: string | string[] | undefined) {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

export function parseQuotationListFilters(
  searchParams: Record<string, string | string[] | undefined> | URLSearchParams,
): QuotationListFilters {
  const get = (key: string) =>
    searchParams instanceof URLSearchParams ? (searchParams.get(key) ?? "") : firstParam(searchParams[key]);
  const status = get("status");
  return {
    q: get("q").trim(),
    status: STATUSES.includes(status as QuotationStatus) ? (status as QuotationStatus) : "all",
  };
}

export function hasQuotationFilters(filters: QuotationListFilters) {
  return filters.q.length > 0 || filters.status !== "all";
}

export function quotationSearchOr(pattern: string) {
  return orIlike(["quotation_number", "customer_name", "reference_no"], pattern);
}
