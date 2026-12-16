import { getOrCreateSessionId } from "@/lib/session";

const API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://localhost:4001/api';

async function parseError(res: Response, fallback: string): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return fallback;
    try {
      const json = JSON.parse(text);
      return json?.message || fallback;
    } catch {
      return text;
    }
  } catch {
    return fallback;
  }
}

export class AuthService {
  private _baseUrl = `${API_BASE}/auth`;

  async login({ email, password }: { email: string; password: string }) {
    const sessionId = getOrCreateSessionId();
    const res = await fetch(`${this._baseUrl}/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Session-Id": sessionId,
      },
      body: JSON.stringify({ email, password, sessionId }),
    });

    if (!res.ok) {
      const msg = await parseError(res, `Login failed (${res.status})`);
      throw new Error(msg);
    }

    return res.json();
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
    const res = await fetch(`${this._baseUrl}/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, firstName, lastName }),
    });

    if (!res.ok) {
      const msg = await parseError(res, `Signup failed (${res.status})`);
      throw new Error(msg);
    }

    return res.json();
  }

  async refreshToken(refreshToken: string) {
    const res = await fetch(`${this._baseUrl}/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken }),
    });

    if (!res.ok) {
      const msg = await parseError(res, `Token refresh failed (${res.status})`);
      throw new Error(msg);
    }

    return res.json() as Promise<{
      success: boolean;
      accessToken: string;
      refreshToken: string;
    }>;
  }

  async verifyEmail(token: string) {
    const res = await fetch(`${this._baseUrl}/verify-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });

    if (!res.ok) {
      const msg = await parseError(res, `Email verification failed (${res.status})`);
      throw new Error(msg);
    }

    return res.json();
  }

  async resendVerification(email: string) {
    const res = await fetch(`${this._baseUrl}/resend-verification`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });

    if (!res.ok) {
      const msg = await parseError(res, `Failed to resend verification email (${res.status})`);
      throw new Error(msg);
    }

    return res.json();
  }

  async forgotPassword(email: string) {
    const res = await fetch(`${this._baseUrl}/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });

    if (!res.ok) {
      const msg = await parseError(res, `Failed to send password reset email (${res.status})`);
      throw new Error(msg);
    }

    return res.json();
  }

  async resetPassword(token: string, newPassword: string) {
    const res = await fetch(`${this._baseUrl}/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, newPassword }),
    });

    if (!res.ok) {
      const msg = await parseError(res, `Failed to reset password (${res.status})`);
      throw new Error(msg);
    }

    return res.json();
  }

  async setupPassword({
    email,
    newPassword,
  }: {
    email: string;
    newPassword: string;
  }) {
    const sessionId = getOrCreateSessionId();
    const res = await fetch(`${this._baseUrl}/setup-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Session-Id": sessionId,
      },
      body: JSON.stringify({ email, newPassword, sessionId }),
    });

    if (!res.ok) {
      const msg = await parseError(res, `Failed to set password (${res.status})`);
      throw new Error(msg);
    }

    return res.json();
  }

  async changePassword(
    accessToken: string,
    currentPassword: string,
    newPassword: string
  ) {
    const res = await fetch(`${this._baseUrl}/change-password`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ currentPassword, newPassword }),
    });

    if (!res.ok) {
      const msg = await parseError(res, `Failed to change password (${res.status})`);
      throw new Error(msg);
    }

    return res.json();
  }
}
