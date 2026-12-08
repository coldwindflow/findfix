#!/usr/bin/env bash
# Deploy a Core release to the existing Public Beta app (app.findfix.net) — code only: NO migration (the release's migrations/ is identical to the live one), backup first,
# switch the release, restart, smoke; then (once) the synthetic privacy notices and the registration switch of the SYNTHETIC Beta. Usage: sudo bash core-deploy.sh <tarball> <sha>
set -euo pipefail
TGZ=$1; NEW=$2
[[ $NEW =~ ^[0-9a-f]{40}$ ]] || { echo "bad sha"; exit 1; }
O=/opt/findfix-core-uat; E=/etc/findfix-core-uat
export PATH="$O/runtime/node/bin:/usr/sbin:/usr/bin:/sbin:/bin"
PREV=$(basename "$(readlink $O/current)")
q() { runuser -u postgres -- psql -X -At -p 5440 -d findfix_staging_beta -c "$1"; }
COUNTS="SELECT 'users='||(SELECT count(*) FROM users)||' tenants='||(SELECT count(*) FROM tenants)||' memberships='||(SELECT count(*) FROM memberships)||' sessions='||(SELECT count(*) FROM sessions)||' migrations='||(SELECT count(*) FROM schema_migrations)||' waitlist='||(SELECT count(*) FROM waitlist_entries)"
if [ ! -d $O/releases/$NEW ]; then
  install -d -m 0755 $O/releases/$NEW; tar -xzf "$TGZ" -C $O/releases/$NEW
  cmp $O/releases/$NEW/package-lock.json $O/releases/$PREV/package-lock.json   # dependencies unchanged: reuse the verified node_modules
  cp -a $O/releases/$PREV/node_modules $O/releases/$NEW/node_modules
  echo $NEW > $O/releases/$NEW/RELEASE; chown -R root:root $O/releases/$NEW
fi
# the migration set must be identical to the live release (no schema change in this deployment)
diff -rq $O/releases/$PREV/migrations $O/releases/$NEW/migrations && echo "migrations identical: PASS"
PRE=$(q "$COUNTS"); echo "before: $PRE previous=$PREV"
for i in 1 2; do systemctl start findfix-core-uat-backup.service && break || { echo "backup attempt $i failed"; sleep 5; }; done
journalctl -u findfix-core-uat-backup --since "-5 min" -o cat | grep -E "^backup .* complete" | tail -1
ln -sfn $O/releases/$NEW $O/current.new && mv -T $O/current.new $O/current && echo $NEW > $O/RELEASE
systemctl restart findfix-core-uat.service
for i in $(seq 1 60); do c=$(curl -s -m 3 -o /dev/null -w %{http_code} -H "Host: app.findfix.net" http://127.0.0.1:3400/api/ready || true); [ "$c" = 200 ] && break; sleep 0.5; done
echo "current=$(basename $(readlink $O/current)) ready=$c restarts=$(systemctl show -p NRestarts --value findfix-core-uat) tunnel=$(systemctl is-active findfix-core-uat-tunnel)"
[ "$c" = 200 ] || { echo "NOT READY -> rolling back"; ln -sfn $O/releases/$PREV $O/current.new && mv -T $O/current.new $O/current && echo $PREV > $O/RELEASE && systemctl restart findfix-core-uat.service; exit 1; }
POST=$(q "$COUNTS"); echo "after:  $POST"; [ "$PRE" = "$POST" ] && echo "accounts, businesses, data unchanged: PASS" || echo "DATA COUNTS DIFFER: FAIL"
# synthetic privacy notices (once) and the registration switch of the synthetic Beta (owner-only switch, set in the database)
runuser -u postgres -- psql -X -At -p 5440 -d findfix_staging_beta -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
DO $$ DECLARE p text; v int; i uuid; BEGIN
 FOREACH p IN ARRAY ARRAY['WAITLIST_PROCESSING','WAITLIST_MARKETING'] LOOP
  IF NOT EXISTS(SELECT 1 FROM privacy_notices WHERE purpose=p AND status='ACTIVE') THEN
   SELECT COALESCE(max(version),0)+1 INTO v FROM privacy_notices WHERE purpose=p;
   INSERT INTO privacy_notices(purpose,version,body,created_by) VALUES(p,v,
    CASE p WHEN 'WAITLIST_PROCESSING' THEN '[Beta สังเคราะห์] ประกาศความเป็นส่วนตัวสำหรับการทดสอบระบบเท่านั้น ไม่ใช่ข้อความทางกฎหมายจริง ห้ามกรอกข้อมูลจริง ใช้อีเมลรูปแบบ ชื่อ@example.test เท่านั้น ระบบเก็บชื่อ อีเมล จังหวัด และบริการที่เลือกเพื่อทดสอบการลงทะเบียนล่วงหน้า ไม่ส่งอีเมลถึงบุคคลจริง'
     ELSE '[Beta สังเคราะห์] ขอความยินยอมรับข่าวสารสำหรับการทดสอบระบบเท่านั้น ไม่มีการส่งข่าวสารจริง' END, gen_random_uuid()) RETURNING id INTO i;
   UPDATE privacy_notices SET status='ACTIVE',activated_by=gen_random_uuid(),activated_at=now() WHERE id=i;
  END IF;
 END LOOP;
END $$;
SQL
q "UPDATE platform_settings SET value='true' WHERE key='waitlist_collection_active'" >/dev/null
echo "notices active: $(q "SELECT string_agg(purpose||' v'||version,', ') FROM privacy_notices WHERE status='ACTIVE'")  collection switch: $(q "SELECT value FROM platform_settings WHERE key='waitlist_collection_active'")"
echo "errors in last 3 min: $(journalctl -u findfix-core-uat --since -3min -o cat | grep -c '"level":"error"')"
