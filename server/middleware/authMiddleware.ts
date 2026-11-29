import { Request, Response, NextFunction } from 'express';
import { authService, AuthTokenPayload } from '../services/authService';

export interface AuthenticatedRequest extends Request {
  user?: AuthTokenPayload;
}

export function extractToken(req: Request): string | null {
  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.split(' ')[1].trim();
  }

  const customHeader = req.headers['x-access-token'] as string;
  if (customHeader) {
    return customHeader.trim();
  }

  if (req.headers.cookie) {
    const match = req.headers.cookie.match(/(?:^|;\s*)(?:auth_token|session_token|token)=([^;]+)/);
    if (match) {
      return decodeURIComponent(match[1]).trim();
    }
  }

  return null;
}

/**
 * Strict authentication middleware: Requires a cryptographically valid, non-expired token.
 * Never assigns default doctor or admin privileges to unauthenticated requests.
 */
export const authenticateToken = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const token = extractToken(req);

  if (!token) {
    return res.status(401).json({
      success: false,
      error: { message: 'Authentication required. Access denied.' },
    });
  }

  const payload = authService.verifyToken(token);
  if (!payload) {
    return res.status(401).json({
      success: false,
      error: { message: 'Invalid or expired session token. Please sign in again.' },
    });
  }

  req.user = payload;
  next();
};

/**
 * Optional authentication middleware: populates req.user if a valid token is presented,
 * but does not reject requests without tokens (e.g. for patient intake kiosks).
 */
export const optionalAuth = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const token = extractToken(req);
  if (token) {
    const payload = authService.verifyToken(token);
    if (payload) {
      req.user = payload;
    }
  }
  next();
};
