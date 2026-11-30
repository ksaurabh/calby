#!/bin/bash
set -e

DOMAIN="cal.airmdr.net"

echo "SSL setup started at: $(date)"

# Install certbot if not present
if ! command -v certbot &> /dev/null; then
  echo "Installing certbot..."
  sudo apt-get update -q
  sudo apt-get install -y certbot python3-certbot-nginx
fi

# Obtain or renew certificate
if sudo certbot certificates 2>/dev/null | grep -q "$DOMAIN"; then
  echo "Certificate exists, forcing renewal..."
  sudo certbot renew --force-renewal
else
  echo "Obtaining new certificate for $DOMAIN..."
  sudo certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m kumar@airmdr.com
fi

# Ensure systemd timer is enabled (Ubuntu 20.04+)
if systemctl list-timers 2>/dev/null | grep -q certbot; then
  echo "Certbot systemd timer already active."
else
  echo "Enabling certbot systemd timer..."
  sudo systemctl enable certbot.timer
  sudo systemctl start certbot.timer
fi

# Verify nginx config
sudo nginx -t

echo "Done! SSL setup finished at: $(date)"
echo "Test renewal with: sudo certbot renew --dry-run"
