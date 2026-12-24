ALTER TABLE notifications ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX notifications_retry ON notifications(next_attempt_at,id)
 WHERE delivery_status IN ('pending','failed') AND attempts<5;
