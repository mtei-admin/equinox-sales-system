-- Admin master import: atomic save, safe retry, and Sales denial.

drop table if exists public._phase_imp_results;
create table public._phase_imp_results (
  id serial primary key,
  check_name text not null,
  passed boolean not null,
  detail text not null default ''
);

insert into public._phase_imp_results (check_name, passed, detail)
select 'function and batch table exist',
  to_regprocedure('public.commit_master_import(text,text,jsonb)') is not null
    and to_regclass('public.master_import_batches') is not null,
  'commit_master_import';

do $imp$
declare
  admin_id uuid;
  sales_id uuid;
  imported_customer uuid;
  imported_item uuid;
  first_result jsonb;
  second_result jsonb;
  movement_count int;
  unit_count int;
begin
  select id into admin_id from public.users where role = 'admin' and status = 'active' limit 1;
  select id into sales_id from public.users where role = 'sales' and status = 'active' limit 1;
  perform set_config('request.jwt.claim.sub', sales_id::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  begin
    perform public.commit_master_import('customer', 'create', '{"unchanged":0,"rows":[{"row":2,"action":"create","id":"","fields":{"name":"Denied Import"}}]}'::jsonb);
    insert into public._phase_imp_results(check_name, passed, detail)
    values ('sales direct request is denied', false, 'sales call succeeded');
  exception when others then
    insert into public._phase_imp_results(check_name, passed, detail)
    values ('sales direct request is denied', sqlerrm like '%Not authorized%', sqlerrm);
  end;
  insert into public._phase_imp_results(check_name, passed, detail)
  select 'denied request created no customer',
    not exists (select 1 from public.customers where name = 'Denied Import'), 'Denied Import';

  perform set_config('request.jwt.claim.sub', admin_id::text, true);
  first_result := public.commit_master_import('customer', 'create', jsonb_build_object(
    'unchanged', 0,
    'rows', jsonb_build_array(jsonb_build_object(
      'row', 2, 'action', 'create', 'id', '',
      'fields', jsonb_build_object('name', 'Harbor Import', 'payment_term', 'CUSTOM', 'payment_term_custom', 'NET 10', 'billing_address', 'Billing Old'),
      'contacts', jsonb_build_array('09170001111', '0281234567')
    ))
  ));
  imported_customer := (first_result->'ids'->0->>'id')::uuid;
  second_result := public.commit_master_import('customer', 'create', jsonb_build_object(
    'unchanged', 0,
    'rows', jsonb_build_array(jsonb_build_object(
      'row', 2, 'action', 'create', 'id', '',
      'fields', jsonb_build_object('name', 'Harbor Import', 'payment_term', 'CUSTOM', 'payment_term_custom', 'NET 10', 'billing_address', 'Billing Old'),
      'contacts', jsonb_build_array('09170001111', '0281234567')
    ))
  ));
  insert into public._phase_imp_results(check_name, passed, detail)
  select 'create stores custom term, contacts, and leading zero',
    (select count(*) from public.customers where name = 'Harbor Import') = 1
      and (select payment_term_custom from public.customers where id = imported_customer) = 'NET 10'
      and (select count(*) from public.customer_contact_numbers where customer_id = imported_customer) = 2
      and exists (select 1 from public.customer_contact_numbers where customer_id = imported_customer and contact_number = '09170001111'),
    first_result::text;
  insert into public._phase_imp_results(check_name, passed, detail)
  select 'retry returns the same result',
    first_result = second_result and (select count(*) from public.customers where name = 'Harbor Import') = 1,
    second_result::text;

  perform public.commit_master_import('customer', 'upsert', jsonb_build_object(
    'unchanged', 0,
    'rows', jsonb_build_array(jsonb_build_object(
      'row', 2, 'action', 'update', 'id', imported_customer::text,
      'fields', jsonb_build_object('delivery_address', 'Gate 4', 'billing_address', '')
    ))
  ));
  insert into public._phase_imp_results(check_name, passed, detail)
  select 'update keeps omitted name and clears a supplied blank',
    (select name from public.customers where id = imported_customer) = 'Harbor Import'
      and (select delivery_address from public.customers where id = imported_customer) = 'Gate 4'
      and (select billing_address from public.customers where id = imported_customer) is null,
    imported_customer::text;

  begin
    perform public.commit_master_import('customer', 'create', jsonb_build_object(
      'unchanged', 0,
      'rows', jsonb_build_array(jsonb_build_object(
        'row', 2, 'action', 'update', 'id', imported_customer::text,
        'fields', jsonb_build_object('name', 'Should Not Change')
      ))
    ));
    insert into public._phase_imp_results(check_name, passed, detail)
    values ('create only rejects an update', false, 'update succeeded');
  exception when others then
    insert into public._phase_imp_results(check_name, passed, detail)
    values ('create only rejects an update', sqlerrm like '%Create and Update%', sqlerrm);
  end;
  insert into public._phase_imp_results(check_name, passed, detail)
  select 'rejected update leaves the customer',
    (select name from public.customers where id = imported_customer) = 'Harbor Import', imported_customer::text;

  begin
    perform public.commit_master_import('customer', 'upsert', jsonb_build_object(
      'unchanged', 0,
      'rows', jsonb_build_array(
        jsonb_build_object('row', 2, 'action', 'create', 'id', '', 'fields', jsonb_build_object('name', 'Rolled Back Customer')),
        jsonb_build_object('row', 3, 'action', 'create', 'id', '', 'fields', jsonb_build_object('name', 'Bad Term', 'payment_term', 'CUSTOM'))
      )
    ));
    insert into public._phase_imp_results(check_name, passed, detail)
    values ('invalid row rolls back the batch', false, 'batch succeeded');
  exception when others then
    insert into public._phase_imp_results(check_name, passed, detail)
    values ('invalid row rolls back the batch', true, sqlerrm);
  end;
  insert into public._phase_imp_results(check_name, passed, detail)
  select 'rolled back customer was not stored',
    not exists (select 1 from public.customers where name = 'Rolled Back Customer'), 'Rolled Back Customer';

  begin
    perform public.commit_master_import('customer', 'upsert', jsonb_build_object(
      'unchanged', 0,
      'rows', jsonb_build_array(
        jsonb_build_object('row', 2, 'action', 'update', 'id', imported_customer::text, 'fields', jsonb_build_object('name', 'Duplicate A')),
        jsonb_build_object('row', 3, 'action', 'update', 'id', imported_customer::text, 'fields', jsonb_build_object('name', 'Duplicate B'))
      )
    ));
    insert into public._phase_imp_results(check_name, passed, detail)
    values ('duplicate identifier is rejected', false, 'duplicates succeeded');
  exception when others then
    insert into public._phase_imp_results(check_name, passed, detail)
    values ('duplicate identifier is rejected', sqlerrm like '%Duplicate identifier%', sqlerrm);
  end;

  select count(*) into movement_count from public.inventory_movements;
  select count(*) into unit_count from public.inventory_units;
  first_result := public.commit_master_import('item', 'create', jsonb_build_object(
    'unchanged', 0,
    'rows', jsonb_build_array(jsonb_build_object(
      'row', 2, 'action', 'create', 'id', '',
      'fields', jsonb_build_object('name', 'Imported Pipe', 'serial_no', '00045', 'barcode', '000123', 'model', 'IP-1')
    ))
  ));
  imported_item := (first_result->'ids'->0->>'id')::uuid;
  perform public.commit_master_import('item', 'upsert', jsonb_build_object(
    'unchanged', 0,
    'rows', jsonb_build_array(jsonb_build_object(
      'row', 2, 'action', 'update', 'id', imported_item::text,
      'fields', jsonb_build_object('model', 'IP-2')
    ))
  ));
  insert into public._phase_imp_results(check_name, passed, detail)
  select 'item import keeps catalog text and stock counts',
    (select serial_no from public.items where id = imported_item) = '00045'
      and (select model from public.items where id = imported_item) = 'IP-2'
      and (select count(*) from public.inventory_movements) = movement_count
      and (select count(*) from public.inventory_units) = unit_count,
    imported_item::text;
end
$imp$;

do $$
begin
  if exists (select 1 from public._phase_imp_results where passed = false) then
    raise exception 'master import validation failed: %',
      (select string_agg(check_name || ': ' || detail, '; ') from public._phase_imp_results where passed = false);
  end if;
end
$$;

select check_name, passed, detail from public._phase_imp_results order by id;
