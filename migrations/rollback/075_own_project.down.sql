LOCK TABLE public.jobs IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM public.jobs WHERE snapshot ? 'project') THEN RAISE EXCEPTION 'PROJECT_HISTORY_EXISTS' USING ERRCODE='23514'; END IF;
END $$;
DROP TRIGGER own_project_invoice ON public.documents;
DROP POLICY project_document_scope ON public.documents;
DROP TRIGGER own_project_terms ON public.jobs;
DROP FUNCTION public.own_project_guard();
ALTER TABLE public.jobs DROP CONSTRAINT own_project_terms;
DROP INDEX public.own_project_agreement;
DELETE FROM schema_migrations WHERE name='075_own_project.sql';
