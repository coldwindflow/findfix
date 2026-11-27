-- M03 Phase F: inventory and purchasing for a tenant's own business (no supplier network, no marketplace).
-- Stock moves only through stock_apply(): one function locks the balance row, refuses negative stock, values issues at the moving
-- weighted-average cost (exact integer satang: balances carry total value, issues take a half-up share, nothing drifts) and appends an
-- immutable movement. Movements are never edited; corrections are new movements. Job consumption posts a job cost exactly once.

CREATE TABLE inventory_items (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), sku text NOT NULL CHECK(sku ~ '^[A-Za-z0-9._-]{1,40}$'),
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 200), unit text NOT NULL CHECK(length(unit) BETWEEN 1 AND 20), category text NOT NULL DEFAULT 'MATERIAL' CHECK(category IN ('MATERIAL','PART')),
 low_stock_threshold numeric(14,3) CHECK(low_stock_threshold IS NULL OR low_stock_threshold>=0), active boolean NOT NULL DEFAULT true, version integer NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,sku)
);
CREATE TABLE inventory_locations (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
 kind text NOT NULL DEFAULT 'WAREHOUSE' CHECK(kind IN ('WAREHOUSE','BRANCH','VAN')), branch_id uuid, active boolean NOT NULL DEFAULT true,
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,name), FOREIGN KEY(tenant_id,branch_id) REFERENCES branches(tenant_id,id)
);
CREATE TABLE suppliers (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 200),
 contact text NOT NULL DEFAULT '' CHECK(length(contact)<=300), note text NOT NULL DEFAULT '' CHECK(length(note)<=500), active boolean NOT NULL DEFAULT true,
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,name)
);
CREATE TABLE stock_balances (
 tenant_id uuid NOT NULL, item_id uuid NOT NULL, location_id uuid NOT NULL, qty numeric(14,3) NOT NULL DEFAULT 0 CHECK(qty>=0), value_satang bigint NOT NULL DEFAULT 0 CHECK(value_satang>=0),
 PRIMARY KEY(tenant_id,item_id,location_id), CHECK(qty>0 OR value_satang=0),
 FOREIGN KEY(tenant_id,item_id) REFERENCES inventory_items(tenant_id,id), FOREIGN KEY(tenant_id,location_id) REFERENCES inventory_locations(tenant_id,id)
);
CREATE TABLE purchases (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), number text NOT NULL, supplier_id uuid NOT NULL, location_id uuid NOT NULL,
 status text NOT NULL DEFAULT 'ORDERED' CHECK(status IN ('ORDERED','PARTIALLY_RECEIVED','RECEIVED','CANCELLED')), ordered_on date NOT NULL, expected_on date,
 note text NOT NULL DEFAULT '' CHECK(length(note)<=500), total_satang bigint NOT NULL CHECK(total_satang>=0), created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,number), FOREIGN KEY(tenant_id,supplier_id) REFERENCES suppliers(tenant_id,id), FOREIGN KEY(tenant_id,location_id) REFERENCES inventory_locations(tenant_id,id)
);
CREATE TABLE purchase_lines (
 tenant_id uuid NOT NULL, purchase_id uuid NOT NULL, line_no integer NOT NULL CHECK(line_no>0), item_id uuid NOT NULL, qty numeric(14,3) NOT NULL CHECK(qty>0),
 unit_cost_satang integer NOT NULL CHECK(unit_cost_satang>=0), received_qty numeric(14,3) NOT NULL DEFAULT 0 CHECK(received_qty>=0 AND received_qty<=qty),
 PRIMARY KEY(tenant_id,purchase_id,line_no), FOREIGN KEY(tenant_id,purchase_id) REFERENCES purchases(tenant_id,id), FOREIGN KEY(tenant_id,item_id) REFERENCES inventory_items(tenant_id,id)
);
CREATE TABLE stock_movements (
 tenant_id uuid NOT NULL REFERENCES tenants(id), id uuid NOT NULL DEFAULT gen_random_uuid(), seq bigint GENERATED ALWAYS AS IDENTITY,
 item_id uuid NOT NULL, location_id uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('RECEIPT','ISSUE','TRANSFER_OUT','TRANSFER_IN','ADJUSTMENT','RETURN')),
 qty_delta numeric(14,3) NOT NULL CHECK(qty_delta<>0), value_delta_satang bigint NOT NULL, balance_qty numeric(14,3) NOT NULL CHECK(balance_qty>=0), balance_value_satang bigint NOT NULL CHECK(balance_value_satang>=0),
 job_id uuid, purchase_id uuid, purchase_line_no integer, transfer_id uuid, reverses_id uuid, reason text, reference text, idempotency_key text,
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,item_id) REFERENCES inventory_items(tenant_id,id), FOREIGN KEY(tenant_id,location_id) REFERENCES inventory_locations(tenant_id,id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES jobs(tenant_id,id), FOREIGN KEY(tenant_id,purchase_id) REFERENCES purchases(tenant_id,id), FOREIGN KEY(tenant_id,reverses_id) REFERENCES stock_movements(tenant_id,id),
 CHECK((kind IN ('RECEIPT','TRANSFER_IN','RETURN') AND qty_delta>0 AND value_delta_satang>=0) OR (kind IN ('ISSUE','TRANSFER_OUT') AND qty_delta<0 AND value_delta_satang<=0)
    OR (kind='ADJUSTMENT' AND ((qty_delta>0 AND value_delta_satang>=0) OR (qty_delta<0 AND value_delta_satang<=0)))),
 CHECK(kind<>'RETURN' OR (reverses_id IS NOT NULL AND job_id IS NOT NULL)), CHECK(kind NOT IN ('ADJUSTMENT','TRANSFER_OUT','TRANSFER_IN') OR length(coalesce(reason,''))>0 OR kind<>'ADJUSTMENT')
);
CREATE UNIQUE INDEX stock_movements_key ON stock_movements(tenant_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX stock_movements_item ON stock_movements(tenant_id,item_id,seq);
CREATE INDEX stock_movements_job ON stock_movements(tenant_id,job_id) WHERE job_id IS NOT NULL;
ALTER TABLE job_costs ADD COLUMN source_movement_id uuid;
CREATE UNIQUE INDEX job_costs_one_per_movement ON job_costs(tenant_id,source_movement_id) WHERE source_movement_id IS NOT NULL;

-- Only stock_apply() (which sets a transaction-local flag) may write balances and movements; history is append-only.
CREATE FUNCTION stock_write_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_TABLE_NAME='stock_movements' AND TG_OP<>'INSERT' THEN RAISE EXCEPTION 'STOCK_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' OR COALESCE(current_setting('app.stock_fn',true),'')<>'on' THEN RAISE EXCEPTION 'STOCK_WRITE_FORBIDDEN' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER stock_balances_guard BEFORE INSERT OR UPDATE OR DELETE ON stock_balances FOR EACH ROW EXECUTE FUNCTION stock_write_guard();
CREATE TRIGGER stock_movements_guard BEFORE INSERT OR UPDATE OR DELETE ON stock_movements FOR EACH ROW EXECUTE FUNCTION stock_write_guard();

CREATE FUNCTION stock_apply(p_tenant uuid,p_item uuid,p_location uuid,p_kind text,p_qty numeric,p_total_cost bigint,p_job uuid,p_purchase uuid,p_purchase_line integer,p_transfer uuid,p_reverses uuid,p_reason text,p_reference text,p_key text,p_actor uuid)
RETURNS stock_movements LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE b stock_balances%ROWTYPE; prior stock_movements%ROWTYPE; m stock_movements%ROWTYPE; q numeric(14,3):=abs(p_qty); dq numeric(14,3); dv bigint; role text:=public.context_role(); j jobs%ROWTYPE;
BEGIN
 PERFORM set_config('app.stock_fn','on',true);
 IF p_key IS NOT NULL THEN
  SELECT * INTO prior FROM stock_movements WHERE tenant_id=p_tenant AND idempotency_key=p_key;
  IF FOUND THEN
   IF prior.item_id<>p_item OR prior.location_id<>p_location OR prior.kind<>p_kind OR abs(prior.qty_delta)<>q OR prior.job_id IS DISTINCT FROM p_job THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='23514'; END IF;
   RETURN prior;
  END IF;
 END IF;
 IF p_qty IS NULL OR p_qty=0 OR q>99999999 THEN RAISE EXCEPTION 'INVALID_QUANTITY' USING ERRCODE='23514'; END IF;
 IF p_kind NOT IN ('ADJUSTMENT') AND p_qty<0 THEN RAISE EXCEPTION 'INVALID_QUANTITY' USING ERRCODE='23514'; END IF;
 IF role='technician' THEN
  SELECT * INTO j FROM jobs WHERE tenant_id=p_tenant AND id=p_job;
  IF p_kind<>'ISSUE' OR NOT FOUND OR j.technician_id IS DISTINCT FROM (public.request_context()->>'user')::uuid THEN RAISE EXCEPTION 'STOCK_FORBIDDEN' USING ERRCODE='23514'; END IF;
 END IF;
 IF p_job IS NOT NULL AND NOT EXISTS(SELECT 1 FROM jobs WHERE tenant_id=p_tenant AND id=p_job AND state IN ('CONFIRMED','EN_ROUTE','IN_PROGRESS','PAUSED','COMPLETION_SUBMITTED','ACCEPTED')) THEN RAISE EXCEPTION 'JOB_NOT_ACTIVE' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM inventory_items WHERE tenant_id=p_tenant AND id=p_item AND active) OR NOT EXISTS(SELECT 1 FROM inventory_locations WHERE tenant_id=p_tenant AND id=p_location AND active) THEN RAISE EXCEPTION 'ITEM_OR_LOCATION_INACTIVE' USING ERRCODE='23514'; END IF;
 INSERT INTO stock_balances(tenant_id,item_id,location_id,qty,value_satang) VALUES(p_tenant,p_item,p_location,0,0) ON CONFLICT DO NOTHING;
 SELECT * INTO b FROM stock_balances WHERE tenant_id=p_tenant AND item_id=p_item AND location_id=p_location FOR UPDATE;
 IF p_kind IN ('RECEIPT','TRANSFER_IN','RETURN') OR (p_kind='ADJUSTMENT' AND p_qty>0) THEN
  dq:=q; dv:=COALESCE(p_total_cost,0);
  IF p_kind IN ('RECEIPT','TRANSFER_IN','RETURN') AND p_total_cost IS NULL THEN RAISE EXCEPTION 'COST_REQUIRED' USING ERRCODE='23514'; END IF;
 ELSE
  IF q>b.qty THEN RAISE EXCEPTION 'INSUFFICIENT_STOCK' USING ERRCODE='23514'; END IF;
  -- Weighted average: the issue takes its proportional share of the total value, rounded half up; emptying the stock takes all of it.
  dq:=-q; dv:=-(CASE WHEN q=b.qty THEN b.value_satang ELSE floor((b.value_satang::numeric*q/b.qty)+0.5)::bigint END);
 END IF;
 UPDATE stock_balances SET qty=qty+dq,value_satang=value_satang+dv WHERE tenant_id=p_tenant AND item_id=p_item AND location_id=p_location RETURNING * INTO b;
 INSERT INTO stock_movements(tenant_id,item_id,location_id,kind,qty_delta,value_delta_satang,balance_qty,balance_value_satang,job_id,purchase_id,purchase_line_no,transfer_id,reverses_id,reason,reference,idempotency_key,created_by)
  VALUES(p_tenant,p_item,p_location,p_kind,dq,dv,b.qty,b.value_satang,p_job,p_purchase,p_purchase_line,p_transfer,p_reverses,p_reason,p_reference,p_key,p_actor) RETURNING * INTO m;
 RETURN m;
