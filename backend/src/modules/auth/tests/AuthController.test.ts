import 'reflect-metadata';
import request from 'supertest';
import Express from 'express';
import {useExpressServer, useContainer} from 'routing-controllers';
import {Container} from 'inversify';
import {InversifyAdapter} from '#root/inversify-adapter.js';
import {faker} from '@faker-js/faker';
import {SignUpBody} from '#auth/classes/validators/AuthValidators.js';
import {authContainerModules} from '#auth/index.js';
import {describe, it, expect, beforeAll, vi} from 'vitest';
import {HttpErrorHandler} from '#shared/index.js';
import {AuthController} from '../controllers/index.js';
import {FirebaseAuthService} from '../services/FirebaseAuthService.js';
import {GLOBAL_TYPES} from '#root/types.js';

vi.mock('#root/config/firebaseAdmin.js', () => ({
  getFirebaseAuth: vi.fn().mockReturnValue({
    createUser: vi.fn().mockResolvedValue({ uid: 'mock_uid', email: 'test@example.com' }),
    verifyIdToken: vi.fn().mockResolvedValue({ uid: 'mock_uid' }),
    generateEmailVerificationLink: vi.fn().mockResolvedValue('https://example.com/verify'),
  }),
}));

import {validate} from 'class-validator';
import {plainToInstance} from 'class-transformer';

describe('Auth Controller Integration Tests', () => {
  const appInstance = Express();
  let app: any;

  beforeAll(async () => {
    vi.spyOn(FirebaseAuthService.prototype, 'signup').mockResolvedValue({
      user: {
        uid: 'firebase_mock_uid',
        email: 'test@example.com',
      },
    } as any);

    const container = new Container();
    await container.load(...authContainerModules);
    container.unbind(GLOBAL_TYPES.Database);
    container.bind(GLOBAL_TYPES.Database).toConstantValue({
      getDb: vi.fn(),
      connect: vi.fn(),
    });
    container.unbind(GLOBAL_TYPES.UserRepository);
    container.bind(GLOBAL_TYPES.UserRepository).toConstantValue({
      createUser: vi.fn().mockResolvedValue({ _id: 'u_1' }),
    });
    container.bind(GLOBAL_TYPES.NotificationService).toConstantValue({
      sendNotification: vi.fn(),
    });
    useContainer(new InversifyAdapter(container));

    app = useExpressServer(appInstance, {
      controllers: [AuthController],
      validation: true,
      defaultErrorHandler: false,
      middlewares: [HttpErrorHandler],
    });
  }, 30000);

  describe('Sign Up Test', () => {
    it('should sign up a new user successfully via controller', async () => {
      const signUpBody: SignUpBody = {
        email: faker.internet.email(),
        password: faker.internet.password({ length: 12 }),
        firstName: faker.person.firstName('male').replace(/[^a-zA-Z]/g, ''),
        lastName: faker.person.lastName().replace(/[^a-zA-Z]/g, ''),
      };
      const response = await request(app)
        .post('/auth/signup/')
        .send(signUpBody);
      expect(response.status).toBe(201);
      expect(response.body).toHaveProperty('success', true);
    }, 30000);

    it('should validate SignUpBody DTO rejects invalid email', async () => {
      const dto = plainToInstance(SignUpBody, {
        email: 'invalid-email',
        password: faker.internet.password({ length: 12 }),
        firstName: faker.person.firstName().replace(/[^a-zA-Z]/g, ''),
        lastName: faker.person.lastName().replace(/[^a-zA-Z]/g, ''),
      });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      const emailError = errors.find((e) => e.property === 'email');
      expect(emailError).toBeDefined();
      expect(emailError?.constraints?.isEmail).toBe('email must be an email');
    });

    it('should validate SignUpBody DTO rejects missing required fields', async () => {
      const dto = plainToInstance(SignUpBody, {
        email: '',
        password: '',
      });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      const props = errors.map((e) => e.property);
      expect(props).toContain('email');
      expect(props).toContain('password');
    });

    it('should validate SignUpBody DTO rejects weak password', async () => {
      const dto = plainToInstance(SignUpBody, {
        email: faker.internet.email(),
        password: '123',
        firstName: faker.person.firstName().replace(/[^a-zA-Z]/g, ''),
        lastName: faker.person.lastName().replace(/[^a-zA-Z]/g, ''),
      });
      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      const pwdError = errors.find((e) => e.property === 'password');
      expect(pwdError).toBeDefined();
    });
  });
});
