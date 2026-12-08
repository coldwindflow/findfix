#!/usr/bin/env bash
# SYNTHETIC N0 UAT host install (phase 1, run as root; nothing is started). Own PostgreSQL cluster, own OS users, own credentials, own units; nothing of Core, CWF or AEON is read or changed.
# Usage: sudo bash install-uat.sh <release tarball> <40-hex release sha> <public host> <uat-edge.js> <n0ctl>
set -euo pipefail
TGZ=$1; SHA=$2; H=$3; EDGE_JS=$4; N0CTL=$5
[[ $SHA =~ ^[0-9a-f]{40}$ ]] || { echo "bad sha"; exit 1; }
O=/opt/findfix-n0-uat; E=/etc/findfix-n0-uat; V=/var/lib/findfix-n0-uat; CK=/var/lib/findfix-n0-uat-checkpoint; WM=/var/lib/findfix-n0-uat-worm
[ ! -e $E/state ] || { echo "already installed ($E/state)"; exit 1; }
for p in 5441 3300 3301 3398 3399; do ss -ltn "sport = :$p" | grep -q LISTEN && { echo "port $p in use"; exit 1; } || true; done
export PATH=$O/runtime/node/bin:/usr/sbin:/usr/bin:/sbin:/bin
gen() { openssl rand -hex 32; }
gpw() { openssl rand -hex 16; }

# ---- users (no login, no home)
for u in findfix-n0 findfix-n0-ver findfix-n0-edge; do id -u $u >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin $u; done
install -d -m 0755 $O $O/releases $O/bin
install -d -m 0750 -o root -g root $E
install -d -m 0700 -o findfix-n0 -g findfix-n0 $V $V/exports $CK $WM
install -d -m 0700 -o findfix-n0-edge -g findfix-n0-edge $V/mailbox

# ---- runtime (a private copy of the pinned Node, same major as the existing releases) and the release
[ -d $O/runtime/node ] || { install -d $O/runtime; cp -a /opt/findfix-core-uat/runtime/node-v22.23.5-linux-x64 $O/runtime/node-v22.23.5-linux-x64; ln -sfn node-v22.23.5-linux-x64 $O/runtime/node; }
REL=$O/releases/$SHA
[ ! -e $REL ] || { echo "release exists"; exit 1; }
install -d -m 0755 $REL; tar -xzf "$TGZ" -C $REL; echo $SHA > $REL/BUILD_SHA
cp -a /opt/findfix-core-uat/releases/27dda3060c6df798cde9cfaa0014bdcae72f8575/node_modules $REL/node_modules   # package-lock.json is byte-identical to that release (verified in the candidate diff)
cmp $REL/package-lock.json /opt/findfix-core-uat/releases/27dda3060c6df798cde9cfaa0014bdcae72f8575/package-lock.json
chown -R root:root $REL; ln -sfn $REL $O/current
( cd $REL && node -e 'require("pg");require("express");console.log("deps ok")' )

# ---- dedicated PostgreSQL 18 cluster on 127.0.0.1:5441 (the Core cluster on 5440 is never touched)
pg_lsclusters -h | awk '{print $2}' | grep -qx findfix_n0uat || pg_createcluster 18 findfix_n0uat --port 5441 --start -o max_connections=40 -o shared_buffers=64MB   # listen_addresses stays at the Debian default (localhost only)
systemctl enable postgresql@18-findfix_n0uat >/dev/null 2>&1 || true
for i in $(seq 1 30); do runuser -u postgres -- pg_isready -q -p 5441 && break; sleep 1; done
OWNER_PW=$(gpw); APP_PW=$(gpw); ADM_PW=$(gpw); VER_PW=$(gpw)
runuser -u postgres -- psql -X -q -p 5441 -v ON_ERROR_STOP=1 -c "CREATE ROLE findfix_n0_owner LOGIN SUPERUSER PASSWORD '$OWNER_PW'" -c "CREATE DATABASE findfix_n0_uat OWNER findfix_n0_owner"

