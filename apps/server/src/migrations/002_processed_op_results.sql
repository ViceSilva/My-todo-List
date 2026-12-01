-- The answer each op got the first time, returned verbatim when the op is pushed again.
-- NULL for ops processed before this column existed (answered `skipped`).
ALTER TABLE processed_ops ADD COLUMN result jsonb;
