import { JwtAuthService } from '#root/modules/auth/services/JwtAuthService.js';
import { getFromContainer, Action } from 'routing-controllers';

export async function authorizationChecker(action: Action, roles: string[] = []): Promise<boolean> {
  const jwtAuthService = getFromContainer(JwtAuthService);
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
    const decoded = await jwtAuthService.getCurrentUserFromToken(token, {
      sessionId,
      enforceSession: true,
    });
    if (!decoded?._id) {
      return false;
    }
    if (decoded.role === 'moderator' || decoded.role === 'expert') {
      if (decoded.status === 'in-active') {
        return false;
      }
    } else if (decoded.isBlocked) {
      return false;
    }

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
