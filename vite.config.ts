import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';

// Read certificate files from certs directory relative to project root without hardcoded machine paths
const certDir = path.resolve(__dirname, 'certs');
const certPath = process.env.SSL_CERT_PATH || path.join(certDir, 'dev-cert.pem');
const keyPath = process.env.SSL_KEY_PATH || path.join(certDir, 'dev-key.pem');

let httpsOptions: { key: Buffer; cert: Buffer } | undefined = undefined;
if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
  try {
    httpsOptions = {
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath),
    };
  } catch (err: any) {
    console.warn(`[Vite TLS] ⚠️ Warning reading TLS certificates: ${err?.message}. Falling back to standard HTTP.`);
  }
}

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      https: httpsOptions,
      port: Number(process.env.VITE_PORT) || 5173,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      proxy: {
        '/api': {
          target: process.env.VITE_API_PROXY_TARGET || (httpsOptions ? 'https://localhost:3000' : 'http://localhost:3000'),
          changeOrigin: true,
          secure: false,
          ws: true,
        },
      },
    },
    preview: {
      https: httpsOptions,
      port: Number(process.env.VITE_PREVIEW_PORT) || 4173,
    },
  };
});
