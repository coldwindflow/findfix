#!/usr/bin/env bash
# SYNTHETIC N0 UAT host (phase 2, run as root): installs the units, assembles the runtime environment from the Turnstile values placed by the Founder, starts everything,
# applies the synthetic privacy notices and opens collection for the synthetic UAT only. Needs /etc/findfix-n0-uat/turnstile.env (N0_TURNSTILE_SECRET, N0_TURNSTILE_SITE_KEY).
set -euo pipefail
O=/opt/findfix-n0-uat; E=/etc/findfix-n0-uat; V=/var/lib/findfix-n0-uat; CK=/var/lib/findfix-n0-uat-checkpoint; WM=/var/lib/findfix-n0-uat-worm
[ -s $E/turnstile.env ] || { echo "turnstile.env missing"; exit 1; }
grep -q '^N0_TURNSTILE_SECRET=' $E/turnstile.env && grep -q '^N0_TURNSTILE_SITE_KEY=' $E/turnstile.env || { echo "turnstile.env incomplete"; exit 1; }
install -m 0640 -o root -g findfix-n0 /dev/null $E/n0.env; cat $E/n0.base.env $E/turnstile.env > $E/n0.env
STRIP="InaccessiblePaths=/etc/findfix-n0-uat /etc/findfix-core-uat /home /root /backup /srv /var/lib/postgresql /opt/findfix-core-uat /opt/cwf-core"
cat > /etc/systemd/system/findfix-n0-uat-verifier.service <<EOT
[Unit]
Description=FindFix N0 UAT independent ledger verifier (read-only view of the ledger, separate account and database credential)
After=network.target postgresql@18-findfix_n0uat.service
Wants=postgresql@18-findfix_n0uat.service
[Service]
User=findfix-n0-ver
EnvironmentFile=$E/verifier.env
WorkingDirectory=$O/current
ExecStart=$O/runtime/node/bin/node server/n0-verifier.js
Restart=on-failure
RestartSec=5
CapabilityBoundingSet=CAP_DAC_READ_SEARCH
AmbientCapabilities=CAP_DAC_READ_SEARCH
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
$STRIP
ReadOnlyPaths=$V $CK $WM
MemoryMax=256M
[Install]
WantedBy=multi-user.target
EOT
cat > /etc/systemd/system/findfix-n0-uat.service <<EOT
[Unit]
Description=FindFix N0 UAT pre-registration edge (synthetic data only)
After=network.target postgresql@18-findfix_n0uat.service findfix-n0-uat-verifier.service
Wants=postgresql@18-findfix_n0uat.service findfix-n0-uat-verifier.service
[Service]
User=findfix-n0
EnvironmentFile=$E/n0.env
Environment=NODE_EXTRA_CA_CERTS=$E/mailbox-cert.pem
WorkingDirectory=$O/current
ExecStart=$O/runtime/node/bin/node server/n0-main.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$V $CK $WM
MemoryMax=512M
[Install]
WantedBy=multi-user.target
EOT
cat > /etc/systemd/system/findfix-n0-uat-edge.service <<EOT
[Unit]
Description=FindFix N0 UAT signing proxy + synthetic mailbox (UAT only)
After=network.target
[Service]
User=findfix-n0-edge
EnvironmentFile=$E/edge.env
ExecStart=$O/runtime/node/bin/node $O/uat-edge.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$V/mailbox
MemoryMax=128M
[Install]
WantedBy=multi-user.target
EOT
systemctl daemon-reload
systemctl enable --now findfix-n0-uat-verifier findfix-n0-uat-edge
sleep 2
systemctl enable --now findfix-n0-uat
for i in $(seq 1 60); do c=$(curl -s -m 3 -o /dev/null -w %{http_code} http://127.0.0.1:3300/healthz || true); [ "$c" = 200 ] && break; sleep 1; done
echo "n0 healthz=$c verifier=$(systemctl is-active findfix-n0-uat-verifier) edge=$(systemctl is-active findfix-n0-uat-edge) n0=$(systemctl is-active findfix-n0-uat)"
[ "$c" = 200 ] || { journalctl -u findfix-n0-uat -n 30 --no-pager -o cat | sed 's/postgresql:\/\/[^ ]*/<db-url>/g'; exit 1; }
# synthetic privacy notices (clearly labelled) and the collection switch for the synthetic UAT; the decision reference is HQ's UAT order
N=$O/notice; install -d $N
cat > $N/processing.txt <<'EOT'
[UAT สังเคราะห์] ประกาศความเป็นส่วนตัวสำหรับการทดสอบระบบเท่านั้น ไม่ใช่ข้อความทางกฎหมายจริง ห้ามกรอกข้อมูลจริง ใช้อีเมลรูปแบบ ชื่อ@example.test เท่านั้น ระบบทดสอบเก็บชื่อ อีเมล จังหวัด และบริการที่เลือก เพื่อทดสอบการลงทะเบียนล่วงหน้า และไม่ส่งอีเมลถึงบุคคลจริง
EOT
cat > $N/marketing.txt <<'EOT'
[UAT สังเคราะห์] ขอความยินยอมรับข่าวสารสำหรับการทดสอบระบบเท่านั้น ไม่มีการส่งข่าวสารจริง
EOT
chmod 755 $N; chmod 644 $N/*.txt
for p in processing:WAITLIST_PROCESSING marketing:WAITLIST_MARKETING; do f=${p%%:*}; purpose=${p##*:}; id=$($O/bin/n0ctl notice-draft $purpose $N/$f.txt | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).id))'); $O/bin/n0ctl notice-activate $id >/dev/null; done
$O/bin/n0ctl collection on --confirm-founder-approval HQ-FF-SYS03-UAT-SYNTHETIC
echo "PHASE 2 DONE"
