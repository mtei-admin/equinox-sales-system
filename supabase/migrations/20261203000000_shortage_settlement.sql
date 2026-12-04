-- A shortage settlement must name the quantity. A blank quantity does not
-- settle the recorded balance. Accepted and resolved rows keep the quantity
-- already stored on them. Damaged and excess resolutions are unchanged.

create or replace function public.resolve_receiving_discrepancy(
  p_id uuid,
  p_status public.discrepancy_status,
  p_remarks text,
  p_quantity numeric default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  disc public.receiving_discrepancies%rowtype;
  src public.bill_of_lading_items%rowtype;
  src_bol public.bills_of_lading%rowtype;
  approved numeric;
  remainder numeric;
  po_id uuid;
  new_bol uuid;
  new_line uuid;
  bol_no text;
begin
  perform public.require_roles('admin', 'warehouse');
  if p_status is null or p_status = 'open' then
    raise exception 'Choose a resolution status';
  end if;
  if nullif(btrim(coalesce(p_remarks, '')), '') is null then
    raise exception 'Resolution remarks are required';
  end if;
  select * into disc from public.receiving_discrepancies where id = p_id for update;
  if disc.id is null or disc.status <> 'open' or disc.voided_at is not null then
    raise exception 'This discrepancy is already resolved';
  end if;
  if disc.discrepancy_type = 'short' and p_quantity is null then
    raise exception 'Enter the shortage quantity to settle';
  end if;
  approved := public.round_money(coalesce(p_quantity, disc.quantity));
  if approved <= 0 or approved > disc.quantity then
    raise exception 'Approved quantity must be within the variance quantity';
  end if;
  remainder := public.round_money(disc.quantity - approved);
  if remainder > 0 then
    insert into public.receiving_discrepancies (
      receiving_report_item_id, bol_item_id, discrepancy_type, quantity, status, remarks
    ) values (
      disc.receiving_report_item_id, disc.bol_item_id, disc.discrepancy_type, remainder, 'open', disc.remarks
    );
    update public.receiving_discrepancies set quantity = approved where id = p_id;
  end if;

  if disc.receiving_report_item_id is not null then
    select bli.* into src
    from public.receiving_report_items rri
    join public.bill_of_lading_items bli on bli.id = rri.bol_item_id
    where rri.id = disc.receiving_report_item_id;
  else
    select * into src from public.bill_of_lading_items where id = disc.bol_item_id;
  end if;
  if src.id is null then
    raise exception 'Bill of lading item was not found';
  end if;
  select * into src_bol from public.bills_of_lading where id = src.bill_of_lading_id;
  po_id := src_bol.purchase_order_id;

  if disc.discrepancy_type = 'damaged' and p_status = 'replacement_expected' then
    if exists (select 1 from public.bills_of_lading where source_discrepancy_id = disc.id) then
      raise exception 'A replacement shipment is already confirmed for this variance';
    end if;
    bol_no := public.next_doc_number('bill_of_lading', 'BOL-');
    insert into public.bills_of_lading (
      bol_number, purchase_order_id, shipment_mode, shipment_date, remarks, status,
      posted_by, posted_at, created_by, updated_by, source_discrepancy_id
    ) values (
      bol_no, po_id, 'land', (now() at time zone 'Asia/Manila')::date,
      format('Replacement for damaged variance %s', disc.id),
      'posted', auth.uid(), now(), auth.uid(), auth.uid(), disc.id
    ) returning id into new_bol;
    insert into public.bill_of_lading_items (
      bill_of_lading_id, purchase_order_item_id, item_id, item_name, model, barcode, uom,
      shipped_qty, received_qty, sort_order
    ) values (
      new_bol, src.purchase_order_item_id, src.item_id, src.item_name, src.model, src.barcode, src.uom,
      approved, 0, 1
    ) returning id into new_line;
    perform public.record_purchasing_event(
      'bill_of_lading', new_bol, bol_no, 'replacement_confirmed', null, 'posted', disc.id::text
    );
    perform public.refresh_bol_status(new_bol);
  end if;

  update public.receiving_discrepancies
  set status = p_status,
      resolution_remarks = btrim(p_remarks),
      resolved_by = auth.uid(),
      resolved_at = now()
  where id = p_id;
  perform public.record_purchasing_event(
    'receiving_discrepancy', p_id, null, 'resolved', 'open', p_status::text, p_remarks
  );
  perform public.refresh_purchase_order_status(po_id);
end;
$$;
