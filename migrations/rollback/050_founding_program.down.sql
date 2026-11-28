-- Rollback for 050. Programs, applications, memberships and entitlement history are destroyed.
DROP FUNCTION public.promotion_redemption_count(text), public.adopt_plan_terms(uuid), public.policy_versions_for_plan(text), public.benefit_in_force(text), public.version_snapshot(uuid), public.promotions_in_force(), public.promotion_in_force(text), public.tenant_founding_overlay(), public.tenant_plan_terms(), public.founding_public_stats();
DROP TABLE founding_entitlement_history, founding_members, founding_applications, founding_programs;
DROP FUNCTION public.founding_member_guard();
DROP FUNCTION public.net_actor_or_user();
DELETE FROM schema_migrations WHERE name='050_founding_program.sql';
