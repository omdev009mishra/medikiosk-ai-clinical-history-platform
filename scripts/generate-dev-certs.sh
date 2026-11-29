#!/usr/bin/env bash
# ==============================================================================
# MediKiosk Local HTTPS Certificate Generator
# Uses mkcert (recommended) or OpenSSL to create trusted local dev certificates
# ==============================================================================

set -euo pipefail

CERTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/certs"
mkdir -p "${CERTS_DIR}"

KEY_FILE="${CERTS_DIR}/dev-key.pem"
CERT_FILE="${CERTS_DIR}/dev-cert.pem"

echo "=========================================================="
echo "🔒 MediKiosk Local Development HTTPS Certificate Generator"
echo "=========================================================="

if command -v mkcert >/dev/null 2>&1; then
  echo "✅ mkcert detected! Generating locally-trusted development certificate..."
  mkcert -install
  mkcert -key-file "${KEY_FILE}" -cert-file "${CERT_FILE}" "localhost" "127.0.0.1" "::1"
  echo "✅ Certificates created and trusted by local system & browsers:"
  echo "   - Key:  ${KEY_FILE}"
  echo "   - Cert: ${CERT_FILE}"
  echo ""
  echo "Restart MediKiosk to start with HTTPS: https://localhost:3000"
else
  echo "⚠️ mkcert not found on system."
  echo "Generating OpenSSL self-signed certificate as fallback..."
  openssl req -x509 -nodes -days 365 -newkey rsa:2048 \
    -keyout "${KEY_FILE}" \
    -out "${CERT_FILE}" \
    -subj "/C=IN/ST=Delhi/L=New Delhi/O=MediKiosk Hospital/OU=DevSecOps/CN=localhost" \
    -addext "subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1"

  echo "✅ Self-signed certificates created:"
  echo "   - Key:  ${KEY_FILE}"
  echo "   - Cert: ${CERT_FILE}"
  echo ""
  echo "💡 Tip for Chrome with self-signed certificates:"
  echo "   For zero browser warnings, install mkcert via:"
  echo "     macOS:   brew install mkcert"
  echo "     Ubuntu:  sudo apt install mkcert"
  echo "     Windows: choco install mkcert"
  echo "   and re-run this script."
fi
