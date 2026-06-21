-- =============================================================================
-- Migration: add manual-entry customer & shipper fields to shipments
-- =============================================================================
-- Shipments are sometimes booked/recorded manually (not just via courier API),
-- so the consignee (customer) and sender (shipper) details need to be capturable
-- directly on the shipment row rather than only inferred from orders.shipping_*.

alter table public.shipments
  add column customer_address text,
  add column customer_phone text,
  add column customer_city text,
  add column shipper_name text,
  add column shipper_phone text,
  add column shipper_address text,
  add column shipper_city text;
