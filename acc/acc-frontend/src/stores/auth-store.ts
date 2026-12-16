import { create } from "zustand";
import { devtools, persist } from "zustand/middleware";
import { clearSessionId, getSessionId } from "@/lib/session";

export const ACCESS_TOKEN_KEY = "acc-access-token";
export const REFRESH_TOKEN_KEY = "acc-refresh-token";

export interface AuthUser {
  uid: string;
  email: string;
  name: string;
  avatar?: string;
  role?: string;
  firstName?: string;
  lastName?: string;
}

interface AuthStore {
  user: AuthUser | null;
  accessToken: string | null;
  refreshToken: string | null;
  loading: boolean;
  error: string | null;
  isAuthenticated: boolean;
  updateUser: (data: Partial<AuthUser>) => void;
  setUser: (user: AuthUser | null) => void;
  setAuth: (user: AuthUser, accessToken: string, refreshToken: string) => void;
  setTokens: (accessToken: string, refreshToken: string) => void;
  logout: () => Promise<void>;
  initAuthListener: () => void;
  clearUser: () => void;
}

export const useAuthStore = create<AuthStore>()(
  devtools(
    persist(
      (set, get) => ({
        user: null,
        accessToken: localStorage.getItem(ACCESS_TOKEN_KEY),
        refreshToken: localStorage.getItem(REFRESH_TOKEN_KEY),
        loading: false,
        error: null,
        isAuthenticated: false,

        setUser: (user) =>
          set({ user, isAuthenticated: Boolean(user) }, undefined, "setUser"),

        setAuth: (user, accessToken, refreshToken) => {
          localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
          localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
          set(
            {
              user,
              accessToken,
              refreshToken,
              isAuthenticated: true,
              loading: false,
              error: null,
            },
            undefined,
            "setAuth"
          );
        },

        setTokens: (accessToken, refreshToken) => {
          localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
          localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
          set({ accessToken, refreshToken }, undefined, "setTokens");
        },

        clearUser: () => {
          clearSessionId();
          localStorage.removeItem(ACCESS_TOKEN_KEY);
          localStorage.removeItem(REFRESH_TOKEN_KEY);
          localStorage.removeItem("firebase-auth-token");
          localStorage.removeItem("user-id");
          localStorage.removeItem("user-email");
          localStorage.removeItem("user-firstName");
          localStorage.removeItem("user-lastName");
          set(
            {
              user: null,
              accessToken: null,
              refreshToken: null,
              isAuthenticated: false,
              loading: false,
            },
            undefined,
            "clearUser"
          );
        },

        updateUser: (data) =>
          set(
            (state) =>
              state.user ? { user: { ...state.user, ...data } } : state,
            undefined,
            "updateUser"
          ),

        logout: async () => {
          set({ loading: true });
          const accessToken =
            get().accessToken || localStorage.getItem(ACCESS_TOKEN_KEY);
          const refreshToken =
            get().refreshToken || localStorage.getItem(REFRESH_TOKEN_KEY);

          if (accessToken) {
            try {
              const apiBase =
                import.meta.env.VITE_API_BASE_URL || "http://localhost:4001/api";
              const sessionId = getSessionId();
              await fetch(`${apiBase}/auth/logout`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${accessToken}`,
                  ...(sessionId ? { "X-Session-Id": sessionId } : {}),
                },
                body: JSON.stringify({ refreshToken, sessionId }),
              });
            } catch (err) {
              console.warn("Logout API call failed (clearing local session anyway):", err);
            }
          }

          get().clearUser();
        },

        initAuthListener: () => {
          const token =
            get().accessToken || localStorage.getItem(ACCESS_TOKEN_KEY);
          const refresh =
            get().refreshToken || localStorage.getItem(REFRESH_TOKEN_KEY);

          if (token && get().user) {
            set({
              accessToken: token,
              refreshToken: refresh,
              isAuthenticated: true,
              loading: false,
            });
          } else if (!token && !refresh) {
            set({
              user: null,
              accessToken: null,
              refreshToken: null,
              isAuthenticated: false,
              loading: false,
            });
          } else {
            set({ loading: false });
          }
        },
      }),
      {
        name: "auth-storage",
      }
    ),
    { name: "AuthStore", enabled: true }
  )
);
