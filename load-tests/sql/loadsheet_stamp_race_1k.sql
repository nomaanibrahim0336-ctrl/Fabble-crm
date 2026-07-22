-- Load-sheet stamping race: mirrors the REAL /api/courier/loadsheet SQL
-- (UPDATE shipments SET loadsheet_generated_at=now() WHERE courier='leopards'
-- AND cn_number IN (...)) -- many concurrent "generate load sheet" calls
-- (simulating a double-click / two-tab submission) all targeting an
-- overlapping small set of hot CNs. Verifies the stamp is never lost under
-- concurrent writes.
\set hot random(1, 40)
update shipments
set loadsheet_generated_at = now()
where courier = 'leopards'
  and cn_number = (select cn_number from hot_loadsheet_lookup where n = :hot);
