"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { inputClassName } from "@/components/form-field";
import { approveShortageSettlement, recordBolShortage, returnDamagedUnits } from "@/lib/purchasing/actions";
import { formatQty } from "@/lib/utils";

export function RecordShortageForm({
  bolItemId,
  billId,
  outstanding,
}: {
  bolItemId: string;
  billId: string;
  outstanding: number;
}) {
  const router = useRouter();
  const [quantity, setQuantity] = useState(String(outstanding));
  const [remarks, setRemarks] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit() {
    setPending(true);
    setError(null);
    const formData = new FormData();
    formData.set("bol_item_id", bolItemId);
    formData.set("bill_id", billId);
    formData.set("quantity", quantity);
    formData.set("remarks", remarks);
    const result = await recordBolShortage(formData);
    if (!result.ok) {
      setError(result.error);
      setPending(false);
      return;
    }
    router.refresh();
  }

  return (
    <div className="mt-2 grid gap-2">
      <p className="text-xs text-eq-slate">Outstanding quantity {formatQty(outstanding)}. Record the quantity that will not arrive. It stays incoming until Approve Shortage Settlement.</p>
      <div className="grid gap-2 sm:grid-cols-[6rem_1fr_auto]">
        <input className={inputClassName} type="number" min="0.01" step="0.01" value={quantity} onChange={(event) => setQuantity(event.target.value)} />
        <input className={inputClassName} placeholder="Shortage remarks" value={remarks} onChange={(event) => setRemarks(event.target.value)} />
        <button type="button" disabled={pending} className="rounded-md border border-eq-line px-3 py-2 text-sm" onClick={onSubmit}>
          {pending ? "Saving..." : "Record shortage"}
        </button>
      </div>
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
    </div>
  );
}

export function ReturnDamagedForm({ reportId, identifiers }: { reportId: string; identifiers: string[] }) {
  const router = useRouter();
  const [serials, setSerials] = useState(identifiers.join("\n"));
  const [remarks, setRemarks] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit() {
    setPending(true);
    setError(null);
    const formData = new FormData();
    formData.set("report_id", reportId);
    formData.set("identifiers", serials);
    formData.set("remarks", remarks);
    const result = await returnDamagedUnits(formData);
    if (!result.ok) {
      setError(result.error);
      setPending(false);
      return;
    }
    router.refresh();
  }

  return (
    <div className="mt-3 grid gap-2">
      <p className="text-xs text-eq-slate">Returning a damaged unit keeps its serial and does not reduce sellable on hand.</p>
      <textarea className={inputClassName} rows={Math.min(identifiers.length, 5)} value={serials} onChange={(event) => setSerials(event.target.value)} />
      <input className={inputClassName} placeholder="Return remarks" value={remarks} onChange={(event) => setRemarks(event.target.value)} />
      <button type="button" disabled={pending} className="w-fit rounded-md border border-eq-line px-3 py-2 text-sm" onClick={onSubmit}>
        {pending ? "Saving..." : "Return to supplier"}
      </button>
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
    </div>
  );
}

export function ApproveShortageSettlementForm({
  id,
  outstanding,
  reportId,
}: {
  id: string;
  outstanding: number;
  reportId?: string;
}) {
  const router = useRouter();
  const [quantity, setQuantity] = useState("");
  const [remarks, setRemarks] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit() {
    setPending(true);
    setError(null);
    const formData = new FormData();
    formData.set("id", id);
    formData.set("quantity", quantity);
    formData.set("remarks", remarks);
    formData.set("confirm", confirmed ? "yes" : "");
    if (reportId) formData.set("report_id", reportId);
    const result = await approveShortageSettlement(formData);
    if (!result.ok) {
      setError(result.error);
      setPending(false);
      return;
    }
    setQuantity("");
    setRemarks("");
    setConfirmed(false);
    router.refresh();
    setPending(false);
  }

  return (
    <div className="mt-2 grid gap-2">
      <p className="text-xs text-eq-slate">Outstanding quantity {formatQty(outstanding)}. Enter the quantity to settle. A blank quantity does not settle this shortage.</p>
      <div className="grid gap-2 sm:grid-cols-[6rem_1fr]">
        <input className={inputClassName} type="number" min="0.01" step="0.01" value={quantity} onChange={(event) => setQuantity(event.target.value)} aria-label="Settlement quantity" />
        <input className={inputClassName} placeholder="Settlement remarks" value={remarks} onChange={(event) => setRemarks(event.target.value)} />
      </div>
      <label className="flex items-center gap-2 text-xs text-eq-slate">
        <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
        Confirm this settlement quantity
      </label>
      <button type="button" disabled={pending} className="w-fit rounded-md border border-eq-line px-3 py-2 text-sm" onClick={onSubmit}>
        {pending ? "Saving..." : "Approve Shortage Settlement"}
      </button>
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
    </div>
  );
}
