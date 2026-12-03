#!/usr/bin/env bash
# FINDFIX-SERVER-DEPLOYMENT-001 step 1: READ-ONLY inventory of the existing Founder server before any FindFix change.
# It changes nothing, installs nothing, and prints no secrets: no environment variables, no config file contents, no container env, no keys.
# Run as the login user; with sudo it can also read firewall and container state:  bash server-inspect.sh   (or: sudo bash server-inspect.sh)
set -u
section() { printf '\n===== %s =====\n' "$1"; }
have() { command -v "$1" >/dev/null 2>&1; }
section "host";        hostname; uname -srm; (cat /etc/os-release 2>/dev/null | grep -E '^(PRETTY_NAME|VERSION_ID)='); uptime
section "cpu / memory"; nproc; free -h; (cat /proc/pressure/memory 2>/dev/null | head -1)
section "storage";     df -hT -x tmpfs -x devtmpfs -x overlay -x squashfs 2>/dev/null; lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINT 2>/dev/null | head -30
section "load / top processes (cpu, mem)"; ps -eo pid,user,comm,%cpu,%mem --sort=-%mem | head -15
section "listening sockets (address:port, process name only)"; (ss -ltnpH 2>/dev/null || netstat -ltnp 2>/dev/null) | awk '{print $4, $NF}' | sed -E 's/users:\(\("([^"]+)".*/\1/' | sort -u
section "container runtime"
if have docker; then docker version --format 'docker {{.Server.Version}}' 2>/dev/null; docker ps --format '{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}' 2>/dev/null; docker compose ls 2>/dev/null; docker network ls --format '{{.Name}}\t{{.Driver}}' 2>/dev/null; docker volume ls -q 2>/dev/null | head -40; else echo "docker: not installed"; fi
have podman && podman ps --format '{{.Names}} {{.Image}} {{.Status}}' 2>/dev/null
section "systemd services (running, non-system)"; systemctl list-units --type=service --state=running --no-legend 2>/dev/null | awk '{print $1}' | grep -vE '^(systemd-|dbus|getty|user@|polkit|cron|rsyslog|ssh|udisks|accounts|snapd|multipathd|networkd|ModemManager|unattended|packagekit|serial-getty|irqbalance)'
section "pm2 / node"; have node && node -v; have pm2 && pm2 ls 2>/dev/null | head -30
section "reverse proxy / tls"; for p in nginx caddy traefik haproxy apache2 httpd; do have $p && echo "$p: $(command -v $p)"; done; systemctl is-active nginx caddy traefik apache2 2>/dev/null | paste -sd' '
ls /etc/nginx/sites-enabled /etc/caddy 2>/dev/null
section "cloudflared / tailscale"; have cloudflared && cloudflared --version; systemctl list-units --no-legend 2>/dev/null | grep -i cloudflared | awk '{print $1, $3, $4}'; have tailscale && tailscale status --self=true --peers=false 2>/dev/null | head -2
section "postgresql"; have psql && psql --version; ls /etc/postgresql 2>/dev/null; systemctl list-units --no-legend 2>/dev/null | grep -i postgres | awk '{print $1, $3, $4}'
section "firewall"; (ufw status verbose 2>/dev/null || echo "ufw: n/a or needs sudo"); (nft list ruleset 2>/dev/null | grep -cE 'chain|rule' | sed 's/^/nft lines: /') ; (iptables -S 2>/dev/null | head -20 || true)
section "backups / scheduled jobs (names only)"; ls /etc/cron.d 2>/dev/null; crontab -l 2>/dev/null | sed -E 's/(PASS|TOKEN|KEY|SECRET)[^ ]*/<redacted>/gi' | grep -v '^#' | head -20; systemctl list-timers --no-legend 2>/dev/null | awk '{print $NF}' | head -20
section "users with login shells"; getent passwd | awk -F: '$7 !~ /(nologin|false)$/ {print $1, $6, $7}'
section "deployment directories (names only)"; ls -d /srv/* /opt/* /home/*/apps/* /var/www/* 2>/dev/null | head -40
echo; echo "inventory complete (read-only)"
