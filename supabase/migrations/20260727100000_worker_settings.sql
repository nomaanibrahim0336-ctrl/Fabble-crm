-- Worker mode setting: controls whether the background worker runs automatically,
-- is triggered manually (one-shot sync), or is off.
CREATE TABLE IF NOT EXISTS worker_settings (
  id            boolean PRIMARY KEY DEFAULT TRUE,
  CONSTRAINT    worker_settings_singleton CHECK (id = TRUE),
  mode          text NOT NULL DEFAULT 'manual'
                  CHECK (mode IN ('auto', 'manual', 'off')),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid REFERENCES auth.users(id)
);

-- Only one row ever exists; seed it.
INSERT INTO worker_settings (id, mode) VALUES (TRUE, 'manual')
ON CONFLICT (id) DO NOTHING;

-- RLS: only service-role (server) or owner-role users may read/write.
ALTER TABLE worker_settings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "owner can read worker_settings"
  ON worker_settings FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM profiles
      WHERE profiles.id = auth.uid()
        AND profiles.role = 'owner'
    )
  );

CREATE POLICY "owner can update worker_settings"
  ON worker_settings FOR UPDATE
  USING (
    EXISTS (
      SELECT 1 FROM profiles
      WHERE profiles.id = auth.uid()
        AND profiles.role = 'owner'
    )
  );
