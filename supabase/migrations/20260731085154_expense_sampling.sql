-- Applied directly to the live database (not through a migration file) by a
-- prior session. Content: sample expense seed data using array_sample() to
-- randomly draw order items for demo purposes. The accounting tables
-- (expenses, marketing_spend, failed_delivery_costs) remain empty in
-- production — sample data was not retained. This file closes the schema
-- drift so migration history is consistent across environments.
--
-- No-op on replay: Supabase skips this version (20260731085154) since it is
-- already recorded in schema_migrations.
SELECT 1;
