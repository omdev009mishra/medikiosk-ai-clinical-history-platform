import crypto from 'crypto';
import { userRepository, AppUser } from '../db/repositories/userRepository';

export interface AuthTokenPayload {
  userId: string;
  email: string;
  name: string;
  role: 'PATIENT' | 'KIOSK_OPERATOR' | 'DOCTOR' | 'ADMIN';
  sessionId?: string;
  patientId?: string;
  encounterId?: string;
}

interface DecodedToken extends AuthTokenPayload {
  jti: string;
  iat: number;
  exp: number;
}

// Read persistent session secret (required in production / managed cloud deployments)
let serverSessionSecret = (process.env.SESSION_SECRET || process.env.JWT_SECRET || '').trim();
const isCloudOrProd =
  process.env.NODE_ENV === 'production' ||
  process.env.DEPLOYMENT_MODE === 'CLOUD' ||
  process.env.DEPLOYMENT_MODE === 'CENTRAL_CLOUD' ||
  process.env.RENDER === 'true';

if (!serverSessionSecret || serverSessionSecret.length < 16) {
  if (isCloudOrProd) {
    throw new Error(
      '[SECURITY FATAL] SESSION_SECRET (or JWT_SECRET) must be configured with at least 16 characters in production/cloud deployments.'
    );
  }
  serverSessionSecret = crypto.randomBytes(32).toString('hex');
}

// Rate limiting state for brute force protection: IP/Key -> { count, firstAttempt, lockedUntil }
const loginAttemptMap = new Map<string, { count: number; firstAttempt: number; lockedUntil?: number }>();
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Authentication Service (Hardened DevSecOps Phase)
 * - Cryptographic HMAC-SHA256 Signed Session Tokens
 * - PBKDF2 Password / PIN Hashing with Salt
 * - IP-based Login Rate Limiting & Brute Force Lockout
 * - Token Revocation List
 */
