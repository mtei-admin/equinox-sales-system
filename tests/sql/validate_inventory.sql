-- Inventory: on-hand, reserved, available, adjustments, WS issue/cancel.
-- Apply after opening_stock.sql and earlier phase validators.

drop table if exists public._phase_inv_results;
create table public._phase_inv_results (
  id serial primary key,
  area text not null,
  check_name text not null,
  passed boolean not null,
  detail text not null default ''
);

create or replace function public._phase_inv_record(p_area text, p_name text, p_pass boolean, p_detail text default '')
returns void
language sql
as $$
  insert into public._phase_inv_results (area, check_name, passed, detail)
  values (p_area, p_name, p_pass, coalesce(p_detail, ''));
$$;

do $$
declare
  admin_id uuid;
  sales_id uuid;
  wh_id uuid;
  acct_id uuid;
  cust uuid;
  it uuid;
  bare uuid;
  adj uuid;
  so_id uuid;
  soi_id uuid;
  inv_id uuid;
  invi_id uuid;
  atw_id uuid;
  ws_id uuid;
  split_item uuid;
  davao uuid;
  cebu uuid;
  split_line uuid;
  split_atw uuid;
  on_hand numeric;
  reserved numeric;
  avail numeric;
  wh uuid := public.default_warehouse_id();
