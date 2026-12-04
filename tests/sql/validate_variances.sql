-- Purchasing variances: 100 shipped, 60 accepted in DAVAO, 25 physical in CEBU
-- (20 good + 5 damaged), then shortage, credit, return, replacement, and reversal.
-- Throwaway database only.

drop table if exists public._phase_var_results;
create table public._phase_var_results (
  id serial primary key,
  check_name text not null,
  passed boolean not null,
  detail text not null default ''
);

create or replace function public._phase_var_record(p_name text, p_pass boolean, p_detail text default '')
returns void
language sql
as $$
  insert into public._phase_var_results (check_name, passed, detail)
  values (p_name, p_pass, coalesce(p_detail, ''));
$$;

create or replace function public._var_ship(p_item uuid, p_supplier uuid, p_qty numeric)
returns uuid
language plpgsql
as $$
declare
  po uuid;
  bol uuid;
begin
  po := public.create_purchase_order(jsonb_build_object(
    'supplier_id', p_supplier,
    'lines', jsonb_build_array(jsonb_build_object('item_id', p_item, 'ordered_qty', p_qty, 'unit_cost', 1))
  ));
  perform public.submit_purchase_order(po);
  perform public.approve_purchase_order(po);
  bol := public.create_bill_of_lading(jsonb_build_object(
    'purchase_order_id', po,
    'shipment_mode', 'land',
    'lines', (
      select jsonb_agg(jsonb_build_object('purchase_order_item_id', id, 'shipped_qty', p_qty))
      from public.purchase_order_items
      where purchase_order_id = po
    )
  ));
  perform public.post_bill_of_lading(bol);
  return bol;
end;
$$;

do $$
declare
  admin_id uuid;
  acct_id uuid;
  sku uuid;
  supplier_id uuid;
  davao uuid;
  cebu uuid;
  bol uuid;
  line_id uuid;
  rr_davao uuid;
  rr_cebu uuid;
  disc uuid;
  repl uuid;
  rr_repl uuid;
  cust uuid;
  so_id uuid;
  inv_id uuid;
  atw_doc uuid;
  ws_id uuid;
  soi uuid;
  invi uuid;
  atw_line uuid;
  moves integer;
  moves_after integer;
  before_hand numeric;
  before_hold numeric;
  before_in numeric;
  before_committed numeric;
  shipped numeric;
  side_item uuid;
  side_bol uuid;
  side_line uuid;
  side_rr uuid;
  err text;
