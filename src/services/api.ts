import {
  Patient,
  ClinicalEncounter,
  AuditLog,
  QuestionDefinition,
  AIClinicalSummary,
  DocumentRecord,
  DoctorUser,
  AdminUser,
} from '../types/client';

// Set VITE_API_BASE_URL to the backend origin when the frontend is hosted separately.
// Leave it unset for the combined Express + Vite Docker deployment.
function resolveApiBase(): string {
  // Exact `import.meta.env.VITE_*` dot notation (without optional chaining) is required for Vite static replacement
  let origin = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!origin) return '/api';
  // Strip trailing /api if provided by environment to prevent duplicate /api/api
  origin = origin.replace(/\/api$/, '');
  // In HTTPS contexts, ensure remote backend endpoints upgrade to https:// to prevent mixed-content blocking
  if (typeof window !== 'undefined' && window.location.protocol === 'https:') {
    if (origin.startsWith('http://') && !origin.includes('localhost') && !origin.includes('127.0.0.1')) {
      origin = origin.replace(/^http:\/\//, 'https://');
    }
  }
  return `${origin}/api`;
}
const API_BASE = resolveApiBase();

export function getApiBaseUrl(): string {
  return API_BASE;
}

let activeAuthToken: string | null = null;
let patientSessionToken: string | null = null;
if (typeof window !== 'undefined' && window.sessionStorage) {
  activeAuthToken = window.sessionStorage.getItem('medikiosk_auth_token');
  patientSessionToken = window.sessionStorage.getItem('medikiosk_patient_token');
}

export function setApiAuthToken(token: string | null): void {
  activeAuthToken = token;
  if (typeof window !== 'undefined' && window.sessionStorage) {
    if (token) {
      window.sessionStorage.setItem('medikiosk_auth_token', token);
    } else {
      window.sessionStorage.removeItem('medikiosk_auth_token');
    }
  }
}

export function setPatientSessionToken(token: string | null): void {
  patientSessionToken = token;
  if (typeof window !== 'undefined' && window.sessionStorage) {
    if (token) {
      window.sessionStorage.setItem('medikiosk_patient_token', token);
    } else {
      window.sessionStorage.removeItem('medikiosk_patient_token');
    }
  }
}

export function getApiAuthToken(): string | null {
  return activeAuthToken || patientSessionToken;
}

// Cross-origin API calls need credentials (cookies) and Bearer auth header
const apiFetch = (input: RequestInfo | URL, init: RequestInit = {}) => {
  const headers = new Headers(init.headers || {});
  const token = activeAuthToken || patientSessionToken;
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return fetch(input, { ...init, headers, credentials: 'include' });
};

export class ApiError extends Error {
  status: number;
  statusText: string;
  data?: any;
  url?: string;

  constructor(message: string, status: number, statusText: string, data?: any, url?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.statusText = statusText;
    this.data = data;
    this.url = url;
  }
}

let activeEncounterPromise: Promise<{ success: boolean; data: ClinicalEncounter }> | null = null;
let activeEncounterKey: string | null = null;

