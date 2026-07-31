-- Sampling expense category: links to a product, absorbs cost into variant avg_cost (WAC),
-- and is excluded from pl_fixed_overheads (like tax) so it is not double-counted in COGS.

alter table public.expenses
  add column if not exists product_id uuid references public.products (id) on delete set null,
  add column if not exists product_name text,
  add column if not exists sample_quantity integer;

alter table public.expenses drop constraint if exists expenses_sample_quantity_check;
alter table public.expenses
  add constraint expenses_sample_quantity_check check (
    sample_quantity is null or sample_quantity > 0
  );

alter table public.expenses drop constraint if exists expenses_category_check;
alter table public.expenses
  add constraint expenses_category_check check (category in (
    'operational', 'courier', 'ads', 'packaging', 'salaries',
    'rent', 'utilities', 'software', 'tax', 'sampling', 'other'
  ));

alter table public.expenses drop constraint if exists expenses_sampling_fields_check;
alter table public.expenses
  add constraint expenses_sampling_fields_check check (
    category <> 'sampling'
    or (product_id is not null and sample_quantity is not null and product_name is not null)
  );

-- Absorb sampling spend into product costing (variants.avg_cost) and deduct sampled units.
-- Allocates amount and sample quantity across variants proportionally to on-hand stock.
create or replace function public.apply_sampling_cost(
  p_product_id      uuid,
  p_amount          numeric,
  p_sample_quantity int,
  p_user_id         uuid default null
) returns void language plpgsql security definer set search_path = public as $$
declare
  r record;
  v_total_qty       numeric := 0;
  v_loc_id          uuid;
  v_alloc_amount    numeric;
  v_alloc_sample    int;
  v_new_avg         numeric;
  v_remain_sample   int := p_sample_quantity;
  v_remain_amount   numeric := p_amount;
  v_variant_count   int;
  v_idx             int := 0;
begin
  if p_sample_quantity <= 0 then
    raise exception 'sample_quantity must be positive';
  end if;
  if p_amount <= 0 then
    raise exception 'amount must be positive';
  end if;

  if not exists (
    select 1 from public.products where id = p_product_id and deleted_at is null
  ) then
    raise exception 'product not found';
  end if;

  select coalesce(sum(il.available), 0)
    into v_total_qty
    from public.variants v
    join public.inventory_levels il on il.variant_id = v.id
   where v.product_id = p_product_id
     and v.deleted_at is null;

  select count(*) into v_variant_count
    from public.variants
   where product_id = p_product_id and deleted_at is null;

  if v_variant_count = 0 then
    raise exception 'product has no variants';
  end if;

  select id into v_loc_id
    from public.locations
   where is_default
   limit 1;
  if v_loc_id is null then
    select id into v_loc_id from public.locations limit 1;
  end if;

  for r in
    select v.id as variant_id,
           coalesce(sum(il.available), 0) as on_hand,
           coalesce(v.avg_cost, v.cost, 0) as avg_cost
      from public.variants v
      left join public.inventory_levels il on il.variant_id = v.id
     where v.product_id = p_product_id
       and v.deleted_at is null
     group by v.id, v.avg_cost, v.cost
     order by coalesce(sum(il.available), 0) desc, v.id
  loop
    v_idx := v_idx + 1;

    if v_total_qty > 0 and r.on_hand > 0 then
      v_alloc_amount := round(p_amount * (r.on_hand / v_total_qty), 2);
      v_alloc_sample := floor(p_sample_quantity * (r.on_hand / v_total_qty))::int;
    elsif v_idx = v_variant_count then
      -- Last variant gets any remainder when stock is zero or unallocated.
      v_alloc_amount := v_remain_amount;
      v_alloc_sample := v_remain_sample;
    else
      v_alloc_amount := round(p_amount / v_variant_count, 2);
      v_alloc_sample := floor(p_sample_quantity / v_variant_count)::int;
    end if;

    if v_alloc_sample > r.on_hand then
      v_alloc_sample := r.on_hand::int;
    end if;

    v_remain_amount := v_remain_amount - v_alloc_amount;
    v_remain_sample := v_remain_sample - v_alloc_sample;

    if r.on_hand > 0 then
      v_new_avg := round(
        (r.avg_cost * r.on_hand + v_alloc_amount) / greatest(r.on_hand - v_alloc_sample, 1),
        2
      );
    else
      v_new_avg := round(r.avg_cost + (v_alloc_amount / greatest(v_alloc_sample, 1)), 2);
    end if;

    update public.variants
       set avg_cost = v_new_avg
     where id = r.variant_id;

    if v_alloc_sample > 0 and v_loc_id is not null then
      insert into public.inventory_levels (variant_id, location_id, available, committed)
      values (r.variant_id, v_loc_id, 0, 0)
      on conflict (variant_id, location_id) do nothing;

      update public.inventory_levels
         set available = available - v_alloc_sample
       where variant_id = r.variant_id and location_id = v_loc_id;

      insert into public.inventory_movements
        (variant_id, location_id, delta, reason, reference_type, user_id)
      values
        (r.variant_id, v_loc_id, -v_alloc_sample, 'correction', 'sampling', p_user_id);
    end if;
  end loop;
end;
$$;

comment on function public.apply_sampling_cost(uuid, numeric, int, uuid) is
  'Absorbs a sampling expense into variants.avg_cost and deducts sampled units from stock. Service-role only.';

alter function public.apply_sampling_cost(uuid, numeric, int, uuid) set search_path = public;

-- Exclude sampling from operating fixed overheads (cost is capitalized into COGS via avg_cost).
create or replace function public.pl_fixed_overheads(p_from date, p_to date)
returns table (category text, total numeric) language sql stable security definer set search_path = public as $$
  select category, coalesce(sum(amount), 0) as total
  from public.expenses
  where category not in ('tax', 'sampling')
    and expense_date >= p_from
    and expense_date <= p_to
  group by category
  order by total desc;
$$;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'apply_sampling_cost(uuid, numeric, integer, uuid)'
  ]
  loop
    execute format('revoke execute on function public.%s from public', fn);
    execute format('revoke execute on function public.%s from anon', fn);
    execute format('revoke execute on function public.%s from authenticated', fn);
    execute format('grant execute on function public.%s to service_role', fn);
  end loop;
end
$$;
