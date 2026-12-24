-- New fields are optional for historical complaints. No guesses based on free text.
ALTER TABLE complaints ADD COLUMN work jsonb NOT NULL DEFAULT '{}';
ALTER TABLE responses ADD COLUMN work jsonb NOT NULL DEFAULT '{}';
ALTER TABLE categories ADD COLUMN proof_required boolean NOT NULL DEFAULT false;
UPDATE categories SET proof_required=true WHERE parent_id IS NOT NULL AND name IN
 ('Ямы, выбоины и ремонт','Скамейки, урны, ограждения','Детские и спортивные площадки','Мусор и контейнерные площадки');
ALTER TABLE attachments ADD COLUMN file_sha text, ADD COLUMN visual_hash bit(64), ADD COLUMN checked_at timestamptz;
CREATE INDEX photo_sha_lookup ON attachments(file_sha) WHERE file_sha IS NOT NULL;
CREATE TABLE work_events (
 id bigserial PRIMARY KEY,complaint_id bigint NOT NULL REFERENCES complaints ON DELETE CASCADE,
 actor_id bigint REFERENCES users, created_at timestamptz NOT NULL DEFAULT now(),
 action text NOT NULL,note text NOT NULL DEFAULT '', response_id bigint REFERENCES responses ON DELETE SET NULL
);
CREATE INDEX work_events_case ON work_events(complaint_id,id);
ALTER TABLE attachments ADD COLUMN control_event bigint REFERENCES work_events ON DELETE CASCADE;
CREATE INDEX work_deadlines ON complaints((work->>'due')) WHERE work ? 'due';
INSERT INTO settings (key,value) VALUES ('work_reminder_days','7,3,1'),('work_escalate_days','3') ON CONFLICT DO NOTHING;
