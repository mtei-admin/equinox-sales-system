-- Customer delivery address, contacts, terms, and three-month inactivity.
-- Qualifying sales orders are open and closed. Drafts, cancellations, and quotations do not count.

drop table if exists public._phase_cust_results;
create table public._phase_cust_results (
  id serial primary key,
  check_name text not null,
  passed boolean not null,
  detail text not null default ''
);

create or replace function public._phase_cust_record(p_name text, p_pass boolean, p_detail text default '')
returns void
language sql
as $$
  insert into public._phase_cust_results (check_name, passed, detail)
  values (p_name, p_pass, coalesce(p_detail, ''));
$$;

do $$
declare
  sales_id uuid;
  it uuid;
  src text;
  legacy_id uuid;
  never_id uuid;
  month_end_id uuid;
  draft_id uuid;
  open_id uuid;
  closed_id uuid;
  cancelled_id uuid;
  address_id uuid;
  so_id uuid;
  soi_id uuid;
  inv_id uuid;
  invi_id uuid;
  default_atw uuid;
  edited_atw uuid;
  quote_id uuid;
  copied int;
begin
  select id into sales_id from public.users where role = 'sales' and status = 'active' limit 1;
  select id into it from public.items where name = 'Steel pipe 2in';
  perform set_config('request.jwt.claim.sub', sales_id::text, true);

  select pg_get_functiondef('public.mark_inactive_customers(date)'::regprocedure) into src;
  perform public._phase_cust_record(
    'activity uses open and closed sales orders only',
    src ilike '%status in (''open'', ''closed'')%'
      and src not ilike '%quotations%',
    'open and closed'
  );

  perform public._phase_cust_record(
    'existing customer contact number is unchanged',
    (select contact_number from public.customers where name = 'Northwind Trading') = '+63 2 8123 4567'
      and (select billing_address from public.customers where name = 'Northwind Trading') = '123 Port Area, Manila',
    'Northwind'
  );

  insert into public.customers (name, billing_address, contact_number, status)
  values ('Legacy Contact Co', 'Old billing', '09170001111', 'active')
  returning id into legacy_id;

  insert into public.customer_contact_numbers (customer_id, contact_number, sort_order)
  select c.id, btrim(c.contact_number), 0
  from public.customers c
  where c.id = legacy_id
    and c.contact_number is not null
    and btrim(c.contact_number) <> ''
    and not exists (
      select 1 from public.customer_contact_numbers existing
      where existing.customer_id = c.id
    );
  select count(*) into copied from public.customer_contact_numbers where customer_id = legacy_id;
  insert into public.customer_contact_numbers (customer_id, contact_number, sort_order)
  select legacy_id, '0917' || lpad(n::text, 4, '0'), n
  from generate_series(1, 6) as n;
  perform public._phase_cust_record(
    'migrated contact is kept and more numbers can be added',
    copied = 1
      and (select contact_number from public.customers where id = legacy_id) = '09170001111'
      and (select count(*) from public.customer_contact_numbers where customer_id = legacy_id) = 7,
    copied::text
  );

  begin
    insert into public.customers (name, payment_term, status)
    values ('Custom Term Missing', 'CUSTOM', 'active');
    perform public._phase_cust_record('custom term requires a value', false, 'blank custom term was stored');
  exception
    when check_violation then
      perform public._phase_cust_record('custom term requires a value', true, sqlerrm);
  end;

  insert into public.customers (name, payment_term, payment_term_custom, status)
  values ('Custom Term Co', 'CUSTOM', 'NET 10', 'active');
  insert into public.customers (name, payment_term, status)
  values ('COD Term Co', 'COD', 'active');
  perform public._phase_cust_record(
    'preset and custom terms are stored',
    (select payment_term from public.customers where name = 'COD Term Co') = 'COD'
      and (select payment_term_custom from public.customers where name = 'Custom Term Co') = 'NET 10',
    'COD and NET 10'
  );

  insert into public.customers (name, billing_address, delivery_address, status)
  values ('Address Snapshot Co', 'Billing Old', 'Site A, Davao', 'active')
  returning id into address_id;
  so_id := public.create_sales_order(jsonb_build_object(
    'customer_id', address_id,
    'lines', jsonb_build_array(jsonb_build_object('item_id', it, 'quantity', 4, 'unit_price', 10))
  ));
  perform public.open_sales_order(so_id);
  select id into soi_id from public.sales_order_items where sales_order_id = so_id;
  inv_id := public.create_invoice(jsonb_build_object(
    'sales_order_id', so_id,
    'invoice_number', 'CUST-ADDR-1',
    'lines', jsonb_build_array(jsonb_build_object('sales_order_item_id', soi_id, 'quantity', 4, 'tax_amount', 0))
  ));
  perform public.post_invoice(inv_id);
  select id into invi_id from public.invoice_items where invoice_id = inv_id;
  default_atw := public.create_atw_document(jsonb_build_object(
    'invoice_id', inv_id,
    'document_type', 'atw',
    'lines', jsonb_build_array(jsonb_build_object('invoice_item_id', invi_id, 'quantity', 1))
  ));
  edited_atw := public.create_atw_document(jsonb_build_object(
    'invoice_id', inv_id,
    'document_type', 'dr',
    'delivery_address', 'Gate 4',
    'lines', jsonb_build_array(jsonb_build_object('invoice_item_id', invi_id, 'quantity', 1))
  ));
  update public.customers
  set delivery_address = 'Site B, Davao', billing_address = 'Billing New'
  where id = address_id;
  perform public._phase_cust_record(
    'ATW/DR keeps the delivery address saved on the document',
    (select delivery_address from public.atw_documents where id = default_atw) = 'Site A, Davao'
      and (select delivery_address from public.atw_documents where id = edited_atw) = 'Gate 4'
      and (select delivery_address from public.invoices where id = inv_id) = 'Billing Old'
      and (select delivery_address from public.customers where id = address_id) = 'Site B, Davao',
    'default, edited, and later customer edit'
  );

  insert into public.customers (name, status, created_at)
  values ('Never Ordered Co', 'active', timestamptz '2026-01-01 00:00:00+08')
  returning id into never_id;
  insert into public.customers (name, status, created_at)
  values ('Month End Co', 'active', timestamptz '2026-01-31 00:00:00+08')
  returning id into month_end_id;

  insert into public.customers (name, status, created_at)
  values ('Draft Only Co', 'active', timestamptz '2026-01-01 00:00:00+08')
  returning id into draft_id;
  so_id := public.create_sales_order(jsonb_build_object(
    'customer_id', draft_id,
    'order_date', '2026-08-01',
    'lines', jsonb_build_array(jsonb_build_object('item_id', it, 'quantity', 1, 'unit_price', 10))
  ));
  update public.sales_orders set order_date = date '2026-08-01' where id = so_id;
  quote_id := public.create_quotation(jsonb_build_object(
    'customer_id', draft_id,
    'order_date', '2026-08-01',
    'lines', jsonb_build_array(jsonb_build_object('item_id', it, 'quantity', 1, 'unit_price', 10))
  ));

  insert into public.customers (name, status, created_at)
  values ('Open Order Co', 'active', timestamptz '2026-01-01 00:00:00+08')
  returning id into open_id;
  so_id := public.create_sales_order(jsonb_build_object(
    'customer_id', open_id,
    'lines', jsonb_build_array(jsonb_build_object('item_id', it, 'quantity', 1, 'unit_price', 10))
  ));
  perform public.open_sales_order(so_id);
  update public.sales_orders set order_date = date '2026-03-15' where id = so_id;

  insert into public.customers (name, status, created_at)
  values ('Closed Order Co', 'active', timestamptz '2026-01-01 00:00:00+08')
  returning id into closed_id;
  so_id := public.create_sales_order(jsonb_build_object(
    'customer_id', closed_id,
    'lines', jsonb_build_array(jsonb_build_object('item_id', it, 'quantity', 1, 'unit_price', 10))
  ));
  perform public.open_sales_order(so_id);
  select id into soi_id from public.sales_order_items where sales_order_id = so_id;
  inv_id := public.create_invoice(jsonb_build_object(
    'sales_order_id', so_id,
    'invoice_number', 'CUST-CLOSED-1',
    'lines', jsonb_build_array(jsonb_build_object('sales_order_item_id', soi_id, 'quantity', 1, 'tax_amount', 0))
  ));
  perform public.post_invoice(inv_id);
  update public.sales_orders set order_date = date '2026-02-10' where id = so_id;

  insert into public.customers (name, status, created_at)
  values ('Cancelled Order Co', 'active', timestamptz '2026-01-01 00:00:00+08')
  returning id into cancelled_id;
  so_id := public.create_sales_order(jsonb_build_object(
    'customer_id', cancelled_id,
    'lines', jsonb_build_array(jsonb_build_object('item_id', it, 'quantity', 1, 'unit_price', 10))
  ));
  perform public.open_sales_order(so_id);
  update public.sales_orders set order_date = date '2026-08-01' where id = so_id;
  perform public.cancel_sales_order(so_id, 'not an actual order');

  perform public.mark_inactive_customers(date '2026-03-31');
  perform public._phase_cust_record(
    'day before three calendar months stays active',
    (select status from public.customers where id = never_id) = 'active'
      and (select status from public.customers where id = month_end_id) = 'active',
    '2026-03-31'
  );

  perform public.mark_inactive_customers(date '2026-04-01');
  perform public._phase_cust_record(
    'three calendar months from creation marks a customer with no order inactive',
    (select status from public.customers where id = never_id) = 'inactive'
      and (select status from public.customers where id = month_end_id) = 'active',
    '2026-04-01'
  );
  perform public._phase_cust_record(
    'drafts quotations and cancelled orders do not reset the clock',
    (select status from public.customers where id = draft_id) = 'inactive'
      and (select status from public.quotations where id = quote_id) = 'draft'
      and (select status from public.sales_orders where customer_id = draft_id) = 'draft'
      and (select status from public.customers where id = cancelled_id) = 'inactive'
      and (select status from public.customers where id = open_id) = 'active',
    'draft, quotation, cancelled'
  );

  perform public.mark_inactive_customers(date '2026-04-29');
  perform public._phase_cust_record(
    'month-end anchor stays active the day before the boundary',
    (select status from public.customers where id = month_end_id) = 'active',
    '2026-04-29'
  );
  perform public.mark_inactive_customers(date '2026-04-30');
  perform public._phase_cust_record(
    'month-end anchor is inactive on the three-month day',
    (select status from public.customers where id = month_end_id) = 'inactive',
    '2026-04-30'
  );

  perform public.mark_inactive_customers(date '2026-05-09');
  perform public._phase_cust_record(
    'closed sales order keeps the customer active until three months after its date',
    (select status from public.sales_orders where customer_id = closed_id) = 'closed'
      and (select status from public.customers where id = closed_id) = 'active',
    '2026-05-09'
  );
  perform public.mark_inactive_customers(date '2026-05-10');
  perform public._phase_cust_record(
    'closed sales order boundary marks the customer inactive',
    (select status from public.customers where id = closed_id) = 'inactive'
      and (select status from public.customers where id = open_id) = 'active',
    '2026-05-10'
  );

  perform public.mark_inactive_customers(date '2026-06-14');
  perform public._phase_cust_record(
    'open sales order stays active the day before three months',
    (select status from public.customers where id = open_id) = 'active',
    '2026-06-14'
  );
  perform public.mark_inactive_customers(date '2026-06-15');
  perform public._phase_cust_record(
    'open sales order boundary marks the customer inactive',
    (select status from public.customers where id = open_id) = 'inactive',
    '2026-06-15'
  );

  update public.customers set status = 'active' where id = open_id;
  perform public.mark_inactive_customers((timezone('Asia/Manila', now()))::date);
  perform public._phase_cust_record(
    'reactivation is not undone by the same-day evaluation',
    (select status from public.customers where id = open_id) = 'active'
      and (select reactivated_at from public.customers where id = open_id) = (timezone('Asia/Manila', now()))::date,
    'reactivated today'
  );

  update public.customers set reactivated_at = date '2026-06-15' where id = open_id;
  perform public.mark_inactive_customers(date '2026-09-14');
  perform public._phase_cust_record(
    'reactivation date stays active the day before three months',
    (select status from public.customers where id = open_id) = 'active',
    '2026-09-14'
  );
  perform public.mark_inactive_customers(date '2026-09-15');
  perform public._phase_cust_record(
    'reactivation date boundary marks the customer inactive again',
    (select status from public.customers where id = open_id) = 'inactive',
    '2026-09-15'
  );

  perform public._phase_cust_record(
    'existing customers created today stay active',
    (select status from public.customers where name = 'Northwind Trading') = 'active'
      and (select status from public.customers where name = 'Horizon Builders') = 'active',
    'seed customers'
  );

  if exists (select 1 from public._phase_cust_results where passed = false) then
    raise exception 'customer validation failed: %',
      (select string_agg(check_name || ': ' || detail, '; ') from public._phase_cust_results where passed = false);
  end if;
