-- Rollback for 036. Destroys skills, certifications, teams and membership history.
DROP TRIGGER membership_log ON memberships;
DROP FUNCTION membership_log();
DROP TABLE membership_events, team_members, teams, technician_certifications, service_skill_requirements, technician_skills, skills;
DROP FUNCTION certifications_guard();
DELETE FROM schema_migrations WHERE name='036_workforce_skills.sql';
