import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { User, LoginPayload, RegisterPayload } from '../types';
import { api, authStorage, SessionVerificationError } from '../services/api';

interface AuthContextType {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  authError: string | null;
  retryVerification: () => Promise<void>;
  login: (payload: LoginPayload) => Promise<void>;
  register: (payload: RegisterPayload) => Promise<void>;
  loginAsDemo: () => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Never treat a cached localStorage user as authenticated until server verification succeeds
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(() => authStorage.getToken());
  const [isSessionVerified, setIsSessionVerified] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(() => Boolean(authStorage.getToken()));
  const [authError, setAuthError] = useState<string | null>(null);

  const verificationEpochRef = useRef<number>(0);
  const verificationInFlightRef = useRef<{ epoch: number; promise: Promise<void> } | null>(null);
  const isMountedRef = useRef<boolean>(true);

  const invalidatePendingVerifications = useCallback(() => {
    verificationEpochRef.current += 1;
    verificationInFlightRef.current = null;
  }, []);

  const verifyUser = useCallback(async () => {
    const currentEpoch = verificationEpochRef.current;
    if (
      verificationInFlightRef.current &&
      verificationInFlightRef.current.epoch === currentEpoch
    ) {
      return verificationInFlightRef.current.promise;
    }

    const requestEpoch = currentEpoch;
    const runVerification = (async () => {
      try {
        const storedToken = authStorage.getToken();
        if (!storedToken) {
          if (isMountedRef.current && verificationEpochRef.current === requestEpoch) {
            setUser(null);
            setToken(null);
            setIsSessionVerified(false);
            setAuthError(null);
          }
          return;
        }

        if (isMountedRef.current && verificationEpochRef.current === requestEpoch) {
          setIsLoading(true);
          setAuthError(null);
        }

        const verifiedUser = await api.getCurrentUser();
        if (!isMountedRef.current || verificationEpochRef.current !== requestEpoch) {
          return;
        }

        if (verifiedUser) {
          setUser(verifiedUser);
          setToken(authStorage.getToken() ?? storedToken);
          setIsSessionVerified(true);
          setAuthError(null);
        } else {
          // Token expired or rejected (401/403)
          setUser(null);
          setToken(null);
          setIsSessionVerified(false);
          setAuthError(null);
        }
      } catch (err: unknown) {
        if (!isMountedRef.current || verificationEpochRef.current !== requestEpoch) {
          return;
        }

        // Preserve valid stored credentials during transient backend outage/timeout,
        // while keeping isSessionVerified false so protected routes remain locked.
        setUser(null);
        setToken(authStorage.getToken());
        setIsSessionVerified(false);
        if (err instanceof SessionVerificationError) {
          setAuthError(err.message);
        } else {
          setAuthError('Unexpected error while verifying your session. Please try again.');
        }
      } finally {
        if (verificationInFlightRef.current?.epoch === requestEpoch) {
          verificationInFlightRef.current = null;
        }
        if (isMountedRef.current && verificationEpochRef.current === requestEpoch) {
          setIsLoading(false);
        }
      }
    })();

    verificationInFlightRef.current = { epoch: requestEpoch, promise: runVerification };
    return runVerification;
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    void verifyUser();
    return () => {
      isMountedRef.current = false;
    };
  }, [verifyUser]);

  const login = async (payload: LoginPayload) => {
    const response = await api.login(payload);
    invalidatePendingVerifications();
    setUser(response.user);
    setToken(response.token);
    setIsSessionVerified(true);
    setAuthError(null);
    setIsLoading(false);
  };

  const register = async (payload: RegisterPayload) => {
    const response = await api.register(payload);
    invalidatePendingVerifications();
    setUser(response.user);
    setToken(response.token);
    setIsSessionVerified(true);
    setAuthError(null);
    setIsLoading(false);
  };

  const loginAsDemo = async () => {
    try {
      const response = await api.login({
        email: 'candidate@codementor.ai',
        password: 'Password123!',
      });
      invalidatePendingVerifications();
      setUser(response.user);
      setToken(response.token);
      setIsSessionVerified(true);
      setAuthError(null);
      setIsLoading(false);
    } catch {
      // Local fallback for offline/demo operation
      const fallbackUser: User = {
        id: 1,
        name: 'Candidate Demo',
        email: 'candidate@codementor.ai',
        role: 'USER',
        createdAt: new Date().toISOString(),
      };
      const fallbackToken = 'demo-offline-token';
      invalidatePendingVerifications();
      authStorage.setAuth(fallbackToken, fallbackUser);
      setUser(fallbackUser);
      setToken(fallbackToken);
      setIsSessionVerified(true);
      setAuthError(null);
      setIsLoading(false);
    }
  };

  const logout = () => {
    invalidatePendingVerifications();
    authStorage.clearAuth();
    setUser(null);
    setToken(null);
    setIsSessionVerified(false);
    setAuthError(null);
    setIsLoading(false);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isAuthenticated: Boolean(user && token && isSessionVerified),
        isLoading,
        authError,
        retryVerification: verifyUser,
        login,
        register,
        loginAsDemo,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
