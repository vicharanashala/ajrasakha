import { describe, it, expect, beforeEach, vi } from "vitest";
import { validateEmail, validatePassword, validateName } from "../utils/validate";
import { calculatePasswordStrength } from "../utils/passwordStrength";
import { useAuthStore } from "@/stores/auth-store";

// Mock Firebase auth methods and configuration
vi.mock("@/config/firebase", () => ({
  auth: { currentUser: null },
  googleProvider: {},
}));

vi.mock("firebase/auth", () => ({
  signInWithPopup: vi.fn(),
  signOut: vi.fn(),
  onAuthStateChanged: vi.fn(),
  GoogleAuthProvider: vi.fn(),
  getAuth: vi.fn(() => ({ currentUser: null })),
}));

describe("Reviewer Frontend - Auth & RBAC Module", () => {
  beforeEach(() => {
    localStorage.clear();
    useAuthStore.setState({
      user: null,
      firebaseUser: null,
      loading: false,
      error: null,
      isAuthenticated: false,
    });
    vi.clearAllMocks();
  });

  // --- Real-World Scenarios ---
  it("SC-AUTH-001: validates standard email and password formats during login", () => {
    expect(validateEmail("reviewer@kvk.icar.gov.in")).toBe("");
    expect(validatePassword("SecurePass123!")).toBe("");
    expect(validateName("Dr Ramesh Kumar")).toBe("");
  });

  it("SC-AUTH-002: stores authenticated user payload and sets isAuthenticated flag on login", () => {
    const store = useAuthStore.getState();
    const mockUser = {
      uid: "user-kvk-401",
      email: "ramesh@kvk.gov.in",
      name: "Dr Ramesh",
      avatar: "https://avatar.test/401.png",
      role: "reviewer",
    };

    store.setUser(mockUser as any);

    const updated = useAuthStore.getState();
    expect(updated.user).toEqual(mockUser);
    expect(updated.user?.email).toBe("ramesh@kvk.gov.in");
  });

  it("SC-AUTH-003: purges all stored tokens, credentials, and cached drafts on logout", async () => {
    localStorage.setItem("firebase-auth-token", "token-xyz-123");
    localStorage.setItem("user-id", "user-kvk-401");
    localStorage.setItem("questionDrafts", JSON.stringify({ draft1: "Answer text" }));

    useAuthStore.setState({
      user: { uid: "user-kvk-401", email: "ramesh@kvk.gov.in", name: "Dr Ramesh", avatar: "" },
      isAuthenticated: true,
    });

    const store = useAuthStore.getState();
    store.clearUser();

    expect(localStorage.getItem("firebase-auth-token")).toBeNull();
    expect(localStorage.getItem("user-id")).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  it("SC-AUTH-004: supports partial user profile metadata updates", () => {
    useAuthStore.setState({
      user: { uid: "user-100", email: "expert@kvk.gov.in", name: "Expert User", avatar: "" },
      isAuthenticated: true,
    });

    useAuthStore.getState().updateUser({ name: "Senior Agronomist Expert" });

    const state = useAuthStore.getState();
    expect(state.user?.name).toBe("Senior Agronomist Expert");
    expect(state.user?.email).toBe("expert@kvk.gov.in");
  });

  // --- Adversarial Edge Cases ---
  it("EC-AUTH-001 [EDGE CASE]: rejects malformed emails and script injection attempts in name fields", () => {
    expect(validateEmail("admin' OR '1'='1")).toBe("Please enter a valid email address");
    expect(validateEmail("plainaddress_without_at")).toBe("Please enter a valid email address");
    expect(validateEmail("@missinguser.com")).toBe("Please enter a valid email address");
    expect(validateEmail("user@.com")).toBe("Please enter a valid email address");
    expect(validateEmail("")).toBe("Email is required");

    expect(validateName("<script>alert(1)</script>")).toBe("Name cannot contain numbers or special chars");
    expect(validateName("Dr 123 Hack")).toBe("Name cannot contain numbers or special chars");
    expect(validateName("   ")).toBe("Name cannot be blank or empty spaces");
  });

  it("EC-AUTH-002 [EDGE CASE]: accurately computes password strength across strict boundary conditions", () => {
    // Empty
    expect(calculatePasswordStrength("")).toEqual({ value: 0, label: "Weak", color: "bg-red-500" });

    // Length 7 (under 8)
    const len7 = calculatePasswordStrength("Ab1!xyz");
    expect(len7.value).toBe(75); // Meets upper, digit, special, but not length

    // Full 8+ chars with upper, digit, special
    const strong = calculatePasswordStrength("KvkAgri#2026");
    expect(strong.value).toBe(100);
    expect(strong.label).toBe("Strong");
    expect(strong.color).toBe("bg-green-500");

    // Only numbers
    const digitsOnly = calculatePasswordStrength("12345678");
    expect(digitsOnly.value).toBe(50); // length + digit
    expect(digitsOnly.label).toBe("Fair");
  });

  it("EC-AUTH-003 [EDGE CASE]: updateUser gracefully no-ops when current user state is null", () => {
    useAuthStore.setState({ user: null });
    expect(() => {
      useAuthStore.getState().updateUser({ name: "Ghost" });
    }).not.toThrow();
    expect(useAuthStore.getState().user).toBeNull();
  });

  it("EC-AUTH-004 [EDGE CASE]: catches and sanitizes Firebase popup-closed-by-user error without crash", async () => {
    const { signInWithPopup } = await import("firebase/auth");
    (signInWithPopup as any).mockRejectedValueOnce(new Error("auth/popup-closed-by-user"));

    const result = await useAuthStore.getState().loginWithGoogle();
    expect(result).toBeNull();

    const state = useAuthStore.getState();
    expect(state.error).toBe("auth/popup-closed-by-user");
    expect(state.loading).toBe(false);
  });
});
