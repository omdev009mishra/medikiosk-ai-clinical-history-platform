import 'dotenv/config';
import express from 'express';
import http from 'http';
import https from 'https';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import dotenv from 'dotenv';
import { WebSocketServer } from 'ws';
import { apiRouter } from './server/routes/api';
import { liveVoiceSessionManager } from './server/services/liveVoiceSession';
import { clinicalStore } from './server/db/store';
import { dbClient } from './server/db/dbClient';
import { initializeClinicalAuditTrail } from './server/services/clinicalAuditService';
import { hybridSyncService } from './server/services/syncService';
import { authService } from './server/services/authService';
import { extractToken } from './server/middleware/authMiddleware';
import { logger } from './server/utils/logger';

dotenv.config();

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;
  const DEPLOYMENT_MODE = process.env.DEPLOYMENT_MODE || 'LOCAL_HOSPITAL';
  const IS_PROD = process.env.NODE_ENV === 'production';
  const IS_CLOUD = DEPLOYMENT_MODE === 'CLOUD' || DEPLOYMENT_MODE === 'CENTRAL_CLOUD' || process.env.RENDER === 'true';

  // Initialize database persistence before accepting traffic (fail loudly if required PostgreSQL is unavailable)
  await clinicalStore.initializePersistence();
  await initializeClinicalAuditTrail();
  await hybridSyncService.initializeFromPostgres();

  // Check for local HTTPS / TLS certificates (never in managed cloud TLS-terminating environments)
  let httpsOptions: { key: Buffer; cert: Buffer } | null = null;
  const certKeyPath = process.env.SSL_KEY_PATH || path.join(process.cwd(), 'certs', 'dev-key.pem');
  const certPath = process.env.SSL_CERT_PATH || path.join(process.cwd(), 'certs', 'dev-cert.pem');

  if (!IS_CLOUD && fs.existsSync(certKeyPath) && fs.existsSync(certPath)) {
    try {
      httpsOptions = {
        key: fs.readFileSync(certKeyPath),
        cert: fs.readFileSync(certPath),
      };
      console.log(`[MediKiosk TLS] ✅ Loaded local HTTPS certificates from:`);
      console.log(`   - Key:  ${certKeyPath}`);
      console.log(`   - Cert: ${certPath}`);
    } catch (e: any) {
      console.warn(`[MediKiosk TLS] ⚠️ Warning reading TLS certificates: ${e.message}. Falling back to standard HTTP.`);
    }
  }

  // Create HTTPS server if certs exist, otherwise standard HTTP
  const server = httpsOptions ? https.createServer(httpsOptions, app) : http.createServer(app);

  // Trust Cloudflare and reverse-proxy X-Forwarded-* headers
  app.set('trust proxy', 1);

  // Allowed Origins Configuration
  const defaultAllowedOrigins = [
    'https://medikioskai.online',
    'https://www.medikioskai.online',
    'https://medikiosk-ai-clinical-history-platform.vercel.app',
    'http://localhost:3000',
    'https://localhost:3000',
    'http://localhost:5173',
    'https://localhost:5173',
    'http://127.0.0.1:3000',
    'https://127.0.0.1:3000',
    'http://127.0.0.1:5173',
    'https://127.0.0.1:5173',
  ];
  const envOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const customDomain = (process.env.CUSTOM_DOMAIN || '').trim();
  if (customDomain) {
    envOrigins.push(`https://${customDomain}`, `https://www.${customDomain}`);
  }
  const renderUrl = (process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
  if (renderUrl) {
    envOrigins.push(renderUrl);
  }
  const allowedOriginsSet = new Set([...defaultAllowedOrigins, ...envOrigins]);

  const isOriginPermitted = (origin: string): boolean => {
    if (allowedOriginsSet.has(origin)) return true;
    if (DEPLOYMENT_MODE === 'LOCAL_HOSPITAL' || !IS_PROD) return true;
    // Allow Vercel preview and production deployments
    if (/^https:\/\/([a-z0-9-]+\.)?vercel\.app$/.test(origin)) return true;
    // Allow Render Web Service origins when staging/testing on onrender.com
    if (/^https:\/\/[a-z0-9-]+\.onrender\.com$/.test(origin)) return true;
    // Allow private hospital LAN networks in local mode
    if (/^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+)(:\d+)?$/.test(origin)) {
      return true;
    }
    return false;
  };

  // Enforce HTTPS redirect in Cloud production mode (exempting internal health probes)
  if (IS_PROD && DEPLOYMENT_MODE === 'CLOUD') {
    app.use((req, res, next) => {
      if (req.path === '/health' || req.path === '/ready' || req.path === '/api/health' || req.path === '/api/ready') {
        return next();
      }
      const host = req.headers.host || '';
      if (host.startsWith('localhost') || host.startsWith('127.0.0.1')) {
        return next();
      }
      const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
      if (!isHttps) {
        return res.redirect(301, `https://${host}${req.url}`);
      }
      next();
    });
  }

  // Request ID and structured tracing middleware
  app.use((req, res, next) => {
    const requestId = (req.headers['x-request-id'] as string) || `req_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    res.setHeader('X-Request-Id', requestId);
    (req as any).id = requestId;
    next();
  });

  // JSON & URL-encoded body parser with limit for document scans
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));

  // Security Headers, CORS and CSP
  app.use((req, res, next) => {
    // Standard Security Headers
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(), payment=()');

    // Strict Content-Security-Policy (CSP) that supports WebSockets, audio blobs, and fonts
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; media-src 'self' data: blob:; connect-src 'self' ws: wss: https: http:; frame-ancestors 'none'; base-uri 'self'; form-action 'self';"
    );

    // HSTS: Only when over HTTPS to avoid local HTTP lockouts
    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https' || !!httpsOptions;
    if (isHttps) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    }

    // CORS Handling
    const origin = req.headers.origin;
    if (origin && isOriginPermitted(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
    } else if (origin) {
      // Reject disallowed origin
      return res.status(403).json({ success: false, error: { message: 'CORS: Origin is not permitted.' } });
    }

    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-Request-Id, Idempotency-Key, Cookie, X-Access-Token, X-Sync-Secret'
    );

    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    next();
  });

  // Root-level health check redirects for ALB, Cloudflare, Docker probes
  app.get('/health', (req, res) => {
    res.redirect(307, '/api/health');
  });
  app.get('/ready', (req, res) => {
    res.redirect(307, '/api/ready');
  });

  // API routes MUST be mounted first
  app.use('/api', apiRouter);

  // Explicit JSON 404 for unmatched /api/* routes (never fall through to SPA index.html)
  app.use('/api', (req, res) => {
    res.status(404).json({
      success: false,
      error: {
        code: 'API_ROUTE_NOT_FOUND',
        message: `API endpoint ${req.method} ${req.originalUrl} not found.`,
      },
    });
  });

  // Global JSON error handler for API & body-parser errors (prevents HTML error fallback)
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      return next(err);
    }
    const statusCode = Number(err?.status || err?.statusCode) || 500;
    const isApi = req.path.startsWith('/api') || req.originalUrl.startsWith('/api') || req.accepts('json');
    if (isApi) {
      return res.status(statusCode).json({
        success: false,
        error: {
          code: err?.code || 'SERVER_ERROR',
          message: err?.message || 'Internal server error.',
        },
      });
    }
    res.status(statusCode).type('text/plain').send(err?.message || 'Internal Server Error');
  });

  // Mount WebSocket server for Gemini Live full-duplex voice streaming
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    try {
      // 1. Cross-Site WebSocket Hijacking (CSWSH) Origin Validation
      const origin = request.headers.origin;
      if (origin && !isOriginPermitted(origin)) {
        console.warn(`[WebSocket Security] Blocked connection from unauthorized origin: ${origin}`);
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      const host = request.headers.host || 'localhost';
      const isHttps = request.headers['x-forwarded-proto'] === 'https' || (request.socket as any).encrypted || !!httpsOptions;
      const protocol = isHttps ? 'https' : 'http';
      const url = new URL(request.url || '', `${protocol}://${host}`);

      if (url.pathname === '/api/live-voice') {
        // 2. Validate encounterId parameter exists
        const encounterId = url.searchParams.get('encounterId');
        if (!encounterId) {
          console.warn('[WebSocket Security] Rejected connection missing encounterId parameter');
          socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
          socket.destroy();
          return;
        }

        // 3. Verify encounter exists in store
        const encounter = clinicalStore.getEncounter(encounterId);
        if (!encounter) {
          console.warn(`[WebSocket Security] Rejected connection for invalid encounterId: ${encounterId}`);
          socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
          socket.destroy();
          return;
        }

        // 4. Verify session token (cookie or ?token= query param) and encounter ownership
        const wsToken = url.searchParams.get('token')?.trim() || extractToken(request as any);
        if (!wsToken) {
          console.warn(`[WebSocket Security] Rejected unauthenticated WS connection for ${encounterId}`);
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        const wsPayload = authService.verifyToken(wsToken);
        if (!wsPayload) {
          console.warn(`[WebSocket Security] Rejected invalid WS token for ${encounterId}`);
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        const isStaff = wsPayload.role === 'DOCTOR' || wsPayload.role === 'ADMIN' || wsPayload.role === 'KIOSK_OPERATOR';
        const isOwningPatient =
          wsPayload.role === 'PATIENT' &&
          (wsPayload.encounterId === encounterId || wsPayload.patientId === encounter.patientId);
        if (!isStaff && !isOwningPatient) {
          console.warn(`[WebSocket Security] Rejected unauthorized WS access to ${encounterId}`);
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }

        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
      }
      // Note: If not /api/live-voice, leave socket intact so Vite HMR can handle it
    } catch (err) {
      console.error('[WebSocket Upgrade Error]:', err);
    }
  });

  wss.on('connection', (ws, request) => {
    liveVoiceSessionManager.handleConnection(ws, request);
  });

  // Expose audio comparison samples
  const audioSamplesPath = path.join(process.cwd(), 'public', 'audio-samples');
  app.use('/audio-samples', express.static(audioSamplesPath));

  // Vite middleware in development or static serve in production
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: { server } },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const isTlsActive = !!httpsOptions;
  const displayProtocol = isTlsActive ? 'https' : 'http';
  const displayWsProtocol = isTlsActive ? 'wss' : 'ws';

  server.listen(PORT, '0.0.0.0', () => {
    logger.info(`MediKiosk Server online`, {
      port: PORT,
      mode: DEPLOYMENT_MODE,
      nodeEnv: process.env.NODE_ENV || 'development',
      tls: isTlsActive,
    });
    console.log(`================================================================`);
    console.log(`🔒 [MediKiosk Server] Mode: ${DEPLOYMENT_MODE} | Listening on 0.0.0.0:${PORT}`);
    console.log(`🌐 [Browser Access]  👉 ${displayProtocol}://localhost:${PORT}`);
    console.log(`🎙️  [Live Voice WS]   👉 ${displayWsProtocol}://localhost:${PORT}/api/live-voice`);
    console.log(`----------------------------------------------------------------`);
    if (isTlsActive) {
      console.log(`✅ [TLS Active] Running with local HTTPS certificate.`);
    } else {
      console.log(`💡 [Secure Context Note]:`);
      console.log(`   - In Chrome, ALWAYS navigate to: http://localhost:${PORT}`);
      console.log(`   - 'localhost' is automatically treated as a W3C Secure Context.`);
      console.log(`   - Do NOT use 'http://0.0.0.0:${PORT}' in Chrome; 0.0.0.0 is an all-interfaces`);
      console.log(`     bind address that triggers Chrome's 'Not Secure' badge.`);
      console.log(`   - To enable trusted local HTTPS, run: npm run certs`);
    }
    console.log(`================================================================`);
  });

  // Graceful shutdown handling
  const shutdown = () => {
    console.log('[MediKiosk Server] Shutting down gracefully...');
    wss.close();
    server.close(async () => {
      await dbClient.close().catch(() => {});
      console.log('[MediKiosk Server] Closed all connections.');
      process.exit(0);
    });
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('[MediKiosk Server Fatal Error]:', err);
  process.exit(1);
});
