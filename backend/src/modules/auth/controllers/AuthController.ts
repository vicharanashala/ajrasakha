import {
  SignUpBody,
  ChangePasswordBody,
  LoginBody,
  GoogleSignUpBody,
  ResendVerificationBody,
  ForgotPasswordBody,
  ResetPasswordBody,
  SignUpResponse,
  ChangePasswordResponse,
  AuthErrorResponse,
  LoginResponse,
  SyncAccountResponse,
  AdminCreateReviewUserBody,
} from '#auth/classes/validators/AuthValidators.js';
import { IAuthService } from '#auth/interfaces/IAuthService.js';
import { IUser } from '#root/shared/interfaces/models.js';
import { LocalLoginRateLimiter, PasswordResetRateLimiter } from '#root/shared/middleware/rateLimiter.js';
import { ChangePasswordError } from '#auth/services/FirebaseAuthService.js';
import { injectable, inject } from 'inversify';
import {
  JsonController,
  Post,
  HttpCode,
  Body,
  Authorized,
  Patch,
  Req,
  HeaderParam,
  HttpError,
  OnUndefined,
  CurrentUser,
  ForbiddenError,
  UseBefore,
  Get,
  BadRequestError,
} from 'routing-controllers';
import { IsBoolean } from 'class-validator';
import { AUTH_TYPES } from '#auth/types.js';
import { OpenAPI, ResponseSchema } from 'routing-controllers-openapi';
import { appConfig } from '#root/config/app.js';
import { setEnableLogin } from '#root/config/authSettings.js';

class FirebaseLoginConfigBody {
  @IsBoolean()
  enableFirebaseLogin!: boolean;
}

@OpenAPI({
  tags: ['Authentication'],
  description: 'Authentication and authorization operations'
})
@JsonController('/auth')
@injectable()
export class AuthController {
  constructor(
    @inject(AUTH_TYPES.AuthService)
    private readonly authService: IAuthService,
  ) { }

  @OpenAPI({
    summary: 'Register a new user account',
    description:
      'Registers a new user using Firebase Authentication and stores additional user details in the application database. This is typically the first step for any new user to access the system.',
  })
  @ResponseSchema(SignUpResponse, {
    statusCode: 201,
    description: 'User registered successfully. A verification email has been sent.',
  })
  @ResponseSchema(AuthErrorResponse, {
    statusCode: 400,
    description: 'Bad request - Invalid email format, weak password, or missing required fields',
  })
  @ResponseSchema(AuthErrorResponse, {
    statusCode: 409,
    description: 'Conflict - Email already registered',
  })
  @Post('/signup')
  @HttpCode(201)
  @OnUndefined(201)
  async signup(@Body() body: SignUpBody) {
    const result = await this.authService.signup(body);
    const isDevelopment = appConfig.isDevelopment
    // Local login has no verification email; the account only waits for admin approval.
    const message = isDevelopment
      ? "Registration completed!"
      : appConfig.enableFirebaseLogin
        ? "Please check your email to verify your account."
        : "Registration completed! Your account needs admin approval before you can log in.";
    return { success: true, message, ...result };
  }

  @OpenAPI({
    summary: 'Register a new user account',
    description: 'Registers a new user using Firebase Authentication and stores additional user details in the application database. This is typically the first step for any new user to access the system.',
  })
  @ResponseSchema(ChangePasswordResponse, {
    statusCode: 201,
    description: 'User registered successfully via Google OAuth',
  })
  @ResponseSchema(AuthErrorResponse, {
    statusCode: 400,
    description: 'Bad request - Invalid or expired token',
  })
  @ResponseSchema(AuthErrorResponse, {
    statusCode: 401,
    description: 'Unauthorized - Missing or invalid Firebase token',
  })
  @Post('/signup/google')
  @HttpCode(201)
  async googleSignup(@Body() body: GoogleSignUpBody, @Req() req: any) {
    await this.authService.googleSignup(
      body,
      req.headers.authorization?.split(' ')[1],
    );
    return { success: true, message: 'User registered successfully' };
  }

  @OpenAPI({
    summary: 'Create a review system user',
    description:
      'Allows an admin to create a review system coordinator user in Firebase Authentication and the application users collection without email verification.',
  })
  @ResponseSchema(ChangePasswordResponse, {
    statusCode: 201,
    description: 'Review system user created successfully',
  })
  @Authorized(['admin'])
  @Post('/admin/review-users')
  @HttpCode(201)
  async adminCreateReviewUser(
    @Body() body: AdminCreateReviewUserBody,
    @CurrentUser() currentUser: IUser,
  ) {
    // The global authorizationChecker does not enforce @Authorized roles, so the admin check is done here.
    if (currentUser?.role !== 'admin') {
      throw new ForbiddenError('Only admins can create review system users');
    }
    const user = await this.authService.adminCreateReviewUser(body);
    return {
      success: true,
      message: 'Review system user created successfully',
      user,
    };
  }

