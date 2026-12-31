#!/usr/bin/env bash
# 1-Command Bootstrap for Collab Oracle Cloud Always-Free ARM64 (LiveKit + Garage S3 + Caddy)
set -euo pipefail

BUCKET="collab-media"
ORIGIN="${1:-https://collab.mukeshgv-1927.workers.dev}"

echo "1) Creating /data/garage directories on 200 GB SSD..."
sudo mkdir -p /data/garage/meta /data/garage/data

if grep -q "REPLACE_WITH_64_HEX_CHARS" garage.toml; then
  SECRET=$(openssl rand -hex 32)
  sed -i "s/REPLACE_WITH_64_HEX_CHARS_FROM_OPENSSL_RAND_HEX_32/${SECRET}/" garage.toml
  echo "   Generated rpc_secret in garage.toml"
fi

echo "2) Starting LiveKit + Garage S3 + Caddy + Redis..."
docker compose up -d
sleep 3

echo "3) Assigning single-node Garage layout (180G capacity)..."
NODE_ID=$(docker exec collab-garage /garage status | awk '/^[0-9a-f]{16}/ {print $1; exit}')
docker exec collab-garage /garage layout assign -z oci-arm -c 180G "$NODE_ID"
docker exec collab-garage /garage layout apply --version 1 || true

echo "4) Creating bucket '${BUCKET}' and Collab S3 credentials..."
docker exec collab-garage /garage bucket create "${BUCKET}" || true
KEY_OUT=$(docker exec collab-garage /garage key create collab-worker-key)
echo "$KEY_OUT"
docker exec collab-garage /garage bucket allow --read --write --owner "${BUCKET}" --key collab-worker-key

echo ""
echo "5) Next: Apply CORS to '${BUCKET}' for direct browser presigned uploads from ${ORIGIN}:"
cat <<EOF > /tmp/collab-cors.json
{
  "CORSRules": [
    {
      "AllowedHeaders": ["*"],
      "AllowedMethods": ["GET", "PUT", "DELETE", "HEAD"],
      "AllowedOrigins": ["${ORIGIN}", "http://localhost:5173"],
      "ExposeHeaders": ["ETag", "Content-Length", "Content-Range"],
      "MaxAgeSeconds": 3600
    }
  ]
}
EOF
echo "   Saved /tmp/collab-cors.json — run:"
echo "   AWS_ENDPOINT_URL=http://127.0.0.1:3900 AWS_DEFAULT_REGION=garage AWS_ACCESS_KEY_ID=<KEY_ID> AWS_SECRET_ACCESS_KEY=<SECRET> aws s3api put-bucket-cors --bucket ${BUCKET} --cors-configuration file:///tmp/collab-cors.json"
echo ""
echo "6) Set these Cloudflare Worker secrets (from apps/worker):"
echo "   npx wrangler secret put LIVEKIT_URL"
echo "   npx wrangler secret put LIVEKIT_API_KEY"
echo "   npx wrangler secret put LIVEKIT_API_SECRET"
echo "   npx wrangler secret put ORACLE_S3_ENDPOINT   # https://s3.yourdomain.com"
echo "   npx wrangler secret put ORACLE_S3_BUCKET     # collab-media"
echo "   npx wrangler secret put ORACLE_S3_REGION     # garage"
echo "   npx wrangler secret put ORACLE_S3_ACCESS_KEY"
echo "   npx wrangler secret put ORACLE_S3_SECRET_KEY"
