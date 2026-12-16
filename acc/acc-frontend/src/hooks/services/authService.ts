const API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://localhost:4001/api';

import { getSessionId, createNewSessionId, clearSessionId } from "@/lib/session";

export class AuthService {
  private _baseUrl = `${API_BASE}/auth`;

  async loginWithGoogle(firebaseLoginRes: any) {
    try {
      const idToken = await firebaseLoginRes.user.getIdToken();

      const backendUrl = `${this._baseUrl}/signup/google/`;
      const res = await fetch(backendUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${idToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: firebaseLoginRes.user.email,
          firstName: firebaseLoginRes._tokenResponse?.firstName,
          lastName: firebaseLoginRes._tokenResponse?.lastName,
        }),
      });

      if (!res.ok) {
        const errorText = await res.text();
        throw new Error(
          `Login failed: ${res.status} ${res.statusText} - ${errorText}`
        );
      }
    } catch (error) {
      console.error("Login with google failed!", error);
      throw error;
    }
  }

  async signup({
    email,
    password,
    firstName,
    lastName,
  }: {
    email: string;
    password: string;
    firstName: string;
    lastName: string;
  }) {
    try {
      const backendUrl = `${this._baseUrl}/signup`;
      const res = await fetch(backendUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email, password, firstName, lastName }),
      });

      if (!res.ok) {
        const errorText = await res.text();
        throw new Error(
          `Signup failed: ${res.status} ${res.statusText} - ${errorText}`
        );
      }

      return res.json();
    } catch (error) {
      console.error("Signup failed!", error);
      throw error;
    }
  }

  async accountSync(idToken: string, sessionId?: string) {
    try {
      const effectiveSessionId = sessionId || getSessionId() || createNewSessionId();
      const backendUrl = `${this._baseUrl}/sync`;
      const res = await fetch(backendUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${idToken}`,
          "Content-Type": "application/json",
          ...(effectiveSessionId ? { "X-Session-Id": effectiveSessionId } : {}),
        },
        body: JSON.stringify({ sessionId: effectiveSessionId }),
      });

      if (!res.ok) {
        const errorText = await res.text();
        let parsedMsg = "";
        try {
          const parsed = JSON.parse(errorText);
          parsedMsg = parsed?.message || "";
        } catch {
          // ignore non-JSON
        }
        throw new Error(
          parsedMsg || `Sync failed: ${res.status} ${res.statusText} - ${errorText}`
        );
      }

      return res.json();
    } catch (error) {
      console.error("Account sync failed!", error);
      throw error;
    }
  }

  async logoutSession(idToken?: string | null) {
    const sessionId = getSessionId();
    if (!idToken || !sessionId) {
      clearSessionId();
      return;
    }
    try {
      await fetch(`${this._baseUrl}/logout`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${idToken}`,
          "Content-Type": "application/json",
          "X-Session-Id": sessionId,
        },
        body: JSON.stringify({ sessionId }),
      });
    } catch (error) {
      console.warn("Session logout notification failed:", error);
    } finally {
      clearSessionId();
    }
  }

  async resendVerification(email: string) {
    try {
      const backendUrl = `${this._baseUrl}/resend-verification`;
      const res = await fetch(backendUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email }),
      });

      if (!res.ok) {
        const errorText = await res.text();
        throw new Error(
          `Failed to resend verification: ${res.status} ${res.statusText} - ${errorText}`
        );
      }

      return res.json();
    } catch (error) {
      console.error("Resend verification failed!", error);
      throw error;
    }
  }

  async forgotPassword(email: string) {
    try {
      const backendUrl = `${this._baseUrl}/forgot-password`;
      const res = await fetch(backendUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email }),
      });

      if (!res.ok) {
        const errorText = await res.text();
        throw new Error(
          `Failed to send reset email: ${res.status} ${res.statusText} - ${errorText}`
        );
      }

      return res.json();
    } catch (error) {
      console.error("Forgot password failed!", error);
      throw error;
    }
  }
}
export const authService = new AuthService();
export default authService;