end
$$;

do $$
declare
  wh_id uuid;
  sales_id uuid;
  role_id uuid;
  touched uuid;
begin
  select id into wh_id from public.users where role = 'warehouse' and status = 'active' limit 1;
  select id into sales_id from public.users where role = 'sales' and status = 'active' limit 1;
  insert into public.customers (name, status)
  values ('Role Reactivation Co', 'inactive')
  returning id into role_id;

  set role phase1_auth;
  perform set_config('request.jwt.claim.sub', wh_id::text, true);
  update public.customers set status = 'active' where id = role_id returning id into touched;
  reset role;
  perform public._phase_cust_record(
    'warehouse cannot reactivate a customer',
    touched is null and (select status from public.customers where id = role_id) = 'inactive',
    'warehouse'
  );

  set role phase1_auth;
  perform set_config('request.jwt.claim.sub', sales_id::text, true);
  update public.customers set status = 'active' where id = role_id returning id into touched;
  reset role;
  perform public._phase_cust_record(
    'sales reactivation is kept by the next evaluation',
    touched = role_id
      and (select status from public.customers where id = role_id) = 'active'
      and (select reactivated_at from public.customers where id = role_id) = (timezone('Asia/Manila', now()))::date,
    'sales'
  );
  perform set_config('request.jwt.claim.sub', sales_id::text, true);
  perform public.mark_inactive_customers((timezone('Asia/Manila', now()))::date);
  perform public._phase_cust_record(
    'same-day evaluation keeps the reactivated customer active',
    (select status from public.customers where id = role_id) = 'active',
    'after sales reactivation'
  );
