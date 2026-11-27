import {
  Problem,
  InterviewSession,
  QuestionGenerationRequest,
  QuestionGenerationResponse,
  User,
  RegisterPayload,
  LoginPayload,
  AuthResponse,
  StartInterviewPayload,
  SubmitInterviewPayload,
  Interview,
  AnalyticsOverview,
  TopicAnalytics,
  DifficultyAnalytics,
  LanguageAnalytics,
  PerformanceTrend,
  AiInsights,
  StartMockInterviewPayload,
  SubmitMockAnswerPayload,
  MockInterview,
  AiMentorRequestPayload,
  AiMentorResponsePayload,
} from '../types';
import { localStorageService } from './localStorageService';

// Spring Boot REST API Base URL:
// 1. If VITE_API_BASE_URL is explicitly set (e.g. 'https://api.codementor.ai' or 'https://api.codementor.ai/api'),
//    use it (trimming trailing slashes and ensuring the '/api' route prefix).
// 2. In deployed browser environments without explicit env variable, fall back to relative '/api' for reverse proxying.
// 3. In local development on localhost, default to 'http://localhost:8080/api'.
const resolveApiBase = (): string => {
  const envUrl = import.meta.env.VITE_API_BASE_URL;
  if (typeof envUrl === 'string' && envUrl.trim().length > 0) {
    let trimmed = envUrl.trim();
    while (trimmed.endsWith('/')) {
      trimmed = trimmed.slice(0, -1);
    }
    return trimmed.endsWith('/api') ? trimmed : `${trimmed}/api`;
  }
  if (typeof window !== 'undefined' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    return '/api';
  }
  return 'http://localhost:8080/api';
};

export const API_BASE = resolveApiBase();

const TOKEN_KEY = 'codementor_auth_token';
const USER_KEY = 'codementor_auth_user';

export const authStorage = {
  getToken(): string | null {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  getUser(): User | null {
    try {
      const data = localStorage.getItem(USER_KEY);
      return data ? JSON.parse(data) : null;
    } catch {
      return null;
    }
  },
  setAuth(token: string, user: User): void {
    try {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.setItem(USER_KEY, JSON.stringify(user));
    } catch (e) {
      console.error('Failed to save auth to storage', e);
    }
  },
  clearAuth(): void {
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
    } catch (e) {
      console.error('Failed to clear auth from storage', e);
    }
  },
};

