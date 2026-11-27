// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from '../src/context/AuthContext';
import { ProtectedRoute } from '../src/components/ProtectedRoute';
import {
  api,
  authStorage,
  SESSION_VERIFICATION_TIMEOUT_MS,
  SessionVerificationError,
} from '../src/services/api';
import { User } from '../src/types';

const mockUser: User = {
  id: 42,
  name: 'Test Engineer',
  email: 'engineer@codementor.ai',
  role: 'USER',
};

const newerUser: User = {
  id: 99,
  name: 'Newer Signed-In User',
  email: 'newer@codementor.ai',
  role: 'USER',
};

function renderWithAuthRoutes(initialPath: string = '/interview-setup', strictMode: boolean = false) {
  const tree = (
    <MemoryRouter initialEntries={[initialPath]}>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<div>Login Page</div>} />
          <Route
            path="/interview-setup"
            element={
              <ProtectedRoute>
                <div>Interview Setup Protected Content</div>
              </ProtectedRoute>
            }
          />
        </Routes>
      </AuthProvider>
    </MemoryRouter>
  );

  return render(strictMode ? <React.StrictMode>{tree}</React.StrictMode> : tree);
}

describe('Session verification, race-condition safety & ProtectedRoute reliability', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('verifies valid session via /api/auth/me and unlocks protected route', async () => {
    authStorage.setAuth('valid.jwt.token', mockUser);

    let resolveFetch!: (value: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );

    renderWithAuthRoutes('/interview-setup');

    expect(screen.getByText('Verifying session...')).toBeTruthy();
    expect(screen.queryByText('Interview Setup Protected Content')).toBeNull();

    resolveFetch(
      new Response(JSON.stringify(mockUser), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await waitFor(() => {
      expect(screen.getByText('Interview Setup Protected Content')).toBeTruthy();
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toContain('/auth/me');
    expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer valid.jwt.token');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('clears stored auth and redirects to /login on expired JWT / HTTP 401', async () => {
    authStorage.setAuth('expired.jwt.token', mockUser);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(null, { status: 401 })
    );

    renderWithAuthRoutes('/interview-setup');

    await waitFor(() => {
      expect(screen.getByText('Login Page')).toBeTruthy();
    });

    expect(screen.queryByText('Verifying session...')).toBeNull();
    expect(screen.queryByText('Interview Setup Protected Content')).toBeNull();
    expect(authStorage.getToken()).toBeNull();
    expect(authStorage.getUser()).toBeNull();
  });

  it('aborts hanging /api/auth/me request on backend timeout and preserves stored credentials', async () => {
    authStorage.setAuth('valid.jwt.token', mockUser);

    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal as AbortSignal | undefined;
        signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    });

    await expect(api.getCurrentUser(25)).rejects.toMatchObject({
      name: 'SessionVerificationError',
      code: 'TIMEOUT',
    });

    expect(authStorage.getToken()).toBe('valid.jwt.token');
    expect(authStorage.getUser()).toEqual(mockUser);
  });

  it('handles network failure without clearing stored credentials and offers retry', async () => {
    authStorage.setAuth('valid.jwt.token', mockUser);

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify(mockUser), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );

    renderWithAuthRoutes('/interview-setup');

    await waitFor(() => {
      expect(screen.getByText('Session verification unavailable')).toBeTruthy();
    });

    expect(screen.queryByText('Verifying session...')).toBeNull();
    expect(screen.queryByText('Interview Setup Protected Content')).toBeNull();
    expect(authStorage.getToken()).toBe('valid.jwt.token');

    fireEvent.click(screen.getByRole('button', { name: /Retry Verification/i }));

    await waitFor(() => {
      expect(screen.getByText('Interview Setup Protected Content')).toBeTruthy();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('handles unexpected exceptions in verification and clears timeout in finally', async () => {
    authStorage.setAuth('valid.jwt.token', mockUser);
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('Unexpected runtime failure'));

    await expect(api.getCurrentUser(5000)).rejects.toBeInstanceOf(SessionVerificationError);
    expect(clearTimeoutSpy).toHaveBeenCalled();

    vi.spyOn(api, 'getCurrentUser').mockRejectedValueOnce(new Error('Raw unexpected error'));

    renderWithAuthRoutes('/interview-setup');

    await waitFor(() => {
      expect(screen.getByText('Session verification unavailable')).toBeTruthy();
    });
    expect(screen.queryByText('Verifying session...')).toBeNull();
    expect(screen.queryByText('Interview Setup Protected Content')).toBeNull();
  });

  it('always resolves loading state and deduplicates concurrent StrictMode verification calls', async () => {
    authStorage.setAuth('valid.jwt.token', mockUser);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(mockUser), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    renderWithAuthRoutes('/interview-setup', true);

    await waitFor(() => {
      expect(screen.getByText('Interview Setup Protected Content')).toBeTruthy();
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps protected routes secure when backend is unavailable even with cached user in storage', async () => {
    authStorage.setAuth('cached.jwt.token', mockUser);

    vi.spyOn(api, 'getCurrentUser').mockRejectedValueOnce(
      new SessionVerificationError('TIMEOUT', 'Session verification timed out.')
    );

    const AuthStateProbe: React.FC = () => {
      const { isAuthenticated, isLoading, user } = useAuth();
      return (
        <div>
          <span data-testid="auth-flag">{String(isAuthenticated)}</span>
          <span data-testid="loading-flag">{String(isLoading)}</span>
          <span data-testid="user-flag">{user ? user.email : 'none'}</span>
        </div>
      );
    };

    render(
      <MemoryRouter initialEntries={['/interview-setup']}>
        <AuthProvider>
          <AuthStateProbe />
          <Routes>
            <Route path="/login" element={<div>Login Page</div>} />
            <Route
              path="/interview-setup"
              element={
                <ProtectedRoute>
                  <div>Secret Interview Setup</div>
                </ProtectedRoute>
              }
            />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('loading-flag').textContent).toBe('false');
    });

    expect(screen.getByTestId('auth-flag').textContent).toBe('false');
    expect(screen.getByTestId('user-flag').textContent).toBe('none');
    expect(screen.queryByText('Secret Interview Setup')).toBeNull();
    expect(screen.getByText('Session verification unavailable')).toBeTruthy();
  });

  it('1. preserves newer login session when initial verification settles late while login is pending', async () => {
    authStorage.setAuth('stale.jwt.token', mockUser);

    let resolveVerify!: (value: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      if (String(url).includes('/auth/me')) {
        return new Promise<Response>((resolve) => {
          resolveVerify = resolve;
        });
      }
      if (String(url).includes('/auth/login')) {
        return Promise.resolve(
          new Response(JSON.stringify({ token: 'fresh.login.token', type: 'Bearer', user: newerUser }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${String(url)}`));
    });

    const Probe: React.FC = () => {
      const { login, user, token, isAuthenticated, isLoading } = useAuth();
      return (
        <div>
          <span data-testid="email">{user?.email ?? 'none'}</span>
          <span data-testid="token">{token ?? 'none'}</span>
          <span data-testid="auth">{String(isAuthenticated)}</span>
          <span data-testid="loading">{String(isLoading)}</span>
          <button type="button" onClick={() => void login({ email: newerUser.email, password: 'Password123!' })}>
            Trigger Login
          </button>
        </div>
      );
    };

    render(
      <MemoryRouter>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </MemoryRouter>
    );

    expect(screen.getByTestId('loading').textContent).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Login' }));

    await waitFor(() => {
      expect(screen.getByTestId('email').textContent).toBe(newerUser.email);
      expect(screen.getByTestId('auth').textContent).toBe('true');
      expect(screen.getByTestId('loading').textContent).toBe('false');
    });

    // Stale initial verification resolves after login with old user -> must NOT overwrite newer login
    await act(async () => {
      resolveVerify(
        new Response(JSON.stringify(mockUser), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    });

    expect(screen.getByTestId('email').textContent).toBe(newerUser.email);
    expect(screen.getByTestId('token').textContent).toBe('fresh.login.token');
    expect(screen.getByTestId('auth').textContent).toBe('true');
    expect(authStorage.getToken()).toBe('fresh.login.token');
  });

  it('2 & 5. keeps user logged out when logout occurs during pending verification and stale 200 resolves later', async () => {
    authStorage.setAuth('pending.jwt.token', mockUser);

    let resolveVerify!: (value: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      return new Promise<Response>((resolve) => {
        resolveVerify = resolve;
      });
    });

    const Probe: React.FC = () => {
      const { logout, user, token, isAuthenticated, isLoading } = useAuth();
      return (
        <div>
          <span data-testid="email">{user?.email ?? 'none'}</span>
          <span data-testid="token">{token ?? 'none'}</span>
          <span data-testid="auth">{String(isAuthenticated)}</span>
          <span data-testid="loading">{String(isLoading)}</span>
          <button type="button" onClick={logout}>
            Trigger Logout
          </button>
        </div>
      );
    };

    render(
      <MemoryRouter>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </MemoryRouter>
    );

    expect(screen.getByTestId('loading').textContent).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Logout' }));

    expect(screen.getByTestId('auth').textContent).toBe('false');
    expect(screen.getByTestId('loading').textContent).toBe('false');
    expect(authStorage.getToken()).toBeNull();

    // Delayed 200 OK from pre-logout verification must NEVER restore the logged-out session
    await act(async () => {
      resolveVerify(
        new Response(JSON.stringify(mockUser), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    });

    expect(screen.getByTestId('email').textContent).toBe('none');
    expect(screen.getByTestId('token').textContent).toBe('none');
    expect(screen.getByTestId('auth').textContent).toBe('false');
    expect(authStorage.getToken()).toBeNull();
  });

  it('3. preserves newer registration session when initial verification settles while registration succeeds', async () => {
    authStorage.setAuth('stale.jwt.token', mockUser);

    let rejectVerify!: (reason?: unknown) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      if (String(url).includes('/auth/me')) {
        return new Promise<Response>((_resolve, reject) => {
          rejectVerify = reject;
        });
      }
      if (String(url).includes('/auth/register')) {
        return Promise.resolve(
          new Response(JSON.stringify({ token: 'fresh.register.token', type: 'Bearer', user: newerUser }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${String(url)}`));
    });

    const Probe: React.FC = () => {
      const { register, user, isAuthenticated, authError } = useAuth();
      return (
        <div>
          <span data-testid="email">{user?.email ?? 'none'}</span>
          <span data-testid="auth">{String(isAuthenticated)}</span>
          <span data-testid="error">{authError ?? 'none'}</span>
          <button
            type="button"
            onClick={() =>
              void register({ name: newerUser.name, email: newerUser.email, password: 'Password123!' })
            }
          >
            Trigger Register
          </button>
        </div>
      );
    };

    render(
      <MemoryRouter>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Register' }));

    await waitFor(() => {
      expect(screen.getByTestId('email').textContent).toBe(newerUser.email);
      expect(screen.getByTestId('auth').textContent).toBe('true');
    });

    // Stale pre-registration verification fails later -> must NOT clear session or set authError
    await act(async () => {
      rejectVerify(new TypeError('Failed to fetch'));
    });

    expect(screen.getByTestId('email').textContent).toBe(newerUser.email);
    expect(screen.getByTestId('auth').textContent).toBe('true');
    expect(screen.getByTestId('error').textContent).toBe('none');
    expect(authStorage.getToken()).toBe('fresh.register.token');
  });

  it('4. stale HTTP 401 does NOT clear a newly issued token in localStorage or React state', async () => {
    authStorage.setAuth('expired.old.token', mockUser);

    let resolveVerify!: (value: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      if (String(url).includes('/auth/me')) {
        return new Promise<Response>((resolve) => {
          resolveVerify = resolve;
        });
      }
      if (String(url).includes('/auth/login')) {
        return Promise.resolve(
          new Response(JSON.stringify({ token: 'newly.issued.token', type: 'Bearer', user: newerUser }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${String(url)}`));
    });

    const Probe: React.FC = () => {
      const { login, token, isAuthenticated } = useAuth();
      return (
        <div>
          <span data-testid="token">{token ?? 'none'}</span>
          <span data-testid="auth">{String(isAuthenticated)}</span>
          <button type="button" onClick={() => void login({ email: newerUser.email, password: 'Password123!' })}>
            Sign In
          </button>
        </div>
      );
    };

    render(
      <MemoryRouter>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

    await waitFor(() => {
      expect(screen.getByTestId('token').textContent).toBe('newly.issued.token');
      expect(screen.getByTestId('auth').textContent).toBe('true');
    });

    await act(async () => {
      resolveVerify(new Response(null, { status: 401 }));
    });

    expect(authStorage.getToken()).toBe('newly.issued.token');
    expect(authStorage.getUser()).toEqual(newerUser);
    expect(screen.getByTestId('token').textContent).toBe('newly.issued.token');
    expect(screen.getByTestId('auth').textContent).toBe('true');
  });

  it('6. HTTP 403 clears the rejected current credentials and redirects to /login', async () => {
    authStorage.setAuth('forbidden.jwt.token', mockUser);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(null, { status: 403 })
    );

    renderWithAuthRoutes('/interview-setup');

    await waitFor(() => {
      expect(screen.getByText('Login Page')).toBeTruthy();
    });

    expect(authStorage.getToken()).toBeNull();
    expect(authStorage.getUser()).toBeNull();
    expect(screen.queryByText('Interview Setup Protected Content')).toBeNull();
  });

  it.each([500, 502, 503])(
    '7. HTTP %i server outage preserves credentials and displays retry UI',
    async (status) => {
      authStorage.setAuth('valid.jwt.token', mockUser);

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(null, { status })
      );

      renderWithAuthRoutes('/interview-setup');

      await waitFor(() => {
        expect(screen.getByText('Session verification unavailable')).toBeTruthy();
      });

      expect(screen.getByRole('button', { name: /Retry Verification/i })).toBeTruthy();
      expect(screen.queryByText('Interview Setup Protected Content')).toBeNull();
      expect(authStorage.getToken()).toBe('valid.jwt.token');
      expect(authStorage.getUser()).toEqual(mockUser);
    }
  );

  it('8. empty localStorage resolves loading immediately without calling /api/auth/me', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const Probe: React.FC = () => {
      const { isLoading, isAuthenticated } = useAuth();
      return (
        <div>
          <span data-testid="loading">{String(isLoading)}</span>
          <span data-testid="auth">{String(isAuthenticated)}</span>
        </div>
      );
    };

    render(
      <MemoryRouter initialEntries={['/interview-setup']}>
        <AuthProvider>
          <Probe />
          <Routes>
            <Route path="/login" element={<div>Login Page</div>} />
            <Route
              path="/interview-setup"
              element={
                <ProtectedRoute>
                  <div>Interview Setup Protected Content</div>
                </ProtectedRoute>
              }
            />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    );

    expect(screen.getByTestId('loading').textContent).toBe('false');
    expect(screen.getByTestId('auth').textContent).toBe('false');
    expect(screen.getByText('Login Page')).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('9. aborts hanging session verification after the 12-second timeout and shows retry UI', async () => {
    vi.useFakeTimers();
    authStorage.setAuth('valid.jwt.token', mockUser);

    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal as AbortSignal | undefined;
        signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    });

    renderWithAuthRoutes('/interview-setup');

    expect(screen.getByText('Verifying session...')).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_VERIFICATION_TIMEOUT_MS - 1);
    });
    expect(screen.getByText('Verifying session...')).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(screen.queryByText('Verifying session...')).toBeNull();
    expect(screen.getByText('Session verification unavailable')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Retry Verification/i })).toBeTruthy();
    expect(screen.queryByText('Interview Setup Protected Content')).toBeNull();
    expect(authStorage.getToken()).toBe('valid.jwt.token');
  });
});