export const authService = {
  /**
   * Hashes a password or clinical PIN using PBKDF2 with SHA-256 and a random salt
   */
  hashPassword(password: string): string {
    const salt = crypto.randomBytes(16).toString('hex');
    const iterations = 100000;
    const hash = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256').toString('hex');
    return `pbkdf2:${iterations}:${salt}:${hash}`;
  },

  /**
   * Verifies a password or clinical PIN attempt against stored hash
   */
  verifyPassword(attempt: string, storedHash: string): boolean {
    if (!attempt || !storedHash) return false;

    // Standard PBKDF2 format
    if (storedHash.startsWith('pbkdf2:')) {
      const parts = storedHash.split(':');
      if (parts.length !== 4) return false;
      const iterations = parseInt(parts[1], 10);
      const salt = parts[2];
      const expectedHash = parts[3];

      const computedHash = crypto.pbkdf2Sync(attempt, salt, iterations, 32, 'sha256').toString('hex');
      try {
        return crypto.timingSafeEqual(Buffer.from(computedHash, 'hex'), Buffer.from(expectedHash, 'hex'));
      } catch {
        return false;
      }
    }

    // SHA-256 fallback format (salt:hash or hex)
    if (storedHash.includes(':')) {
      const [salt, expectedHash] = storedHash.split(':');
      const computedHash = crypto.createHash('sha256').update(salt + attempt).digest('hex');
      try {
        return crypto.timingSafeEqual(Buffer.from(computedHash, 'hex'), Buffer.from(expectedHash, 'hex'));
      } catch {
        return false;
      }
    }

    // Direct constant-time string comparison for legacy or environment-supplied PINs
    const attemptBuf = Buffer.from(attempt);
    const storedBuf = Buffer.from(storedHash);
    if (attemptBuf.length !== storedBuf.length) return false;
    return crypto.timingSafeEqual(attemptBuf, storedBuf);
  },

  /**
   * Rate limiting: checks if an identifier (e.g. IP or email) is locked out
   */
  checkRateLimit(key: string): { allowed: boolean; retryAfterSeconds?: number; remainingAttempts: number } {
    const now = Date.now();
    const entry = loginAttemptMap.get(key);

    if (!entry) {
      return { allowed: true, remainingAttempts: MAX_FAILED_ATTEMPTS };
    }

    // Check if lockout has expired
    if (entry.lockedUntil && entry.lockedUntil > now) {
      const retryAfter = Math.ceil((entry.lockedUntil - now) / 1000);
      return { allowed: false, retryAfterSeconds: retryAfter, remainingAttempts: 0 };
    }

    // Reset counter if window has passed
    if (now - entry.firstAttempt > LOCKOUT_WINDOW_MS) {
      loginAttemptMap.delete(key);
      return { allowed: true, remainingAttempts: MAX_FAILED_ATTEMPTS };
    }

    const remaining = Math.max(0, MAX_FAILED_ATTEMPTS - entry.count);
    return { allowed: entry.count < MAX_FAILED_ATTEMPTS, remainingAttempts: remaining };
  },

  recordFailedLogin(key: string): { allowed: boolean; retryAfterSeconds?: number; remainingAttempts: number } {
    const now = Date.now();
    let entry = loginAttemptMap.get(key);

    if (!entry || now - entry.firstAttempt > LOCKOUT_WINDOW_MS) {
      entry = { count: 1, firstAttempt: now };
    } else {
      entry.count += 1;
    }

    if (entry.count >= MAX_FAILED_ATTEMPTS) {
      entry.lockedUntil = now + LOCKOUT_WINDOW_MS;
      loginAttemptMap.set(key, entry);
      return { allowed: false, retryAfterSeconds: Math.ceil(LOCKOUT_WINDOW_MS / 1000), remainingAttempts: 0 };
    }

    loginAttemptMap.set(key, entry);
    return { allowed: true, remainingAttempts: MAX_FAILED_ATTEMPTS - entry.count };
  },

  recordSuccessfulLogin(key: string): void {
    loginAttemptMap.delete(key);
  },

  async authenticateUser(email: string, passwordAttempt: string): Promise<{ user: AppUser; token: string } | null> {
    const user = await userRepository.findByEmail(email);
    if (!user) return null;

    if (!this.verifyPassword(passwordAttempt, user.passwordHash)) {
      return null;
    }

    const token = this.generateToken({
      userId: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    });

    return { user, token };
  },

  revokedTokens: new Set<string>(),

  invalidateToken(token: string): void {
    if (token) {
      this.revokedTokens.add(token);
    }
  },

  isTokenRevoked(token: string): boolean {
    return this.revokedTokens.has(token);
  },

  /**
   * Generates a tamper-proof HMAC-SHA256 signed JWT token
   */
  generateToken(payload: AuthTokenPayload): string {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const now = Date.now();
    const tokenPayload: DecodedToken = {
      ...payload,
      jti: crypto.randomUUID(),
      sessionId: payload.sessionId || crypto.randomUUID(),
      iat: Math.floor(now / 1000),
      exp: Math.floor((now + 24 * 60 * 60 * 1000) / 1000), // 24 hours expiry
    };

    const payloadB64 = Buffer.from(JSON.stringify(tokenPayload)).toString('base64url');
    const signature = crypto
      .createHmac('sha256', serverSessionSecret)
      .update(`${header}.${payloadB64}`)
      .digest('base64url');

    return `${header}.${payloadB64}.${signature}`;
  },

  /**
   * Verifies HMAC-SHA256 signature and expiration
   */
  verifyToken(token: string): AuthTokenPayload | null {
    try {
      if (!token || typeof token !== 'string') return null;
      if (this.revokedTokens.has(token)) return null;

      const parts = token.split('.');
      if (parts.length !== 3) return null;

      const [headerB64, payloadB64, signatureB64] = parts;

      // Verify HMAC-SHA256 signature with constant-time equality
      const expectedSignature = crypto
        .createHmac('sha256', serverSessionSecret)
        .update(`${headerB64}.${payloadB64}`)
        .digest('base64url');

      const sigBuf = Buffer.from(signatureB64);
      const expectedBuf = Buffer.from(expectedSignature);

      if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
        return null;
      }

      const decoded: DecodedToken = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));

      // Verify expiration (exp in seconds)
      const nowSec = Math.floor(Date.now() / 1000);
      if (decoded.exp && decoded.exp < nowSec) {
        return null;
      }

      return {
        userId: decoded.userId,
        email: decoded.email,
        name: decoded.name,
        role: decoded.role,
        sessionId: decoded.sessionId,
        patientId: decoded.patientId,
        encounterId: decoded.encounterId,
      };
    } catch {
      return null;
    }
  },
};
