import { Response, NextFunction } from 'express';
import { AuthenticatedRequest } from './authMiddleware';

export const requireRole = (allowedRoles: Array<'PATIENT' | 'KIOSK_OPERATOR' | 'DOCTOR' | 'ADMIN'>) => {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: { message: 'Authentication required. Access denied.' },
      });
    }

    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        error: { message: `Access denied. Role '${req.user.role}' is not authorized for this resource.` },
      });
    }

    next();
  };
};

export const requireDoctor = requireRole(['DOCTOR', 'ADMIN']);
export const requireAdmin = requireRole(['ADMIN']);
export const requireStaff = requireRole(['DOCTOR', 'ADMIN', 'KIOSK_OPERATOR']);
