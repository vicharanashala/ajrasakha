import { auth, googleProvider } from "@/config/firebase";
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from "firebase/auth";
import { create } from "zustand";
import { createJSONStorage, devtools, persist } from "zustand/middleware";
import { clearSessionId } from "@/lib/session";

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
  firebaseUser: User | null;
  loading: boolean;
  error: string | null;
  updateUser: (data: Partial<AuthUser>) => void;
  loginWithGoogle: () => Promise<any>;
  logout: () => Promise<void>;
  initAuthListener: () => void;
  setUser: (user: AuthUser | null) => void;
  isAuthenticated: boolean;
  clearUser: () => void;
  setFirebaseUser: (user: User | null) => void;
}

export const useAuthStore = create<AuthStore>()(
  devtools(
    persist(
      (set) => ({
        user: null,
        loading: false,
        error: null,
        isAuthenticated: false,
        firebaseUser: null,
        setFirebaseUser: (firebaseUser) =>
          set({ firebaseUser }, undefined, "setFirebaseUser"),

        setUser: (user) => set({ user }, undefined, "setUser"),

        clearUser: () => {
          localStorage.removeItem("firebase-auth-token");
          localStorage.removeItem("user-id");
          localStorage.removeItem("user-email");
          localStorage.removeItem("user-firstName");
          localStorage.removeItem("user-lastName");
          clearSessionId();
          set({ user: null, isAuthenticated: false });
        },
        updateUser: (data) =>
          set(
            (state) =>
              state.user
                ? { user: { ...state.user, ...data } }
                : state,
            undefined,
            "updateUser"
          ),
        loginWithGoogle: async (): Promise<any> => {
          set({ loading: true, error: null });
          try {
            const result = await signInWithPopup(auth, googleProvider);
            const authUser: AuthUser = {
              uid: result.user.uid,
              email: result.user.email || "",
              name: result.user.displayName || "",
              avatar: result.user.photoURL || "",
            };
            set(
              { user: authUser, firebaseUser: result.user, loading: false },
              undefined,
              "loginWithGoogle"
            );
            return result;
          } catch (err: any) {
            console.error(err);
            set({ error: err.message || "Login failed", loading: false });
            return null;
          }
        },

        logout: async () => {
          set({ loading: true });
          try {
            await signOut(auth);
            set(
              { user: null, firebaseUser: null, loading: false },
              undefined,
              "logout"
            );
          } catch (err: any) {
            console.error(err);
            set({ error: err.message || "Logout failed", loading: false });
          }
        },

        initAuthListener: () => {
          set({ loading: true });
          onAuthStateChanged(auth, async (firebaseUser) => {
            if (firebaseUser) {
              const authUser: AuthUser = {
                uid: firebaseUser.uid,
                email: firebaseUser.email || "",
                name: firebaseUser.displayName || "",
                avatar: firebaseUser.photoURL || "",
              };

              set({
                user: authUser,
                firebaseUser,
                loading: false,
                isAuthenticated: true,
              });
            } else {
              set({ user: null, firebaseUser: null, loading: false });
            }
          });
        },
      }),
      {
        name: "auth-storage",
        storage: createJSONStorage(() => sessionStorage),
      }
    ),
    { name: "AuthStore", enabled: true }
  )
);