  @Get('/config/firebase-login')
  getFirebaseLoginConfig() {
    return { enableFirebaseLogin: appConfig.enableFirebaseLogin };
  }
  @Authorized()
  @Patch('/config/login')
  async updateLoginConfig(
    @Body() body: FirebaseLoginConfigBody,
    @CurrentUser() currentUser: IUser,
  ) {
    try {
      const enableFirebaseLogin = await setEnableLogin(body.enableFirebaseLogin);
      return { success: true, enableFirebaseLogin };
    } catch (error) {
      throw new BadRequestError(error instanceof Error ? error.message : String(error));
    }
  }

  @OpenAPI({
    summary: 'Change user password',
    description:
      'Allows an authenticated user to update their password. This action is performed via Firebase Authentication and requires the current credentials to be valid.',
  })
  @ResponseSchema(ChangePasswordResponse, {
    statusCode: 200,
    description: 'Password changed successfully',
  })
  @ResponseSchema(AuthErrorResponse, {
    statusCode: 400,
    description: 'Bad request - Password mismatch, weak password, or same as old password',
  })
  @ResponseSchema(AuthErrorResponse, {
    statusCode: 401,
    description: 'Unauthorized - Authentication required',
  })
  @ResponseSchema(AuthErrorResponse, {
    statusCode: 500,
    description: 'Internal server error during password change',
  })
  @Authorized()
  @Patch('/change-password')
  async changePassword(
    @Body() body: ChangePasswordBody,
    @CurrentUser({ required: true }) currentUser: IUser,
  ) {
    try {
      const result = await this.authService.changePassword(body, currentUser);
      // Local login revokes older tokens on password change, so a replacement token is returned.
      return { success: true, message: result.message, idToken: result.idToken, expiresIn: result.expiresIn };
    } catch (error) {
      if (error instanceof ChangePasswordError) {
        throw new HttpError(400, error.message);
      }
      // Validation and auth errors already carry the right status.
      if (error instanceof HttpError) {
        throw error;
      }
      if (error instanceof Error) {
        throw new HttpError(500, error.message);
      }
      throw new HttpError(500, 'Internal server error');
    }
  }

  @OpenAPI({
    summary: 'Resend verification email',
    description: 'Resends the verification email to the provided email address.',
  })
  @ResponseSchema(ChangePasswordResponse, {
    statusCode: 200,
    description: 'Verification email sent successfully',
  })
  @ResponseSchema(AuthErrorResponse, {
    statusCode: 400,
    description: 'Bad request - Invalid email format or user already verified',
  })
  @ResponseSchema(AuthErrorResponse, {
    statusCode: 404,
    description: 'Not found - User with this email does not exist',
  })
  @Post('/resend-verification')
  async resendVerification(@Body() body: ResendVerificationBody) {
    await this.authService.sendVerificationEmail(body.email);
    return { success: true, message: 'Verification email sent successfully' };
  }

  @OpenAPI({
    summary: 'Send password reset email',
    description: 'Sends a password reset link to the provided email address. Always returns success to prevent email enumeration.',
  })
  @ResponseSchema(ChangePasswordResponse, {
    statusCode: 200,
    description: 'If this email is registered, a password reset link has been sent. (Always returns success to prevent email enumeration)',
  })
  @ResponseSchema(AuthErrorResponse, {
    statusCode: 400,
    description: 'Bad request - Invalid email format',
  })
  @Post('/forgot-password')
  @UseBefore(PasswordResetRateLimiter)
  async forgotPassword(@Body() body: ForgotPasswordBody) {
    await this.authService.sendPasswordResetEmail(body.email);
    return { success: true, message: appConfig.enableFirebaseLogin ? 'If this email is registered, a password reset link has been sent.' : 'If this email is registered, a reset code has been sent.' };
  }

  @OpenAPI({
    summary: 'Reset password with emailed code',
    description: 'Sets a new password using the 6 digit code sent by forgot-password. Only available when ENABLE_FIREBASE_LOGIN is false.',
  })
  @ResponseSchema(ChangePasswordResponse, {
    statusCode: 200,
    description: 'Password updated',
  })
  @ResponseSchema(AuthErrorResponse, {
    statusCode: 400,
    description: 'Invalid or expired code, or the new password is not valid',
  })
  @Post('/reset-password')
  @UseBefore(PasswordResetRateLimiter)
  async resetPassword(@Body() body: ResetPasswordBody) {
    await this.authService.resetPasswordWithOtp(body);
    return { success: true, message: 'Password updated successfully. Please log in with your new password.' };
  }

