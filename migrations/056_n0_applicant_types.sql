-- FINDFIX-N0-CORE-001: pre-registration applicant types. Backward compatible: existing TECHNICIAN and BUSINESS rows, their consent history and events are untouched.
-- CORPORATE_CUSTOMER and CONSUMER are added to the allowed kinds; no new personal-data column is introduced (display name, contact, optional province and service interest only).
ALTER TABLE waitlist_entries DROP CONSTRAINT waitlist_entries_kind_check;
ALTER TABLE waitlist_entries ADD CONSTRAINT waitlist_entries_kind_check CHECK(kind IN ('TECHNICIAN','BUSINESS','CORPORATE_CUSTOMER','CONSUMER'));