begin
  perform public._phase_inv_record(
    'catalog', 'inventory tables exist',
    exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'warehouses')
      and exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'inventory_movements')
      and exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'inventory_adjustments'),
    'ok'
  );

  select id into admin_id from public.users where role = 'admin' and status = 'active' limit 1;
  select id into sales_id from public.users where role = 'sales' and status = 'active' limit 1;
  select id into wh_id from public.users where role = 'warehouse' and status = 'active' limit 1;
  select id into acct_id from public.users where role = 'accounting' and status = 'active' limit 1;
  select id into cust from public.customers where name = 'Northwind Trading';
  select id into it from public.items where name = 'Steel pipe 2in';

  insert into public.items (name, description, status)
  values ('Bare stock item', 'No opening stock', 'active')
  returning id into bare;

  perform set_config('request.jwt.claim.sub', sales_id::text, true);
  so_id := public.create_sales_order(jsonb_build_object(
    'customer_id', cust,
    'lines', jsonb_build_array(jsonb_build_object('item_id', bare, 'quantity', 2, 'unit_price', 1))
  ));
  perform public.open_sales_order(so_id);
  perform public._phase_inv_record(
    'qty', 'short SO commits without a warehouse allocation',
    public.inventory_committed(bare) = 2
      and public.inventory_reserved(wh, bare) = 0
      and public.inventory_unallocated(bare) = 2,
    format('committed=%s reserved=%s unallocated=%s',
      public.inventory_committed(bare), public.inventory_reserved(wh, bare), public.inventory_unallocated(bare))
  );
  perform public.cancel_sales_order(so_id, 'test cleanup');

  perform set_config('request.jwt.claim.sub', acct_id::text, true);
  begin
    perform public.create_inventory_adjustment(jsonb_build_object(
      'lines', jsonb_build_array(jsonb_build_object('item_id', it, 'quantity', 1, 'direction', 'increase'))
    ));
    perform public._phase_inv_record('rpc', 'accounting cannot create adjustment', false, 'RPC succeeded');
  exception
    when others then
      perform public._phase_inv_record('rpc', 'accounting cannot create adjustment', sqlerrm ilike '%not authorized%', sqlerrm);
  end;

  perform set_config('request.jwt.claim.sub', wh_id::text, true);
  adj := public.create_inventory_adjustment(jsonb_build_object(
    'remarks', 'Pipe opening',
    'lines', jsonb_build_array(jsonb_build_object('item_id', bare, 'quantity', 5, 'direction', 'increase'))
  ));
  perform public.post_inventory_adjustment(adj, 'Opening');
  avail := public.inventory_available(wh, bare);
  perform public._phase_inv_record('qty', 'posted increase raises available', avail = 5, avail::text);

  begin
    perform public.post_inventory_adjustment(adj, 'again');
    perform public._phase_inv_record('rpc', 'posted adjustment cannot post again', false, 'posted twice');
  exception
    when others then
      perform public._phase_inv_record('rpc', 'posted adjustment cannot post again', sqlerrm ilike '%draft%', sqlerrm);
  end;

  adj := public.create_inventory_adjustment(jsonb_build_object(
    'lines', jsonb_build_array(jsonb_build_object('item_id', bare, 'quantity', 6, 'direction', 'decrease'))
  ));
  begin
    perform public.post_inventory_adjustment(adj, 'Too much');
    perform public._phase_inv_record('qty', 'decrease cannot exceed available', false, 'decrease posted');
  exception
    when others then
      perform public._phase_inv_record('qty', 'decrease cannot exceed available', sqlerrm ilike '%available%', sqlerrm);
  end;

  perform set_config('request.jwt.claim.sub', sales_id::text, true);
  so_id := public.create_sales_order(jsonb_build_object(
    'customer_id', cust,
    'lines', jsonb_build_array(jsonb_build_object('item_id', bare, 'quantity', 3, 'unit_price', 10))
  ));
  perform public.open_sales_order(so_id);
  reserved := public.inventory_reserved(wh, bare);
  avail := public.inventory_available(wh, bare);
  on_hand := public.inventory_on_hand(wh, bare);
  perform public._phase_inv_record(
    'qty', 'open SO stays unallocated until ATW/DR',
    on_hand = 5
      and reserved = 0
      and avail = 5
      and public.inventory_committed(bare) = 3
      and public.inventory_unallocated(bare) = 3,
    format('on_hand=%s reserved=%s available=%s committed=%s unallocated=%s',
      on_hand, reserved, avail, public.inventory_committed(bare), public.inventory_unallocated(bare))
  );

  select id into soi_id from public.sales_order_items where sales_order_id = so_id;
  inv_id := public.create_invoice(jsonb_build_object(
    'sales_order_id', so_id,
    'invoice_number', 'INV-STOCK-1',
    'lines', jsonb_build_array(jsonb_build_object('sales_order_item_id', soi_id, 'quantity', 3, 'tax_amount', 0))
  ));
  perform public.post_invoice(inv_id);
  reserved := public.inventory_reserved(wh, bare);
  perform public._phase_inv_record(
    'qty', 'invoice does not allocate a warehouse',
    reserved = 0 and public.inventory_committed(bare) = 3 and public.inventory_unallocated(bare) = 3,
    format('reserved=%s committed=%s', reserved, public.inventory_committed(bare))
  );

  select id into invi_id from public.invoice_items where invoice_id = inv_id;
  atw_id := public.create_atw_document(jsonb_build_object(
    'invoice_id', inv_id,
    'document_type', 'atw',
    'lines', jsonb_build_array(jsonb_build_object('invoice_item_id', invi_id, 'quantity', 3))
  ));
  perform public.release_atw_document(atw_id);
  reserved := public.inventory_reserved(wh, bare);
  perform public._phase_inv_record(
    'qty', 'ATW allocates the source warehouse',
    reserved = 3 and public.inventory_committed(bare) = 3 and public.inventory_unallocated(bare) = 0,
    format('reserved=%s unallocated=%s', reserved, public.inventory_unallocated(bare))
  );

  perform set_config('request.jwt.claim.sub', wh_id::text, true);
  ws_id := public.create_withdrawal_slip(jsonb_build_object('atw_id', atw_id));
  reserved := public.inventory_reserved(wh, bare);
  on_hand := public.inventory_on_hand(wh, bare);
  perform public._phase_inv_record(
    'qty', 'draft WS does not move stock',
    on_hand = 5 and reserved = 3,
    format('on_hand=%s reserved=%s', on_hand, reserved)
  );

  perform public.issue_withdrawal_slip(ws_id);
  on_hand := public.inventory_on_hand(wh, bare);
  reserved := public.inventory_reserved(wh, bare);
  avail := public.inventory_available(wh, bare);
  perform public._phase_inv_record(
    'qty', 'issued WS drops on-hand and reserved',
    on_hand = 2 and reserved = 0 and avail = 2,
    format('on_hand=%s reserved=%s available=%s', on_hand, reserved, avail)
  );

  perform public.cancel_withdrawal_slip(ws_id, 'put back');
  on_hand := public.inventory_on_hand(wh, bare);
  reserved := public.inventory_reserved(wh, bare);
  perform public._phase_inv_record(
    'qty', 'cancel issued WS restores on-hand and reserved',
    on_hand = 5 and reserved = 3,
    format('on_hand=%s reserved=%s', on_hand, reserved)
  );

  select id into davao from public.warehouses where name = 'DAVAO (MAIN)';
  select id into cebu from public.warehouses where name = 'CEBU';
  insert into public.items (name, description, status)
  values ('Split allocation item', 'DAVAO and CEBU', 'active')
  returning id into split_item;

  perform set_config('request.jwt.claim.sub', wh_id::text, true);
  adj := public.create_inventory_adjustment(jsonb_build_object(
    'warehouse_id', davao,
    'lines', jsonb_build_array(jsonb_build_object('item_id', split_item, 'quantity', 10, 'direction', 'increase'))
  ));
  perform public.post_inventory_adjustment(adj, 'DAVAO opening');
  adj := public.create_inventory_adjustment(jsonb_build_object(
    'warehouse_id', cebu,
    'lines', jsonb_build_array(jsonb_build_object('item_id', split_item, 'quantity', 10, 'direction', 'increase'))
  ));
  perform public.post_inventory_adjustment(adj, 'CEBU opening');

  perform set_config('request.jwt.claim.sub', sales_id::text, true);
  so_id := public.create_sales_order(jsonb_build_object(
    'customer_id', cust,
    'lines', jsonb_build_array(jsonb_build_object('item_id', split_item, 'quantity', 10, 'unit_price', 10))
  ));
  perform public.open_sales_order(so_id);
  perform public._phase_inv_record(
    'qty', 'SO of 10 is unallocated',
    public.inventory_committed(split_item) = 10
      and public.inventory_reserved(davao, split_item) = 0
      and public.inventory_reserved(cebu, split_item) = 0
      and public.inventory_unallocated(split_item) = 10,
    format('committed=%s unallocated=%s', public.inventory_committed(split_item), public.inventory_unallocated(split_item))
  );

  select id into soi_id from public.sales_order_items where sales_order_id = so_id;
  inv_id := public.create_invoice(jsonb_build_object(
    'sales_order_id', so_id,
    'invoice_number', 'INV-SPLIT-10',
    'lines', jsonb_build_array(jsonb_build_object('sales_order_item_id', soi_id, 'quantity', 10, 'tax_amount', 0))
  ));
  perform public.post_invoice(inv_id);
  select id into invi_id from public.invoice_items where invoice_id = inv_id;
  atw_id := public.create_atw_document(jsonb_build_object(
    'invoice_id', inv_id,
    'warehouse_id', davao,
    'document_type', 'atw',
    'lines', jsonb_build_array(
      jsonb_build_object('invoice_item_id', invi_id, 'warehouse_id', davao, 'quantity', 6),
      jsonb_build_object('invoice_item_id', invi_id, 'warehouse_id', cebu, 'quantity', 4)
    )
  ));
  perform public.release_atw_document(atw_id);
  perform public._phase_inv_record(
    'qty', 'ATW lines allocate 6 DAVAO and 4 CEBU',
    public.inventory_on_hand(davao, split_item) = 10
      and public.inventory_on_hand(cebu, split_item) = 10
      and public.inventory_reserved(davao, split_item) = 6
      and public.inventory_reserved(cebu, split_item) = 4
      and public.inventory_committed(split_item) = 10
      and public.inventory_unallocated(split_item) = 0
      and public.inventory_available(davao, split_item) = 4
      and public.inventory_available(cebu, split_item) = 6,
    format('davao reserved=%s cebu reserved=%s committed=%s',
      public.inventory_reserved(davao, split_item),
      public.inventory_reserved(cebu, split_item),
      public.inventory_committed(split_item))
  );

  split_atw := atw_id;
  select line.id into split_line
  from public.atw_document_items as line
  where line.atw_id = split_atw
    and line.warehouse_id = davao;

  perform set_config('request.jwt.claim.sub', wh_id::text, true);
  ws_id := public.create_withdrawal_slip(jsonb_build_object(
    'atw_id', atw_id,
    'warehouse_id', davao,
    'lines', jsonb_build_array(jsonb_build_object('atw_item_id', split_line, 'quantity', 2))
  ));
  perform public._phase_inv_record(
    'qty', 'draft partial WS does not release',
    public.inventory_on_hand(davao, split_item) = 10
      and public.inventory_reserved(davao, split_item) = 6
      and public.inventory_committed(split_item) = 10,
    format('on_hand=%s reserved=%s', public.inventory_on_hand(davao, split_item), public.inventory_reserved(davao, split_item))
  );

  perform public.issue_withdrawal_slip(ws_id);
  perform public._phase_inv_record(
    'qty', 'issue releases 2 at DAVAO once',
    public.inventory_on_hand(davao, split_item) = 8
      and public.inventory_on_hand(cebu, split_item) = 10
      and public.inventory_reserved(davao, split_item) = 4
      and public.inventory_reserved(cebu, split_item) = 4
      and public.inventory_committed(split_item) = 8
      and public.inventory_unallocated(split_item) = 0
      and public.inventory_available(davao, split_item) = 4
      and public.inventory_available(cebu, split_item) = 6
      and (select count(*) from public.inventory_movements where source_id = ws_id and quantity < 0) = 1,
    format('davao on_hand=%s reserved=%s cebu on_hand=%s reserved=%s committed=%s',
      public.inventory_on_hand(davao, split_item), public.inventory_reserved(davao, split_item),
      public.inventory_on_hand(cebu, split_item), public.inventory_reserved(cebu, split_item),
      public.inventory_committed(split_item))
  );

  begin
    perform public.issue_withdrawal_slip(ws_id);
    perform public._phase_inv_record('qty', 'repeated issue is rejected', false, 'issued twice');
  exception
    when others then
      perform public._phase_inv_record(
        'qty', 'repeated issue is rejected',
        sqlerrm ilike '%draft%'
          and public.inventory_on_hand(davao, split_item) = 8
          and public.inventory_committed(split_item) = 8
          and (select count(*) from public.inventory_movements where source_id = ws_id and quantity < 0) = 1,
        sqlerrm
      );
  end;

  perform public.cancel_withdrawal_slip(ws_id, 'put the two back');
  perform public._phase_inv_record(
    'qty', 'cancel restores DAVAO on hand and the commitment',
    public.inventory_on_hand(davao, split_item) = 10
      and public.inventory_on_hand(cebu, split_item) = 10
      and public.inventory_reserved(davao, split_item) = 6
      and public.inventory_reserved(cebu, split_item) = 4
      and public.inventory_committed(split_item) = 10
      and (select count(*) from public.inventory_movements where source_id = ws_id and quantity > 0) = 1,
    format('davao on_hand=%s reserved=%s committed=%s',
      public.inventory_on_hand(davao, split_item),
      public.inventory_reserved(davao, split_item),
      public.inventory_committed(split_item))
  );

  begin
    perform public.cancel_withdrawal_slip(ws_id, 'again');
    perform public._phase_inv_record('qty', 'repeated cancel is rejected', false, 'cancelled twice');
  exception
    when others then
      perform public._phase_inv_record(
        'qty', 'repeated cancel is rejected',
        sqlerrm ilike '%cannot be cancelled%'
          and public.inventory_on_hand(davao, split_item) = 10
          and (select count(*) from public.inventory_movements where source_id = ws_id) = 2,
        sqlerrm
      );
  end;

  if exists (select 1 from public._phase_inv_results where passed = false) then
    raise exception 'inventory validation failed: %',
      (select string_agg(check_name || ': ' || detail, '; ') from public._phase_inv_results where passed = false);
  end if;
end
$$;
