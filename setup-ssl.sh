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

# Ensure auto-renewal is configured
if systemctl list-unit-files 2>/dev/null | grep -q "certbot.timer"; then
  echo "Enabling certbot systemd timer..."
  sudo systemctl enable certbot.timer
  sudo systemctl start certbot.timer
  echo "Certbot systemd timer active."
elif [ -f /etc/cron.d/certbot ]; then
  echo "Certbot cron job already present (/etc/cron.d/certbot)."
else
  echo "Adding certbot cron job (runs twice daily)..."
  sudo mkdir -p /etc/cron.d
  echo "0 0,12 * * * root certbot renew --quiet && nginx -s reload" | sudo tee /etc/cron.d/certbot > /dev/null
  sudo chmod 644 /etc/cron.d/certbot
  echo "Cron job added at /etc/cron.d/certbot."
fi

# Verify nginx config
sudo nginx -t

echo "Done! SSL setup finished at: $(date)"
echo "Test renewal with: sudo certbot renew --dry-run"
