# Oracle Cloud Always-Free ARM64 Setup Guide (Unlimited \$0/Month LiveKit SFU)

Deploy your own unlimited open-source LiveKit SFU + TURN/TLS 443 server on Oracle Cloud's **Always Free `VM.Standard.A1.Flex`** (4 Ampere ARM64 OCPUs, 24 GB RAM, **10 TB/month free outbound bandwidth**). **Zero code changes** are required in Collab!

## 1. Provision Your Free Oracle Cloud VM
1. In Oracle Cloud Console → **Compute → Instances → Create Instance**.
2. Image: **Ubuntu 24.04 Minimal (aarch64)**.
3. Shape: **Ampere `VM.Standard.A1.Flex`** → set **4 OCPUs** and **24 GB RAM** (Always Free eligible).
4. Assign a public IPv4 address and save your SSH key.

## 2. Open OCI VCN Security List Ingress Rules
In **Networking → Virtual Cloud Networks → Your VCN → Security Lists → Default Security List → Add Ingress Rules** (`0.0.0.0/0`):
- **TCP `443`** — WSS / HTTPS / TURN-TLS (bypasses strict college/corporate firewalls)
- **TCP `7880`** — LiveKit signaling (or reverse proxy)
- **TCP `7881`** — WebRTC ICE over TCP fallback
- **UDP `3478`** — TURN/STUN UDP
- **UDP `50000–60000`** — WebRTC media streams

Also open them inside Ubuntu's firewall:
```bash
sudo iptables -I INPUT -p tcp -m multiport --dports 80,443,7880,7881 -j ACCEPT
sudo iptables -I INPUT -p udp --dport 3478 -j ACCEPT
sudo iptables -I INPUT -p udp --dport 50000:60000 -j ACCEPT
sudo netfilter-persistent save
```

## 3. Install Docker, Generate Keys & Launch LiveKit
```bash
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER && newgrp docker

# Generate strong API key + secret
docker run --rm livekit/generate --local
```
Copy `infra/livekit/livekit.yaml` and `infra/livekit/docker-compose.yml` to `/opt/collab-livekit/`, paste your generated key/secret into `livekit.yaml`, and start:
```bash
cd /opt/collab-livekit
docker compose up -d
docker compose logs -f livekit
```

## 4. Point Collab to Your Unlimited Server (Zero Code Changes!)
From your local `apps/worker` directory, update the 3 encrypted Cloudflare Worker secrets:
```powershell
npx wrangler secret put LIVEKIT_URL        # wss://livekit.yourdomain.com
npx wrangler secret put LIVEKIT_API_KEY    # your generated key
npx wrangler secret put LIVEKIT_API_SECRET # your generated secret
```
That's it — Collab immediately switches to your unlimited ARM64 LiveKit SFU with 10 TB/month free bandwidth!
