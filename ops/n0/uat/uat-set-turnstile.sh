#!/usr/bin/env bash
# Run by the Founder on the deploy PC (Git Bash) after creating the Cloudflare Turnstile widget for register-uat.findfix.net.
# The secret is typed at a hidden prompt, goes straight over the existing SSH key to a root-only file on the UAT host and is never written to this PC, a log or the chat.
# Then it runs phase 2 (units, start, synthetic notices, collection on for the synthetic UAT).
set -euo pipefail
KEY=${FINDFIX_SSH_KEY:-$HOME/.ssh/findfix_server_ed25519}
SSH="ssh -i $KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes findfixops@100.108.136.27"
read -r -p "Turnstile SITE KEY (public, starts with 0x4): " SITE
read -r -s -p "Turnstile SECRET KEY (hidden): " SECRET; echo
[[ $SITE =~ ^[A-Za-z0-9_-]{8,100}$ ]] || { echo "site key looks wrong"; exit 1; }
[[ $SECRET =~ ^[A-Za-z0-9_.-]{20,200}$ ]] || { echo "secret key looks wrong"; exit 1; }
printf 'N0_TURNSTILE_SITE_KEY=%s\nN0_TURNSTILE_SECRET=%s\n' "$SITE" "$SECRET" | $SSH 'sudo install -m 0600 -o root -g root /dev/stdin /etc/findfix-n0-uat/turnstile.env'
unset SECRET
$SSH 'sudo bash /var/tmp/start-uat.sh 2>&1 | sed "s/postgresql:\/\/[^ ]*/<db-url>/g" | tail -25' </dev/null
