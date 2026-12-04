-- Proposal quotations share the sales-order header and lines. They never
-- change inventory commitments. Conversion creates one draft sales order and
-- a repeated call returns that same order.

insert into public.document_sequences (doc_type)
values ('quotation')
on conflict (doc_type) do nothing;

create type public.quotation_status as enum ('draft', 'converted');

create table public.quotations (
  id uuid primary key default gen_random_uuid(),
  quotation_number text not null unique,
  customer_id uuid not null references public.customers (id) on delete restrict,
  customer_name text not null,
  delivery_address text,
  order_date date not null default (timezone('Asia/Manila', now()))::date,
  term text,
  reference_no text,
  order_type text,
  sales_employee_id uuid references public.users (id) on delete set null,
  sales_employee_name text,
  total_quantity numeric(14, 2) not null default 0,
  grand_total numeric(14, 2) not null default 0,
  status public.quotation_status not null default 'draft',
  remarks text,
  sales_order_id uuid,
  created_by uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid references public.users (id) on delete set null,
  updated_at timestamptz not null default now()
);

create trigger quotations_set_updated_at
before update on public.quotations
for each row execute function public.set_updated_at();

create table public.quotation_items (
  id uuid primary key default gen_random_uuid(),
  quotation_id uuid not null references public.quotations (id) on delete restrict,
  item_id uuid not null references public.items (id) on delete restrict,
  model text,
  serial_no text,
  barcode text,
  description text,
  quantity numeric(14, 2) not null check (quantity > 0),
  uom text not null default 'PCS',
  unit_price numeric(14, 2) not null default 0 check (unit_price >= 0),
  amount numeric(14, 2) not null default 0,
  total_amount numeric(14, 2) not null default 0,
  sort_order integer not null default 0
);

create index quotations_customer_idx on public.quotations (customer_id);
create index quotations_status_idx on public.quotations (status);
create index quotations_date_idx on public.quotations (order_date);
create index quotation_items_quote_idx on public.quotation_items (quotation_id);
create index quotation_items_item_idx on public.quotation_items (item_id);

alter table public.sales_orders
  add column quotation_id uuid references public.quotations (id) on delete restrict;

create unique index sales_orders_quotation_uidx
  on public.sales_orders (quotation_id)
  where quotation_id is not null;

alter table public.quotations
  add constraint quotations_sales_order_fk
  foreign key (sales_order_id) references public.sales_orders (id) on delete restrict;

create unique index quotations_sales_order_uidx
  on public.quotations (sales_order_id)
  where sales_order_id is not null;