begin
  select id into admin_id from public.users where role = 'admin' and status = 'active' limit 1;
  insert into auth.users (id, email, raw_user_meta_data)
  select gen_random_uuid(), 'variance-acct@local', '{"role":"accounting","full_name":"Variance Accounting"}'::jsonb
  where not exists (select 1 from public.users where role = 'accounting');
  select id into acct_id from public.users where role = 'accounting' and status = 'active' limit 1;
  select id into davao from public.warehouses where name = 'DAVAO (MAIN)';
  select id into cebu from public.warehouses where name = 'CEBU';
  if admin_id is null or acct_id is null or davao is null or cebu is null then
    raise exception 'variance fixture missing admin, accounting, or warehouse';
  end if;

  perform set_config('request.jwt.claim.sub', admin_id::text, true);
  insert into public.items (name, description, status)
  values ('Variance 100 item', '100/60/25 variance scenario', 'active')
  returning id into sku;
  insert into public.suppliers (supplier_code, name, status)
  values ('', 'Variance supplier', 'active')
  returning id into supplier_id;

  perform public._phase_var_record(
    'BOL has no warehouse',
    (
      select count(*) = 0
      from information_schema.columns
      where table_schema = 'public' and table_name = 'bills_of_lading' and column_name = 'warehouse_id'
    ),
    ''
  );

  bol := public._var_ship(sku, supplier_id, 100);
  select id into line_id from public.bill_of_lading_items where bill_of_lading_id = bol;
  perform public._phase_var_record(
    'posted BOL is incoming 100 and on hand 0',
    public.inventory_incoming(sku) = 100
      and public.inventory_on_hand(davao, sku) = 0
      and public.inventory_on_hand(cebu, sku) = 0,
    format('incoming=%s', public.inventory_incoming(sku))
  );

  rr_davao := public.create_receiving_report(jsonb_build_object(
    'bill_of_lading_id', bol, 'warehouse_id', davao,
    'lines', jsonb_build_array(jsonb_build_object('bol_item_id', line_id, 'good_qty', 60, 'damaged_qty', 0))
  ));
  perform public.post_receiving_report(rr_davao);
  rr_cebu := public.create_receiving_report(jsonb_build_object(
    'bill_of_lading_id', bol, 'warehouse_id', cebu,
    'lines', jsonb_build_array(jsonb_build_object(
      'bol_item_id', line_id, 'good_qty', 20, 'damaged_qty', 5, 'remarks', '5 damaged',
      'units', (select jsonb_agg(jsonb_build_object('identifier', 'CEBU-DMG-' || n) order by n) from generate_series(1, 5) n)
    ))
  ));
  perform public.post_receiving_report(rr_cebu);

  perform public._phase_var_record(
    '60/20/incoming 15/CEBU hold 5',
    public.inventory_on_hand(davao, sku) = 60
      and public.inventory_on_hand(cebu, sku) = 20
      and public.inventory_incoming(sku) = 15
      and public.inventory_on_hold(cebu, sku) = 5
      and public.inventory_on_hold(davao, sku) = 0
      and public.inventory_available(davao, sku) = 60
      and public.inventory_available(cebu, sku) = 20
      and public.inventory_committed(sku) = 0
      and public.inventory_quarantine(sku) = 5
      and (
        select count(*) = 5
        from public.inventory_units
        where item_id = sku and warehouse_id = cebu and state = 'on_hold' and hold_reason = 'Damaged'
      )
      and (
        select count(*) = 1 and bool_and(quantity = 20)
        from public.inventory_movements
        where source_id = rr_cebu and source_type = 'receiving_report'
      )
      and (
        select warehouse_id from public.receiving_reports where id = rr_davao
      ) is distinct from (
        select warehouse_id from public.receiving_reports where id = rr_cebu
      ),
    format('davao=%s cebu=%s incoming=%s hold=%s',
      public.inventory_on_hand(davao, sku), public.inventory_on_hand(cebu, sku),
      public.inventory_incoming(sku), public.inventory_on_hold(cebu, sku))
  );

  select count(*) into moves from public.inventory_movements where item_id = sku;
  begin
    perform public.create_receiving_report(jsonb_build_object(
      'bill_of_lading_id', bol, 'warehouse_id', davao,
      'lines', jsonb_build_array(jsonb_build_object('bol_item_id', line_id, 'good_qty', 0, 'damaged_qty', 0))
    ));
    perform public._phase_var_record('zero receipt is not a shortage', false, 'create succeeded');
  exception
    when others then
      perform public._phase_var_record(
        'zero receipt is not a shortage',
        sqlerrm ilike '%at least one received quantity%',
        sqlerrm
      );
  end;

  perform set_config('request.jwt.claim.sub', acct_id::text, true);
  begin
    perform public.record_bol_shortage(jsonb_build_object(
      'bol_item_id', line_id, 'quantity', 15, 'remarks', 'accounting must not record this'
    ));
    perform public._phase_var_record('accounting cannot record a shortage', false, 'call succeeded');
  exception
    when others then
      perform public._phase_var_record(
        'accounting cannot record a shortage',
        sqlerrm ilike '%Not authorized%',
        sqlerrm
      );
  end;
  perform set_config('request.jwt.claim.sub', admin_id::text, true);

  perform public.record_bol_shortage(jsonb_build_object(
    'bol_item_id', line_id, 'quantity', 15, 'remarks', 'no further delivery'
  ));
  perform public._phase_var_record(
    'shortage of 15 with no further receipt stays incoming',
    public.inventory_incoming(sku) = 15
      and public.inventory_on_hand(davao, sku) = 60
      and public.inventory_on_hand(cebu, sku) = 20
      and public.inventory_on_hold(cebu, sku) = 5
      and (select count(*) from public.inventory_movements where item_id = sku) = moves
      and (select count(*) from public.inventory_units where item_id = sku) = 5
      and exists (
        select 1 from public.receiving_discrepancies
        where bol_item_id = line_id and discrepancy_type = 'short' and quantity = 15 and status = 'open' and voided_at is null
      ),
    format('incoming=%s moves=%s', public.inventory_incoming(sku), (select count(*) from public.inventory_movements where item_id = sku))
  );

  begin
    perform public.record_bol_shortage(jsonb_build_object(
      'bol_item_id', line_id, 'quantity', 15, 'remarks', 'retry the same shortage'
    ));
    perform public._phase_var_record('repeat shortage is rejected', false, 'second shortage succeeded');
  exception
    when others then
      perform public._phase_var_record(
        'repeat shortage is rejected',
        sqlerrm ilike '%outstanding balance%' and public.inventory_incoming(sku) = 15,
        sqlerrm
      );
  end;

  select d.id into disc
  from public.receiving_discrepancies d
  where d.bol_item_id = line_id and d.discrepancy_type = 'short' and d.status = 'open';
  perform public.resolve_receiving_discrepancy(disc, 'accepted', 'supplier credit for 6 of 15', 6);
  perform public._phase_var_record(
    'credit of 6 settles only 6 and incoming is 9',
    public.inventory_incoming(sku) = 9
      and public.inventory_on_hand(cebu, sku) = 20
      and exists (
        select 1 from public.receiving_discrepancies
        where bol_item_id = line_id and discrepancy_type = 'short' and status = 'open' and quantity = 9 and voided_at is null
      ),
    format('incoming=%s', public.inventory_incoming(sku))
  );
  select d.id into disc
  from public.receiving_discrepancies d
  where d.bol_item_id = line_id and d.discrepancy_type = 'short' and d.status = 'open';
  begin
    perform public.resolve_receiving_discrepancy(disc, 'accepted', 'blank quantity must not settle the shortage');
    perform public._phase_var_record('blank shortage settlement is rejected', false, 'blank quantity settled the shortage');
  exception
    when others then
      perform public._phase_var_record(
        'blank shortage settlement is rejected',
        sqlerrm ilike '%Enter the shortage quantity to settle%'
          and public.inventory_incoming(sku) = 9
          and exists (
            select 1 from public.receiving_discrepancies
            where id = disc and status = 'open' and quantity = 9 and voided_at is null
          ),
        sqlerrm
      );
  end;
  perform public.resolve_receiving_discrepancy(disc, 'accepted', 'supplier credit for the remaining 9', 9);
  perform public._phase_var_record(
    'full credit drops incoming to 0',
    public.inventory_incoming(sku) = 0
      and public.inventory_on_hand(davao, sku) = 60
      and public.inventory_on_hand(cebu, sku) = 20
      and public.inventory_on_hold(cebu, sku) = 5,
    format('incoming=%s davao=%s cebu=%s',
      public.inventory_incoming(sku), public.inventory_on_hand(davao, sku), public.inventory_on_hand(cebu, sku))
  );

  insert into public.customers (name, status) values ('Variance customer', 'active') returning id into cust;
  so_id := public.create_sales_order(jsonb_build_object(
    'customer_id', cust,
    'lines', jsonb_build_array(jsonb_build_object('item_id', sku, 'quantity', 1, 'unit_price', 1))
  ));
  perform public.open_sales_order(so_id);
  select id into soi from public.sales_order_items where sales_order_id = so_id;
  inv_id := public.create_invoice(jsonb_build_object(
    'sales_order_id', so_id,
    'invoice_number', 'INV-VAR-HOLD-1',
    'lines', jsonb_build_array(jsonb_build_object('sales_order_item_id', soi, 'quantity', 1, 'tax_amount', 0))
  ));
  perform public.post_invoice(inv_id);
  select id into invi from public.invoice_items where invoice_id = inv_id;
  atw_doc := public.create_atw_document(jsonb_build_object(
    'invoice_id', inv_id, 'warehouse_id', cebu, 'document_type', 'atw',
    'lines', jsonb_build_array(jsonb_build_object('invoice_item_id', invi, 'warehouse_id', cebu, 'quantity', 1))
  ));
  perform public.release_atw_document(atw_doc);
  select line.id into atw_line
  from public.atw_document_items as line
  where line.atw_id = atw_doc and line.warehouse_id = cebu;
  ws_id := public.create_withdrawal_slip(jsonb_build_object(
    'atw_id', atw_doc, 'warehouse_id', cebu,
    'lines', jsonb_build_array(jsonb_build_object('atw_item_id', atw_line, 'quantity', 1))
  ));
  update public.withdrawal_slip_items set serial_no = 'CEBU-DMG-1' where withdrawal_slip_id = ws_id;
  before_hand := public.inventory_on_hand(cebu, sku);
  before_hold := public.inventory_on_hold(cebu, sku);
  before_in := public.inventory_incoming(sku);
  before_committed := public.inventory_committed(sku);
  select count(*) into moves from public.inventory_movements where item_id = sku;
  begin
    perform public.issue_withdrawal_slip(ws_id);
    err := 'issue succeeded';
  exception
    when others then
      err := sqlerrm;
  end;
  perform public._phase_var_record(
    'damaged serial cannot be withdrawn',
    err ilike '%on hold%'
      and public.inventory_on_hand(cebu, sku) = before_hand
      and public.inventory_on_hold(cebu, sku) = before_hold
      and public.inventory_incoming(sku) = before_in
      and public.inventory_committed(sku) = before_committed
      and (select count(*) from public.inventory_movements where item_id = sku) = moves
      and (select status from public.withdrawal_slips where id = ws_id) = 'draft',
    format('err=%s hand=%s hold=%s committed=%s', err, public.inventory_on_hand(cebu, sku), public.inventory_on_hold(cebu, sku), public.inventory_committed(sku))
  );
  perform public.cancel_withdrawal_slip(ws_id, 'damaged serial rejected');
  perform public.cancel_atw_document(atw_doc, 'damaged serial rejected');
  perform public.cancel_invoice(inv_id, 'damaged serial rejected');
  perform public.cancel_sales_order(so_id, 'damaged serial rejected');
  perform public._phase_var_record(
    'rejected withdrawal leaves the 60/20/hold 5 balances',
    public.inventory_on_hand(davao, sku) = 60
      and public.inventory_on_hand(cebu, sku) = 20
      and public.inventory_on_hold(cebu, sku) = 5
      and public.inventory_committed(sku) = 0
      and public.inventory_incoming(sku) = 0,
    format('committed=%s', public.inventory_committed(sku))
  );

  select count(*) into moves from public.inventory_movements where item_id = sku;
  perform public.return_damaged_units(jsonb_build_object(
    'identifiers', (select jsonb_agg('CEBU-DMG-' || n order by n) from generate_series(1, 5) n),
    'remarks', 'returned to supplier'
  ));
  perform public._phase_var_record(
    'return keeps CEBU on hand at 20 and clears hold',
    public.inventory_on_hand(cebu, sku) = 20
      and public.inventory_on_hand(davao, sku) = 60
      and public.inventory_on_hold(cebu, sku) = 0
      and public.inventory_quarantine(sku) = 0
      and (select count(*) from public.inventory_movements where item_id = sku) = moves
      and (
        select count(*) = 5
        from public.inventory_units
        where item_id = sku and state = 'returned_to_supplier' and identifier like 'CEBU-DMG-%'
      ),
    format('cebu=%s hold=%s', public.inventory_on_hand(cebu, sku), public.inventory_on_hold(cebu, sku))
  );

  select d.id into disc
  from public.receiving_discrepancies d
  join public.receiving_report_items ri on ri.id = d.receiving_report_item_id
  where ri.receiving_report_id = rr_cebu and d.discrepancy_type = 'damaged' and d.status = 'open';
  perform public.resolve_receiving_discrepancy(disc, 'replacement_expected', 'supplier confirmed 5 replacements');
  select poi.shipped_qty into shipped
  from public.purchase_order_items poi
  join public.bills_of_lading bol_row on bol_row.purchase_order_id = poi.purchase_order_id
  where bol_row.id = bol;
  perform public._phase_var_record(
    'replacement enters incoming once',
    public.inventory_incoming(sku) = 5
      and public.inventory_on_hand(cebu, sku) = 20
      and public.inventory_on_hand(davao, sku) = 60
      and (select count(*) from public.bills_of_lading where source_discrepancy_id = disc) = 1
      and shipped = 100,
    format('incoming=%s shipped=%s replacements=%s',
      public.inventory_incoming(sku), shipped,
      (select count(*) from public.bills_of_lading where source_discrepancy_id = disc))
  );
  begin
    perform public.resolve_receiving_discrepancy(disc, 'replacement_expected', 'confirm the replacement again');
    perform public._phase_var_record('replacement cannot be confirmed twice', false, 'second confirm succeeded');
  exception
    when others then
      perform public._phase_var_record(
        'replacement cannot be confirmed twice',
        sqlerrm ilike '%already resolved%'
          and (select count(*) from public.bills_of_lading where source_discrepancy_id = disc) = 1
          and public.inventory_incoming(sku) = 5,
        sqlerrm
      );
  end;

  select id into repl from public.bills_of_lading where source_discrepancy_id = disc;
  rr_repl := public.create_receiving_report(jsonb_build_object(
    'bill_of_lading_id', repl, 'warehouse_id', cebu,
    'lines', (
      select jsonb_agg(jsonb_build_object('bol_item_id', id, 'good_qty', 5, 'damaged_qty', 0))
      from public.bill_of_lading_items where bill_of_lading_id = repl
    )
  ));
  perform public._phase_var_record(
    'draft replacement receipt does not change on hand or incoming',
    public.inventory_on_hand(cebu, sku) = 20 and public.inventory_incoming(sku) = 5,
    format('cebu=%s incoming=%s', public.inventory_on_hand(cebu, sku), public.inventory_incoming(sku))
  );
  perform public.post_receiving_report(rr_repl);
  perform public._phase_var_record(
    'posted replacement adds only the accepted 5',
    public.inventory_on_hand(cebu, sku) = 25
      and public.inventory_on_hand(davao, sku) = 60
      and public.inventory_incoming(sku) = 0
      and public.inventory_on_hold(cebu, sku) = 0
      and (
        select quantity = 5 from public.inventory_movements
        where source_id = rr_repl and source_type = 'receiving_report' and quantity > 0
      ),
    format('cebu=%s incoming=%s', public.inventory_on_hand(cebu, sku), public.inventory_incoming(sku))
  );
  begin
    perform public.post_receiving_report(rr_repl);
    perform public._phase_var_record('repeat replacement post is rejected', false, 'second post succeeded');
  exception
    when others then
      perform public._phase_var_record(
        'repeat replacement post is rejected',
        sqlerrm ilike '%already been posted%' and public.inventory_on_hand(cebu, sku) = 25,
        sqlerrm
      );
  end;

  -- Accepting a damaged variance must leave the unit on hold.
  insert into public.items (name, status) values ('Variance acknowledge item', 'active') returning id into side_item;
  side_bol := public._var_ship(side_item, supplier_id, 1);
  select id into side_line from public.bill_of_lading_items where bill_of_lading_id = side_bol;
  side_rr := public.create_receiving_report(jsonb_build_object(
    'bill_of_lading_id', side_bol, 'warehouse_id', cebu,
    'lines', jsonb_build_array(jsonb_build_object(
      'bol_item_id', side_line, 'good_qty', 0, 'damaged_qty', 1, 'remarks', 'one damaged',
      'units', jsonb_build_array(jsonb_build_object('identifier', 'ACK-1'))
    ))
  ));
  perform public.post_receiving_report(side_rr);
  select d.id into disc
  from public.receiving_discrepancies d
  join public.receiving_report_items ri on ri.id = d.receiving_report_item_id
  where ri.receiving_report_id = side_rr and d.discrepancy_type = 'damaged';
  perform public.resolve_receiving_discrepancy(disc, 'accepted', 'supplier acknowledged the damage');
  perform public._phase_var_record(
    'acknowledgement leaves the damaged unit on hold',
    public.inventory_on_hand(cebu, side_item) = 0
      and public.inventory_on_hold(cebu, side_item) = 1
      and public.inventory_quarantine(side_item) = 1
      and exists (
        select 1 from public.inventory_units
        where identifier = 'ACK-1' and state = 'on_hold' and hold_reason = 'Damaged' and warehouse_id = cebu
      ),
    format('hold=%s', public.inventory_on_hold(cebu, side_item))
  );

  -- Legacy damaged quantity: remove the serial row and keep the receipt link.
  insert into public.items (name, status) values ('Variance legacy item', 'active') returning id into side_item;
  side_bol := public._var_ship(side_item, supplier_id, 1);
  select id into side_line from public.bill_of_lading_items where bill_of_lading_id = side_bol;
  side_rr := public.create_receiving_report(jsonb_build_object(
    'bill_of_lading_id', side_bol, 'warehouse_id', davao,
    'lines', jsonb_build_array(jsonb_build_object(
      'bol_item_id', side_line, 'good_qty', 0, 'damaged_qty', 1, 'remarks', 'legacy damaged',
      'units', jsonb_build_array(jsonb_build_object('identifier', 'LEGACY-SIM'))
    ))
  ));
  perform public.post_receiving_report(side_rr);
  delete from public.inventory_units where identifier = 'LEGACY-SIM';
  perform public._phase_var_record(
    'legacy damaged qty stays on hold at the receipt warehouse',
    public.inventory_on_hold(davao, side_item) = 1
      and public.inventory_on_hold(cebu, side_item) = 0
      and not exists (select 1 from public.inventory_units where item_id = side_item)
      and exists (
        select 1 from public.inventory_unresolved_hold
        where receiving_report_id = side_rr and unresolved_qty = 1 and warehouse_id = davao
      ),
    format('davao hold=%s', public.inventory_on_hold(davao, side_item))
  );

  -- Successful reversal with no downstream activity.
  insert into public.items (name, status) values ('Variance reversal item', 'active') returning id into side_item;
  side_bol := public._var_ship(side_item, supplier_id, 10);
  select id into side_line from public.bill_of_lading_items where bill_of_lading_id = side_bol;
  side_rr := public.create_receiving_report(jsonb_build_object(
    'bill_of_lading_id', side_bol, 'warehouse_id', cebu,
    'lines', jsonb_build_array(jsonb_build_object(
      'bol_item_id', side_line, 'good_qty', 8, 'damaged_qty', 2, 'remarks', '2 damaged',
      'units', jsonb_build_array(
        jsonb_build_object('identifier', 'REV-1'),
        jsonb_build_object('identifier', 'REV-2')
      )
    ))
  ));
  perform public.post_receiving_report(side_rr);
  perform public.cancel_receiving_report(side_rr, 'reverse a fresh receipt');
  perform public._phase_var_record(
    'successful reversal restores stock and voids the variance',
    public.inventory_on_hand(cebu, side_item) = 0
      and public.inventory_on_hold(cebu, side_item) = 0
      and (select coalesce(sum(quantity), 0) from public.inventory_movements where item_id = side_item) = 0
      and (select status from public.receiving_reports where id = side_rr) = 'cancelled'
      and (
        select count(*) = 2 and bool_and(state = 'voided')
        from public.inventory_units where identifier in ('REV-1', 'REV-2')
      )
      and exists (
        select 1 from public.receiving_discrepancies d
        join public.receiving_report_items ri on ri.id = d.receiving_report_item_id
        where ri.receiving_report_id = side_rr and d.voided_at is not null
      )
      and public.inventory_incoming(side_item) = 10,
    format('hand=%s hold=%s net=%s incoming=%s',
      public.inventory_on_hand(cebu, side_item), public.inventory_on_hold(cebu, side_item),
      (select coalesce(sum(quantity), 0) from public.inventory_movements where item_id = side_item),
      public.inventory_incoming(side_item))
  );
  begin
    perform public.cancel_receiving_report(side_rr, 'reverse the receipt again');
    perform public._phase_var_record('repeat reversal is rejected', false, 'second reversal succeeded');
  exception
    when others then
      perform public._phase_var_record(
        'repeat reversal is rejected',
        sqlerrm ilike '%Only a posted receiving report can be reversed%'
          and public.inventory_on_hand(cebu, side_item) = 0
          and (select status from public.receiving_reports where id = side_rr) = 'cancelled'
          and exists (
            select 1 from public.receiving_discrepancies d
            join public.receiving_report_items ri on ri.id = d.receiving_report_item_id
            where ri.receiving_report_id = side_rr and d.voided_at is not null
          ),
        sqlerrm
      );
  end;

  -- Rejected reversal: later stock movement.
  insert into public.items (name, status) values ('Variance blocked reversal item', 'active') returning id into side_item;
  side_bol := public._var_ship(side_item, supplier_id, 4);
  select id into side_line from public.bill_of_lading_items where bill_of_lading_id = side_bol;
  side_rr := public.create_receiving_report(jsonb_build_object(
    'bill_of_lading_id', side_bol, 'warehouse_id', davao,
    'lines', jsonb_build_array(jsonb_build_object('bol_item_id', side_line, 'good_qty', 4, 'damaged_qty', 0))
  ));
  perform public.post_receiving_report(side_rr);
  perform public.post_inventory_adjustment(
    public.create_inventory_adjustment(jsonb_build_object(
      'warehouse_id', davao,
      'lines', jsonb_build_array(jsonb_build_object('item_id', side_item, 'quantity', 4, 'direction', 'decrease'))
    )),
    'count after receipt'
  );
  select count(*) into moves from public.inventory_movements where item_id = side_item;
  before_hand := public.inventory_on_hand(davao, side_item);
  begin
    perform public.cancel_receiving_report(side_rr, 'should fail after the adjustment');
    err := 'cancel succeeded';
  exception
    when others then
      err := sqlerrm;
  end;
  perform public._phase_var_record(
    'reversal is rejected after a later stock movement',
    err ilike '%subsequent transactions%'
      and public.inventory_on_hand(davao, side_item) = before_hand
      and (select status from public.receiving_reports where id = side_rr) = 'posted'
      and (select count(*) from public.inventory_movements where item_id = side_item) = moves,
    format('err=%s hand=%s status=%s', err, public.inventory_on_hand(davao, side_item), (select status from public.receiving_reports where id = side_rr))
  );

  -- Rejected reversal: supplier return.
  insert into public.items (name, status) values ('Variance return block item', 'active') returning id into side_item;
  side_bol := public._var_ship(side_item, supplier_id, 4);
  select id into side_line from public.bill_of_lading_items where bill_of_lading_id = side_bol;
  side_rr := public.create_receiving_report(jsonb_build_object(
    'bill_of_lading_id', side_bol, 'warehouse_id', cebu,
    'lines', jsonb_build_array(jsonb_build_object(
      'bol_item_id', side_line, 'good_qty', 3, 'damaged_qty', 1, 'remarks', '1 damaged',
      'units', jsonb_build_array(jsonb_build_object('identifier', 'RET-1'))
    ))
  ));
  perform public.post_receiving_report(side_rr);
  perform public.return_damaged_units(jsonb_build_object(
    'identifiers', jsonb_build_array('RET-1'),
    'remarks', 'sent back before reversal'
  ));
  before_hand := public.inventory_on_hand(cebu, side_item);
  begin
    perform public.cancel_receiving_report(side_rr, 'should fail after the return');
    err := 'cancel succeeded';
  exception
    when others then
      err := sqlerrm;
  end;
  perform public._phase_var_record(
    'reversal is rejected after a supplier return',
    err ilike '%subsequent transactions%'
      and public.inventory_on_hand(cebu, side_item) = before_hand
      and before_hand = 3
      and (select status from public.receiving_reports where id = side_rr) = 'posted'
      and exists (select 1 from public.inventory_units where identifier = 'RET-1' and state = 'returned_to_supplier')
      and not exists (
        select 1 from public.receiving_discrepancies d
        join public.receiving_report_items ri on ri.id = d.receiving_report_item_id
        where ri.receiving_report_id = side_rr and d.voided_at is not null
      ),
    format('err=%s hand=%s', err, public.inventory_on_hand(cebu, side_item))
  );

  -- Rejected reversal: replacement shipment.
  insert into public.items (name, status) values ('Variance replacement block item', 'active') returning id into side_item;
  side_bol := public._var_ship(side_item, supplier_id, 3);
  select id into side_line from public.bill_of_lading_items where bill_of_lading_id = side_bol;
  side_rr := public.create_receiving_report(jsonb_build_object(
    'bill_of_lading_id', side_bol, 'warehouse_id', cebu,
    'lines', jsonb_build_array(jsonb_build_object(
      'bol_item_id', side_line, 'good_qty', 2, 'damaged_qty', 1, 'remarks', '1 damaged',
      'units', jsonb_build_array(jsonb_build_object('identifier', 'REP-1'))
    ))
  ));
  perform public.post_receiving_report(side_rr);
  select d.id into disc
  from public.receiving_discrepancies d
  join public.receiving_report_items ri on ri.id = d.receiving_report_item_id
  where ri.receiving_report_id = side_rr and d.discrepancy_type = 'damaged';
  perform public.resolve_receiving_discrepancy(disc, 'replacement_expected', 'replacement confirmed before reversal');
  before_hand := public.inventory_on_hand(cebu, side_item);
  before_hold := public.inventory_on_hold(cebu, side_item);
  before_in := public.inventory_incoming(side_item);
  begin
    perform public.cancel_receiving_report(side_rr, 'should fail after the replacement');
    err := 'cancel succeeded';
  exception
    when others then
      err := sqlerrm;
  end;
  perform public._phase_var_record(
    'reversal is rejected after a replacement shipment',
    err ilike '%subsequent transactions%'
      and public.inventory_on_hand(cebu, side_item) = before_hand
      and public.inventory_on_hold(cebu, side_item) = before_hold
      and public.inventory_incoming(side_item) = before_in
      and before_hand = 2
      and before_hold = 1
      and before_in = 1
      and (select status from public.receiving_reports where id = side_rr) = 'posted'
      and exists (select 1 from public.bills_of_lading where source_discrepancy_id = disc and status = 'posted')
      and exists (
        select 1 from public.receiving_discrepancies
        where id = disc and voided_at is null and status = 'replacement_expected'
      ),
    format('err=%s hand=%s hold=%s incoming=%s', err, public.inventory_on_hand(cebu, side_item), public.inventory_on_hold(cebu, side_item), public.inventory_incoming(side_item))
  );
