import { FirebaseAuthService } from '#root/modules/auth/services/FirebaseAuthService.js';
import { getFromContainer, UnauthorizedError } from 'routing-controllers';
import { CurrentUserChecker } from 'routing-controllers';
import { Request } from 'express';
import { IUser } from '../interfaces/models.js';

export const currentUserChecker: CurrentUserChecker = async (
  action,
): Promise<IUser | null> => {
  const request = action.request as Request;
  const authService = getFromContainer(FirebaseAuthService);

  const token =
    request.headers.authorization?.split(' ')[1] ||
    (request.query?.token as string);
  const sessionId =
    (request.headers['x-session-id'] as string) ||
    (request.query?.sessionId as string);
  if (!token) {
    return null;
  }

  try {
    const user = await authService.getCurrentUserFromToken(token, {
      sessionId,
      enforceSession: true,
    });
    if (!user) {
      throw new UnauthorizedError('Invalid token or user not found');
    }
    return user;
  } catch (err) {
    throw new UnauthorizedError('Failed to authenticate user');
  }
};
