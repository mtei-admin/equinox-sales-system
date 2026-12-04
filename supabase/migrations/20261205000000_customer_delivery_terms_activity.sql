-- Customer delivery address, payment terms, and inactivity.
-- Open and closed sales orders are the actual orders: they commit inventory.
-- Drafts, cancelled orders, and proposal quotations do not reset the activity clock.
-- A saved ATW/DR delivery address is a snapshot and is not rewritten from the customer.

alter table public.customers
  add column delivery_address text,
  add column payment_term text,
  add column payment_term_custom text,
  add column reactivated_at date;

alter table public.customers
  add constraint customers_payment_term_chk check (
    payment_term is null
    or (
      payment_term in ('COD', '15 DAYS', '30 DAYS', '45 DAYS', '60 DAYS', 'CUSTOM')
      and (
        payment_term <> 'CUSTOM'
        or nullif(btrim(coalesce(payment_term_custom, '')), '') is not null
      )
    )
  );

create index if not exists sales_orders_customer_status_date_idx
  on public.sales_orders (customer_id, status, order_date);

-- Inactive -> active records the Manila date unless the caller already supplied a new date.
create or replace function public.customers_record_reactivation()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'UPDATE'
     and old.status = 'inactive'
     and new.status = 'active'
     and new.reactivated_at is not distinct from old.reactivated_at then
    new.reactivated_at := (timezone('Asia/Manila', now()))::date;
  end if;
  return new;
end;
$$;

create trigger customers_record_reactivation
before update on public.customers
for each row execute function public.customers_record_reactivation();

create or replace function public.mark_inactive_customers(p_as_of date default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  as_of date := coalesce(p_as_of, (timezone('Asia/Manila', now()))::date);
  n int;
begin
  if not public.is_active_user() then
    raise exception 'Not authorized';
  end if;

  update public.customers c
  set status = 'inactive'
  where c.status = 'active'
    and (
      coalesce(
        greatest(
          (
            select max(so.order_date)
            from public.sales_orders so
            where so.customer_id = c.id
              and so.status in ('open', 'closed')
          ),
          c.reactivated_at
        ),
        (timezone('Asia/Manila', c.created_at))::date
      ) + interval '3 months'
    )::date <= as_of;

  get diagnostics n = row_count;
  return n;
end;
$$;

grant execute on function public.mark_inactive_customers(date) to authenticated;

-- Payload delivery_address is stored as entered. When the key is omitted, the
-- customer delivery address is the default, then the invoice snapshot.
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
  cust_address text;
  saved_address text;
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

  select nullif(btrim(delivery_address), '') into cust_address
  from public.customers
  where id = inv.customer_id;
  if payload ? 'delivery_address' then
    saved_address := nullif(btrim(payload->>'delivery_address'), '');
  else
    saved_address := coalesce(cust_address, inv.delivery_address);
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
    dtype, inv.id, inv.sales_order_id, inv.customer_id, inv.customer_name, saved_address,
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
