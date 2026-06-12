-- =============================================================================
-- Migration 20: Automation recipes (spec 6.8) — 7 pre-built rules, seeded
-- inactive so each store can review/adjust conditions before enabling.
-- =============================================================================

insert into public.automation_rules (name, "trigger", conditions, actions, is_active)
values
  (
    'COD order confirmation request',
    'order.created',
    '{"payment_method": "cod"}',
    '[{"type": "wait", "minutes": 5}, {"type": "send_wa_template", "template": "order_confirm_request"}]',
    false
  ),
  (
    'No confirmation after 24h',
    'order.no_confirmation_24h',
    null,
    '[{"type": "notify_team", "message": "Order has had no customer confirmation for over 24 hours."}, {"type": "send_wa_template", "template": "order_confirm_reminder"}]',
    false
  ),
  (
    'Shipment booked notification',
    'shipment.booked',
    null,
    '[{"type": "send_wa_template", "template": "order_shipped"}]',
    false
  ),
  (
    'Out for delivery reminder',
    'shipment.out_for_delivery',
    null,
    '[{"type": "send_wa_template", "template": "cod_reminder"}]',
    false
  ),
  (
    'Post-delivery review request',
    'shipment.delivered',
    null,
    '[{"type": "wait", "minutes": 1440}, {"type": "trigger_manychat_flow", "flow_ns": "content20250101_review_request"}]',
    false
  ),
  (
    'Failed delivery attempt follow-up',
    'shipment.failed_attempt',
    null,
    '[{"type": "send_wa_template", "template": "delivery_failed"}, {"type": "create_task", "message": "Delivery attempt failed — follow up with customer to reschedule."}]',
    false
  ),
  (
    'Abandoned checkout reminder',
    'cart.abandoned',
    null,
    '[{"type": "wait", "minutes": 120}, {"type": "send_wa_template", "template": "abandoned_cart"}]',
    false
  );
