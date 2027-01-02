# Complete Step-by-Step Oracle Cloud Always-Free ARM64 Setup Guide (\$0.00/Month Forever)

Runs **LiveKit SFU (Voice + HD Screen Share) + Garage S3 (200 GB SSD Media Store) + Caddy Auto-HTTPS + Redis** on Oracle Cloud's Always Free `VM.Standard.A1.Flex` (**2 ARM64 OCPUs, 12 GB RAM, 200 GB SSD, 10 TB/month free outbound bandwidth**).

---

## Step 1: Create Your Free Oracle Cloud Account (\$0 Lock)
1. Sign up at `https://cloud.oracle.com`.
2. Complete card verification (temporary ~\$1 hold, automatically refunded).
3. **Stay on the Free Tier** — do **NOT** click "Upgrade to Paid" if you want a 100% hard \$0 lock.
4. Set a safety alert: **Billing & Cost Management → Budgets → Create Budget** → `\$1`, Alert at `50%`.
5. *(Optional bank lock)* Once verification clears, disable International E-Commerce on your card in your bank app.

---

## Step 2: Create Your Free ARM64 VM (`2 OCPUs / 12 GB RAM / 200 GB SSD`)
1. Go to **Compute → Instances → Create Instance**.
2. **Name:** `collab-media-arm`
3. **Image:** Click *Change Image* → **Ubuntu → Canonical Ubuntu 24.04 Minimal aarch64**.
4. **Shape:** Click *Change Shape* → **Ampere → `VM.Standard.A1.Flex`** *(must say **Always Free-eligible**)*:
   - **OCPUs:** `2`
   - **Memory (GB):** `12`
5. **Networking:** Ensure **Assign a public IPv4 address** is checked.
6. **SSH Keys:** Click **Save Private Key** (save it safely as `oracle-collab.key` on your PC).
7. **Boot Volume:** Check *Specify a custom boot volume size* → enter **`200`** GB (Always Free limit).
8. Click **Create** and wait ~60 seconds. Copy the **Public IP Address**.

---

## Step 3: Open Oracle Cloud Firewall Ports (VCN Security List)
1. On your Instance page, click the **Subnet** link → click **Default Security List** → **Add Ingress Rules**.
2. Add these rules with **Source CIDR `0.0.0.0/0`**:
   - **TCP** Destination Ports: `80`, `443`, `7880`, `7881`
   - **UDP** Destination Ports: `3478`, `50000-60000`

---

## Step 4: Point 2 Subdomains in Cloudflare DNS (Grey Cloud / DNS Only)
In your Cloudflare DNS dashboard for your domain (e.g. `yourdomain.com`), add two `A` records with **Proxy status = DNS Only (Grey Cloud)**:
- `livekit.yourdomain.com` → `<Oracle Public IP>`
- `s3.yourdomain.com` → `<Oracle Public IP>`

---

## Step 5: Connect via SSH & Install Docker + Firewall Rules
From Windows PowerShell:
```powershell
ssh -i "C:\path\to\oracle-collab.key" ubuntu@<Oracle-Public-IP>
```
Run inside the Oracle Ubuntu VM:
```bash
sudo iptables -I INPUT -p tcp -m multiport --dports 80,443,7880,7881 -j ACCEPT
sudo iptables -I INPUT -p udp --dport 3478 -j ACCEPT
sudo iptables -I INPUT -p udp --dport 50000:60000 -j ACCEPT
sudo apt-get update && sudo apt-get install -y iptables-persistent awscli
sudo netfilter-persistent save

curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER && newgrp docker

sudo mkdir -p /opt/collab-livekit
sudo chown $USER:$USER /opt/collab-livekit
```

---

## Step 6: Upload Our 5 Config Files & Launch Everything
From Windows PowerShell (in `c:\Users\Mukesh\Desktop\Study`):
```powershell
scp -i "C:\path\to\oracle-collab.key" infra/livekit/docker-compose.yml infra/livekit/livekit.yaml infra/livekit/garage.toml infra/livekit/Caddyfile infra/livekit/init-oracle.sh ubuntu@<Oracle-Public-IP>:/opt/collab-livekit/
```
Back inside your Oracle VM SSH session:
```bash
cd /opt/collab-livekit

# 1. Replace yourdomain.com with your real domain in Caddyfile
nano Caddyfile

# 2. Generate LiveKit API Key + Secret and paste into livekit.yaml under `keys:`
docker run --rm livekit/generate --local
nano livekit.yaml

# 3. Launch LiveKit + Garage S3 (200 GB) + Caddy Auto-HTTPS + Redis!
bash init-oracle.sh https://collab.mukeshgv-1927.workers.dev
```
Copy and run the single `aws s3api put-bucket-cors ...` command printed at the end of `init-oracle.sh` so browser direct uploads work!

---

## Step 7: Connect Collab on Cloudflare to Your Oracle Server (Zero Code Changes!)
From Windows PowerShell in `c:\Users\Mukesh\Desktop\Study\apps\worker`:
```powershell
npx wrangler secret put LIVEKIT_URL          # wss://livekit.yourdomain.com
npx wrangler secret put LIVEKIT_API_KEY      # from livekit.yaml
npx wrangler secret put LIVEKIT_API_SECRET   # from livekit.yaml
npx wrangler secret put ORACLE_S3_ENDPOINT   # https://s3.yourdomain.com
npx wrangler secret put ORACLE_S3_BUCKET     # collab-media
npx wrangler secret put ORACLE_S3_REGION     # garage
npx wrangler secret put ORACLE_S3_ACCESS_KEY # from init-oracle.sh output
npx wrangler secret put ORACLE_S3_SECRET_KEY # from init-oracle.sh output
```

Done! Your Collab website stays on Cloudflare, while **live voice calls, HD screen sharing, and 200 GB auto-clearing media storage** run on your free Oracle Cloud ARM64 server forever!
