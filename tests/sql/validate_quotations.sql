-- Proposal quotations do not commit inventory. Conversion creates one draft
-- sales order and a second call returns that order.

drop table if exists public._phase_qt_results;
create table public._phase_qt_results (
  id serial primary key,
  check_name text not null,
  passed boolean not null,
  detail text not null default ''
);

create or replace function public._phase_qt_record(p_name text, p_pass boolean, p_detail text default '')
returns void
language sql
as $$
  insert into public._phase_qt_results (check_name, passed, detail)
  values (p_name, p_pass, coalesce(p_detail, ''));
$$;

do $$
declare
  sales_id uuid;
  wh_id uuid;
  cust uuid;
  it uuid;
  quote_id uuid;
  so_id uuid;
  again uuid;
  direct_id uuid;
  before_qty numeric;
  quote_qty numeric;
begin
  select id into sales_id from public.users where role = 'sales' and status = 'active' limit 1;
  select id into wh_id from public.users where role = 'warehouse' and status = 'active' limit 1;
  select id into cust from public.customers where name = 'Northwind Trading';
  select id into it from public.items where name = 'Steel pipe 2in';
  before_qty := public.inventory_committed(it);

  perform set_config('request.jwt.claim.sub', wh_id::text, true);
  begin
    perform public.create_quotation(jsonb_build_object(
      'customer_id', cust,
      'lines', jsonb_build_array(jsonb_build_object('item_id', it, 'quantity', 1, 'unit_price', 1))
    ));
    perform public._phase_qt_record('warehouse cannot create a quotation', false, 'created');
  exception
    when others then
      perform public._phase_qt_record(
        'warehouse cannot create a quotation',
        sqlerrm ilike '%Not authorized%' and public.inventory_committed(it) = before_qty,
        sqlerrm
      );
  end;

  perform set_config('request.jwt.claim.sub', sales_id::text, true);
  quote_id := public.create_quotation(jsonb_build_object(
    'customer_id', cust,
    'delivery_address', '123 Port Area, Manila',
    'order_date', '2026-12-02',
    'term', '30 days',
    'reference_no', 'PQ-REF',
    'order_type', 'project',
    'remarks', 'first quote',
    'lines', jsonb_build_array(jsonb_build_object(
      'item_id', it, 'quantity', 4, 'unit_price', 25, 'uom', 'PCS'
    ))
  ));
  perform public._phase_qt_record(
    'creating a quotation does not commit inventory',
    public.inventory_committed(it) = before_qty
      and (select status from public.quotations where id = quote_id) = 'draft'
      and (select total_quantity from public.quotations where id = quote_id) = 4,
    format('committed=%s', public.inventory_committed(it))
  );

  perform public.update_quotation(quote_id, jsonb_build_object(
    'customer_id', cust,
    'delivery_address', '123 Port Area, Manila',
    'order_date', '2026-12-02',
    'term', '30 days',
    'reference_no', 'PQ-REF',
    'order_type', 'project',
    'remarks', 'revised quote',
    'lines', jsonb_build_array(jsonb_build_object(
      'item_id', it, 'quantity', 7, 'unit_price', 25, 'uom', 'PCS'
    ))
  ));
  perform public._phase_qt_record(
    'editing a quotation does not commit inventory',
    public.inventory_committed(it) = before_qty
      and (select total_quantity from public.quotations where id = quote_id) = 7,
    format('committed=%s', public.inventory_committed(it))
  );

  so_id := public.convert_quotation_to_sales_order(quote_id);
  again := public.convert_quotation_to_sales_order(quote_id);
  select count(*) into quote_qty from public.sales_orders where quotation_id = quote_id;
  perform public._phase_qt_record(
    'repeated conversion returns the same draft sales order',
    so_id = again
      and quote_qty = 1
      and (select status from public.sales_orders where id = so_id) = 'draft'
      and (select quotation_id from public.sales_orders where id = so_id) = quote_id
      and (select sales_order_id from public.quotations where id = quote_id) = so_id
      and (select status from public.quotations where id = quote_id) = 'converted'
      and (select quantity from public.sales_order_items where sales_order_id = so_id) = 7
      and public.inventory_committed(it) = before_qty,
    format('so=%s again=%s count=%s committed=%s', so_id, again, quote_qty, public.inventory_committed(it))
  );

  direct_id := public.create_sales_order(jsonb_build_object(
    'customer_id', cust,
    'lines', jsonb_build_array(jsonb_build_object('item_id', it, 'quantity', 2, 'unit_price', 10))
  ));
  perform public._phase_qt_record(
    'direct sales order creation remains available',
    direct_id is not null
      and direct_id <> so_id
      and (select quotation_id from public.sales_orders where id = direct_id) is null
      and (select status from public.sales_orders where id = direct_id) = 'draft'
      and public.inventory_committed(it) = before_qty,
    format('direct=%s', direct_id)
  );

  perform public.open_sales_order(so_id);
  perform public._phase_qt_record(
    'opening the converted sales order commits its quantity',
    (select status from public.sales_orders where id = so_id) = 'open'
      and public.inventory_committed(it) = before_qty + 7,
    format('committed=%s before=%s', public.inventory_committed(it), before_qty)
  );

  if exists (select 1 from public._phase_qt_results where passed = false) then
    raise exception 'quotation validation failed: %',
      (select string_agg(check_name || ': ' || detail, '; ') from public._phase_qt_results where passed = false);
  end if;
end
$$;

select check_name, passed, detail from public._phase_qt_results order by id;
