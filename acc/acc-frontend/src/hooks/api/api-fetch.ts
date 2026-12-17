import {
  ACCESS_TOKEN_KEY,
  REFRESH_TOKEN_KEY,
  useAuthStore,
} from "@/stores/auth-store";
import { AuthService } from "@/hooks/services/authService";
import { clearSessionId, getSessionId } from "@/lib/session";

const authService = new AuthService();
let refreshPromise: Promise<string | null> | null = null;

export const getAccessToken = (): string | null => {
  return (
    useAuthStore.getState().accessToken ||
    localStorage.getItem(ACCESS_TOKEN_KEY)
  );
};

export const refreshAccessToken = async (): Promise<string | null> => {
  if (refreshPromise) return refreshPromise;

  const refresh =
    useAuthStore.getState().refreshToken ||
    localStorage.getItem(REFRESH_TOKEN_KEY);
  if (!refresh) return null;

  refreshPromise = (async () => {
    try {
      const res = await authService.refreshToken(refresh);
      useAuthStore.getState().setTokens(res.accessToken, res.refreshToken);
      return res.accessToken;
    } catch {
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
};

const executeFetch = async (
  url: string,
  options: RequestInit,
  token: string | null,
  timeoutMs: number
): Promise<Response> => {
  const isFormData = options.body instanceof FormData;
  const sessionId = getSessionId();
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(sessionId ? { "X-Session-Id": sessionId } : {}),
    ...(isFormData ? {} : { "Content-Type": "application/json" }),
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, headers, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
  }
};

export const apiFetch = async <T>(
  url: string,
  options: RequestInit = {},
  timeoutMs: number = 60000
): Promise<T | null> => {
  try {
    let token = getAccessToken();
    let res = await executeFetch(url, options, token, timeoutMs);

    if (res.status === 401) {
      const newToken = await refreshAccessToken();
      if (newToken) {
        token = newToken;
        res = await executeFetch(url, options, token, timeoutMs);
      }
    }

    if (res.status === 204) {
      return undefined as T;
    }
    if (res.status === 404 && options?.method === "PUT") {
      return null as T;
    }

    const text = await res.text();
    const safeJson = (t: string) => {
      try {
        return t ? JSON.parse(t) : null;
      } catch {
        return null;
      }
    };

    const data = safeJson(text);

    if (!res.ok) {
      if (res.status === 401) {
        console.warn("Unauthorized request, clearing user and redirecting to login");
        clearSessionId();
        useAuthStore.getState().clearUser();
        if (!window.location.pathname.startsWith("/auth")) {
          window.location.href = "/auth";
        }
        return null;
      }

      let errorMessage = `Request failed with status ${res.status}`;
      if (data?.message) {
        errorMessage = data.message;
      } else if (res.statusText) {
        errorMessage = res.statusText;
      } else if (text && text.length < 200) {
        errorMessage = text;
      }

      throw new Error(errorMessage);
    }

    return data as T;
  } catch (error: any) {
    if (error.name === "AbortError") {
      throw new Error("Request timed out. Please try again.");
    }
    throw error;
  }
};
