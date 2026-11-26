ALTER TABLE work_days ADD COLUMN extra_windows jsonb NOT NULL DEFAULT '[]'
 CHECK(jsonb_typeof(extra_windows)='array' AND jsonb_array_length(extra_windows)<=12);
