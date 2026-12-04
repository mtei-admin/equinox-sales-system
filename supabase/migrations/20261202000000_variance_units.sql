-- Variances: record a shortage without another receipt, hold damaged units by
-- serial at the receiving warehouse, return them without a second stock hit,
-- confirm one replacement bill of lading, and void variances when a receipt
-- reverses. Does not fabricate serials for older damaged lines.

alter table public.receiving_discrepancies
  alter column receiving_report_item_id drop not null;

alter table public.receiving_discrepancies
  add column bol_item_id uuid references public.bill_of_lading_items (id) on delete restrict,
  add column voided_at timestamptz,
  add column voided_by uuid references public.users (id) on delete set null;

alter table public.receiving_discrepancies
  add constraint receiving_discrepancies_source_check
  check (receiving_report_item_id is not null or bol_item_id is not null);

create index receiving_discrepancies_bol_item_idx
  on public.receiving_discrepancies (bol_item_id);

alter table public.bills_of_lading
  add column source_discrepancy_id uuid references public.receiving_discrepancies (id) on delete restrict;

create unique index bills_of_lading_source_discrepancy_key
  on public.bills_of_lading (source_discrepancy_id)
  where source_discrepancy_id is not null;

create table public.receiving_damage_identifiers (
  id uuid primary key default gen_random_uuid(),
  receiving_report_item_id uuid not null references public.receiving_report_items (id) on delete restrict,
  identifier text not null,
  identifier_kind text not null check (identifier_kind in ('manufacturer_serial', 'internal_barcode')),
  created_at timestamptz not null default now()
);

create unique index receiving_damage_identifiers_identifier_key
  on public.receiving_damage_identifiers (lower(identifier));

create index receiving_damage_identifiers_line_idx
  on public.receiving_damage_identifiers (receiving_report_item_id);

alter table public.receiving_damage_identifiers enable row level security;

create policy receiving_damage_identifiers_select on public.receiving_damage_identifiers
  for select using (public.is_active_user());

grant select on public.receiving_damage_identifiers to authenticated;

do $$
declare
  cname text;
begin
  select con.conname into cname
  from pg_constraint con
  join pg_class rel on rel.oid = con.conrelid
  join pg_namespace nsp on nsp.oid = rel.relnamespace
  where nsp.nspname = 'public'
    and rel.relname = 'inventory_units'
    and con.contype = 'c'
    and pg_get_constraintdef(con.oid) ilike '%enrolled%';
  if cname is not null then
    execute format('alter table public.inventory_units drop constraint %I', cname);
  end if;
end
$$;

alter table public.inventory_units
  add constraint inventory_units_state_check
  check (state in (
    'enrolled', 'on_hand', 'quarantine', 'issued', 'returned',
    'on_hold', 'returned_to_supplier', 'voided'
  ));

alter table public.inventory_units
  add column hold_reason text,
  add column receiving_report_item_id uuid references public.receiving_report_items (id) on delete restrict,
  add column receiving_discrepancy_id uuid references public.receiving_discrepancies (id) on delete restrict,
  add column returned_at timestamptz,
  add column returned_by uuid references public.users (id) on delete set null,
  add column return_remarks text;

create index inventory_units_hold_idx
  on public.inventory_units (warehouse_id, item_id, state);

-- ---------------------------------------------------------------------------
-- Incoming stays company-wide. Open shortages remain incoming. Only an
-- accepted or resolved shortage, including one recorded with no further
-- receipt, settles its own quantity. Voided shortages do not.
-- ---------------------------------------------------------------------------

