import 'reflect-metadata';
import {
  JsonController,
  Post,
  HttpCode,
  Body,
  Authorized,
  CurrentUser,
  Patch,
  HeaderParam,
} from 'routing-controllers';
import { inject, injectable } from 'inversify';
import { JwtAuthService } from '../services/JwtAuthService.js';
import type { IUser } from '#shared/interfaces/models.js';

@injectable()
@JsonController('/auth')
export class AuthController {
  constructor(
    @inject(JwtAuthService)
    private readonly authService: JwtAuthService,
  ) { }

  @Post('/signup')
  @HttpCode(201)
  async signup(
    @Body()
    body: {
      email: string;
      password: string;
      firstName: string;
      lastName?: string;
    },
  ) {
    const result = await this.authService.signup(body);
    return {
      success: true,
      message: 'User registered successfully',
      ...result,
    };
  }

  @Post('/login')
  @HttpCode(200)
  async login(
    @Body() body: { email: string; password: string; sessionId?: string },
    @HeaderParam('x-session-id') sessionIdHeader?: string,
  ) {
    const sessionId = (sessionIdHeader || body?.sessionId || '').trim() || undefined;
    const result = await this.authService.login(body.email, body.password, sessionId);
    return {
      success: true,
      ...result,
    };
  }

  @Post('/refresh')
  @HttpCode(200)
  async refresh(@Body() body: { refreshToken: string }) {
    const tokens = await this.authService.refresh(body.refreshToken);
    return {
      success: true,
      ...tokens,
    };
  }

  @Post('/logout')
  @HttpCode(200)
  async logout(
    @HeaderParam('Authorization') token?: string,
    @HeaderParam('x-session-id') sessionIdHeader?: string,
    @Body() body?: { refreshToken?: string; sessionId?: string },
  ) {
    const bearerToken = token?.split(' ')[1];
    const sessionId = (sessionIdHeader || body?.sessionId || '').trim() || undefined;
    if (bearerToken) {
      try {
        const user = await this.authService.getCurrentUserFromToken(bearerToken);
        await this.authService.logout(user._id!.toString(), body?.refreshToken, sessionId);
      } catch {
        // Logout release is best-effort if token already expired
      }
    }
    return { success: true, message: 'Logged out successfully' };
  }

  @Post('/verify-email')
  @HttpCode(200)
  async verifyEmail(@Body() body: { token: string }) {
    await this.authService.verifyEmail(body.token);
    return { success: true, message: 'Email verified successfully' };
  }

  @Post('/resend-verification')
  @HttpCode(200)
  async resendVerification(@Body() body: { email: string }) {
    await this.authService.sendVerificationEmail(body.email);
    return { success: true, message: 'Verification email sent successfully' };
  }

  @Post('/forgot-password')
  @HttpCode(200)
  async forgotPassword(@Body() body: { email: string }) {
    await this.authService.sendPasswordResetEmail(body.email);
    return { success: true, message: 'Password reset link sent successfully' };
  }

  @Post('/reset-password')
  @Post('/reset-password')
  @HttpCode(200)
  async resetPassword(@Body() body: { token: string; newPassword: string }) {
    await this.authService.resetPassword(body.token, body.newPassword);
    return { success: true, message: 'Password updated successfully' };
  }

  @Post('/setup-password')
  @HttpCode(200)
  async setupPassword(
    @Body() body: { email: string; newPassword: string; sessionId?: string },
    @HeaderParam('x-session-id') sessionIdHeader?: string,
  ) {
    const sessionId = (sessionIdHeader || body?.sessionId || '').trim() || undefined;
    const result = await this.authService.setupPassword(body.email, body.newPassword, sessionId);
    return { success: true, message: 'Password set successfully', ...result };
  }

  @Patch('/change-password')
  @HttpCode(200)
  @Authorized()
  async changePassword(
    @CurrentUser() currentUser: IUser,
    @Body() body: { currentPassword: string; newPassword: string },
  ) {
    await this.authService.changePassword(
      currentUser._id!.toString(),
      body.currentPassword,
      body.newPassword,
    );
    return { success: true, message: 'Password changed successfully' };
  }
}