  @OpenAPI({
    summary: 'User login',
    description: 'Authenticates a user with email and password. Returns Firebase ID token and user information on success. Requires email verification in production.',
  })
  @ResponseSchema(LoginResponse, {
    statusCode: 200,
    description: 'Login successful - Returns Firebase tokens and user info',
  })
  @ResponseSchema(AuthErrorResponse, {
    statusCode: 400,
    description: 'Bad request - Missing email or password',
  })
  @ResponseSchema(AuthErrorResponse, {
    statusCode: 401,
    description: 'Unauthorized - Invalid credentials, unverified email, or disabled account',
  })
  @ResponseSchema(AuthErrorResponse, {
    statusCode: 500,
    description: 'Internal server error during login',
  })
  @Post('/login')
  @UseBefore(LocalLoginRateLimiter)
  async login(@Body() body: LoginBody) {
    try {
      const { email, password } = body;
      if (!appConfig.enableFirebaseLogin) {
        return await this.loginWithLocalPassword(email, password);
      }
      const data = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${appConfig.firebase.apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email,
            password,
            returnSecureToken: true,
          }),
        },
      );

      const result: any = await data.json();
      if (!result.idToken) {
        const errorMessage = result.error?.message || 'Invalid email or password';
        throw new HttpError(401, errorMessage);
      }

      //alternative 
      //   const decoded = await admin.auth().verifyIdToken(result.idToken);

      // if (!decoded.email_verified) {
      //   throw new Error('Please verify your email before logging in.');
      // }

      // 2️⃣ Verify email status
      const lookup = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${appConfig.firebase.apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken: result.idToken }),
        }
      );

      const lookupData: any = await lookup.json();
      const userInfo = lookupData.users?.[0];

      if (!userInfo?.emailVerified && !appConfig.isDevelopment) {
        await this.authService.sendVerificationEmail(userInfo.email);
        throw new HttpError(
          401,
          'Please verify your email before logging in. A new verification link has been sent to your email.'
        );
      }

      // Ensure the user exists in database
      const user = await this.authService.syncUserWithDb(
        userInfo.localId,
        userInfo.email,
        userInfo.displayName || ''
      );

      if (user.isVerified === false) {
        throw new HttpError(
          401,
          'Your account is pending admin verification. Please contact an administrator.'
        );
      }

      return result;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(500, 'Internal server error during login');
    }
  }

  // Authenticates against the MongoDB password hash and returns a Firebase-like login payload.
  private async loginWithLocalPassword(email: string, password: string) {
    const { idToken, expiresIn, user } = await this.authService.loginWithPassword(email, password);
    return {
      idToken,
      expiresIn: String(expiresIn),
      localId: user.firebaseUID,
      email: user.email,
      displayName: `${user.firstName || ''} ${user.lastName || ''}`.trim(),
      user,
    };
  }

  @OpenAPI({
    summary: 'Sync account with database',
    description: 'Syncs the Firebase-authenticated user with the application database. Creates or updates the user record.',
  })
  @ResponseSchema(SyncAccountResponse, {
    statusCode: 200,
    description: 'Account synced successfully - Returns user data',
  })
  @ResponseSchema(AuthErrorResponse, {
    statusCode: 400,
    description: 'Bad request - Invalid or expired token',
  })
  @ResponseSchema(AuthErrorResponse, {
    statusCode: 401,
    description: 'Unauthorized - Missing token, invalid token, or unverified email',
  })
  @ResponseSchema(AuthErrorResponse, {
    statusCode: 500,
    description: 'Internal server error during sync',
  })
  @Post('/sync')
  async syncAccount(@HeaderParam('Authorization') token: string) {
    const firebaseToken = token?.split(' ')[1];
    if (!firebaseToken) throw new HttpError(401, 'No token provided');

    try {
      const decodedToken = await this.authService.decodeToken(firebaseToken);

      if (!decodedToken.emailVerified && !appConfig.isDevelopment) {
        throw new HttpError(401, 'Please verify your email before syncing account.');
      }

      const user = await this.authService.syncUserWithDb(
        decodedToken.uid,
        decodedToken.email,
        decodedToken.name
      );

      if (user.isVerified === false) {
        throw new HttpError(
          401,
          'Your account is pending admin verification. Please contact an administrator.'
        );
      }

      return { success: true, user };
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(500, error.message || 'Sync failed');
    }
  }
}