end
$$;

drop table if exists public._phase_var_conc;
create table public._phase_var_conc (
  line_id uuid not null,
  item_id uuid not null
);

do $$
declare
  admin_id uuid;
  supplier_id uuid;
  sku uuid;
  bol uuid;
  line_id uuid;
begin
  select id into admin_id from public.users where role = 'admin' and status = 'active' limit 1;
  select id into supplier_id from public.suppliers where name = 'Variance supplier' limit 1;
  perform set_config('request.jwt.claim.sub', admin_id::text, true);
  insert into public.items (name, status) values ('Variance concurrent shortage', 'active') returning id into sku;
  bol := public._var_ship(sku, supplier_id, 10);
  select id into line_id from public.bill_of_lading_items where bill_of_lading_id = bol;
  insert into public._phase_var_conc (line_id, item_id) values (line_id, sku);
end
$$;

do $$
declare
  admin_id uuid;
  sku uuid;
  line_id uuid;
  conn text;
  remote text;
  payload jsonb;
  ok_a boolean := false;
  ok_b boolean := false;
  err_a text := '';
  err_b text := '';
  i int;
begin
  select id into admin_id from public.users where role = 'admin' and status = 'active' limit 1;
  select c.line_id, c.item_id into line_id, sku from public._phase_var_conc c limit 1;
  create extension if not exists dblink;
  conn := format('host=127.0.0.1 port=%s dbname=%s user=postgres', current_setting('port'), current_database());
  payload := jsonb_build_object('bol_item_id', line_id, 'quantity', 10, 'remarks', 'concurrent shortage');
  remote := format(
    'select public.record_bol_shortage(%L::jsonb) from (select set_config(''request.jwt.claim.sub'', %L, true)) s',
    payload::text,
    admin_id::text
  );
  perform dblink_connect('var_a', conn);
  perform dblink_connect('var_b', conn);
  perform dblink_send_query('var_a', remote);
  perform dblink_send_query('var_b', remote);
  for i in 1..200 loop
    exit when dblink_is_busy('var_a') = 0 and dblink_is_busy('var_b') = 0;
    perform pg_sleep(0.05);
  end loop;
  begin
    perform * from dblink_get_result('var_a') as t(id uuid);
    ok_a := true;
  exception
    when others then
      err_a := sqlerrm;
  end;
  begin
    perform * from dblink_get_result('var_b') as t(id uuid);
    ok_b := true;
  exception
    when others then
      err_b := sqlerrm;
  end;
  perform dblink_disconnect('var_a');
  perform dblink_disconnect('var_b');
  perform public._phase_var_record(
    'concurrent shortage records one quantity',
    (ok_a <> ok_b)
      and public.inventory_incoming(sku) = 10
      and (
        select count(*) = 1 and bool_and(quantity = 10)
        from public.receiving_discrepancies
        where bol_item_id = line_id and discrepancy_type = 'short' and voided_at is null
      ),
    format('a=%s b=%s err_a=%s err_b=%s incoming=%s', ok_a, ok_b, err_a, err_b, public.inventory_incoming(sku))
  );
exception
  when others then
    perform public._phase_var_record('concurrent shortage records one quantity', false, sqlerrm);
end
$$;

select check_name, passed, detail
from public._phase_var_results
order by id;

do $$
begin
  if exists (select 1 from public._phase_var_results where passed = false) then
    raise exception 'variance validation failed: %',
      (select string_agg(check_name || ': ' || detail, '; ') from public._phase_var_results where passed = false);
  end if;
end
$$;
