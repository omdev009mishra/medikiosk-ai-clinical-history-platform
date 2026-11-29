import crypto from 'crypto';
import { DoctorUser } from '../../types/clinical';
import { clinicalStore } from '../store';

export interface AppUser {
  id: string;
  email: string;
  name: string;
  role: 'PATIENT' | 'KIOSK_OPERATOR' | 'DOCTOR' | 'ADMIN';
  passwordHash: string;
}

// Generate salted PBKDF2 hash
function hashSeedPassword(pwd: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(pwd, salt, 100000, 32, 'sha256').toString('hex');
  return `pbkdf2:100000:${salt}:${hash}`;
}

const doctorPin = (process.env.DOCTOR_DEFAULT_PIN || '4829').trim();
const adminPin = (process.env.ADMIN_DEFAULT_PIN || '7391').trim();

const userStore: Map<string, AppUser> = new Map([
  [
    'dr.verma@hospital.aiia.gov.in',
    {
      id: 'DOC_DR_VERMA',
      email: 'dr.verma@hospital.aiia.gov.in',
      name: 'Dr. Alok Verma',
      role: 'DOCTOR',
      passwordHash: hashSeedPassword(doctorPin),
    },
  ],
  [
    'admin@hospital.aiia.gov.in',
    {
      id: 'ADMIN_SUPERINTENDENT',
      email: 'admin@hospital.aiia.gov.in',
      name: 'OPD Admin Superintendent',
      role: 'ADMIN',
      passwordHash: hashSeedPassword(adminPin),
    },
  ],
]);

/**
 * User Repository Layer (Phase 6.1 & 6.6 - Hardened Security)
 */
export const userRepository = {
  async findByEmail(email: string): Promise<AppUser | null> {
    return userStore.get(email.toLowerCase().trim()) || null;
  },

  async findById(id: string): Promise<AppUser | null> {
    return Array.from(userStore.values()).find((u) => u.id === id) || null;
  },

  async createUser(user: AppUser): Promise<AppUser> {
    userStore.set(user.email.toLowerCase().trim(), user);
    return user;
  },

  async updateUserPassword(email: string, newPasswordHash: string): Promise<boolean> {
    const user = userStore.get(email.toLowerCase().trim());
    if (!user) return false;
    user.passwordHash = newPasswordHash;
    userStore.set(email.toLowerCase().trim(), user);
    return true;
  },

  async getDoctors(): Promise<DoctorUser[]> {
    return clinicalStore.getAllDoctors();
  },
};
