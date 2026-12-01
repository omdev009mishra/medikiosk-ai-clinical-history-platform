import { Response, NextFunction } from 'express';
import { AuthenticatedRequest } from './authMiddleware';
import { clinicalStore } from '../db/store';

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

/**
 * Enforces patient-record authorization:
 * - DOCTOR, ADMIN, and KIOSK_OPERATOR can access any patient record.
 * - PATIENT tokens can access ONLY their own patientId.
 */
export const requirePatientAccess = (paramName: string = 'patientId') => {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: { message: 'Authentication required. Access denied.' },
      });
    }

    if (req.user.role === 'DOCTOR' || req.user.role === 'ADMIN' || req.user.role === 'KIOSK_OPERATOR') {
      return next();
    }

    const targetPatientId = req.params[paramName];
    if (req.user.role === 'PATIENT' && req.user.patientId && req.user.patientId === targetPatientId) {
      return next();
    }

    return res.status(403).json({
      success: false,
      error: { message: 'Access denied. You are not authorized to access this patient record.' },
    });
  };
};

/**
 * Enforces encounter-level ownership/authorization:
 * - DOCTOR, ADMIN, and KIOSK_OPERATOR can access any encounter.
 * - PATIENT tokens can access ONLY the encounter bound to their token (or same patientId).
 */
export const requireEncounterAccess = (paramName: string = 'id') => {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: { message: 'Authentication required. Access denied.' },
      });
    }

    if (req.user.role === 'DOCTOR' || req.user.role === 'ADMIN' || req.user.role === 'KIOSK_OPERATOR') {
      return next();
    }

    const encounterId = req.params[paramName];
    const encounter = clinicalStore.getEncounter(encounterId);
    if (!encounter) {
      return res.status(404).json({
        success: false,
        error: { message: 'Encounter not found.' },
      });
    }

    const matchesEncounter = Boolean(req.user.encounterId && req.user.encounterId === encounterId);
    if (req.user.role === 'PATIENT' && matchesEncounter) {
      return next();
    }

    return res.status(403).json({
      success: false,
      error: { message: 'Access denied. You are not authorized for this clinical encounter.' },
    });
  };
};