export async function safeFetchJson<T = any>(
  input: RequestInfo | URL,
  init: RequestInit = {},
  retries: number = 3
): Promise<T> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url;
  let attempt = 0;
  let lastError: any = null;

  while (attempt <= retries) {
    attempt++;
    try {
      const res = await apiFetch(input, init);
      const text = await res.text();
      let data: any = null;

      if (text && text.trim().length > 0) {
        const trimmed = text.trim();
        // Detect HTML fallback responses (e.g. 405 Method Not Allowed serving index.html fallback)
        if (
          trimmed.startsWith('<!DOCTYPE') ||
          trimmed.startsWith('<html') ||
          trimmed.startsWith('<head')
        ) {
          const errMsg = `Backend endpoint ${url} returned HTML fallback instead of JSON (HTTP ${res.status}). Verify backend routing.`;
          console.error('[API Error]', errMsg);
          throw new ApiError(errMsg, res.status, res.statusText, undefined, url);
        }

        try {
          data = JSON.parse(text);
        } catch {
          throw new ApiError(
            `Invalid JSON response from ${url} (HTTP ${res.status}): ${text.slice(0, 120)}`,
            res.status,
            res.statusText,
            undefined,
            url
          );
        }
      }

      if (!res.ok) {
        const errorMsg =
          data?.error?.message ||
          data?.message ||
          `API request to ${url} failed with HTTP ${res.status} (${res.statusText || 'Error'})`;
        throw new ApiError(errorMsg, res.status, res.statusText, data, url);
      }

      if (data === null) {
        return { success: res.ok } as unknown as T;
      }

      return data as T;
    } catch (err: any) {
      lastError = err;
      // Do not retry 4xx client errors (400, 401, 403, 404, 405, 422) as they are definitive
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        throw err;
      }
      // Retry transient 502/503/504 or network errors (supports Render free-tier cold start wakeup)
      if (attempt <= retries) {
        const isColdStart = err instanceof ApiError && (err.status === 502 || err.status === 503 || err.status === 504);
        const delay = isColdStart
          ? Math.min(2500 * attempt, 8000)
          : Math.min(300 * Math.pow(2, attempt - 1), 1200);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  throw lastError;
}

export interface BharatStatusResponse {
  success: boolean;
  data?: {
    bharatReady?: boolean;
    supportedLanguages?: string[];
    voiceModes?: string[];
    [key: string]: any;
  };
  error?: { message: string; code?: string };
  [key: string]: any;
}

export interface BharatDemoScenariosResponse {
  success: boolean;
  data?: Array<{
    id: string;
    title?: string;
    language?: string;
    [key: string]: any;
  }>;
  error?: { message: string; code?: string };
  [key: string]: any;
}

export interface VoiceConsentResponse {
  success: boolean;
  data?: {
    encounter?: ClinicalEncounter;
    consentStatus?: string;
    transcript?: string;
    language?: string;
    [key: string]: any;
  };
  error?: { message: string; code?: string };
  [key: string]: any;
}

export interface InterviewConfirmPayload {
  action: 'confirm' | 'correct' | 'repeat';
  field?: string;
  value?: string;
  transcript?: string;
  language?: string;
}

export interface InterviewConfirmResponse {
  success: boolean;
  data?: {
    action?: 'confirm' | 'correct' | 'repeat';
    encounter?: ClinicalEncounter;
    [key: string]: any;
  };
  error?: { message: string; code?: string };
  [key: string]: any;
}

export interface EncounterExportJsonResponse {
  success: boolean;
  data?: Record<string, any>;
  error?: { message: string; code?: string };
  [key: string]: any;
}

export const api = {
  async checkHealth(): Promise<any> {
    const res = await fetch(`${API_BASE}/health`, { method: 'GET' });
    return res.ok ? res.json() : null;
  },

  // Auth
  async loginDoctor(pin: string, doctorId: string = 'DOC_DR_VERMA') {
    const data = await safeFetchJson<any>(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'DOCTOR', pin, doctorId }),
    });
    if (data.success && data.token) {
      setApiAuthToken(data.token);
    }
    return data;
  },

  async loginAdmin(pin: string): Promise<{ success: boolean; token?: string; admin?: AdminUser; error?: { message: string } }> {
    const data = await safeFetchJson<{ success: boolean; token?: string; admin?: AdminUser; error?: { message: string } }>(`${API_BASE}/auth/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin }),
    });
    if (data.success && data.token) {
      setApiAuthToken(data.token);
    }
    return data;
  },

  async logout(): Promise<void> {
    try {
      await safeFetchJson(`${API_BASE}/auth/logout`, { method: 'POST' });
    } finally {
      setApiAuthToken(null);
    }
  },

  // Healthcare Professionals & HPR Registry (Admin)
  async getDoctors(): Promise<{ success: boolean; data: DoctorUser[] }> {
    return safeFetchJson(`${API_BASE}/doctors`);
  },

  async getDoctor(id: string): Promise<{ success: boolean; data: DoctorUser }> {
    return safeFetchJson(`${API_BASE}/doctors/${id}`);
  },

  async registerDoctor(doctorData: Partial<DoctorUser>): Promise<{ success: boolean; data: DoctorUser; error?: { message: string } }> {
    return safeFetchJson(`${API_BASE}/doctors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(doctorData),
    });
  },

  async updateDoctor(id: string, updates: Partial<DoctorUser>): Promise<{ success: boolean; data: DoctorUser; error?: { message: string } }> {
    return safeFetchJson(`${API_BASE}/doctors/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    });
  },

  async deleteDoctor(id: string): Promise<{ success: boolean; message?: string; error?: { message: string } }> {
    return safeFetchJson(`${API_BASE}/doctors/${id}`, {
      method: 'DELETE',
    });
  },

  async verifyHPR(hprId: string, regNo?: string, council?: string) {
    return safeFetchJson(`${API_BASE}/hpr/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hprId, regNo, council }),
    });
  },

  // Patients
  async getPatients(): Promise<{ success: boolean; data: Patient[] }> {
    return safeFetchJson(`${API_BASE}/patients`);
  },

  async getPatient(id: string): Promise<{ success: boolean; data: Patient }> {
    return safeFetchJson(`${API_BASE}/patients/${id}`);
  },

  async createPatient(patient: Partial<Patient>): Promise<{ success: boolean; data: Patient; token?: string; error?: string }> {
    const data = await safeFetchJson<{ success: boolean; data: Patient; token?: string; error?: string }>(`${API_BASE}/patients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patient),
    });
    if (data.success && data.token) {
      setPatientSessionToken(data.token);
    }
    return data;
  },

  // Encounters
  async createEncounter(patientId: string, mode: 'GENERAL' | 'AYUSH' = 'GENERAL', language: string = 'hi'): Promise<{ success: boolean; data: ClinicalEncounter; token?: string }> {
    const callKey = `${patientId}_${mode}_${language}`;
    if (activeEncounterPromise && activeEncounterKey === callKey) {
      return activeEncounterPromise;
    }

    const promise = safeFetchJson<{ success: boolean; data: ClinicalEncounter; token?: string }>(`${API_BASE}/encounters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ patientId, mode, language }),
    }).then((data) => {
      if (data.success && data.token) {
        setPatientSessionToken(data.token);
      }
      return data;
    }).finally(() => {
      if (activeEncounterKey === callKey) {
        activeEncounterPromise = null;
        activeEncounterKey = null;
      }
    });

    activeEncounterPromise = promise;
    activeEncounterKey = callKey;
    return promise;
  },

  async getEncounter(id: string): Promise<{ success: boolean; data: { encounter: ClinicalEncounter; patient: Patient } }> {
    return safeFetchJson(`${API_BASE}/encounters/${id}`);
  },

  async updateConsent(encounterId: string, status: 'GRANTED' | 'REVOKED' = 'GRANTED', method: string = 'AUDIO_GUIDED') {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/consent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, method }),
    });
  },

  // History & Intake
  async startHistory(encounterId: string, complaintText?: string, mode?: 'GENERAL' | 'AYUSH') {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/history/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ complaintText, mode }),
    });
  },

  async answerQuestion(
    encounterId: string,
    questionId: string,
    answer: any,
    source: 'PATIENT_TOUCH' | 'PATIENT_VOICE' = 'PATIENT_TOUCH',
    answeredIds: string[] = [],
    rawUtterance?: string
  ) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/history/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionId, answer, source, answeredIds, rawUtterance }),
    });
  },

  // Documents
  async uploadDocument(
    encounterId: string,
    documentData: {
      documentType: 'PRESCRIPTION' | 'LAB_REPORT' | 'DISCHARGE_SUMMARY' | 'PROCEDURE_RECORD' | 'OTHER';
      fileName: string;
      mimeType?: string;
      base64Data?: string;
      rawText?: string;
    }
  ): Promise<{ success: boolean; data: { document: DocumentRecord; allTimeline: any[] } }> {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/documents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(documentData),
    });
  },

  // Summary & Verification
  async generateSummary(encounterId: string): Promise<{ success: boolean; data: AIClinicalSummary }> {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/summary/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
  },

  async editSummary(encounterId: string, updatedSections: Record<string, string>, doctorNotes?: string) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/summary/edit`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updatedSections, doctorNotes }),
    });
  },

  async confirmSummary(encounterId: string, doctorId: string, doctorNotes?: string) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/summary/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ doctorId, doctorNotes }),
    });
  },

  async rejectSummary(encounterId: string, doctorId: string, reason: string) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/summary/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ doctorId, reason }),
    });
  },

  // Doctor queue
  async getDoctorQueue(): Promise<{ success: boolean; data: any[] }> {
    return safeFetchJson(`${API_BASE}/doctor/encounters`);
  },

  // Casualty / Emergency Escalation & Staff Notification
  async escalateCasualty(encounterId: string, category?: string, reason?: string) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/casualty/escalate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category, reason }),
    });
  },

  async notifyCasualtyStaff(encounterId: string, note?: string) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/casualty/notify-staff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note }),
    });
  },

  async escalateEmergency(encounterId: string, category?: string, reason?: string) {
    return this.escalateCasualty(encounterId, category, reason);
  },

  async notifyEmergencyStaff(encounterId: string, note?: string) {
    return this.notifyCasualtyStaff(encounterId, note);
  },

  // ABDM & HIS
  async verifyABHA(abhaNumberOrAddress: string) {
    return safeFetchJson(`${API_BASE}/abdm/verify-abha`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ abhaNumberOrAddress }),
    });
  },

  async getFHIRBundle(encounterId: string) {
    return safeFetchJson(`${API_BASE}/abdm/export-fhir/${encounterId}`);
  },

  async syncHIS(encounterId: string) {
    return safeFetchJson(`${API_BASE}/his/sync/${encounterId}`, {
      method: 'POST',
    });
  },

  // Audit
  async getAuditLogs(): Promise<{ success: boolean; data: AuditLog[] }> {
    return safeFetchJson(`${API_BASE}/audit/logs`);
  },

  // Speech Recognition (Faster-Whisper Proxy)
  async transcribeSpeech(base64Audio: string, mimeType: string = 'audio/webm', fileName: string = 'recording.webm', language?: string) {
    return safeFetchJson(`${API_BASE}/speech/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base64Audio, mimeType, fileName, language }),
    });
  },

  // Clinical Validation & Reconciliation (Phase 4)
  async getEncounterValidation(encounterId: string) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/validation`);
  },

  async patientConfirmFact(encounterId: string, factId: string, confirmed: boolean = true) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/facts/${factId}/patient-confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed }),
    });
  },

  async resolveReviewItem(encounterId: string, reviewId: string, doctorId: string = 'DOC_DR_VERMA', resolutionNote?: string) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/review-items/${reviewId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ doctorId, resolutionNote }),
    });
  },

  // Phase 5 — Clinical Brief & Doctor Actions
  async getClinicalBrief(encounterId: string) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/clinical-brief`);
  },

  async getAuditTrail(encounterId: string) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/audit-trail`);
  },

  async doctorConfirmFact(encounterId: string, factId: string) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/facts/${factId}/doctor-confirm`, {
      method: 'POST',
    });
  },

  async doctorEditFact(encounterId: string, factId: string, editedValue: any) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/facts/${factId}/doctor-edit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ editedValue }),
    });
  },

  async doctorRejectFact(encounterId: string, factId: string, reason?: string) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/facts/${factId}/doctor-reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    });
  },

  async doctorFlagFact(encounterId: string, factId: string) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/facts/${factId}/flag`, {
      method: 'POST',
    });
  },

  // Phase 6 — Patient Registration, Encounter Lifecycle, Auth & Dashboard
  async registerPatient(patientData: {
    fullName: string;
    dateOfBirth: string;
    gender: string;
    phoneNumber: string;
    abhaId?: string;
  }) {
    const data = await safeFetchJson(`${API_BASE}/patients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patientData),
    });
    if (data?.success && data?.token) {
      setPatientSessionToken(data.token);
    }
    return data;
  },

  async searchPatients(query: string) {
    return safeFetchJson(`${API_BASE}/patients/search?query=${encodeURIComponent(query)}`);
  },

  async getPatientById(patientId: string) {
    return safeFetchJson(`${API_BASE}/patients/${patientId}`);
  },

  async getPatientHistory(patientId: string) {
    return safeFetchJson(`${API_BASE}/patients/${patientId}/history`);
  },

  async createPatientEncounter(patientId: string, options: { mode?: string; language?: string }) {
    const data = await safeFetchJson(`${API_BASE}/patients/${patientId}/encounters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options),
    });
    if (data?.success && data?.token) {
      setPatientSessionToken(data.token);
    }
    return data;
  },

  async completeEncounter(encounterId: string) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/complete`, {
      method: 'POST',
    });
  },

  async loginUser(email: string, password: string) {
    return safeFetchJson(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
  },

  async getCurrentUser() {
    return safeFetchJson(`${API_BASE}/auth/me`);
  },

  async getDashboardOverview() {
    return safeFetchJson(`${API_BASE}/dashboard/overview`);
  },

  // Phase 7 — Adaptive AI Clinical Interview Engine
  async startAdaptiveInterview(encounterId: string, language: string = 'en') {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/interview/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language }),
    });
  },

  async respondAdaptiveInterview(
    encounterId: string,
    answer: string,
    language: string = 'en',
    askedQuestionIds: string[] = []
  ) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/interview/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answer, language, askedQuestionIds }),
    });
  },

  async getAdaptiveInterviewState(encounterId: string) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/interview`);
  },

  async completeAdaptiveInterview(encounterId: string) {
    return safeFetchJson(`${API_BASE}/encounters/${encounterId}/interview/complete`, {
      method: 'POST',
    });
  },

  // Direct Medical Interrogation Endpoints (Ported from ZIP)
  async getNextMedicalQuestion(params: {
    history: any[];
    latestAnswer: string;
    questionNumber: number;
    structuredHistory: any;
    language?: string;
    isInitial?: boolean;
    isLanguageSwitch?: boolean;
  }) {
    return safeFetchJson(`${API_BASE}/medical/next-question`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
  },

  async requestMedicalSummary(params: {
    history: any[];
    structuredHistory: any;
    language?: string;
  }) {
    return safeFetchJson(`${API_BASE}/medical/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
  },

  // Build for Bharat Endpoints
  async getBharatStatus(): Promise<BharatStatusResponse> {
    return safeFetchJson(`${API_BASE}/bharat/status`);
  },

  async getBharatDemoScenarios(): Promise<BharatDemoScenariosResponse> {
    return safeFetchJson(`${API_BASE}/bharat/demo/scenarios`);
  },

  async submitVoiceConsent(
    encounterId: string,
    transcript: string,
    language?: string
  ): Promise<VoiceConsentResponse> {
    return safeFetchJson(`${API_BASE}/encounters/${encodeURIComponent(encounterId)}/consent/voice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transcript, ...(language !== undefined ? { language } : {}) }),
    });
  },

  async confirmOrCorrectInterview(
    encounterId: string,
    payload: InterviewConfirmPayload
  ): Promise<InterviewConfirmResponse> {
    return safeFetchJson(`${API_BASE}/encounters/${encodeURIComponent(encounterId)}/interview/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  async exportEncounterJson(encounterId: string): Promise<EncounterExportJsonResponse> {
    return safeFetchJson(`${API_BASE}/encounters/${encodeURIComponent(encounterId)}/export-json`);
  },
};
