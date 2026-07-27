-- Portal courier reconcile (PostEx/Leopards) creates stub orders via the
-- service-role admin client. generate_order_number was only granted to
-- authenticated, so worker/sync imports failed silently with no order row.

grant usage on sequence public.orders_hub_number_seq to service_role;

grant execute on function public.generate_order_number() to service_role;