create or replace function public.inventory_incoming(p_item_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select public.round_money(coalesce(sum(outstanding), 0))
  from (
    select public.round_money(greatest(
      bli.shipped_qty
      - bli.received_qty
      - coalesce((
          select sum(d.quantity)
          from public.receiving_discrepancies d
          left join public.receiving_report_items rri on rri.id = d.receiving_report_item_id
          left join public.receiving_reports rr on rr.id = rri.receiving_report_id
          where d.discrepancy_type = 'short'
            and d.voided_at is null
            and d.status in ('accepted', 'resolved')
            and (
              (rri.bol_item_id = bli.id and rr.status = 'posted')
              or d.bol_item_id = bli.id
            )
        ), 0)
    , 0)) as outstanding
    from public.bill_of_lading_items bli
    join public.bills_of_lading bol on bol.id = bli.bill_of_lading_id
    where bli.item_id = p_item_id
      and bol.status in ('posted', 'in_transit', 'arrived', 'partially_received')
  ) lines;
$$;

create or replace function public.inventory_on_hold(p_warehouse_id uuid, p_item_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select public.round_money(
    coalesce((
      select count(*)::numeric
      from public.inventory_units u
      where u.item_id = p_item_id
        and u.warehouse_id = p_warehouse_id
        and u.state = 'on_hold'
    ), 0)
    + coalesce((
      select sum(
        rri.damaged_qty - coalesce((
          select count(*)::numeric
          from public.inventory_units u
          where u.receiving_report_item_id = rri.id
        ), 0)
      )
      from public.receiving_report_items rri
      join public.receiving_reports rr on rr.id = rri.receiving_report_id
      where rri.item_id = p_item_id
        and rr.warehouse_id = p_warehouse_id
        and rr.status = 'posted'
        and rri.damaged_qty > coalesce((
          select count(*)::numeric
          from public.inventory_units u
          where u.receiving_report_item_id = rri.id
        ), 0)
        and not exists (
          select 1
          from public.receiving_discrepancies d
          where d.receiving_report_item_id = rri.id
            and d.discrepancy_type = 'damaged'
            and d.voided_at is not null
        )
    ), 0)
  );
$$;

comment on function public.inventory_on_hold(uuid, uuid) is
  'Units currently on hold at a warehouse, plus damaged receipt quantity that has no serial and is still attributed to that receipt warehouse.';

create or replace function public.inventory_quarantine(p_item_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select public.round_money(coalesce(sum(public.inventory_on_hold(w.id, p_item_id)), 0))
  from public.warehouses w
  where w.status = 'active';
$$;

comment on function public.inventory_quarantine(uuid) is
  'Company stock on hold. Accepting a variance does not remove a unit that is still physically held.';

create or replace view public.inventory_warehouse_hold as
select
  w.id as warehouse_id,
  i.id as item_id,
  h.on_hold
from public.warehouses w
cross join public.items i
cross join lateral (
  select public.inventory_on_hold(w.id, i.id) as on_hold
) h
where w.status = 'active'
  and h.on_hold > 0;

create or replace view public.inventory_unresolved_hold as
select
  rr.warehouse_id,
  w.name as warehouse_name,
  rri.item_id,
  rri.item_name,
  rr.id as receiving_report_id,
  rr.rr_number,
  public.round_money(
    rri.damaged_qty - coalesce((
      select count(*)::numeric
      from public.inventory_units u
      where u.receiving_report_item_id = rri.id
    ), 0)
  ) as unresolved_qty
from public.receiving_report_items rri
join public.receiving_reports rr on rr.id = rri.receiving_report_id
join public.warehouses w on w.id = rr.warehouse_id
where rr.status = 'posted'
  and rri.damaged_qty > coalesce((
    select count(*)::numeric
    from public.inventory_units u
    where u.receiving_report_item_id = rri.id
  ), 0)
  and not exists (
    select 1
    from public.receiving_discrepancies d
    where d.receiving_report_item_id = rri.id
      and d.discrepancy_type = 'damaged'
      and d.voided_at is not null
  );

grant select on public.inventory_warehouse_hold, public.inventory_unresolved_hold to authenticated;
grant execute on function public.inventory_on_hold(uuid, uuid) to authenticated;

drop view if exists public.purchasing_variances;
create view public.purchasing_variances as
select
  d.id,
  d.discrepancy_type,
  d.quantity,
  d.status,
  d.remarks,
  coalesce(rri.item_id, direct_item.item_id) as item_id,
  coalesce(rri.item_name, direct_item.item_name) as item_name,
  coalesce(rri.shipped_qty, direct_item.shipped_qty, 0) as shipped_qty,
  coalesce(rri.actual_received_qty, 0) as actual_received_qty,
  coalesce(rri.good_qty, 0) as good_qty,
  coalesce(rri.damaged_qty, 0) as damaged_qty,
  coalesce(rri.short_qty, 0) as short_qty,
  rr.id as receiving_report_id,
  rr.rr_number,
  rr.status as receiving_status,
  rr.warehouse_id,
  bol.id as bill_of_lading_id,
  bol.bol_number,
  bol.status as bol_status,
  case d.discrepancy_type
    when 'damaged' then 'Damaged'
    when 'short' then 'Shortage'
    else 'Excess'
  end as reason,
  d.voided_at
from public.receiving_discrepancies d
left join public.receiving_report_items rri on rri.id = d.receiving_report_item_id
left join public.receiving_reports rr on rr.id = rri.receiving_report_id
left join public.bill_of_lading_items direct_item on direct_item.id = d.bol_item_id
left join public.bills_of_lading bol on bol.id = coalesce(rr.bill_of_lading_id, direct_item.bill_of_lading_id);

grant select on public.purchasing_variances to authenticated;

-- A direct shortage counts toward purchase-order coverage the same way a
-- shortage recorded on a receiving report does. Voided rows do not.
create or replace function public.refresh_purchase_order_status(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  st public.po_status;
  next_status public.po_status;
  incomplete_ship boolean;
  uncovered boolean;
  open_disc boolean;
  any_received boolean;
  any_shipped boolean;
begin
  select status into st from public.purchase_orders where id = p_id for update;
  if st is null or st in ('draft', 'for_approval', 'cancelled', 'closed') then
    return;
  end if;

  select exists (
    select 1 from public.purchase_order_items poi
    where poi.purchase_order_id = p_id
      and poi.shipped_qty < poi.ordered_qty
  ) into incomplete_ship;

  select exists (
    select 1
    from public.purchase_order_items poi
    where poi.purchase_order_id = p_id
      and poi.received_qty + coalesce((
        select sum(d.quantity)
        from public.receiving_discrepancies d
        left join public.receiving_report_items ri on ri.id = d.receiving_report_item_id
        left join public.receiving_reports rr on rr.id = ri.receiving_report_id
        left join public.bill_of_lading_items bli on bli.id = d.bol_item_id
        where d.discrepancy_type = 'short'
          and d.voided_at is null
          and d.status in ('accepted', 'resolved')
          and (
            (ri.purchase_order_item_id = poi.id and rr.status = 'posted')
            or bli.purchase_order_item_id = poi.id
          )
      ), 0) < poi.ordered_qty
  ) into uncovered;

  select exists (
    select 1
    from public.receiving_discrepancies d
    left join public.receiving_report_items ri on ri.id = d.receiving_report_item_id
    left join public.receiving_reports rr on rr.id = ri.receiving_report_id
    left join public.bill_of_lading_items bli on bli.id = d.bol_item_id
    left join public.bills_of_lading bol on bol.id = bli.bill_of_lading_id
    where d.status = 'open'
      and d.voided_at is null
      and (
        (rr.purchase_order_id = p_id and rr.status <> 'cancelled')
        or bol.purchase_order_id = p_id
      )
  ) into open_disc;

  select exists (
    select 1 from public.purchase_order_items where purchase_order_id = p_id and received_qty > 0
  ) into any_received;

  select exists (
    select 1 from public.purchase_order_items where purchase_order_id = p_id and shipped_qty > 0
  ) into any_shipped;

  if not incomplete_ship and not uncovered and not open_disc then
    next_status := 'completed';
  elsif any_received or open_disc then
    next_status := 'partially_received';
  elsif not incomplete_ship and any_shipped then
    next_status := 'fully_shipped';
  elsif any_shipped then
    next_status := 'partially_shipped';
  else
    next_status := 'approved';
  end if;

  if next_status is distinct from st then
    update public.purchase_orders
    set status = next_status, updated_by = auth.uid()
    where id = p_id;
    perform public.record_purchasing_event(
      'purchase_order', p_id,
      (select po_number from public.purchase_orders where id = p_id),
      'status_changed', st::text, next_status::text, null
    );
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Receiving
-- ---------------------------------------------------------------------------

create or replace function public.create_receiving_report(payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  bol public.bills_of_lading%rowtype;
  bli public.bill_of_lading_items%rowtype;
  po public.purchase_orders%rowtype;
  line jsonb;
  unit_row record;
  new_id uuid := gen_random_uuid();
  line_id uuid;
  rr_no text;
  good_qty numeric;
  damaged_qty numeric;
  actual numeric;
  expected numeric;
  short_qty numeric;
  excess_qty numeric;
  accept_excess boolean;
  remarks text;
  ident text;
  kind text;
  unit_count integer;
  i integer := 0;
  gross numeric;
  tare numeric;
  net numeric;
  recv_name text;
  check_name text;
  wh uuid;
begin
  perform public.require_roles('admin', 'warehouse');
  select * into bol from public.bills_of_lading where id = (payload->>'bill_of_lading_id')::uuid for update;
  if bol.id is null or bol.status not in ('posted', 'in_transit', 'arrived', 'partially_received') then
    raise exception 'A receiving report can only be created from a posted bill of lading';
  end if;
  select * into po from public.purchase_orders where id = bol.purchase_order_id;
  if po.status in ('closed', 'cancelled', 'draft', 'for_approval') then
    raise exception 'A receiving report cannot be created for this purchase order';
  end if;
  wh := coalesce(nullif(payload->>'warehouse_id', '')::uuid, po.warehouse_id);
  gross := nullif(payload->>'gross_weight', '')::numeric;
  tare := nullif(payload->>'tare_weight', '')::numeric;
  net := nullif(payload->>'net_weight', '')::numeric;
  if gross is not null and tare is not null then
    if tare > gross then
      raise exception 'Tare weight cannot exceed gross weight';
    end if;
    net := public.round_money(gross - tare);
  end if;
  select full_name into recv_name from public.users where id = nullif(payload->>'received_by', '')::uuid;
  select full_name into check_name from public.users where id = nullif(payload->>'checked_by', '')::uuid;
  rr_no := public.next_doc_number('receiving_report', 'RR-');
  insert into public.receiving_reports (
    id, rr_number, bill_of_lading_id, purchase_order_id, warehouse_id, receiving_date,
    delivery_receipt_number, supplier_invoice_number, received_by, received_by_name,
    checked_by, checked_by_name, remarks, gross_weight, tare_weight, net_weight, weighbridge_ticket,
    container_number, seal_number,
    status, created_by, updated_by
  ) values (
    new_id, rr_no, bol.id, po.id, wh,
    coalesce((payload->>'receiving_date')::date, (now() at time zone 'Asia/Manila')::date),
    nullif(btrim(coalesce(payload->>'delivery_receipt_number', '')), ''),
    nullif(btrim(coalesce(payload->>'supplier_invoice_number', '')), ''),
    nullif(payload->>'received_by', '')::uuid, recv_name,
    nullif(payload->>'checked_by', '')::uuid, check_name,
    nullif(btrim(coalesce(payload->>'remarks', '')), ''),
    gross, tare, net,
    nullif(btrim(coalesce(payload->>'weighbridge_ticket', '')), ''),
    nullif(btrim(coalesce(payload->>'container_number', '')), ''),
    nullif(btrim(coalesce(payload->>'seal_number', '')), ''),
    'draft', auth.uid(), auth.uid()
  );
  for line in select value from jsonb_array_elements(coalesce(payload->'lines', '[]'::jsonb))
  loop
    good_qty := public.round_money(coalesce((line->>'good_qty')::numeric, 0));
    damaged_qty := public.round_money(coalesce((line->>'damaged_qty')::numeric, 0));
    actual := public.round_money(good_qty + damaged_qty);
    if actual <= 0 then
      continue;
    end if;
    if good_qty < 0 or damaged_qty < 0 then
      raise exception 'Quantity cannot be negative';
    end if;
    unit_count := coalesce(jsonb_array_length(line->'units'), 0);
    if damaged_qty > 0 and (damaged_qty <> trunc(damaged_qty) or unit_count::numeric <> damaged_qty) then
      raise exception 'Each damaged unit needs a barcode or serial';
    end if;
    if damaged_qty = 0 and unit_count > 0 then
      raise exception 'Each damaged unit needs a barcode or serial';
    end if;
    if damaged_qty > 0 and (
      select count(distinct lower(btrim(value->>'identifier')))
      from jsonb_array_elements(line->'units')
    ) <> unit_count then
      raise exception 'Each damaged unit needs its own barcode or serial';
    end if;
    select * into bli from public.bill_of_lading_items
    where id = (line->>'bol_item_id')::uuid and bill_of_lading_id = bol.id
    for update;
    if bli.id is null then
      raise exception 'Bill of lading item was not found';
    end if;
    expected := public.round_money(bli.shipped_qty - bli.received_qty);
    excess_qty := public.round_money(greatest(actual - expected, 0));
    accept_excess := coalesce((line->>'accept_excess')::boolean, false);
    remarks := nullif(btrim(coalesce(line->>'remarks', '')), '');
    if coalesce((line->>'record_short')::boolean, false) and actual < expected then
      short_qty := public.round_money(expected - actual);
    else
      short_qty := 0;
    end if;
    if excess_qty > 0 and not accept_excess then
      raise exception 'Receiving quantity exceeds remaining BOL quantity.';
    end if;
    if (short_qty > 0 or damaged_qty > 0 or excess_qty > 0) and remarks is null then
      raise exception 'Remarks are required for a short, damaged, or excess receipt';
    end if;
    i := i + 1;
    insert into public.receiving_report_items (
      receiving_report_id, bol_item_id, purchase_order_item_id, item_id, item_name, uom,
      shipped_qty, previously_received_qty, actual_received_qty, good_qty, damaged_qty,
      short_qty, excess_qty, record_short, accept_excess, remarks, sort_order
    ) values (
      new_id, bli.id, bli.purchase_order_item_id, bli.item_id, bli.item_name, bli.uom,
      bli.shipped_qty, bli.received_qty, actual, good_qty, damaged_qty,
      short_qty, excess_qty, short_qty > 0, accept_excess, remarks, i
    ) returning id into line_id;
    if damaged_qty > 0 then
      for unit_row in select value from jsonb_array_elements(line->'units')
      loop
        ident := btrim(coalesce(unit_row.value->>'identifier', ''));
        kind := coalesce(nullif(unit_row.value->>'identifier_kind', ''), 'manufacturer_serial');
        if ident = '' then
          raise exception 'Each damaged unit needs a barcode or serial';
        end if;
        if kind not in ('manufacturer_serial', 'internal_barcode') then
          raise exception 'Identifier kind is invalid';
        end if;
        if exists (
          select 1 from public.inventory_units u where lower(u.identifier) = lower(ident)
        ) or exists (
          select 1 from public.receiving_damage_identifiers d where lower(d.identifier) = lower(ident)
        ) then
          raise exception 'This serial or unit barcode is already enrolled';
        end if;
        insert into public.receiving_damage_identifiers (receiving_report_item_id, identifier, identifier_kind)
        values (line_id, ident, kind);
      end loop;
    end if;
  end loop;
  if i = 0 then
    raise exception 'Receiving report needs at least one received quantity';
  end if;
  perform public.record_purchasing_event('receiving_report', new_id, rr_no, 'created', null, 'draft', null);
  return new_id;
end;
$$;

create or replace function public.post_receiving_report(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  rr public.receiving_reports%rowtype;
  line public.receiving_report_items%rowtype;
  bli public.bill_of_lading_items%rowtype;
  unit record;
  expected numeric;
  actual numeric;
  v_short numeric;
  v_excess numeric;
  updated_id uuid;
  movement_id uuid;
  disc_id uuid;
  unit_count integer;
begin
  perform public.require_roles('admin', 'warehouse');
  select * into rr from public.receiving_reports where id = p_id for update;
  if rr.id is null then
    raise exception 'Receiving report was not found';
  end if;
  if rr.status <> 'draft' then
    raise exception 'This Receiving Report has already been posted.';
  end if;
  perform 1 from public.bills_of_lading where id = rr.bill_of_lading_id for update;
  perform 1 from public.purchase_orders where id = rr.purchase_order_id for update;

  for line in
    select * from public.receiving_report_items where receiving_report_id = p_id order by sort_order
  loop
    select * into bli from public.bill_of_lading_items where id = line.bol_item_id for update;
    expected := public.round_money(bli.shipped_qty - bli.received_qty);
    actual := public.round_money(line.good_qty + line.damaged_qty);
    if actual <> line.actual_received_qty then
      raise exception 'Receiving quantities are invalid';
    end if;
    v_excess := public.round_money(greatest(actual - expected, 0));
    if line.record_short then
      v_short := public.round_money(greatest(expected - actual, 0));
    else
      v_short := 0;
    end if;
    if v_excess > 0 and not line.accept_excess then
      raise exception 'Receiving quantity exceeds remaining BOL quantity.';
    end if;
    if (v_short > 0 or line.damaged_qty > 0 or v_excess > 0) and nullif(btrim(coalesce(line.remarks, '')), '') is null then
      raise exception 'Remarks are required for a short, damaged, or excess receipt';
    end if;
    update public.receiving_report_items
    set previously_received_qty = bli.received_qty,
        short_qty = v_short,
        excess_qty = v_excess
    where id = line.id;
    update public.bill_of_lading_items
    set received_qty = public.round_money(received_qty + actual)
    where id = bli.id;
    update public.purchase_order_items
    set received_qty = public.round_money(received_qty + actual)
    where id = line.purchase_order_item_id;
    if line.good_qty > 0 then
      insert into public.inventory_movements (
        warehouse_id, item_id, quantity, source_type, source_id, source_line_id
      ) values (
        rr.warehouse_id, line.item_id, line.good_qty, 'receiving_report', rr.id, line.id
      ) returning id into movement_id;
      perform public.record_purchasing_event(
        'inventory_movement', movement_id, rr.rr_number, 'received', null, null, line.item_name
      );
    end if;
    if v_short > 0 then
      insert into public.receiving_discrepancies (receiving_report_item_id, discrepancy_type, quantity, remarks)
      values (line.id, 'short', v_short, line.remarks);
    end if;
    if line.damaged_qty > 0 then
      insert into public.receiving_discrepancies (receiving_report_item_id, discrepancy_type, quantity, remarks)
      values (line.id, 'damaged', line.damaged_qty, line.remarks)
      returning id into disc_id;
      select count(*) into unit_count
      from public.receiving_damage_identifiers
      where receiving_report_item_id = line.id;
      if unit_count::numeric <> line.damaged_qty then
        raise exception 'Each damaged unit needs a barcode or serial';
      end if;
      for unit in
        select identifier, identifier_kind
        from public.receiving_damage_identifiers
        where receiving_report_item_id = line.id
      loop
        if exists (
          select 1 from public.inventory_units u where lower(u.identifier) = lower(unit.identifier)
        ) then
          raise exception 'This serial or unit barcode is already enrolled';
        end if;
        begin
          insert into public.inventory_units (
            item_id, warehouse_id, identifier, identifier_kind, state, hold_reason,
            receiving_report_item_id, receiving_discrepancy_id, created_by
          ) values (
            line.item_id, rr.warehouse_id, unit.identifier, unit.identifier_kind, 'on_hold', 'Damaged',
            line.id, disc_id, auth.uid()
          );
        exception
          when unique_violation then
            raise exception 'This serial or unit barcode is already enrolled';
        end;
      end loop;
    end if;
    if v_excess > 0 then
      insert into public.receiving_discrepancies (receiving_report_item_id, discrepancy_type, quantity, remarks)
      values (line.id, 'excess', v_excess, line.remarks);
    end if;
  end loop;

  update public.receiving_reports
  set status = 'posted', posted_by = auth.uid(), posted_at = now(), updated_by = auth.uid()
  where id = p_id and status = 'draft'
  returning id into updated_id;
  if updated_id is null then
    raise exception 'This Receiving Report has already been posted.';
  end if;
  perform public.record_purchasing_event('receiving_report', p_id, rr.rr_number, 'posted', 'draft', 'posted', null);
  perform public.refresh_bol_status(rr.bill_of_lading_id);
  perform public.refresh_purchase_order_status(rr.purchase_order_id);
end;
$$;

create or replace function public.cancel_receiving_report(p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  rr public.receiving_reports%rowtype;
  line public.receiving_report_items%rowtype;
  movement public.inventory_movements%rowtype;
  on_hand numeric;
  reserved numeric;
begin
  perform public.require_roles('admin', 'warehouse');
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'Cancellation reason is required';
  end if;
  select * into rr from public.receiving_reports where id = p_id for update;
  if rr.status is distinct from 'posted' then
    raise exception 'Only a posted receiving report can be reversed';
  end if;
  perform 1 from public.bills_of_lading where id = rr.bill_of_lading_id for update;
  perform 1 from public.purchase_orders where id = rr.purchase_order_id for update;

  if exists (
    select 1
    from public.inventory_units u
    join public.receiving_report_items ri on ri.id = u.receiving_report_item_id
    where ri.receiving_report_id = p_id
      and u.state is distinct from 'on_hold'
  ) then
    raise exception 'Cancellation cannot continue because subsequent transactions exist.';
  end if;
  if exists (
    select 1
    from public.bills_of_lading b
    join public.receiving_discrepancies d on d.id = b.source_discrepancy_id
    join public.receiving_report_items ri on ri.id = d.receiving_report_item_id
    where ri.receiving_report_id = p_id
      and b.status <> 'cancelled'
  ) then
    raise exception 'Cancellation cannot continue because subsequent transactions exist.';
  end if;

  for line in select * from public.receiving_report_items where receiving_report_id = p_id
  loop
    if line.good_qty > 0 then
      on_hand := public.inventory_on_hand(rr.warehouse_id, line.item_id);
      reserved := public.inventory_reserved(rr.warehouse_id, line.item_id);
      if public.round_money(on_hand - line.good_qty) < reserved then
        raise exception 'Cancellation cannot continue because subsequent transactions exist.';
      end if;
    end if;
  end loop;

  for line in select * from public.receiving_report_items where receiving_report_id = p_id
  loop
    update public.bill_of_lading_items
    set received_qty = public.round_money(received_qty - line.actual_received_qty)
    where id = line.bol_item_id;
    update public.purchase_order_items
    set received_qty = public.round_money(received_qty - line.actual_received_qty)
    where id = line.purchase_order_item_id;
    if line.good_qty > 0 then
      select * into movement
      from public.inventory_movements
      where source_type = 'receiving_report'
        and source_id = rr.id
        and source_line_id = line.id
        and quantity > 0
        and reverses_movement_id is null
      order by occurred_at
      limit 1;
      insert into public.inventory_movements (
        warehouse_id, item_id, quantity, source_type, source_id, source_line_id, reverses_movement_id
      ) values (
        rr.warehouse_id, line.item_id, public.round_money(line.good_qty * -1),
        'receiving_report', rr.id, line.id, movement.id
      );
      perform public.record_purchasing_event(
        'inventory_movement', movement.id, rr.rr_number, 'reversed', null, null, p_reason
      );
    end if;
  end loop;

  update public.receiving_discrepancies d
  set voided_at = now(), voided_by = auth.uid()
  from public.receiving_report_items ri
  where d.receiving_report_item_id = ri.id
    and ri.receiving_report_id = p_id
    and d.voided_at is null;

  update public.inventory_units u
  set state = 'voided'
  from public.receiving_report_items ri
  where u.receiving_report_item_id = ri.id
    and ri.receiving_report_id = p_id
    and u.state = 'on_hold';

  update public.receiving_reports
  set status = 'cancelled', cancelled_by = auth.uid(), cancelled_at = now(),
      cancellation_reason = btrim(p_reason), updated_by = auth.uid()
  where id = p_id;
  perform public.record_purchasing_event('receiving_report', p_id, rr.rr_number, 'cancelled', 'posted', 'cancelled', p_reason);
  perform public.refresh_bol_status(rr.bill_of_lading_id);
  perform public.refresh_purchase_order_status(rr.purchase_order_id);
end;
$$;

create or replace function public.record_bol_shortage(payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  line public.bill_of_lading_items%rowtype;
  bol public.bills_of_lading%rowtype;
  qty numeric;
  remarks text;
  claimed numeric;
  outstanding numeric;
  new_id uuid;
begin
  perform public.require_roles('admin', 'warehouse');
  qty := public.round_money(coalesce((payload->>'quantity')::numeric, 0));
  remarks := nullif(btrim(coalesce(payload->>'remarks', '')), '');
  if qty <= 0 then
    raise exception 'Shortage quantity must be greater than 0';
  end if;
  if remarks is null then
    raise exception 'Remarks are required for a shortage';
  end if;
  select * into line
  from public.bill_of_lading_items
  where id = (payload->>'bol_item_id')::uuid
  for update;
  if line.id is null then
    raise exception 'Bill of lading item was not found';
  end if;
  select * into bol from public.bills_of_lading where id = line.bill_of_lading_id for update;
  if bol.status not in ('posted', 'in_transit', 'arrived', 'partially_received') then
    raise exception 'A shortage can only be recorded on an open bill of lading';
  end if;
  select coalesce(sum(d.quantity), 0) into claimed
  from public.receiving_discrepancies d
  left join public.receiving_report_items rri on rri.id = d.receiving_report_item_id
  where d.discrepancy_type = 'short'
    and d.voided_at is null
    and (d.bol_item_id = line.id or rri.bol_item_id = line.id);
  outstanding := public.round_money(line.shipped_qty - line.received_qty - claimed);
  if qty > outstanding then
    raise exception 'Shortage quantity must be within the outstanding balance';
  end if;
  insert into public.receiving_discrepancies (
    bol_item_id, discrepancy_type, quantity, status, remarks
  ) values (
    line.id, 'short', qty, 'open', remarks
  ) returning id into new_id;
  perform public.record_purchasing_event(
    'bill_of_lading', bol.id, bol.bol_number, 'shortage_recorded', bol.status::text, bol.status::text, remarks
  );
  return new_id;
end;
$$;

create or replace function public.return_damaged_units(payload jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  ident text;
  remarks text;
  unit public.inventory_units%rowtype;
  n integer := 0;
begin
  perform public.require_roles('admin', 'warehouse');
  remarks := nullif(btrim(coalesce(payload->>'remarks', '')), '');
  if remarks is null then
    raise exception 'Remarks are required';
  end if;
  if jsonb_typeof(payload->'identifiers') is distinct from 'array' or jsonb_array_length(payload->'identifiers') = 0 then
    raise exception 'Enter the barcode or serial to return';
  end if;
  for ident in
    select btrim(value) from jsonb_array_elements_text(payload->'identifiers')
  loop
    if ident = '' then
      raise exception 'Enter the barcode or serial to return';
    end if;
    select * into unit
    from public.inventory_units
    where lower(identifier) = lower(ident)
    for update;
    if unit.id is null or unit.state is distinct from 'on_hold' or unit.hold_reason is distinct from 'Damaged' then
      raise exception 'Only a damaged unit on hold can be returned to the supplier';
    end if;
    update public.inventory_units
    set state = 'returned_to_supplier',
        returned_at = now(),
        returned_by = auth.uid(),
        return_remarks = remarks
    where id = unit.id;
    n := n + 1;
  end loop;
  if n = 0 then
    raise exception 'Enter the barcode or serial to return';
  end if;
end;
$$;

drop function if exists public.resolve_receiving_discrepancy(uuid, public.discrepancy_status, text);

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

  if exists (
    select 1
    from public.withdrawal_slip_items wsi
    join public.inventory_units u
      on lower(u.identifier) = lower(btrim(wsi.serial_no))
    where wsi.withdrawal_slip_id = p_id
      and btrim(coalesce(wsi.serial_no, '')) <> ''
      and u.state in ('on_hold', 'returned_to_supplier', 'voided')
  ) then
    raise exception 'This unit is on hold and cannot be withdrawn';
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

grant execute on function public.record_bol_shortage(jsonb) to authenticated;
grant execute on function public.return_damaged_units(jsonb) to authenticated;
grant execute on function public.resolve_receiving_discrepancy(uuid, public.discrepancy_status, text, numeric) to authenticated;
