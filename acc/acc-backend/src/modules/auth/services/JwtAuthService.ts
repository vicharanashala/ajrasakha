import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { injectable, inject } from 'inversify';
import {
  BadRequestError,
  HttpError,
  InternalServerError,
  UnauthorizedError,
} from 'routing-controllers';
import { ClientSession } from 'mongodb';
import { GLOBAL_TYPES } from '#root/types.js';
import { appConfig } from '#root/config/app.js';
import { IUser, isVoiceHandlerRole } from '#shared/interfaces/models.js';
import { BaseService } from '#shared/classes/BaseService.js';
import { IUserRepository } from '#shared/database/interfaces/IUserRepository.js';
import { MongoDatabase } from '#shared/database/providers/mongo/MongoDatabase.js';
import { sendEmailNotification } from '#root/utils/mailer.js';

interface AccessTokenPayload {
  sub: string;
  email: string;
  role: string;
  type: 'access';
  iat?: number;
}

interface RefreshTokenPayload {
  sub: string;
  type: 'refresh';
  jti: string;
}

interface ActionTokenPayload {
  sub: string;
  email: string;
  purpose: 'email_verification' | 'password_reset';
  pwdAt?: number;
}


@injectable()
export class JwtAuthService extends BaseService {
  constructor(
    @inject(GLOBAL_TYPES.UserRepository)
    private userRepository: IUserRepository,
    @inject(GLOBAL_TYPES.Database)
    private database: MongoDatabase,
  ) {
    super(database);
  }

  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  private sanitizeUser(user: IUser): IUser {
    const { password: _p, refreshTokens: _r, ...safeUser } = user;
    return {
      ...safeUser,
      _id: user._id?.toString(),
    };
  }

  private signAccessToken(user: IUser): string {
    const payload: AccessTokenPayload = {
      sub: user._id!.toString(),
      email: user.email,
      role: user.role,
      type: 'access',
    };
    return jwt.sign(payload, appConfig.jwt.secret, {
      expiresIn: appConfig.jwt.accessExpiresIn as jwt.SignOptions['expiresIn'],
    });
  }

  private signRefreshToken(user: IUser): string {
    const payload: RefreshTokenPayload = {
      sub: user._id!.toString(),
      type: 'refresh',
      jti: crypto.randomUUID(),
    };
    return jwt.sign(payload, appConfig.jwt.refreshSecret, {
      expiresIn: appConfig.jwt.refreshExpiresIn as jwt.SignOptions['expiresIn'],
    });
  }

  private async issueTokens(user: IUser): Promise<{ accessToken: string; refreshToken: string }> {
    const accessToken = this.signAccessToken(user);
    const refreshToken = this.signRefreshToken(user);
    await this.userRepository.addRefreshToken(
      user._id!.toString(),
      this.hashToken(refreshToken),
    );
    return { accessToken, refreshToken };
  }

  async signup(params: {
    email: string;
    password: string;
    firstName: string;
    lastName?: string;
  }): Promise<{ user: IUser }> {
    const cleanEmail = (params.email || '').trim().toLowerCase();
    const firstName = (params.firstName || '').trim();
    const lastName = (params.lastName || '').trim();
    const password = params.password || '';

    if (!cleanEmail) throw new BadRequestError('Email address is required');
    if (!firstName) throw new BadRequestError('First name is required');
    if (password.length < 6) {
      throw new BadRequestError('Password must be at least 6 characters');
    }

    const existing = await this.userRepository.findByEmail(cleanEmail);
    if (existing) {
      throw new HttpError(409, 'An account with this email already exists');
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const now = new Date();
    const newUser: Partial<IUser> = {
      email: cleanEmail,
      password: hashedPassword,
      isEmailVerified: appConfig.isDevelopment,
      passwordChangedAt: now,
      firstName,
      lastName,
      role: 'call_agent',
      refreshTokens: [],
    };

    await this._withTransaction(async (session: ClientSession) => {
      const collection = await this.database.getCollection('users');
      const result = await collection.insertOne(
        {
          ...newUser,
          createdAt: now,
          updatedAt: now,
        } as any,
        { session },
      );
      if (!result.insertedId) {
        throw new InternalServerError('Failed to create user in database');
      }
    });

    const createdUser = await this.userRepository.findByEmail(cleanEmail);
    if (!createdUser) {
      throw new InternalServerError('User creation failed');
    }

    if (!appConfig.isDevelopment) {
      try {
        await this.sendVerificationEmail(cleanEmail);
      } catch (err) {
        console.warn(`Failed to dispatch verification email on signup for ${cleanEmail}:`, err);
      }
    }

    return { user: this.sanitizeUser(createdUser) };
  }

  async login(
    email: string,
    password: string,
    sessionId?: string,
  ): Promise<{ accessToken: string; refreshToken: string; user: IUser }> {
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail || !password) {
      throw new BadRequestError('Email and password are required');
    }

    const user = await this.userRepository.findByEmailWithCredentials(cleanEmail);
    if (!user) {
      throw new UnauthorizedError('Invalid email or password');
    }

    if (!user.password) {
      throw new HttpError(
        403,
        'PASSWORD_NOT_SET: Password is not set for this account. Please set up a new password.',
      );
    }

    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) {
      throw new UnauthorizedError('Invalid email or password');
    }

