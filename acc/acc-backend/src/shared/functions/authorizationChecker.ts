import { FirebaseAuthService } from "#root/modules/auth/services/FirebaseAuthService.js";
import { getFromContainer, Action } from "routing-controllers";
import { getFirebaseAuth } from '#root/config/firebaseAdmin.js';

export async function authorizationChecker(action: Action, roles: string[] = []): Promise<boolean> {
  getFirebaseAuth();
  const firebaseAuthService = getFromContainer(FirebaseAuthService);
  const token =
    action.request.headers.authorization?.split(' ')[1] ||
    (action.request.query?.token as string);
  const sessionId =
    (action.request.headers['x-session-id'] as string) ||
    (action.request.query?.sessionId as string);
  if (!token) {
    return false;
  }
  try {
    const decoded = await firebaseAuthService.getCurrentUserFromToken(token, {
      sessionId,
      enforceSession: true,
    });
    if (!decoded?.firebaseUID) {
      return false;
    }
    if (decoded.role === 'moderator' || decoded.role === 'expert') {
      if (decoded.status === 'in-active') {
        return false;
      }
    } else if (decoded.isBlocked) {
      return false;
    }

    // Role-based authorization check
    if (roles && roles.length > 0) {
      const userRole = decoded.role || '';
      const hasRole = roles.includes(userRole);
      if (!hasRole) {
        return false;
      }
    }
  } catch (error) {
    console.error('Authorization error:', error);
    return false;
  }
  return true;
}

