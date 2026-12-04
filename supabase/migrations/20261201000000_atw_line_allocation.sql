-- Allocate an open sales-order commitment on the ATW/DR line.
-- Sales orders stay warehouse-independent: inventory_committed still
-- subtracts issued withdrawal quantity from the sales-order line and does
-- not read sales_orders.warehouse_id.
-- A withdrawal slip still has one warehouse. It may issue part of a line.
-- Further slips may take the remainder. Issuing is the release. Cancelling
-- an issued slip posts the opposite movement and puts that quantity back
-- into the commitment. Posting the same slip again is rejected.

alter table public.atw_document_items
  add column if not exists warehouse_id uuid references public.warehouses (id);

update public.atw_document_items as line
set warehouse_id = atw.warehouse_id
from public.atw_documents as atw
where line.atw_id = atw.id
  and line.warehouse_id is null;

alter table public.atw_document_items
  alter column warehouse_id set default public.default_warehouse_id();

alter table public.atw_document_items
  alter column warehouse_id set not null;

create index if not exists atw_document_items_warehouse_item_idx
  on public.atw_document_items (warehouse_id, item_id);

drop index if exists public.withdrawal_slips_one_active_per_atw;

comment on column public.atw_document_items.warehouse_id is
  'Warehouse that holds this open sales-order quantity until a withdrawal slip is issued.';

comment on table public.withdrawal_slips is
  'One warehouse per slip. Several non-cancelled slips may share an ATW/DR when each issues only part of a line.';

