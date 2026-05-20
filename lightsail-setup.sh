#!/bin/bash
# ═══════════════════════════════════════════════════════════════════
# FiveM Maestro — AWS Lightsail Auto-Deploy Script
# Run this on a fresh Lightsail Ubuntu 22.04 instance
# Usage: chmod +x deploy.sh && sudo ./deploy.sh
# ═══════════════════════════════════════════════════════════════════

set -e  # exit on any error
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${GREEN}  FiveM Maestro — AWS Lightsail Setup         ${NC}"
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"

# ── Step 1: System update ─────────────────────────────────────────
echo -e "\n${YELLOW}[1/8] Updating system...${NC}"
apt-get update -y && apt-get upgrade -y

# ── Step 2: Install Node.js 20 ────────────────────────────────────
echo -e "\n${YELLOW}[2/8] Installing Node.js 20...${NC}"
curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
apt-get install -y nodejs
node --version && npm --version

# ── Step 3: Install PM2 + Nginx ───────────────────────────────────
echo -e "\n${YELLOW}[3/8] Installing PM2 and Nginx...${NC}"
npm install -g pm2
apt-get install -y nginx

# ── Step 4: Create app directory ─────────────────────────────────
echo -e "\n${YELLOW}[4/8] Setting up app directory...${NC}"
mkdir -p /var/www/fivem-maestro
cd /var/www/fivem-maestro

# If repo exists, pull; otherwise clone
if [ -d ".git" ]; then
  git pull origin main
else
  echo "Place your app files in /var/www/fivem-maestro/"
  echo "Or run: git clone YOUR_REPO_URL ."
fi

# ── Step 5: Create .env if missing ───────────────────────────────
echo -e "\n${YELLOW}[5/8] Configuring environment...${NC}"
if [ ! -f ".env" ]; then
  echo "ANTHROPIC_API_KEY=your-key-here" > .env
  echo "PORT=3000" >> .env
  echo "NODE_ENV=production" >> .env
  echo -e "${RED}⚠ Edit /var/www/fivem-maestro/.env and add your API key!${NC}"
fi

# ── Step 6: Install dependencies ─────────────────────────────────
echo -e "\n${YELLOW}[6/8] Installing Node.js dependencies...${NC}"
npm install --production

# ── Step 7: Configure Nginx reverse proxy ────────────────────────
echo -e "\n${YELLOW}[7/8] Configuring Nginx...${NC}"

# Get domain or IP
echo -e "${YELLOW}Enter your domain name (or press Enter to use IP):${NC}"
read -r DOMAIN
if [ -z "$DOMAIN" ]; then
  DOMAIN=$(curl -s http://checkip.amazonaws.com)
  echo "Using IP: $DOMAIN"
fi

cat > /etc/nginx/sites-available/fivem-maestro << NGINXEOF
server {
    listen 80;
    server_name $DOMAIN;

    # Max upload size for file uploads
    client_max_body_size 10M;

    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_cache_bypass \$http_upgrade;
        proxy_read_timeout 300s;
        proxy_connect_timeout 60s;
    }
}
NGINXEOF

ln -sf /etc/nginx/sites-available/fivem-maestro /etc/nginx/sites-enabled/
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx
systemctl enable nginx

# ── Step 8: Start with PM2 ────────────────────────────────────────
echo -e "\n${YELLOW}[8/8] Starting app with PM2...${NC}"
cd /var/www/fivem-maestro
pm2 delete fivem-maestro 2>/dev/null || true
pm2 start server.js --name fivem-maestro --max-memory-restart 300M
pm2 save
pm2 startup | tail -1 | bash  # auto-start on reboot

# ── SSL (optional, needs domain) ─────────────────────────────────
if [[ "$DOMAIN" != *"."*"."* ]]; then
  echo -e "\n${YELLOW}Installing SSL certificate...${NC}"
  apt-get install -y certbot python3-certbot-nginx
  certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m admin@$DOMAIN || \
    echo -e "${YELLOW}SSL skipped — add a domain first, then run: certbot --nginx -d yourdomain.com${NC}"
fi

# ── Done! ─────────────────────────────────────────────────────────
echo ""
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${GREEN}  ✅ FiveM Maestro is LIVE!                   ${NC}"
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""
echo -e "  🌐 URL:     http://$DOMAIN"
echo -e "  📁 App:     /var/www/fivem-maestro"
echo -e "  🔑 Config:  /var/www/fivem-maestro/.env"
echo ""
echo -e "${YELLOW}NEXT STEPS:${NC}"
echo -e "  1. Edit API key:  nano /var/www/fivem-maestro/.env"
echo -e "  2. Restart app:   pm2 restart fivem-maestro"
echo -e "  3. View logs:     pm2 logs fivem-maestro"
echo -e "  4. Monitor:       pm2 monit"
echo ""
