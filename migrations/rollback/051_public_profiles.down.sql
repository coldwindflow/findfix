-- Rollback for 051. Public profile drafts, portfolio, reports and moderation history are destroyed.
DROP FUNCTION public.public_provider_id(text), public.public_provider_detail(text), public.public_provider_directory(text,text,boolean,text,integer,integer), public.public_profile_card(uuid), public.public_directory_open();
DROP TABLE profile_moderation_events, profile_reports, public_portfolio_items, public_profiles;
DELETE FROM schema_migrations WHERE name='051_public_profiles.sql';
