-- Admin-only atomic customer and item import.
-- A repeated commit of the same batch returns the original result.
-- Item import writes catalog columns only.

create table public.master_import_batches (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('customer', 'item')),
  batch_hash text not null,
  created_by uuid,
  result jsonb not null,
  created_at timestamptz not null default now(),
  unique (kind, batch_hash)
);

alter table public.master_import_batches enable row level security;

create or replace function public.commit_master_import(p_kind text, p_mode text, p_batch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  import_hash text;
  existing jsonb;
  entry record;
  current_row jsonb;
  fields jsonb;
  new_id uuid;
  created_n int := 0;
  updated_n int := 0;
  ids jsonb := '[]'::jsonb;
  contacts jsonb;
  numbers text[];
  result jsonb;
begin
  perform public.require_roles('admin');
  if p_kind not in ('customer', 'item') then
    raise exception 'Unknown import';
  end if;
  if p_mode not in ('create', 'upsert') then
    raise exception 'Choose an import mode';
  end if;
  if p_batch is null or jsonb_typeof(p_batch->'rows') is distinct from 'array' then
    raise exception 'Import batch is invalid';
  end if;
  if p_mode = 'create' and exists (
    select 1 from jsonb_array_elements(p_batch->'rows') batch_row
    where batch_row->>'action' = 'update'
  ) then
    raise exception 'Choose Create and Update before updating matched records';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_batch->'rows') batch_row
    where nullif(batch_row->>'id', '') is not null
    group by batch_row->>'id'
    having count(*) > 1
  ) then
    raise exception 'Duplicate identifier in this workbook';
  end if;

  import_hash := encode(digest(convert_to(p_kind || '|' || p_mode || '|' || p_batch::text, 'utf8'), 'sha256'), 'hex');
  perform pg_advisory_xact_lock(hashtext(import_hash));
  select batch.result into existing
  from public.master_import_batches batch
  where batch.kind = p_kind and batch.batch_hash = import_hash;
  if existing is not null then
    return existing;
  end if;

  for entry in select elem as payload from jsonb_array_elements(p_batch->'rows') elem
  loop
    current_row := entry.payload;
    fields := coalesce(current_row->'fields', '{}'::jsonb);
    if fields ? 'quantity' or fields ? 'on_hand' or fields ? 'warehouse' or fields ? 'warehouse_id'
       or fields ? 'stock' or fields ? 'available' or fields ? 'committed' or fields ? 'incoming'
       or fields ? 'serials' then
      raise exception 'Row %: stock quantities, inventory serials, and warehouse balances cannot be imported', current_row->>'row';
    end if;
    if current_row->>'action' not in ('create', 'update') then
      raise exception 'Row %: this row cannot be saved', current_row->>'row';
    end if;
    if current_row->>'action' = 'create' and nullif(current_row->>'id', '') is not null then
      raise exception 'Row %: a new row cannot include an identifier', current_row->>'row';
    end if;
    if current_row->>'action' = 'update' and nullif(current_row->>'id', '') is null then
      raise exception 'Row %: an update needs an identifier', current_row->>'row';
    end if;
    if fields ? 'name' and char_length(btrim(coalesce(fields->>'name', ''))) < 2 then
      raise exception 'Row %: Name must be at least 2 characters', current_row->>'row';
    end if;
    if current_row->>'action' = 'create' and char_length(btrim(coalesce(fields->>'name', ''))) < 2 then
      raise exception 'Row %: Name is required', current_row->>'row';
    end if;

    if p_kind = 'customer' then
      if current_row->>'action' = 'create' then
        insert into public.customers (
          name, billing_address, delivery_address, tin_number, contact_person, contact_number,
          payment_term, payment_term_custom, status, created_by, updated_by
        ) values (
          btrim(fields->>'name'),
          nullif(fields->>'billing_address', ''),
          nullif(fields->>'delivery_address', ''),
          nullif(fields->>'tin_number', ''),
          nullif(fields->>'contact_person', ''),
          nullif(case when current_row ? 'contacts' and jsonb_typeof(current_row->'contacts') = 'array' then current_row->'contacts'->>0 else null end, ''),
          nullif(fields->>'payment_term', ''),
          nullif(fields->>'payment_term_custom', ''),
          coalesce(nullif(fields->>'status', ''), 'active')::public.master_status,
          auth.uid(),
          auth.uid()
        ) returning id into new_id;
        created_n := created_n + 1;
      else
        if not exists (select 1 from public.customers where id = (current_row->>'id')::uuid) then
          raise exception 'Row %: No customer matches this identifier', current_row->>'row';
        end if;
        update public.customers
        set
          name = case when fields ? 'name' then btrim(fields->>'name') else name end,
          billing_address = case when fields ? 'billing_address' then nullif(fields->>'billing_address', '') else billing_address end,
          delivery_address = case when fields ? 'delivery_address' then nullif(fields->>'delivery_address', '') else delivery_address end,
          tin_number = case when fields ? 'tin_number' then nullif(fields->>'tin_number', '') else tin_number end,
          contact_person = case when fields ? 'contact_person' then nullif(fields->>'contact_person', '') else contact_person end,
          payment_term = case when fields ? 'payment_term' then nullif(fields->>'payment_term', '') else payment_term end,
          payment_term_custom = case when fields ? 'payment_term_custom' then nullif(fields->>'payment_term_custom', '') else payment_term_custom end,
          status = case when fields ? 'status' then (fields->>'status')::public.master_status else status end,
          contact_number = case
            when current_row ? 'contacts' and jsonb_typeof(current_row->'contacts') = 'array' then nullif(current_row->'contacts'->>0, '')
            else contact_number
          end,
          updated_by = auth.uid()
        where id = (current_row->>'id')::uuid
        returning id into new_id;
        updated_n := updated_n + 1;
      end if;

      if current_row ? 'contacts' and jsonb_typeof(current_row->'contacts') = 'array' then
        delete from public.customer_contact_numbers where customer_id = new_id;
        contacts := current_row->'contacts';
        numbers := array(
          select btrim(value)
          from jsonb_array_elements_text(contacts) as value
          where btrim(value) <> ''
        );
        if exists (select 1 from unnest(numbers) number where char_length(number) > 40) then
          raise exception 'Row %: Contact number is too long', current_row->>'row';
        end if;
        insert into public.customer_contact_numbers (customer_id, contact_number, sort_order)
        select new_id, number, ordinality - 1
        from unnest(numbers) with ordinality as listed(number, ordinality);
      end if;
    else
      if current_row->>'action' = 'create' then
        insert into public.items (
          name, description, brand, model, serial_no, barcode, status, created_by, updated_by
        ) values (
          btrim(fields->>'name'),
          nullif(fields->>'description', ''),
          nullif(fields->>'brand', ''),
          nullif(fields->>'model', ''),
          nullif(fields->>'serial_no', ''),
          nullif(fields->>'barcode', ''),
          coalesce(nullif(fields->>'status', ''), 'active')::public.master_status,
          auth.uid(),
          auth.uid()
        ) returning id into new_id;
        created_n := created_n + 1;
      else
        if not exists (select 1 from public.items where id = (current_row->>'id')::uuid) then
          raise exception 'Row %: No item matches this identifier', current_row->>'row';
        end if;
        update public.items
        set
          name = case when fields ? 'name' then btrim(fields->>'name') else name end,
          description = case when fields ? 'description' then nullif(fields->>'description', '') else description end,
          brand = case when fields ? 'brand' then nullif(fields->>'brand', '') else brand end,
          model = case when fields ? 'model' then nullif(fields->>'model', '') else model end,
          serial_no = case when fields ? 'serial_no' then nullif(fields->>'serial_no', '') else serial_no end,
          barcode = case when fields ? 'barcode' then nullif(fields->>'barcode', '') else barcode end,
          status = case when fields ? 'status' then (fields->>'status')::public.master_status else status end,
          updated_by = auth.uid()
        where id = (current_row->>'id')::uuid
        returning id into new_id;
        updated_n := updated_n + 1;
      end if;
    end if;

    ids := ids || jsonb_build_array(jsonb_build_object('row', (current_row->>'row')::int, 'action', current_row->>'action', 'id', new_id));
  end loop;

  result := jsonb_build_object(
    'created', created_n,
    'updated', updated_n,
    'unchanged', coalesce((p_batch->>'unchanged')::int, 0),
    'ids', ids
  );
  insert into public.master_import_batches (kind, batch_hash, created_by, result)
  values (p_kind, import_hash, auth.uid(), result);
  return result;
end;
$$;

grant execute on function public.commit_master_import(text, text, jsonb) to authenticated;
