# Open-Source LiveKit SFU Setup for Collab

Collab uses **LiveKit** (`livekit/livekit`, Apache 2.0) as its primary SFU for **HD Selective Voice** and **Adaptive VP8 Simulcast Screen Sharing**, with automatic fallback to **Join-First Listen-Only P2P WebRTC** whenever `LIVEKIT_URL` is not configured.

---

## Option 1 — Local Windows Dev (Zero Docker, Zero Account, 1 Command)

Run from the repository root in PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-local-livekit.ps1
```

This downloads the official open-source `livekit-server.exe` Windows release into `.local/livekit/`, auto-creates `apps/worker/.dev.vars` (`ws://127.0.0.1:7880`, `devkey` / `secret`), and starts your local SFU immediately.

---

## Option 2 — Unlimited Self-Hosted Production (`₹0` Oracle Cloud Always-Free 10 TB/mo or Any VPS)

1. Provision an Ubuntu VM (e.g. **Oracle Cloud Always-Free** `VM.Standard.A1.Flex` 4 ARM OCPUs / 24 GB RAM / 10 TB/mo free egress, or a Hetzner VPS with 20 TB/mo).
2. Open firewall ports:
   - `80/tcp` & `443/tcp` (Auto-TLS WebSocket signaling via Caddy)
   - `7881/tcp` (WebRTC over TCP firewall fallback)
   - `50000-50200/udp` (WebRTC media streams)
3. Point a DNS `A` record (e.g. `rtc.yourdomain.com`, Cloudflare **DNS Only / Grey Cloud**) to your VM's public IP.
4. Copy `infra/livekit/` to your VM, set strong keys in `livekit.yaml`, and start:
   ```bash
   LIVEKIT_DOMAIN=rtc.yourdomain.com docker compose up -d
   ```
5. Connect your Cloudflare Worker (`collab`):
   ```powershell
   npx wrangler secret put LIVEKIT_URL --name collab          # wss://rtc.yourdomain.com
   npx wrangler secret put LIVEKIT_API_KEY --name collab      # your key from livekit.yaml
   npx wrangler secret put LIVEKIT_API_SECRET --name collab   # your secret from livekit.yaml
   ```

---

## Option 3 — Instant Zero-Card Managed Setup (LiveKit Cloud Free "Build" Plan)

LiveKit Cloud's **Build** plan is `$0/month` with **no credit card required** (hard cap, never auto-bills):

1. Sign in with GitHub or Google at `https://cloud.livekit.io`.
2. Copy your project's **WebSocket URL** (`wss://...livekit.cloud`), **API Key**, and **API Secret**.
3. Save them to your Cloudflare Worker:
   ```powershell
   npx wrangler secret put LIVEKIT_URL --name collab
   npx wrangler secret put LIVEKIT_API_KEY --name collab
   npx wrangler secret put LIVEKIT_API_SECRET --name collab
   ```
