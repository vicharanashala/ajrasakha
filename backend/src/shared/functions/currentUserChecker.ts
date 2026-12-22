import {FirebaseAuthService} from '#root/modules/auth/services/FirebaseAuthService.js';
import {getFromContainer, UnauthorizedError} from 'routing-controllers';
import {CurrentUserChecker} from 'routing-controllers';
import {Request} from 'express';
import {IUser} from '../interfaces/models.js';
import {appConfig} from '#root/config/app.js';

// ── Dev bypass: skip Firebase when SKIP_DB_CONNECTION is set ──
const SKIP_DB = process.env.SKIP_DB_CONNECTION === 'true';

/** Mock user returned in dev mode (no Firebase / no DB). */
const DEV_MOCK_USER: IUser = {
  _id: '000000000000000000000001',
  firebaseUID: 'dev-mock-uid-001',
  email: 'expert@ajrasakha.dev',
  firstName: 'Dev',
  lastName: 'Expert',
  role: 'expert',
  status: 'active',
  isBlocked: false,
  isVerified: true,
  reputation_score: 100,
  notifications: 0,
  createdAt: new Date(),
  updatedAt: new Date(),
};

export const currentUserChecker: CurrentUserChecker = async (
  action,
): Promise<IUser | null> => {
  const request = action.request as Request;

  // In development with no DB, return a mock user so all @CurrentUser() routes work
  if (appConfig.isDevelopment && SKIP_DB) {
    return DEV_MOCK_USER;
  }

  const authService = getFromContainer(FirebaseAuthService);

  const token = request.headers.authorization?.split(' ')[1];
  if (!token) {
    // throw new UnauthorizedError('No token provided');
    return null;
  }

  try {
    const user = await authService.getCurrentUserFromToken(token);

    if (!user) {
      throw new UnauthorizedError('Invalid token or user not found');
    }

    return user;
  } catch (err) {
    throw new UnauthorizedError('Failed to authenticate user');
  }
};