exception
  when others then
    reset role;
    perform public._phase_cust_record('reactivation authorization', false, sqlerrm);
end
$$;

do $$
declare
  sales_id uuid;
  admin_id uuid;
  cust_id uuid;
  item_id uuid;
  so_id uuid;
  moves int;
  moves_after int;
  supplier_err text := '';
  warehouse_err text := '';
  movement_err text := '';
  user_touched uuid;
  excel_count int;
begin
  select id into sales_id from public.users where role = 'sales' and status = 'active' limit 1;
  select id into admin_id from public.users where role = 'admin' and status = 'active' limit 1;
  select count(*) into moves from public.inventory_movements;
  select count(*) into excel_count
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname ilike '%excel%';

  set role phase1_auth;
  perform set_config('request.jwt.claim.sub', sales_id::text, true);

  insert into public.customers (
    name, billing_address, delivery_address, payment_term, contact_person, contact_number, status
  ) values (
    'Sales Master Co', 'Sales billing', 'Sales delivery', '30 DAYS', 'Rita', '09180001111', 'active'
  ) returning id into cust_id;
  insert into public.customer_contact_numbers (customer_id, contact_number, sort_order)
  values (cust_id, '09180001111', 0), (cust_id, '09180002222', 1);
  update public.customers
  set delivery_address = 'Sales delivery edited',
      payment_term = 'CUSTOM',
      payment_term_custom = 'NET 20',
      billing_address = 'Sales billing edited'
  where id = cust_id;
  update public.customer_contact_numbers
  set contact_number = '09180003333'
  where customer_id = cust_id and sort_order = 1;
  update public.customers set status = 'inactive' where id = cust_id;
  update public.customers set status = 'active' where id = cust_id;

  insert into public.items (name, brand, model, barcode, status)
  values ('Sales Catalog Pipe', 'Equinox', 'SC-1', 'SALES-CAT-1', 'active')
  returning id into item_id;
  update public.items
  set model = 'SC-2', description = 'Catalog only'
  where id = item_id;

  so_id := public.create_sales_order(jsonb_build_object(
    'customer_id', cust_id,
    'lines', jsonb_build_array(jsonb_build_object('item_id', item_id, 'quantity', 1, 'unit_price', 5))
  ));

  begin
    insert into public.suppliers (supplier_code, name) values ('SALES-NO', 'Sales Supplier');
    supplier_err := 'inserted';
  exception when others then
    supplier_err := sqlerrm;
  end;
  begin
    insert into public.warehouses (name) values ('SALES WAREHOUSE');
    warehouse_err := 'inserted';
  exception when others then
    warehouse_err := sqlerrm;
  end;
  begin
    insert into public.inventory_movements (warehouse_id, item_id, quantity, source_type, source_id)
    values ((select id from public.warehouses limit 1), item_id, 5, 'adjustment', gen_random_uuid());
    movement_err := 'inserted';
  exception when others then
    movement_err := sqlerrm;
  end;
  user_touched := null;
  update public.users set role = 'warehouse' where id = admin_id returning id into user_touched;

  reset role;
  select count(*) into moves_after from public.inventory_movements;

  perform public._phase_cust_record(
    'sales can create and edit a customer',
    (select delivery_address from public.customers where id = cust_id) = 'Sales delivery edited'
      and (select payment_term from public.customers where id = cust_id) = 'CUSTOM'
      and (select payment_term_custom from public.customers where id = cust_id) = 'NET 20'
      and (select count(*) from public.customer_contact_numbers where customer_id = cust_id) = 2
      and exists (
        select 1 from public.customer_contact_numbers
        where customer_id = cust_id and contact_number = '09180003333'
      ),
    'customer fields'
  );
  perform public._phase_cust_record(
    'sales reactivation date is recorded',
    (select status from public.customers where id = cust_id) = 'active'
      and (select reactivated_at from public.customers where id = cust_id) = (timezone('Asia/Manila', now()))::date,
    'reactivated_at'
  );
  perform public._phase_cust_record(
    'sales can create and edit an item without changing stock',
    (select model from public.items where id = item_id) = 'SC-2'
      and (select description from public.items where id = item_id) = 'Catalog only'
      and moves_after = moves,
    format('movements %s -> %s', moves, moves_after)
  );
  perform public._phase_cust_record(
    'sales can still create a sales order',
    so_id is not null
      and (select status from public.sales_orders where id = so_id) = 'draft'
      and (select customer_id from public.sales_orders where id = so_id) = cust_id,
    so_id::text
  );
  perform public._phase_cust_record(
    'sales cannot change suppliers warehouses users stock or excel import',
    supplier_err ilike '%row-level security%'
      and warehouse_err ilike '%row-level security%'
      and movement_err ilike '%permission denied%'
      and user_touched is null
      and (select role from public.users where id = admin_id) = 'admin'
      and excel_count = 0
      and not exists (select 1 from public.suppliers where supplier_code = 'SALES-NO')
      and not exists (select 1 from public.warehouses where name = 'SALES WAREHOUSE'),
    format('supplier=%s warehouse=%s movement=%s', supplier_err, warehouse_err, movement_err)
  );
exception
  when others then
    reset role;
    perform public._phase_cust_record('sales master data access', false, sqlerrm);
end
$$;

do $$
begin
  if exists (select 1 from public._phase_cust_results where passed = false) then
    raise exception 'customer validation failed: %',
      (select string_agg(check_name || ': ' || detail, '; ') from public._phase_cust_results where passed = false);
  end if;
end
$$;

select check_name, passed, detail from public._phase_cust_results order by id;
