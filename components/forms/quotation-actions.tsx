"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { convertQuotation } from "@/lib/quotations/actions";

export function CreateSalesOrderFromQuotation({ quotationId }: { quotationId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onClick() {
    if (pending) return;
    setPending(true);
    setError(null);
    const formData = new FormData();
    formData.set("id", quotationId);
    const result = await convertQuotation(formData);
    if (!result.ok) {
      setError(result.error);
      setPending(false);
      return;
    }
    router.push(`/sales-orders/${result.id}`);
    router.refresh();
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <button type="button" disabled={pending} onClick={onClick} className="rounded-md bg-eq-navy px-3.5 py-2 text-sm font-medium text-white disabled:opacity-60">
        {pending ? "Creating…" : "Create sales order"}
      </button>
      {error ? <p className="text-xs text-rose-700">{error}</p> : null}
    </div>
  );
}
