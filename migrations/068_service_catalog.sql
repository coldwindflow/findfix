-- FF-V2-PX-001-R5: the platform service catalogue covers every service type of the Founder's product direction (the 18 types of
-- server/preregistration-catalog.js, the platform taxonomy keys of public/service-taxonomy.js), so a customer can find, choose and request
-- each of them whether or not a provider offers it yet. Reference data only, idempotent and non-destructive:
--   * a type is added only when no category with that key exists (code = key, or "<single-word prefix>-<key>" such as beta-aircon);
--   * existing categories are never renamed, re-activated or deactivated (that stays the platform admin's decision);
--   * nothing about providers, prices, availability or reviews is created: a new category has no provider until one offers it.
-- Keep the exact inserted identities for rollback. The runtime role cannot edit this record.
CREATE TABLE authz.service_catalog_068_insertions (category_id uuid PRIMARY KEY);
REVOKE ALL ON authz.service_catalog_068_insertions FROM PUBLIC,findfix_app;

WITH inserted AS (
INSERT INTO public.service_categories(code,name)
SELECT v.code, v.name
FROM (VALUES
 ('aircon','แอร์ ติดตั้ง ล้าง ซ่อม'), ('plumbing','ประปาและสุขภัณฑ์'), ('electrical','ไฟฟ้าในบ้าน'), ('cleaning','ทำความสะอาด'),
 ('appliance','ซ่อมเครื่องใช้ไฟฟ้า'), ('repair','ซ่อมแซมทั่วไป'), ('handyman','ช่างทั่วไป'), ('painting','ทาสีและตกแต่ง'),
 ('carpentry','งานไม้และเฟอร์นิเจอร์'), ('doors-locks','ประตู หน้าต่าง และกุญแจ'), ('roofing','หลังคาและกันซึม'), ('renovation','ต่อเติมและรีโนเวท'),
 ('pest','กำจัดปลวกและแมลง'), ('garden','สวนและต้นไม้'), ('security','กล้องวงจรปิดและระบบรักษาความปลอดภัย'), ('smart-home','อินเทอร์เน็ตและสมาร์ทโฮม'),
 ('moving','ขนย้ายและประกอบติดตั้ง'), ('inspection','ตรวจเช็กและประเมินงาน')
) AS v(code,name)
WHERE NOT EXISTS (SELECT 1 FROM public.service_categories c WHERE c.code = v.code OR c.code ~ ('^[a-z0-9]+-' || v.code || '$'))
ON CONFLICT (code) DO NOTHING
RETURNING id
)
INSERT INTO authz.service_catalog_068_insertions(category_id) SELECT id FROM inserted;
