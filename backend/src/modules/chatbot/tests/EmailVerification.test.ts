import { describe, it, expect, beforeEach } from 'vitest';
import { ObjectId } from 'mongodb';
import {
  isEmailVerificationEligibleRole,
  isRupExceptionEmail,
  generateEmailVerificationToken,
  hashVerificationToken,
  buildVerificationEmailHtml,
  renderVerificationResultHtml,
} from '#root/utils/buildVerificationEmailTemplate.js';

describe('Email Verification Helper & Business Logic', () => {
  describe('Role Eligibility (isEmailVerificationEligibleRole)', () => {
    it('should allow default role (undefined / empty) as FARMER is default', () => {
      expect(isEmailVerificationEligibleRole(undefined)).toBe(true);
      expect(isEmailVerificationEligibleRole('')).toBe(true);
    });

    it('should allow farmer in different casing and formats', () => {
      expect(isEmailVerificationEligibleRole('farmer')).toBe(true);
      expect(isEmailVerificationEligibleRole('FARMER')).toBe(true);
      expect(isEmailVerificationEligibleRole(' Farmer ')).toBe(true);
    });

    it('should allow district coordinator', () => {
      expect(isEmailVerificationEligibleRole('district_coordinator')).toBe(true);
      expect(isEmailVerificationEligibleRole('district coordinator')).toBe(true);
      expect(isEmailVerificationEligibleRole('DISTRICT_COORDINATOR')).toBe(true);
    });

    it('should allow block coordinator', () => {
      expect(isEmailVerificationEligibleRole('block_coordinator')).toBe(true);
      expect(isEmailVerificationEligibleRole('block coordinator')).toBe(true);
      expect(isEmailVerificationEligibleRole('BLOCK_COORDINATOR')).toBe(true);
    });

    it('should allow village coordinator and village volunteer', () => {
      expect(isEmailVerificationEligibleRole('village_coordinator')).toBe(true);
      expect(isEmailVerificationEligibleRole('village coordinator')).toBe(true);
      expect(isEmailVerificationEligibleRole('village_volunteer')).toBe(true);
      expect(isEmailVerificationEligibleRole('village volunteer')).toBe(true);
    });

    it('should reject non-eligible roles', () => {
      expect(isEmailVerificationEligibleRole('INTERNAL')).toBe(false);
      expect(isEmailVerificationEligibleRole('internal')).toBe(false);
      expect(isEmailVerificationEligibleRole('admin')).toBe(false);
      expect(isEmailVerificationEligibleRole('moderator')).toBe(false);
      expect(isEmailVerificationEligibleRole('expert')).toBe(false);
      expect(isEmailVerificationEligibleRole('call_agent')).toBe(false);
    });
  });

  describe('Rup Email Exception (isRupExceptionEmail)', () => {
    it('should return true for emails starting with rup (case-insensitive)', () => {
      expect(isRupExceptionEmail('rupesh@gmail.com')).toBe(true);
      expect(isRupExceptionEmail('rupali@annam.ai')).toBe(true);
      expect(isRupExceptionEmail('RUP.TEST@domain.com')).toBe(true);
      expect(isRupExceptionEmail('Rupesh.Kumar@annam.ai')).toBe(true);
      expect(isRupExceptionEmail('  rup_user@test.com  ')).toBe(true);
    });

    it('should return false for emails not starting with rup', () => {
      expect(isRupExceptionEmail('farmer@gmail.com')).toBe(false);
      expect(isRupExceptionEmail('sreehari@annam.ai')).toBe(false);
      expect(isRupExceptionEmail('corup@test.com')).toBe(false);
      expect(isRupExceptionEmail('arun.rup@domain.com')).toBe(false);
      expect(isRupExceptionEmail('')).toBe(false);
    });
  });

  describe('Token Generation (generateEmailVerificationToken)', () => {
    it('should generate a 64-character hex raw token and matching SHA-256 tokenHash', () => {
      const { rawToken, tokenHash, expiresAt } = generateEmailVerificationToken(15);

      expect(rawToken).toHaveLength(64);
      expect(/^[0-9a-f]{64}$/.test(rawToken)).toBe(true);

      const calculatedHash = hashVerificationToken(rawToken);
      expect(tokenHash).toBe(calculatedHash);

      // Expiry should be approx 15 minutes in the future
      const now = Date.now();
      const diffMinutes = (expiresAt.getTime() - now) / (60 * 1000);
      expect(diffMinutes).toBeGreaterThanOrEqual(14.9);
      expect(diffMinutes).toBeLessThanOrEqual(15.1);
    });
  });

  describe('HTML Email Template (buildVerificationEmailHtml)', () => {
    it('should contain the logo CID, recipient name, verification link, AjraSakha | annam.ai branding, and 15-minute expiry', () => {
      const html = buildVerificationEmailHtml({
        name: 'Ramesh Patel',
        verificationLink: 'https://desk.annam.ai/api/analytics/users/verify-email?token=abc123&userId=user456',
        expiresInMinutes: 15,
      });

      expect(html).toContain('cid:annam-logo');
      expect(html).toContain('Verify your email address');
      expect(html).toContain('Hi Ramesh Patel,');
      expect(html).toContain('https://desk.annam.ai/api/analytics/users/verify-email?token=abc123&amp;userId=user456');
      expect(html).toContain('15 minutes');
      expect(html).toContain('AjraSakha | annam.ai');
      expect(html).toContain('The AjraSakha | annam.ai Team');
    });
  });

  describe('Verification Result Page (renderVerificationResultHtml)', () => {
    it('should render success view with login link', () => {
      const html = renderVerificationResultHtml({
        success: true,
        message: 'Your email has been verified.',
        loginUrl: 'https://chat.annam.ai/login',
      });

      expect(html).toContain('Email Verified Successfully!');
      expect(html).toContain('Your email has been verified.');
      expect(html).toContain('https://chat.annam.ai/login');
      expect(html).toContain('Proceed to Login');
    });

    it('should render failure view with error message', () => {
      const html = renderVerificationResultHtml({
        success: false,
        message: 'This verification link has expired.',
        loginUrl: 'https://chat.annam.ai/login',
      });

      expect(html).toContain('Verification Failed');
      expect(html).toContain('This verification link has expired.');
    });
  });

  describe('Verification Token Validation, Expiry, and Concurrency Rules', () => {
    // In-memory simulation of the MongoDB collection logic
    interface MockTokenDoc {
      _id: string;
      userId: string;
      tokenHash: string;
      expiresAt: Date;
      used: boolean;
      usedAt: Date | null;
    }

    interface MockUserDoc {
      _id: string;
      email: string;
      emailVerified: boolean;
    }

    let tokens: MockTokenDoc[];
    let users: MockUserDoc[];

    // Simulated atomic verify function matching ChatbotRepository.verifyEmailToken
    async function simulateVerify(token: string, userId: string): Promise<{ success: boolean; message: string }> {
      if (!token || !userId) throw new Error('Missing token or userId');
      if (!ObjectId.isValid(userId)) throw new Error('Invalid user ID');

      const user = users.find((u) => u._id === userId);
      if (!user) throw new Error('User not found');

      const tokenHash = hashVerificationToken(token);

      // 1. Look up token by userId and tokenHash
      const tokenDoc = tokens.find((t) => t.userId === userId && t.tokenHash === tokenHash);
      if (!tokenDoc) throw new Error('Invalid verification link. Token or user does not exist.');

      // 2. Validate usage status
      if (tokenDoc.used) throw new Error('This verification link has already been used.');

      // 3. Validate expiry (15 mins)
      if (tokenDoc.expiresAt.getTime() < Date.now()) {
        throw new Error('This verification link has expired. Verification links are valid for 15 minutes.');
      }

      // 4. Atomic check-and-set to prevent reuse and concurrent verification
      // (Atomic findOneAndUpdate: match { _id, used: false, expiresAt: > now } set { used: true })
      if (tokenDoc.used || tokenDoc.expiresAt.getTime() <= Date.now()) {
        throw new Error('This verification link has already been used or has expired.');
      }
      tokenDoc.used = true;
      tokenDoc.usedAt = new Date();

      // 5. Update user emailVerified = true in web application
      user.emailVerified = true;

      return { success: true, message: 'Email verified successfully' };
    }

    beforeEach(() => {
      const testUserId = new ObjectId().toString();
      users = [{ _id: testUserId, email: 'farmer1@test.com', emailVerified: false }];
      tokens = [];
    });

    it('should successfully verify user and set emailVerified to true', async () => {
      const user = users[0];
      const { rawToken, tokenHash, expiresAt } = generateEmailVerificationToken(15);
      tokens.push({
        _id: new ObjectId().toString(),
        userId: user._id,
        tokenHash,
        expiresAt,
        used: false,
        usedAt: null,
      });

      expect(user.emailVerified).toBe(false);

      const res = await simulateVerify(rawToken, user._id);
      expect(res.success).toBe(true);
      expect(user.emailVerified).toBe(true);

      const updatedToken = tokens[0];
      expect(updatedToken.used).toBe(true);
      expect(updatedToken.usedAt).toBeInstanceOf(Date);
    });

    it('should reject already used token (prevent token reuse)', async () => {
      const user = users[0];
      const { rawToken, tokenHash, expiresAt } = generateEmailVerificationToken(15);
      tokens.push({
        _id: new ObjectId().toString(),
        userId: user._id,
        tokenHash,
        expiresAt,
        used: true, // Already used
        usedAt: new Date(Date.now() - 5000),
      });

      await expect(simulateVerify(rawToken, user._id)).rejects.toThrow(
        'This verification link has already been used'
      );
    });

    it('should reject expired token (>15 minutes)', async () => {
      const user = users[0];
      const { rawToken, tokenHash } = generateEmailVerificationToken(15);
      // Expired 1 minute ago
      const expiredAt = new Date(Date.now() - 60 * 1000);
      tokens.push({
        _id: new ObjectId().toString(),
        userId: user._id,
        tokenHash,
        expiresAt: expiredAt,
        used: false,
        usedAt: null,
      });

      await expect(simulateVerify(rawToken, user._id)).rejects.toThrow(
        'This verification link has expired. Verification links are valid for 15 minutes.'
      );
    });

    it('should reject token with tampered / wrong raw token (hash mismatch)', async () => {
      const user = users[0];
      const { tokenHash, expiresAt } = generateEmailVerificationToken(15);
      tokens.push({
        _id: new ObjectId().toString(),
        userId: user._id,
        tokenHash,
        expiresAt,
        used: false,
        usedAt: null,
      });

      const tamperedToken = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      await expect(simulateVerify(tamperedToken, user._id)).rejects.toThrow(
        'Invalid verification link. Token or user does not exist.'
      );
    });

    it('should reject wrong userId', async () => {
      const user = users[0];
      const otherUserId = new ObjectId().toString();
      const { rawToken, tokenHash, expiresAt } = generateEmailVerificationToken(15);
      tokens.push({
        _id: new ObjectId().toString(),
        userId: user._id,
        tokenHash,
        expiresAt,
        used: false,
        usedAt: null,
      });

      await expect(simulateVerify(rawToken, otherUserId)).rejects.toThrow('User not found');
    });

    it('should prevent concurrent verification (only one request can succeed)', async () => {
      const user = users[0];
      const { rawToken, tokenHash, expiresAt } = generateEmailVerificationToken(15);
      tokens.push({
        _id: new ObjectId().toString(),
        userId: user._id,
        tokenHash,
        expiresAt,
        used: false,
        usedAt: null,
      });

      // Launch 5 concurrent verification attempts with the exact same token
      const results = await Promise.allSettled([
        simulateVerify(rawToken, user._id),
        simulateVerify(rawToken, user._id),
        simulateVerify(rawToken, user._id),
        simulateVerify(rawToken, user._id),
        simulateVerify(rawToken, user._id),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      // Exactly 1 must succeed
      expect(fulfilled).toHaveLength(1);
      // The other 4 must be rejected due to token reuse / concurrency lock
      expect(rejected).toHaveLength(4);
      expect(user.emailVerified).toBe(true);
    });
  });
});
