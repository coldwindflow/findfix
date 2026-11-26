ALTER TABLE sites ADD COLUMN latitude double precision CHECK(latitude BETWEEN -90 AND 90),
 ADD COLUMN longitude double precision CHECK(longitude BETWEEN -180 AND 180),
 ADD CHECK((latitude IS NULL)=(longitude IS NULL));
CREATE TABLE service_regions (
 tenant_id uuid NOT NULL REFERENCES tenants(id),code text NOT NULL, priority int NOT NULL CHECK(priority BETWEEN 1 AND 9999),
 south double precision NOT NULL,north double precision NOT NULL,west double precision NOT NULL,east double precision NOT NULL,
 active boolean NOT NULL DEFAULT true,version int NOT NULL DEFAULT 1,
 PRIMARY KEY(tenant_id,code), UNIQUE(tenant_id,priority),
 CHECK(south>=-90 AND north<=90 AND south<north AND west>=-180 AND east<=180 AND west<east)
);
ALTER TABLE service_regions ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_regions FORCE ROW LEVEL SECURITY;
CREATE POLICY region_read ON service_regions FOR SELECT USING(tenant_id=public.authenticated_tenant() AND public.request_context()->>'kind'='user');
CREATE POLICY region_create ON service_regions FOR INSERT WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin'));
CREATE POLICY region_edit ON service_regions FOR UPDATE USING(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin')) WITH CHECK(tenant_id=public.authenticated_tenant() AND public.context_role() IN ('owner','admin'));