function getAuthHeaders(): HeadersInit {
  const token = authStorage.getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

export interface HealthStatus {
  status: string;
  service: string;
  database?: string;
  timestamp?: string;
  version?: string;
}

export const SESSION_VERIFICATION_TIMEOUT_MS = 12000;

export type SessionVerificationErrorCode =
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'SERVER_ERROR'
  | 'UNEXPECTED';

export class SessionVerificationError extends Error {
  readonly code: SessionVerificationErrorCode;

  constructor(code: SessionVerificationErrorCode, message: string) {
    super(message);
    this.name = 'SessionVerificationError';
    this.code = code;
  }
}

export const api = {
  async register(payload: RegisterPayload): Promise<AuthResponse> {
    const res = await fetch(`${API_BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = data.details?.email || data.details?.password || data.details?.name || data.message || 'Registration failed';
      throw new Error(message);
    }
    authStorage.setAuth(data.token, data.user);
    return data;
  },

  async login(payload: LoginPayload): Promise<AuthResponse> {
    const res = await fetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = data.details?.email || data.details?.password || data.message || 'Invalid email or password';
      throw new Error(message);
    }
    authStorage.setAuth(data.token, data.user);
    return data;
  },

  async getCurrentUser(timeoutMs: number = SESSION_VERIFICATION_TIMEOUT_MS): Promise<User | null> {
    const token = authStorage.getToken();
    if (!token) return null;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(`${API_BASE}/auth/me`, {
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        signal: controller.signal,
      });

      if (res.status === 401 || res.status === 403) {
        // Only clear credentials if no newer login/registration replaced the rejected token
        if (authStorage.getToken() === token) {
          authStorage.clearAuth();
        }
        return null;
      }

      if (!res.ok) {
        throw new SessionVerificationError(
          'SERVER_ERROR',
          `Authentication service returned HTTP ${res.status}. Please try again.`
        );
      }

      const data = await res.json().catch(() => null);
      if (!data || typeof data !== 'object' || typeof (data as User).email !== 'string') {
        throw new SessionVerificationError(
          'UNEXPECTED',
          'Authentication service returned an invalid session payload.'
        );
      }
      return data as User;
    } catch (err: unknown) {
      if (err instanceof SessionVerificationError) {
        throw err;
      }
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError') ||
        controller.signal.aborted
      ) {
        throw new SessionVerificationError(
          'TIMEOUT',
          'Session verification timed out. The backend server may be waking up.'
        );
      }
      if (err instanceof TypeError) {
        throw new SessionVerificationError(
          'NETWORK_ERROR',
          'Unable to reach the authentication server. Please check your connection and try again.'
        );
      }
      throw new SessionVerificationError(
        'UNEXPECTED',
        'Unexpected error while verifying your session. Please try again.'
      );
    } finally {
      clearTimeout(timeoutId);
    }
  },

  async getHealth(): Promise<HealthStatus> {
    try {
      const res = await fetch(`${API_BASE}/health`);
      if (!res.ok) throw new Error(`Health check failed: ${res.statusText}`);
      return await res.json();
    } catch (err) {
      console.warn('Spring Boot /api/health endpoint unreachable at ' + API_BASE, err);
      return { status: 'DISCONNECTED', service: 'CodeMentor AI (Spring Boot 8080)', database: 'UNAVAILABLE' };
    }
  },

  async getProblems(): Promise<Problem[]> {
    const res = await fetch(`${API_BASE}/problems`);
    if (!res.ok) throw new Error('Failed to fetch problems from Spring Boot');
    return await res.json();
  },

  async getProblemById(id: string): Promise<Problem> {
    const res = await fetch(`${API_BASE}/problems/${id}`);
    if (!res.ok) throw new Error(`Problem not found: ${id}`);
    return await res.json();
  },

  // V1.3 AI Coding Interview Engine API Methods
  async startInterview(payload: StartInterviewPayload): Promise<Interview> {
    const res = await fetch(`${API_BASE}/interviews/start`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.message || 'Failed to start AI coding interview');
    }
    localStorageService.saveInterview(data);
    return data;
  },

  async submitInterview(id: number, payload: SubmitInterviewPayload): Promise<Interview> {
    const res = await fetch(`${API_BASE}/interviews/${id}/submit`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.message || 'Failed to evaluate interview solution');
    }
    localStorageService.saveInterview(data);
    return data;
  },

  async getInterviewHistory(): Promise<Interview[]> {
    try {
      const res = await fetch(`${API_BASE}/interviews/history`, {
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const remoteList: Interview[] = await res.json();
        if (Array.isArray(remoteList)) {
          remoteList.forEach((item) => localStorageService.saveInterview(item));
        }
      }
    } catch {
      // Backend unavailable; rely on browser localStorage
    }
    return localStorageService.getInterviews();
  },

  async getInterviewById(id: number): Promise<Interview> {
    const local = localStorageService.getInterviewById(id);
    if (local) return local;

    const res = await fetch(`${API_BASE}/interviews/${id}`, {
      headers: getAuthHeaders(),
    });
    if (!res.ok) {
      throw new Error('Failed to load interview details');
    }
    const data = await res.json();
    localStorageService.saveInterview(data);
    return data;
  },

  // V1.4 Analytics & AI Insights API Methods (Zero-Database Local Calculations)
  async getAnalyticsOverview(): Promise<AnalyticsOverview> {
    const localOverview = localStorageService.calculateOverview();
    if (localOverview.completedInterviews > 0) {
      return localOverview;
    }

    try {
      const res = await fetch(`${API_BASE}/analytics/overview`, {
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // Return safe local zero state
    }
    return localOverview;
  },

  async getTopicAnalytics(): Promise<TopicAnalytics[]> {
    const localTopics = localStorageService.calculateTopicAnalytics();
    if (localTopics.length > 0) return localTopics;

    try {
      const res = await fetch(`${API_BASE}/analytics/topics`, {
        headers: getAuthHeaders(),
      });
      if (res.ok) return await res.json();
    } catch {
      // ignore
    }
    return localTopics;
  },

  async getDifficultyAnalytics(): Promise<DifficultyAnalytics[]> {
    const localDiffs = localStorageService.calculateDifficultyAnalytics();
    const hasData = localDiffs.some((d) => d.attempts > 0);
    if (hasData) return localDiffs;

    try {
      const res = await fetch(`${API_BASE}/analytics/difficulty`, {
        headers: getAuthHeaders(),
      });
      if (res.ok) return await res.json();
    } catch {
      // ignore
    }
    return localDiffs;
  },

  async getLanguageAnalytics(): Promise<LanguageAnalytics[]> {
    const localLangs = localStorageService.calculateLanguageAnalytics();
    if (localLangs.length > 0) return localLangs;

    try {
      const res = await fetch(`${API_BASE}/analytics/languages`, {
        headers: getAuthHeaders(),
      });
      if (res.ok) return await res.json();
    } catch {
      // ignore
    }
    return localLangs;
  },

  async getPerformanceTrend(): Promise<PerformanceTrend[]> {
    const localTrend = localStorageService.calculatePerformanceTrend();
    if (localTrend.length > 0) return localTrend;

    try {
      const res = await fetch(`${API_BASE}/analytics/trend`, {
        headers: getAuthHeaders(),
      });
      if (res.ok) return await res.json();
    } catch {
      // ignore
    }
    return localTrend;
  },

  async getAiInsights(): Promise<AiInsights> {
    const res = await fetch(`${API_BASE}/analytics/ai-insights`, {
      headers: getAuthHeaders(),
    });
    if (!res.ok) {
      throw new Error('Failed to load AI personalized insights');
    }
    return await res.json();
  },

  // V1.5 AI Mock Technical Interview API Methods
  async startMockInterview(payload: StartMockInterviewPayload): Promise<MockInterview> {
    const res = await fetch(`${API_BASE}/mock-interviews/start`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.message || 'Failed to start AI mock interview');
    }
    localStorageService.saveMockInterview(data);
    return data;
  },

  async submitMockAnswer(id: number, payload: SubmitMockAnswerPayload): Promise<MockInterview> {
    const res = await fetch(`${API_BASE}/mock-interviews/${id}/answer`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.message || 'Failed to submit interview answer');
    }
    localStorageService.saveMockInterview(data);
    return data;
  },

  async getMockInterviews(): Promise<MockInterview[]> {
    try {
      const res = await fetch(`${API_BASE}/mock-interviews`, {
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const remoteList: MockInterview[] = await res.json();
        if (Array.isArray(remoteList)) {
          remoteList.forEach((m) => localStorageService.saveMockInterview(m));
        }
      }
    } catch {
      // ignore
    }
    return localStorageService.getMockInterviews();
  },

  async getMockInterviewById(id: number): Promise<MockInterview> {
    const local = localStorageService.getMockInterviewById(id);
    if (local) return local;

    const res = await fetch(`${API_BASE}/mock-interviews/${id}`, {
      headers: getAuthHeaders(),
    });
    if (!res.ok) {
      throw new Error('Failed to load mock interview details');
    }
    const data = await res.json();
    localStorageService.saveMockInterview(data);
    return data;
  },

  clearLocalHistory(): void {
    localStorageService.clearLocalHistory();
  },

  async getInterviews(): Promise<InterviewSession[]> {
    const res = await fetch(`${API_BASE}/interviews`, {
      headers: getAuthHeaders(),
    });
    if (!res.ok) throw new Error('Failed to fetch interviews from Spring Boot');
    return await res.json();
  },

  async createInterview(payload: Partial<InterviewSession>): Promise<InterviewSession> {
    const res = await fetch(`${API_BASE}/interviews`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.message || 'Failed to create interview session in Spring Boot');
    }
    return await res.json();
  },

  async generateQuestion(req: QuestionGenerationRequest): Promise<QuestionGenerationResponse> {
    const res = await fetch(`${API_BASE}/ai/generate-question`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.message || 'Failed to generate question via Spring Boot Gemini Service');
    }
    return await res.json();
  },

  async chatWithMentor(payload: AiMentorRequestPayload): Promise<AiMentorResponsePayload> {
    const res = await fetch(`${API_BASE}/mentor/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...((getAuthHeaders() as Record<string, string>) || {}),
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.message || `AI Mentor request failed (HTTP ${res.status})`);
    }
    const data = await res.json();
    const rawCandidate = data.aiResponse || data.response || data.content || data.message;
    let cleanText = (rawCandidate && typeof rawCandidate === 'string' && rawCandidate.trim() !== '' && rawCandidate.trim() !== 'null')
      ? rawCandidate.trim()
      : '';
    if (cleanText) {
      cleanText = cleanText
        .replace(/<(think|thought)[^>]*>[\s\S]*?<\/\1>/gi, '')
        .replace(/<\/?(think|thought)[^>]*>/gi, '')
        .trim();
      if (cleanText === 'null' || cleanText === '') {
        cleanText = '';
      }
    }
    return {
      ...data,
      aiResponse: cleanText,
    };
  },

  async getMentorStatus(): Promise<{ service: string; provider: string; defaultModel: string; fallbackModel?: string; isConfigured: boolean; status: string }> {
    try {
      const res = await fetch(`${API_BASE}/mentor/status`);
      if (!res.ok) throw new Error('Status error');
      return await res.json();
    } catch {
      return {
        service: 'CodeMentor AI Programming Mentor Agent',
        provider: 'OpenRouter API',
        defaultModel: 'tencent/hy4',
        fallbackModel: 'deepseek/deepseek-chat',
        isConfigured: false,
        status: 'UP',
      };
    }
  },
};