    if (user.isEmailVerified === false && !appConfig.isDevelopment) {
      try {
        await this.sendVerificationEmail(cleanEmail);
      } catch (err) {
        console.warn(`Failed to resend verification email for ${cleanEmail}:`, err);
      }
      throw new HttpError(
        403,
        'EMAIL_NOT_VERIFIED: Please verify your email before logging in. A verification link has been sent to your email address.',
      );
    }

    if (user.role === 'moderator' || user.role === 'expert') {
      if (user.status === 'in-active') {
        throw new UnauthorizedError('Account is inactive');
      }
    } else if (user.isBlocked) {
      throw new UnauthorizedError('Account is blocked');
    }

    let activeUser = user;
    if (isVoiceHandlerRole(activeUser.role)) {
      if (!sessionId) {
        throw new HttpError(400, 'Session ID is required for call agents and supervisors.');
      }
      const { claimed, user: claimedUser } = await this.userRepository.claimActiveSession(
        activeUser._id!.toString(),
        sessionId,
        undefined,
        true,
      );
      if (!claimed) {
        throw new HttpError(
          409,
          'This account is already logged in on another tab or device. Please log out there or ask an Admin to unlock your session.',
        );
      }
      if (claimedUser) {
        activeUser = claimedUser;
      }
    }

