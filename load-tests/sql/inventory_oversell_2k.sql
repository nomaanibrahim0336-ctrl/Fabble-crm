-- Oversell guard: 30 concurrent clients each try to decrement the SAME
-- variant's available stock by 1, 10 times each (300 total decrement
-- attempts) against a starting stock of 100. adjust_inventory_level must
-- floor at exactly 0, never go negative, regardless of the race.
select adjust_inventory_level(
  '3e172ce1-8ef4-4a23-97b2-6e0e29525954'::uuid,
  '00000000-0000-0000-0000-000000000001'::uuid,
  -1,
  'sale',
  'order',
  gen_random_uuid()
);
