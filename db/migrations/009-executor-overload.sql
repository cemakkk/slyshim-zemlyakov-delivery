INSERT INTO settings (key,value) VALUES ('executor_overload_threshold','20') ON CONFLICT DO NOTHING;
CREATE TABLE executor_overload (
 executor_id bigint PRIMARY KEY REFERENCES users(id),
 detected_at timestamptz NOT NULL DEFAULT now()
);