create or replace function public.inventory_reserved(p_warehouse_id uuid, p_item_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select public.round_money(coalesce(sum(
    ati.quantity - coalesce((
      select sum(wsi.quantity)
      from public.withdrawal_slip_items wsi
      join public.withdrawal_slips ws on ws.id = wsi.withdrawal_slip_id
      where wsi.atw_item_id = ati.id
        and ws.status = 'issued'
    ), 0)
  ), 0))
  from public.atw_document_items ati
  join public.atw_documents atw on atw.id = ati.atw_id
  join public.sales_orders so on so.id = atw.sales_order_id
  where ati.item_id = p_item_id
    and ati.warehouse_id = p_warehouse_id
    and atw.status in ('draft', 'released')
    and so.status in ('open', 'closed');
$$;

create or replace function public.inventory_unallocated(p_item_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select public.round_money(
    public.inventory_committed(p_item_id) - coalesce((
      select sum(public.inventory_reserved(w.id, p_item_id))
      from public.warehouses w
      where w.status = 'active'
    ), 0)
  );
$$;

create or replace function public.enforce_ws_item_lineage()
returns trigger
language plpgsql
as $$
declare
  slip_atw uuid;
  slip_wh uuid;
  line_atw uuid;
  line_inv_item uuid;
  line_so_item uuid;
  line_item uuid;
  line_qty numeric;
  line_wh uuid;
  taken numeric;
begin
  select atw_id, warehouse_id into slip_atw, slip_wh
  from public.withdrawal_slips
  where id = new.withdrawal_slip_id;
  select atw_id, invoice_item_id, sales_order_item_id, item_id, quantity, warehouse_id
    into line_atw, line_inv_item, line_so_item, line_item, line_qty, line_wh
  from public.atw_document_items
  where id = new.atw_item_id;
  if slip_atw is null or line_atw is null then
    raise exception 'Withdrawal slip item lineage is incomplete';
  end if;
  if slip_atw is distinct from line_atw then
    raise exception 'Withdrawal slip item must reference an ATW/DR item on the same ATW/DR';
  end if;
  if new.invoice_item_id is distinct from line_inv_item
     or new.sales_order_item_id is distinct from line_so_item
     or new.item_id is distinct from line_item then
    raise exception 'Withdrawal slip item lineage must match the ATW/DR line';
  end if;
  select coalesce(sum(wsi.quantity), 0) into taken
  from public.withdrawal_slip_items wsi
  join public.withdrawal_slips ws on ws.id = wsi.withdrawal_slip_id
  where wsi.atw_item_id = new.atw_item_id
    and ws.status <> 'cancelled'
    and wsi.id is distinct from new.id;
  if new.quantity + taken > line_qty then
    raise exception 'Withdrawal slip line quantity must match the ATW/DR line or be lower';
  end if;
  if slip_wh is distinct from line_wh then
    raise exception 'Withdrawal slip warehouse must match the ATW/DR line warehouse';
  end if;
  return new;
end;
$$;

create or replace function public.create_atw_document(payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_id uuid;
  inv public.invoices%rowtype;
  line jsonb;
  ii public.invoice_items%rowtype;
  qty numeric;
  amt numeric;
  i int := 0;
  sum_qty numeric := 0;
  sum_tot numeric := 0;
  remaining numeric;
  leftover numeric;
  dtype public.atw_document_type;
  wh uuid;
  line_wh uuid;
begin
  perform public.require_roles('admin', 'sales');

  select * into inv from public.invoices where id = (payload->>'invoice_id')::uuid for update;
  if inv.id is null then
    raise exception 'Invoice not found';
  end if;
  if inv.status is distinct from 'posted' then
    raise exception 'ATW/DR requires a posted invoice';
  end if;
  if coalesce(jsonb_array_length(payload->'lines'), 0) < 1 then
    raise exception 'At least one line is required';
  end if;
  dtype := coalesce((payload->>'document_type')::public.atw_document_type, 'atw');
  wh := nullif(payload->>'warehouse_id', '')::uuid;
  if wh is null then
    wh := inv.warehouse_id;
  elsif not exists (select 1 from public.warehouses where id = wh and status = 'active') then
    raise exception 'Warehouse not found or inactive';
  end if;

  perform 1 from public.invoice_items where invoice_id = inv.id for update;

  select public.round_money(coalesce(sum(line_row.quantity - public.invoice_item_atw_qty(line_row.id)), 0))
  into leftover
  from public.invoice_items as line_row
  where line_row.invoice_id = inv.id;
  if leftover <= 0 then
    raise exception 'Invoice is already fully allocated to ATW/DR';
  end if;

  insert into public.atw_documents (
    atw_number, warehouse_id, document_type, invoice_id, sales_order_id, customer_id, customer_name, delivery_address,
    order_date, term, reference_no, order_type, sales_employee_id, sales_employee_name, remarks, created_by, updated_by
  ) values (
    public.next_doc_number('atw', 'ATW-'),
    wh,
    dtype, inv.id, inv.sales_order_id, inv.customer_id, inv.customer_name, inv.delivery_address,
    inv.order_date, inv.term, inv.reference_no, inv.order_type, inv.sales_employee_id, inv.sales_employee_name,
    payload->>'remarks', auth.uid(), auth.uid()
  ) returning id into new_id;

  for line in select * from jsonb_array_elements(payload->'lines')
  loop
    i := i + 1;
    select * into ii from public.invoice_items where id = (line->>'invoice_item_id')::uuid;
    if ii.id is null or ii.invoice_id <> inv.id then
      raise exception 'ATW line does not belong to the invoice';
    end if;
    qty := (line->>'quantity')::numeric;
    if qty is null or qty <= 0 then
      raise exception 'Quantity must be greater than 0';
    end if;
    remaining := public.round_money(ii.quantity - public.invoice_item_atw_qty(ii.id));
    if qty > remaining then
      raise exception 'ATW quantity % exceeds remaining %', qty, remaining;
    end if;
    line_wh := coalesce(nullif(line->>'warehouse_id', '')::uuid, wh);
    if not exists (select 1 from public.warehouses where id = line_wh and status = 'active') then
      raise exception 'Warehouse not found or inactive';
    end if;
    amt := public.round_money(qty * ii.unit_price);
    sum_qty := sum_qty + qty;
    sum_tot := sum_tot + amt;
    insert into public.atw_document_items (
      atw_id, invoice_item_id, sales_order_item_id, item_id, model, serial_no, barcode, description,
      invoice_item_quantity, quantity, uom, unit_price, amount, total_amount, sort_order, warehouse_id
    ) values (
      new_id, ii.id, ii.sales_order_item_id, ii.item_id, ii.model, ii.serial_no, ii.barcode, ii.description,
      ii.quantity, qty, ii.uom, ii.unit_price, amt, amt, i, line_wh
    );
  end loop;

  update public.atw_documents
  set total_quantity = public.round_money(sum_qty), grand_total = public.round_money(sum_tot)
  where id = new_id;
  return new_id;
end;
$$;

create or replace function public.issue_withdrawal_slip(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  ws public.withdrawal_slips%rowtype;
  rec record;
  on_hand numeric;
  allocated numeric;
  signed_qty numeric;
begin
  perform public.require_roles('admin', 'warehouse');
  select * into ws from public.withdrawal_slips where id = p_id for update;
  if ws.status is distinct from 'draft' then
    raise exception 'Only a draft withdrawal slip can be issued';
  end if;

  perform 1 from public.atw_documents where id = ws.atw_id for update;
  perform 1 from public.items
  where id in (select item_id from public.withdrawal_slip_items where withdrawal_slip_id = p_id)
  for update;
  perform 1 from public.atw_document_items where atw_id = ws.atw_id for update;

  if exists (
    select 1
    from public.withdrawal_slip_items wsi
    join public.atw_document_items ati on ati.id = wsi.atw_item_id
    where wsi.withdrawal_slip_id = p_id
      and ati.warehouse_id is distinct from ws.warehouse_id
  ) then
    raise exception 'Withdrawal slip warehouse must match the ATW/DR line warehouse';
  end if;

  for rec in
    select wsi.item_id, public.round_money(sum(wsi.quantity)) as qty
    from public.withdrawal_slip_items wsi
    where wsi.withdrawal_slip_id = p_id
    group by wsi.item_id
  loop
    on_hand := public.inventory_on_hand(ws.warehouse_id, rec.item_id);
    allocated := public.inventory_reserved(ws.warehouse_id, rec.item_id);
    if rec.qty > on_hand then
      raise exception 'On-hand quantity % is less than withdrawal %', on_hand, rec.qty;
    end if;
    if rec.qty > allocated then
      raise exception 'Withdrawal quantity % exceeds the warehouse allocation %', rec.qty, allocated;
    end if;
  end loop;

  for rec in
    select id, item_id, quantity
    from public.withdrawal_slip_items
    where withdrawal_slip_id = p_id
  loop
    signed_qty := public.round_money(rec.quantity * -1);
    insert into public.inventory_movements (
      warehouse_id, item_id, quantity, source_type, source_id, source_line_id
    ) values (
      ws.warehouse_id, rec.item_id, signed_qty, 'withdrawal_slip', p_id, rec.id
    );
  end loop;

  update public.withdrawal_slips set status = 'issued', updated_by = auth.uid() where id = p_id;
end;
$$;

create or replace function public.create_withdrawal_slip(payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_id uuid;
  atw public.atw_documents%rowtype;
  line_row public.atw_document_items%rowtype;
  amt numeric;
  i int := 0;
  sum_qty numeric := 0;
  sum_tot numeric := 0;
  line jsonb;
  expected_qty numeric;
  taken numeric;
  line_wh uuid;
  wh uuid;
  copied int := 0;
begin
  perform public.require_roles('admin', 'warehouse');

  select * into atw from public.atw_documents where id = (payload->>'atw_id')::uuid for update;
  if atw.id is null then
    raise exception 'ATW/DR not found';
  end if;
  if atw.status is distinct from 'released' then
    raise exception 'Withdrawal slip requires a released ATW/DR';
  end if;

  perform 1 from public.atw_document_items where atw_id = atw.id for update;

  wh := nullif(payload->>'warehouse_id', '')::uuid;
  if wh is null then
    wh := atw.warehouse_id;
  elsif not exists (select 1 from public.warehouses where id = wh and status = 'active') then
    raise exception 'Warehouse not found or inactive';
  end if;

  if jsonb_typeof(payload->'lines') = 'array' and jsonb_array_length(payload->'lines') > 0 then
    for line in select * from jsonb_array_elements(payload->'lines')
    loop
      select src.quantity, src.warehouse_id,
        coalesce((
          select sum(wsi.quantity)
          from public.withdrawal_slip_items wsi
          join public.withdrawal_slips ws on ws.id = wsi.withdrawal_slip_id
          where wsi.atw_item_id = src.id
            and ws.status <> 'cancelled'
        ), 0)
      into expected_qty, line_wh, taken
      from public.atw_document_items as src
      where src.id = (line->>'atw_item_id')::uuid
        and src.atw_id = atw.id;
      if expected_qty is null then
        raise exception 'Withdrawal slip line does not belong to the ATW/DR';
      end if;
      if line_wh is distinct from wh then
        raise exception 'Withdrawal slip warehouse must match the ATW/DR line warehouse';
      end if;
      if (line->>'quantity')::numeric is null or (line->>'quantity')::numeric <= 0 then
        raise exception 'Quantity must be greater than 0';
      end if;
      if (line->>'quantity')::numeric + taken > expected_qty then
        raise exception 'Withdrawal slip quantity % must match the ATW/DR line or be lower than %',
          (line->>'quantity')::numeric, public.round_money(expected_qty - taken);
      end if;
    end loop;
  else
    if not exists (
      select 1
      from public.atw_document_items src
      where src.atw_id = atw.id
        and src.warehouse_id = wh
        and src.quantity > coalesce((
          select sum(wsi.quantity)
          from public.withdrawal_slip_items wsi
          join public.withdrawal_slips ws on ws.id = wsi.withdrawal_slip_id
          where wsi.atw_item_id = src.id
            and ws.status <> 'cancelled'
        ), 0)
    ) then
      raise exception 'This ATW/DR already has a withdrawal slip';
    end if;
  end if;

  insert into public.withdrawal_slips (
    ws_number, warehouse_id, atw_id, invoice_id, sales_order_id, customer_id, customer_name, delivery_address,
    order_date, term, reference_no, order_type, sales_employee_id, sales_employee_name, remarks, created_by, updated_by
  ) values (
    public.next_doc_number('withdrawal_slip', 'WS-'),
    wh,
    atw.id, atw.invoice_id, atw.sales_order_id, atw.customer_id, atw.customer_name, atw.delivery_address,
    atw.order_date, atw.term, atw.reference_no, atw.order_type, atw.sales_employee_id, atw.sales_employee_name,
    payload->>'remarks', auth.uid(), auth.uid()
  ) returning id into new_id;

  if jsonb_typeof(payload->'lines') = 'array' and jsonb_array_length(payload->'lines') > 0 then
    for line in select * from jsonb_array_elements(payload->'lines')
    loop
      select * into line_row
      from public.atw_document_items
      where id = (line->>'atw_item_id')::uuid
        and atw_id = atw.id;
      i := i + 1;
      expected_qty := (line->>'quantity')::numeric;
      amt := public.round_money(expected_qty * line_row.unit_price);
      sum_qty := sum_qty + expected_qty;
      sum_tot := sum_tot + amt;
      insert into public.withdrawal_slip_items (
        withdrawal_slip_id, atw_item_id, invoice_item_id, sales_order_item_id, item_id,
        model, serial_no, barcode, description, quantity, uom, amount, total_amount, sort_order
      ) values (
        new_id, line_row.id, line_row.invoice_item_id, line_row.sales_order_item_id, line_row.item_id,
        line_row.model, line_row.serial_no, line_row.barcode, line_row.description,
        expected_qty, line_row.uom, amt, amt, i
      );
      copied := copied + 1;
    end loop;
  else
    for line_row in
      select * from public.atw_document_items
      where atw_id = atw.id and warehouse_id = wh
      order by sort_order
    loop
      taken := coalesce((
        select sum(wsi.quantity)
        from public.withdrawal_slip_items wsi
        join public.withdrawal_slips ws on ws.id = wsi.withdrawal_slip_id
        where wsi.atw_item_id = line_row.id
          and ws.status <> 'cancelled'
      ), 0);
      expected_qty := public.round_money(line_row.quantity - taken);
      if expected_qty <= 0 then
        continue;
      end if;
      i := i + 1;
      amt := public.round_money(expected_qty * line_row.unit_price);
      sum_qty := sum_qty + expected_qty;
      sum_tot := sum_tot + amt;
      insert into public.withdrawal_slip_items (
        withdrawal_slip_id, atw_item_id, invoice_item_id, sales_order_item_id, item_id,
        model, serial_no, barcode, description, quantity, uom, amount, total_amount, sort_order
      ) values (
        new_id, line_row.id, line_row.invoice_item_id, line_row.sales_order_item_id, line_row.item_id,
        line_row.model, line_row.serial_no, line_row.barcode, line_row.description,
        expected_qty, line_row.uom, amt, amt, i
      );
      copied := copied + 1;
    end loop;
  end if;

  if copied < 1 then
    raise exception 'This ATW/DR already has a withdrawal slip';
  end if;

  update public.withdrawal_slips
  set total_quantity = public.round_money(sum_qty), grand_total = public.round_money(sum_tot)
  where id = new_id;
  return new_id;
end;
$$;

create or replace function public.update_withdrawal_slip(p_id uuid, payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  ws public.withdrawal_slips%rowtype;
  expected_n int;
  line jsonb;
  expected_qty numeric;
begin
  perform public.require_roles('admin', 'warehouse');

  select * into ws from public.withdrawal_slips where id = p_id for update;
  if ws.id is null then
    raise exception 'Withdrawal slip not found';
  end if;
  if ws.status is distinct from 'draft' then
    raise exception 'Only a draft withdrawal slip can be edited';
  end if;

  perform 1 from public.atw_document_items where atw_id = ws.atw_id for update;

  if jsonb_typeof(payload->'lines') = 'array' and jsonb_array_length(payload->'lines') > 0 then
    select count(*) into expected_n from public.withdrawal_slip_items where withdrawal_slip_id = p_id;
    if jsonb_array_length(payload->'lines') <> expected_n then
      raise exception 'Withdrawal slip must copy every ATW/DR line';
    end if;
    for line in select * from jsonb_array_elements(payload->'lines')
    loop
      select quantity into expected_qty
      from public.withdrawal_slip_items as src
      where src.atw_item_id = (line->>'atw_item_id')::uuid
        and src.withdrawal_slip_id = p_id;
      if expected_qty is null then
        raise exception 'Withdrawal slip is missing an ATW/DR line';
      end if;
      if (line->>'quantity')::numeric is distinct from expected_qty then
        raise exception 'Withdrawal slip quantity % must match the saved line %',
          (line->>'quantity')::numeric, expected_qty;
      end if;
    end loop;
  end if;

  update public.withdrawal_slips
  set remarks = payload->>'remarks', updated_by = auth.uid()
  where id = p_id;
  return p_id;
end;
$$;
