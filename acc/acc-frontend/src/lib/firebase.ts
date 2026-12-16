import {
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  signOut,
  createUserWithEmailAndPassword,
  updateProfile,
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword,
} from "firebase/auth";
import { auth, authPersistenceReady } from "@/config/firebase";
import { useAuthStore } from "@/stores/auth-store";
import { UserService } from "@/hooks/services/userService";
import { AuthService } from "@/hooks/services/authService";
import { isDevelopment } from "@/shared/app";
import { createNewSessionId, clearSessionId } from "@/lib/session";

const authService = new AuthService();

export { auth };
export const provider = new GoogleAuthProvider();
const userService = new UserService();

export const loginWithEmail = async (email: string, password: string) => {
  try {
    await authPersistenceReady;
    const result = await signInWithEmailAndPassword(auth, email, password);

    if ((!result.user.emailVerified) && !isDevelopment) {
      try {
        await authService.resendVerification(email);
      } catch (resendError) {
        console.error("Failed to trigger verification resend:", resendError);
      }

      await signOut(auth);
      clearSessionId();
      throw new Error("Please verify your email before logging in. A verification link has been sent to your email address.");
    }

    const sessionId = createNewSessionId();
    const idToken = await result.user.getIdToken();
    let syncResponse: any;
    try {
      syncResponse = await authService.accountSync(idToken, sessionId);
    } catch (syncErr) {
      await signOut(auth).catch(() => {});
      clearSessionId();
      throw syncErr;
    }

    // Fetch user profile from /me (with auth + X-Session-Id headers) to check role access
    const user = await userService.getCurrentUser();
    const allowedRoles = ["call_agent", "supervisor", "admin", "moderator"];
    if (user && !allowedRoles.includes(user.role)) {
      await authService.logoutSession(idToken).catch(() => {});
      await signOut(auth);
      clearSessionId();
      throw new Error("Only call agents, supervisors, and administrators can access this system.");
    }

    return Object.assign(result, { appUser: syncResponse?.user });
  } catch (error) {
    throw error;
  }
};

export const signUpWithEmail = async (
  firstName: string,
  lastName: string,
  email: string,
  password: string
) => {
  try {
    await authPersistenceReady;
    const displayName = `${firstName} ${lastName}`.trim();
    const result = await createUserWithEmailAndPassword(auth, email, password);
    if (result.user) {
      await updateProfile(result.user, { displayName });
      const sessionId = createNewSessionId();
      const idToken = await result.user.getIdToken();
      await authService.accountSync(idToken, sessionId);
      try {
        await authService.resendVerification(email);
      } catch (verifyError) {
        console.warn("Failed to auto-dispatch verification email on signup:", verifyError);
      }
    }
    return result;
  } catch (error) {
    throw error;
  }
};

export const logout = () => {
  signOut(auth);
  clearSessionId();
  useAuthStore.getState().clearUser();
};

export const verifyCurrentPassword = async (
  email: string,
  currentPassword: string
) => {
  if (!auth.currentUser) throw new Error("User not logged in");

  const credential = EmailAuthProvider.credential(email, currentPassword);

  try {
    await reauthenticateWithCredential(auth.currentUser, credential);
    return { success: true };
  } catch (error) {
    return { success: false, error };
  }
};

export const updateUserPassword = async (newPassword: string) => {
  if (!auth.currentUser) throw new Error("User not logged in");

  try {
    await updatePassword(auth.currentUser, newPassword);
    return { success: true };
  } catch (error) {
    return { success: false, error };
  }
};