END $$;

-- Posting job consumption to job costs happens with the movement, atomically and once (unique per movement), and cannot be forged:
-- the cost row is derived from the validated movement by a definer function, never from caller-supplied numbers.
CREATE FUNCTION inventory_post_cost() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,authz,pg_temp AS $$
DECLARE it record; orig uuid; amount integer;
BEGIN
 IF NEW.job_id IS NULL OR NEW.value_delta_satang=0 OR NEW.kind NOT IN ('ISSUE','RETURN') THEN RETURN NEW; END IF;
 SELECT name,category INTO it FROM public.inventory_items WHERE tenant_id=NEW.tenant_id AND id=NEW.item_id;
 amount:=abs(NEW.value_delta_satang)::integer;
 IF NEW.kind='ISSUE' THEN
  INSERT INTO public.job_costs(tenant_id,job_id,category,kind,description,amount_satang,incurred_on,recorded_by,source_movement_id)
   VALUES(NEW.tenant_id,NEW.job_id,it.category,'COST',left(it.name||' x '||abs(NEW.qty_delta),300),amount,(NEW.created_at AT TIME ZONE (SELECT timezone FROM public.tenants WHERE id=NEW.tenant_id))::date,NEW.created_by,NEW.id);
 ELSE
  SELECT id INTO orig FROM public.job_costs WHERE tenant_id=NEW.tenant_id AND source_movement_id=NEW.reverses_id;
  IF orig IS NOT NULL THEN
   INSERT INTO public.job_costs(tenant_id,job_id,category,kind,description,amount_satang,reverses_id,reason,incurred_on,recorded_by,source_movement_id)
    VALUES(NEW.tenant_id,NEW.job_id,it.category,'REVERSAL',left('คืน: '||it.name,300),amount,orig,'คืนวัสดุจากงาน',(NEW.created_at AT TIME ZONE (SELECT timezone FROM public.tenants WHERE id=NEW.tenant_id))::date,NEW.created_by,NEW.id);
  END IF;
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION inventory_post_cost() OWNER TO findfix_authz;
REVOKE ALL ON FUNCTION inventory_post_cost() FROM PUBLIC;
GRANT SELECT(tenant_id,id,name,category) ON inventory_items TO findfix_authz;
GRANT SELECT,INSERT ON job_costs TO findfix_authz;
CREATE POLICY inventory_helper ON inventory_items FOR SELECT TO findfix_authz USING(true);
CREATE POLICY inventory_helper ON job_costs FOR ALL TO findfix_authz USING(true) WITH CHECK(true);
CREATE TRIGGER stock_movements_post_cost AFTER INSERT ON stock_movements FOR EACH ROW EXECUTE FUNCTION inventory_post_cost();