# ---- secrets (all different; written only to root/service-readable files)
IDENT=$(cat /proc/sys/kernel/random/uuid)
CTX=$(gen); TRK=$(gen); EDG=$(gen); MBX=$(gen); INB=$(openssl rand -hex 16)
KG=$(mktemp); rm -f $KG; ( cd $REL && node scripts/n0-provision.js ledger-keygen LEDGER01 --out $KG ) >/dev/null
LSIGN=$(grep '^N0_LEDGER_SIGNING_KEYS=' $KG | cut -d= -f2-); LPUB=$(grep -o 'LEDGER01=[0-9a-f]\{64\}' $KG | tail -1 | cut -d= -f2); rm -f $KG
LEDGER_ENV="N0_LEDGER_SIGNING_KEYS=$LSIGN
N0_LEDGER_VERIFY_KEYS=LEDGER01=$LPUB
N0_LEDGER_DIR=$V/ledger
N0_CHECKPOINT_DIR=$CK/checkpoint
N0_LEDGER_MIRROR_DIR=$WM/mirror"
PGH=127.0.0.1:5441/findfix_n0_uat
URL() { echo "postgresql://$1:$2@$PGH"; }
cat > $E/provision.env <<EOT
NODE_ENV=development
N0_PUBLIC_ORIGIN=http://127.0.0.1:3300
N0_LISTEN_PORT=3300
N0_OWNER_DATABASE_URL=$(URL findfix_n0_owner $OWNER_PW)
DATABASE_URL=$(URL findfix_app $APP_PW)
N0_ADMIN_DATABASE_URL=$(URL findfix_n0_admin $ADM_PW)
N0_VERIFIER_DATABASE_URL=$(URL findfix_n0_verifier $VER_PW)
N0_DATABASE_NAME=findfix_n0_uat
N0_IDENTITY_ID=$IDENT
CONTEXT_SIGNING_KEY=$CTX
TRACKING_LINK_KEY=$TRK
$LEDGER_ENV
EOT
chmod 600 $E/provision.env
set -a; . $E/provision.env; set +a
( cd $REL && node scripts/n0-provision.js )                                   # migrations (core + n0_001..n0_005) and the three restricted roles
( cd $REL && runuser -u findfix-n0 -- env PATH="$PATH" node scripts/n0-provision.js ledger-init --confirm-new-ledger )
chattr +a $WM/mirror/erasures.ledger                                          # append-only mirror (ext4)
lsattr $WM/mirror/erasures.ledger

# ---- runtime / verifier / edge / ops configuration
cat > $E/n0.base.env <<EOT
NODE_ENV=production
N0_PUBLIC_ORIGIN=https://$H
N0_LISTEN_PORT=3300
N0_TRUSTED_PROXIES=127.0.0.1
DATABASE_URL=$(URL findfix_app $APP_PW)
N0_DATABASE_NAME=findfix_n0_uat
N0_IDENTITY_ID=$IDENT
CONTEXT_SIGNING_KEY=$CTX
TRACKING_LINK_KEY=$TRK
N0_EDGE_KEY=$EDG
N0_TURNSTILE_HOSTNAME=$H
FINDFIX_OTP_EMAIL_GATEWAY_URL=https://localhost:3398/send
FINDFIX_OTP_EMAIL_API_KEY=$MBX
FINDFIX_OTP_PROVIDER_CONFIRMED=true
N0_VERIFIER_URL=http://127.0.0.1:3301/verify
$LEDGER_ENV
EOT
cat > $E/verifier.env <<EOT
NODE_ENV=production
N0_VERIFIER_DATABASE_URL=$(URL findfix_n0_verifier $VER_PW)
N0_VERIFIER_PORT=3301
N0_DATABASE_NAME=findfix_n0_uat
N0_IDENTITY_ID=$IDENT
N0_LEDGER_VERIFY_KEYS=LEDGER01=$LPUB
N0_LEDGER_DIR=$V/ledger
N0_CHECKPOINT_DIR=$CK/checkpoint
N0_LEDGER_MIRROR_DIR=$WM/mirror
EOT
openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj /CN=localhost -addext subjectAltName=DNS:localhost,IP:127.0.0.1 -keyout $E/mailbox-key.pem -out $E/mailbox-cert.pem 2>/dev/null
cat > $E/edge.env <<EOT
EDGE_KEY=$EDG
MAILBOX_API_KEY=$MBX
INBOX_KEY=$INB
MAILBOX_CERT=$E/mailbox-cert.pem
MAILBOX_KEY_FILE=$E/mailbox-key.pem
MAILBOX_STORE=$V/mailbox/messages.jsonl
PUBLIC_HOST=$H
EOT
cat > $E/ops.base.env <<EOT
NODE_ENV=production
N0_ADMIN_DATABASE_URL=$(URL findfix_n0_admin $ADM_PW)
N0_DATABASE_NAME=findfix_n0_uat
N0_IDENTITY_ID=$IDENT
TRACKING_LINK_KEY=$TRK
N0_VERIFIER_URL=http://127.0.0.1:3301/verify
$LEDGER_ENV
EOT
chmod 640 $E/mailbox-key.pem $E/edge.env $E/n0.base.env $E/verifier.env; chmod 644 $E/mailbox-cert.pem; chmod 600 $E/ops.base.env
chown root:findfix-n0-edge $E/mailbox-key.pem $E/edge.env; chown root:findfix-n0 $E/n0.base.env; chown root:findfix-n0-ver $E/verifier.env
chmod 640 $E/n0.base.env
install -m 0755 "$EDGE_JS" $O/uat-edge.js; install -m 0755 "$N0CTL" $O/bin/n0ctl

# ---- operators (synthetic UAT accounts). Tokens are written once to a root-only file.
umask 077; : > $E/uat-credentials.txt
for spec in "uat-admin ADMIN" "uat-viewer VIEWER"; do set -- $spec; T=$( cd $REL && node scripts/n0-provision.js operator $1 $2 | sed -n 's/.*Token (shown once[^:]*): //p' ); echo "operator $1 role=$2 token=$T" >> $E/uat-credentials.txt; done
echo "inbox_key=$INB" >> $E/uat-credentials.txt
echo "public_host=$H release=$SHA" >> $E/uat-credentials.txt
umask 022
date -u +%FT%TZ > $E/state
echo "PHASE 1 DONE: database, roles, ledger, credentials, release $SHA. Nothing started."