    const tokens = await this.issueTokens(activeUser);
    return {
      ...tokens,
      user: this.sanitizeUser(activeUser),
    };
  }

  async refresh(refreshToken: string): Promise<{ accessToken: string; refreshToken: string }> {
    if (!refreshToken) {
      throw new UnauthorizedError('Refresh token is required');
    }

    let decoded: RefreshTokenPayload;
    try {
      decoded = jwt.verify(refreshToken, appConfig.jwt.refreshSecret) as RefreshTokenPayload;
    } catch {
      throw new UnauthorizedError('Invalid or expired refresh token');
    }

    if (decoded.type !== 'refresh' || !decoded.sub) {
      throw new UnauthorizedError('Invalid refresh token');
    }

    const user = await this.userRepository.findByIdWithCredentials(decoded.sub);
    if (!user) {
      throw new UnauthorizedError('User not found');
    }

    const oldHash = this.hashToken(refreshToken);
    if (!user.refreshTokens || !user.refreshTokens.includes(oldHash)) {
      throw new UnauthorizedError('Refresh token has been revoked');
    }

    if (user.isBlocked || ((user.role === 'moderator' || user.role === 'expert') && user.status === 'in-active')) {
      throw new UnauthorizedError('Account is blocked or inactive');
    }

    await this.userRepository.removeRefreshToken(user._id!.toString(), oldHash);
    return await this.issueTokens(user);
  }

  async logout(userId: string, refreshToken?: string, sessionId?: string): Promise<void> {
    if (refreshToken) {
      await this.userRepository.removeRefreshToken(userId, this.hashToken(refreshToken));
    } else {
      await this.userRepository.clearRefreshTokens(userId);
    }
    if (sessionId) {
      await this.userRepository.releaseActiveSession(userId, sessionId);
    }
  }

  async getCurrentUserFromToken(
    token: string,
    options?: { sessionId?: string; enforceSession?: boolean },
  ): Promise<IUser> {
    let decoded: AccessTokenPayload;
    try {
      decoded = jwt.verify(token, appConfig.jwt.secret) as AccessTokenPayload;
    } catch {
      throw new UnauthorizedError('Invalid or expired token');
    }

    if (decoded.type !== 'access' || !decoded.sub) {
      throw new UnauthorizedError('Invalid access token');
    }

    const user = await this.userRepository.findByIdWithCredentials(decoded.sub);
    if (!user) {
      throw new UnauthorizedError('User not found in database');
    }

    if (user.passwordChangedAt && decoded.iat) {
      const changedTimestamp = Math.floor(new Date(user.passwordChangedAt).getTime() / 1000);
      if (decoded.iat < changedTimestamp - 1) {
        throw new UnauthorizedError('Token invalidated by recent password change');
      }
    }

    if (options?.enforceSession && isVoiceHandlerRole(user.role)) {
      const reqSessionId = (options.sessionId || '').trim();
      if (!reqSessionId || !user.activeSessionId || user.activeSessionId !== reqSessionId) {
        throw new UnauthorizedError('Your session is inactive or signed in from another tab/device.');
      }
    }

    return this.sanitizeUser(user);
  }

  async getUserIdFromReq(req: any): Promise<string> {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) {
      throw new UnauthorizedError('No token provided');
    }
    const user = await this.getCurrentUserFromToken(token);
    return user._id!.toString();
  }

  async verifyToken(token: string): Promise<boolean> {
    try {
      await this.getCurrentUserFromToken(token);
      return true;
    } catch {
      return false;
    }
  }

  async sendVerificationEmail(email: string): Promise<void> {
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail) {
      throw new BadRequestError('Email address is required');
    }

    const user = await this.userRepository.findByEmail(cleanEmail);
    if (!user) {
      // Avoid user enumeration
      return;
    }

    const token = jwt.sign(
      {
        sub: user._id!.toString(),
        email: cleanEmail,
        purpose: 'email_verification',
      } satisfies ActionTokenPayload,
      appConfig.jwt.secret,
      { expiresIn: '24h' },
    );

    const link = `${appConfig.frontendUrl.replace(/\/$/, '')}/verify-email?token=${encodeURIComponent(token)}`;
    const html = `
      <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; background-color: #ffffff; border: 1px solid #e4e4e7; border-radius: 12px;">
        <div style="text-align: center; margin-bottom: 24px;">
          <h2 style="color: #059669; margin: 0; font-size: 22px;">Annam Call Centre</h2>
          <p style="color: #71717a; font-size: 14px; margin-top: 4px;">Email Verification</p>
        </div>
        <p style="color: #27272a; font-size: 15px; line-height: 1.6;">Hello,</p>
        <p style="color: #27272a; font-size: 15px; line-height: 1.6;">
          Thank you for registering with the Annam Call Centre portal. Please click the button below to verify your email address:
        </p>
        <div style="text-align: center; margin: 30px 0;">
          <a href="${link}" style="display: inline-block; background-color: #059669; color: #ffffff; padding: 12px 28px; font-size: 15px; font-weight: 600; text-decoration: none; border-radius: 8px;">
            Verify Email Address
          </a>
        </div>
        <p style="color: #71717a; font-size: 13px; line-height: 1.5;">
          If the button doesn't work, copy and paste this link into your browser:<br/>
          <a href="${link}" style="color: #059669; word-break: break-all;">${link}</a>
        </p>
      </div>
    `;

    const sent = await sendEmailNotification(
      cleanEmail,
      'Verify your email - Annam Call Centre',
      `Please verify your email by clicking on the link below:\n\n${link}`,
      html,
    );

    if (!sent) {
      throw new InternalServerError('Failed to dispatch verification email. Please check SMTP configuration.');
    }
  }

  async verifyEmail(token: string): Promise<void> {
    if (!token) throw new BadRequestError('Verification token is required');
    let decoded: ActionTokenPayload;
    try {
      decoded = jwt.verify(token, appConfig.jwt.secret) as ActionTokenPayload;
    } catch {
      throw new BadRequestError('Invalid or expired verification link');
    }

    if (decoded.purpose !== 'email_verification' || !decoded.sub) {
      throw new BadRequestError('Invalid verification token');
    }

    const user = await this.userRepository.findById(decoded.sub);
    if (!user) throw new BadRequestError('User not found');

    await this.userRepository.edit(user._id!.toString(), {
      isEmailVerified: true,
    });
  }

  async sendPasswordResetEmail(email: string): Promise<void> {
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail) {
      throw new BadRequestError('Email address is required');
    }

    const user = await this.userRepository.findByEmailWithCredentials(cleanEmail);
    if (!user) {
      // Security best practice: don't reveal whether the user exists
      console.warn(`Password reset requested for non-existent user: ${cleanEmail}`);
      return;
    }

    const pwdAt = user.passwordChangedAt
      ? new Date(user.passwordChangedAt).getTime()
      : 0;

    const token = jwt.sign(
      {
        sub: user._id!.toString(),
        email: cleanEmail,
        purpose: 'password_reset',
        pwdAt,
      } satisfies ActionTokenPayload,
      appConfig.jwt.secret,
      { expiresIn: '15m' },
    );

    const link = `${appConfig.frontendUrl.replace(/\/$/, '')}/reset-password?token=${encodeURIComponent(token)}`;
    const html = `
      <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; background-color: #ffffff; border: 1px solid #e4e4e7; border-radius: 12px;">
        <div style="text-align: center; margin-bottom: 24px;">
          <h2 style="color: #059669; margin: 0; font-size: 22px;">Annam Call Centre</h2>
          <p style="color: #71717a; font-size: 14px; margin-top: 4px;">Password Setup / Reset Request</p>
        </div>
        <p style="color: #27272a; font-size: 15px; line-height: 1.6;">Hello,</p>
        <p style="color: #27272a; font-size: 15px; line-height: 1.6;">
          Click the button below to set a new password for your Annam Call Centre account:
        </p>
        <div style="text-align: center; margin: 30px 0;">
          <a href="${link}" style="display: inline-block; background-color: #059669; color: #ffffff; padding: 12px 28px; font-size: 15px; font-weight: 600; text-decoration: none; border-radius: 8px;">
            Set Password
          </a>
        </div>
        <p style="color: #71717a; font-size: 13px; line-height: 1.5;">
          This link will expire in 15 minutes. If the button doesn't work, copy and paste this link into your browser:<br/>
          <a href="${link}" style="color: #059669; word-break: break-all;">${link}</a>
        </p>
      </div>
    `;

    const sent = await sendEmailNotification(
      cleanEmail,
      'Set your password - Annam Call Centre',
      `Set your password by clicking on the link below (expires in 15 minutes):\n\n${link}`,
      html,
    );

    if (!sent) {
      throw new InternalServerError('Failed to dispatch password reset email. Please check SMTP configuration.');
    }
  }

  async resetPassword(token: string, newPassword: string): Promise<void> {
    if (!token) throw new BadRequestError('Reset token is required');
    if (!newPassword || newPassword.length < 6) {
      throw new BadRequestError('Password must be at least 6 characters');
    }

    let decoded: ActionTokenPayload;
    try {
      decoded = jwt.verify(token, appConfig.jwt.secret) as ActionTokenPayload;
    } catch {
      throw new BadRequestError('Invalid or expired password reset link');
    }

    if (decoded.purpose !== 'password_reset' || !decoded.sub) {
      throw new BadRequestError('Invalid reset token');
    }

    const user = await this.userRepository.findByIdWithCredentials(decoded.sub);
    if (!user) throw new BadRequestError('User not found');

    const currentPwdAt = user.passwordChangedAt
      ? new Date(user.passwordChangedAt).getTime()
      : 0;
    if ((decoded.pwdAt ?? 0) !== currentPwdAt) {
      throw new BadRequestError('This password reset link has already been used');
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await this.userRepository.edit(user._id!.toString(), {
      password: hashedPassword,
      passwordChangedAt: new Date(),
      refreshTokens: [],
      isEmailVerified: true,
    });
  }

  async setupPassword(
    email: string,
    newPassword: string,
    sessionId?: string,
  ): Promise<{ accessToken: string; refreshToken: string; user: IUser }> {
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail) {
      throw new BadRequestError('Email address is required');
    }
    if (!newPassword || newPassword.length < 6) {
      throw new BadRequestError('Password must be at least 6 characters');
    }

    const user = await this.userRepository.findByEmailWithCredentials(cleanEmail);
    if (!user) {
      throw new UnauthorizedError('Account not found');
    }
    if (user.password) {
      throw new HttpError(
        403,
        'Password is already set for this account. Please sign in or use Forgot Password.',
      );
    }

    if (user.role === 'moderator' || user.role === 'expert') {
      if (user.status === 'in-active') {
        throw new UnauthorizedError('Account is inactive');
      }
    } else if (user.isBlocked) {
      throw new UnauthorizedError('Account is blocked');
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    let updatedUser = await this.userRepository.edit(user._id!.toString(), {
      password: hashedPassword,
      passwordChangedAt: new Date(),
      isEmailVerified: true,
      refreshTokens: [],
    });

    if (isVoiceHandlerRole(updatedUser.role)) {
      if (!sessionId) {
        throw new HttpError(400, 'Session ID is required for call agents and supervisors.');
      }
      const { claimed, user: claimedUser } = await this.userRepository.claimActiveSession(
        updatedUser._id!.toString(),
        sessionId,
        undefined,
        true,
      );
      if (!claimed) {
        throw new HttpError(
          409,
          'This account is already logged in on another tab or device. Please log out there or ask an Admin to unlock your session.',
        );
      }
      if (claimedUser) {
        updatedUser = claimedUser;
      }
    }

    const tokens = await this.issueTokens(updatedUser);
    return {
      ...tokens,
      user: this.sanitizeUser(updatedUser),
    };
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    if (!currentPassword || !newPassword) {
      throw new BadRequestError('Current password and new password are required');
    }
    if (newPassword.length < 6) {
      throw new BadRequestError('New password must be at least 6 characters');
    }

    const user = await this.userRepository.findByIdWithCredentials(userId);
    if (!user) {
      throw new UnauthorizedError('User not found');
    }

    if (user.password) {
      const isValid = await bcrypt.compare(currentPassword, user.password);
      if (!isValid) {
        throw new BadRequestError('Current password is incorrect');
      }
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await this.userRepository.edit(userId, {
      password: hashedPassword,
      passwordChangedAt: new Date(),
      refreshTokens: [],
    });
  }
}