DO $$ DECLARE t text;
 inv text:='public.context_role() IN (''owner'',''admin'',''accountant'',''dispatcher'',''technician'')';
 fin text:='public.context_role() IN (''owner'',''admin'',''accountant'')';
 ops text:='public.context_role() IN (''owner'',''admin'',''accountant'',''dispatcher'')';
 adm text:='public.context_role() IN (''owner'',''admin'')';
BEGIN
 FOREACH t IN ARRAY ARRAY['inventory_items','inventory_locations','suppliers','stock_balances','purchases','purchase_lines','stock_movements'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 END LOOP;
 EXECUTE format('CREATE POLICY read_inv ON inventory_items FOR SELECT USING(tenant_id=public.authenticated_tenant() AND %s)',inv);
 EXECUTE format('CREATE POLICY manage_inv ON inventory_items FOR ALL USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',fin,fin);
 EXECUTE format('CREATE POLICY read_inv ON inventory_locations FOR SELECT USING(tenant_id=public.authenticated_tenant() AND %s)',inv);
 EXECUTE format('CREATE POLICY manage_inv ON inventory_locations FOR ALL USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',adm,adm);
 EXECUTE format('CREATE POLICY read_inv ON suppliers FOR SELECT USING(tenant_id=public.authenticated_tenant() AND %s)',ops);
 EXECUTE format('CREATE POLICY manage_inv ON suppliers FOR ALL USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',fin,fin);
 EXECUTE format('CREATE POLICY read_inv ON purchases FOR SELECT USING(tenant_id=public.authenticated_tenant() AND %s)',ops);
 EXECUTE format('CREATE POLICY manage_inv ON purchases FOR ALL USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',fin,fin);
 EXECUTE format('CREATE POLICY read_inv ON purchase_lines FOR SELECT USING(tenant_id=public.authenticated_tenant() AND %s)',ops);
 EXECUTE format('CREATE POLICY manage_inv ON purchase_lines FOR ALL USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',fin,fin);
 -- Balances and movements: staff read; writes only by the stock function (flag + these role policies; technicians may only issue to their own job).
 EXECUTE format('CREATE POLICY read_inv ON stock_balances FOR SELECT USING(tenant_id=public.authenticated_tenant() AND %s)',ops);
 EXECUTE format('CREATE POLICY write_inv ON stock_balances FOR ALL USING(tenant_id=public.authenticated_tenant() AND %s) WITH CHECK(tenant_id=public.authenticated_tenant() AND %s)',inv,inv);
 EXECUTE format('CREATE POLICY read_inv ON stock_movements FOR SELECT USING(tenant_id=public.authenticated_tenant() AND %s)',ops);
 EXECUTE format('CREATE POLICY write_inv ON stock_movements FOR INSERT WITH CHECK(tenant_id=public.authenticated_tenant() AND %s AND created_by=(public.request_context()->>''user'')::uuid)',inv);
END $$;
CREATE POLICY stock_read_own_issue ON stock_movements FOR SELECT USING(tenant_id=public.authenticated_tenant() AND public.context_role()='technician' AND created_by=(public.request_context()->>'user')::uuid);
CREATE POLICY stock_balance_technician ON stock_balances FOR SELECT USING(tenant_id=public.authenticated_tenant() AND public.context_role()='technician');

-- job_costs rows that claim an inventory source can only be written by the posting function above (never by an application role).
ALTER TABLE job_costs ADD CONSTRAINT job_costs_source_fk FOREIGN KEY(tenant_id,source_movement_id) REFERENCES stock_movements(tenant_id,id);
CREATE FUNCTION job_costs_source_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NEW.source_movement_id IS NOT NULL AND current_user<>'findfix_authz' THEN RAISE EXCEPTION 'COST_SOURCE_FORBIDDEN' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER job_costs_source_guard BEFORE INSERT ON job_costs FOR EACH ROW EXECUTE FUNCTION job_costs_source_guard();