create or replace function public.create_quotation(payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_id uuid;
  cust public.customers%rowtype;
  emp_name text;
  line jsonb;
  it public.items%rowtype;
  qty numeric;
  price numeric;
  amt numeric;
  i int := 0;
  sum_qty numeric := 0;
  sum_tot numeric := 0;
begin
  perform public.require_roles('admin', 'sales');
  select * into cust from public.customers where id = (payload->>'customer_id')::uuid;
  if cust.id is null or cust.status <> 'active' then
    raise exception 'Customer not found or inactive';
  end if;
  if coalesce(jsonb_array_length(payload->'lines'), 0) < 1 then
    raise exception 'At least one line is required';
  end if;
  select full_name into emp_name from public.users
  where id = nullif(payload->>'sales_employee_id', '')::uuid and status = 'active';

  insert into public.quotations (
    quotation_number, customer_id, customer_name, delivery_address, order_date, term, reference_no, order_type,
    sales_employee_id, sales_employee_name, remarks, created_by, updated_by
  ) values (
    public.next_doc_number('quotation', 'PQ-'),
    cust.id,
    cust.name,
    coalesce(nullif(payload->>'delivery_address', ''), cust.billing_address),
    coalesce((payload->>'order_date')::date, (timezone('Asia/Manila', now()))::date),
    nullif(payload->>'term', ''),
    nullif(payload->>'reference_no', ''),
    nullif(payload->>'order_type', ''),
    nullif(payload->>'sales_employee_id', '')::uuid,
    emp_name,
    nullif(payload->>'remarks', ''),
    auth.uid(),
    auth.uid()
  ) returning id into new_id;

  for line in select * from jsonb_array_elements(payload->'lines')
  loop
    i := i + 1;
    select * into it from public.items where id = (line->>'item_id')::uuid;
    if it.id is null or it.status <> 'active' then
      raise exception 'Item not found or inactive';
    end if;
    qty := (line->>'quantity')::numeric;
    price := coalesce((line->>'unit_price')::numeric, 0);
    if qty is null or qty <= 0 then
      raise exception 'Quantity must be greater than 0';
    end if;
    if price < 0 then
      raise exception 'Unit price cannot be negative';
    end if;
    amt := public.round_money(qty * price);
    sum_qty := sum_qty + qty;
    sum_tot := sum_tot + amt;
    insert into public.quotation_items (
      quotation_id, item_id, model, serial_no, barcode, description,
      quantity, uom, unit_price, amount, total_amount, sort_order
    ) values (
      new_id, it.id,
      coalesce(nullif(line->>'model', ''), it.model),
      coalesce(nullif(line->>'serial_no', ''), it.serial_no),
      coalesce(nullif(line->>'barcode', ''), it.barcode),
      coalesce(nullif(line->>'description', ''), it.description, it.name),
      qty, coalesce(nullif(line->>'uom', ''), 'PCS'), public.round_money(price), amt, amt, i
    );
  end loop;

  update public.quotations
  set total_quantity = public.round_money(sum_qty), grand_total = public.round_money(sum_tot)
  where id = new_id;
  return new_id;
end;
$$;

create or replace function public.update_quotation(p_id uuid, payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  quote public.quotations%rowtype;
  cust public.customers%rowtype;
  emp_name text;
  line jsonb;
  it public.items%rowtype;
  qty numeric;
  price numeric;
  amt numeric;
  i int := 0;
  sum_qty numeric := 0;
  sum_tot numeric := 0;
begin
  perform public.require_roles('admin', 'sales');
  select * into quote from public.quotations where id = p_id for update;
  if quote.id is null then
    raise exception 'Quotation not found';
  end if;
  if quote.status is distinct from 'draft' or quote.sales_order_id is not null then
    raise exception 'Only a draft quotation can be edited';
  end if;
  select * into cust from public.customers where id = (payload->>'customer_id')::uuid;
  if cust.id is null or cust.status <> 'active' then
    raise exception 'Customer not found or inactive';
  end if;
  if coalesce(jsonb_array_length(payload->'lines'), 0) < 1 then
    raise exception 'At least one line is required';
  end if;
  select full_name into emp_name from public.users
  where id = nullif(payload->>'sales_employee_id', '')::uuid and status = 'active';

  update public.quotations
  set
    customer_id = cust.id,
    customer_name = cust.name,
    delivery_address = coalesce(nullif(payload->>'delivery_address', ''), cust.billing_address),
    order_date = coalesce((payload->>'order_date')::date, order_date),
    term = nullif(payload->>'term', ''),
    reference_no = nullif(payload->>'reference_no', ''),
    order_type = nullif(payload->>'order_type', ''),
    sales_employee_id = nullif(payload->>'sales_employee_id', '')::uuid,
    sales_employee_name = emp_name,
    remarks = nullif(payload->>'remarks', ''),
    updated_by = auth.uid()
  where id = p_id;

  delete from public.quotation_items where quotation_id = p_id;
  for line in select * from jsonb_array_elements(payload->'lines')
  loop
    i := i + 1;
    select * into it from public.items where id = (line->>'item_id')::uuid;
    if it.id is null or it.status <> 'active' then
      raise exception 'Item not found or inactive';
    end if;
    qty := (line->>'quantity')::numeric;
    price := coalesce((line->>'unit_price')::numeric, 0);
    if qty is null or qty <= 0 then
      raise exception 'Quantity must be greater than 0';
    end if;
    if price < 0 then
      raise exception 'Unit price cannot be negative';
    end if;
    amt := public.round_money(qty * price);
    sum_qty := sum_qty + qty;
    sum_tot := sum_tot + amt;
    insert into public.quotation_items (
      quotation_id, item_id, model, serial_no, barcode, description,
      quantity, uom, unit_price, amount, total_amount, sort_order
    ) values (
      p_id, it.id,
      coalesce(nullif(line->>'model', ''), it.model),
      coalesce(nullif(line->>'serial_no', ''), it.serial_no),
      coalesce(nullif(line->>'barcode', ''), it.barcode),
      coalesce(nullif(line->>'description', ''), it.description, it.name),
      qty, coalesce(nullif(line->>'uom', ''), 'PCS'), public.round_money(price), amt, amt, i
    );
  end loop;

  update public.quotations
  set total_quantity = public.round_money(sum_qty), grand_total = public.round_money(sum_tot)
  where id = p_id;
  return p_id;
end;
$$;

create or replace function public.convert_quotation_to_sales_order(p_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  quote public.quotations%rowtype;
  existing uuid;
  new_id uuid;
  payload jsonb;
begin
  perform public.require_roles('admin', 'sales');
  select * into quote from public.quotations where id = p_id for update;
  if quote.id is null then
    raise exception 'Quotation not found';
  end if;

  select id into existing from public.sales_orders where quotation_id = quote.id;
  if existing is not null then
    update public.quotations
    set status = 'converted', sales_order_id = existing, updated_by = auth.uid()
    where id = quote.id and (status is distinct from 'converted' or sales_order_id is distinct from existing);
    return existing;
  end if;

  if not exists (select 1 from public.quotation_items where quotation_id = quote.id) then
    raise exception 'At least one line is required';
  end if;

  select jsonb_build_object(
    'customer_id', quote.customer_id,
    'delivery_address', coalesce(quote.delivery_address, ''),
    'order_date', quote.order_date,
    'term', coalesce(quote.term, ''),
    'reference_no', coalesce(quote.reference_no, ''),
    'order_type', coalesce(quote.order_type, ''),
    'sales_employee_id', coalesce(quote.sales_employee_id::text, ''),
    'remarks', coalesce(quote.remarks, ''),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
        'item_id', qi.item_id,
        'quantity', qi.quantity,
        'unit_price', qi.unit_price,
        'uom', qi.uom,
        'model', coalesce(qi.model, ''),
        'serial_no', coalesce(qi.serial_no, ''),
        'barcode', coalesce(qi.barcode, ''),
        'description', coalesce(qi.description, '')
      ) order by qi.sort_order)
      from public.quotation_items qi
      where qi.quotation_id = quote.id
    ), '[]'::jsonb)
  ) into payload;

  new_id := public.create_sales_order(payload);
  update public.sales_orders
  set quotation_id = quote.id
  where id = new_id;
  update public.quotations
  set status = 'converted', sales_order_id = new_id, updated_by = auth.uid()
  where id = quote.id;
  return new_id;
exception
  when unique_violation then
    select id into existing from public.sales_orders where quotation_id = p_id;
    if existing is null then
      raise;
    end if;
    update public.quotations
    set status = 'converted', sales_order_id = existing, updated_by = auth.uid()
    where id = p_id;
    return existing;
end;
$$;

alter table public.quotations enable row level security;
alter table public.quotation_items enable row level security;

create policy quotations_select on public.quotations for select using (public.is_active_user());
create policy quotation_items_select on public.quotation_items for select using (public.is_active_user());

grant select on public.quotations, public.quotation_items to authenticated;
grant execute on function public.create_quotation(jsonb) to authenticated;
grant execute on function public.update_quotation(uuid, jsonb) to authenticated;
grant execute on function public.convert_quotation_to_sales_order(uuid) to authenticated;
