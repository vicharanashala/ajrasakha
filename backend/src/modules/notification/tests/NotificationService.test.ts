import 'reflect-metadata';
import {describe, it, expect, beforeEach, vi} from 'vitest';
import {ObjectId} from 'mongodb';
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
} from 'routing-controllers';
import {NotificationService} from '../services/NotificationService.js';
import {NotificationResponse} from '../validators/NotificationValidators.js';
import {INotificationRepository} from '#root/shared/database/interfaces/INotificationRepository.js';
import {IUserRepository} from '#root/shared/database/interfaces/IUserRepository.js';
import {MongoDatabase} from '#root/shared/index.js';
import {AnnamDatabase} from '#root/shared/database/providers/mongo/AnnamDatabase.js';
import {IUser} from '#root/shared/interfaces/models.js';

vi.mock('#root/utils/pushNotification.js', () => ({
  notifyUser: vi.fn(),
  sendPushNotification: vi.fn(),
}));

import {notifyUser} from '#root/utils/pushNotification.js';

// ── Shared mock IDs & data ────────────────────────────────────────────────────

const senderId = '664f00000000000000000001';
const targetAnnamId = '664f00000000000000000002';
const targetAnnamId2 = '664f00000000000000000003';
const receiverId = '664f00000000000000000010';
const coordinatorAnnamId = '664f00000000000000000020';
const entityId = '664f1a2b3c4d5e6f7a8b9c0d';

const adminUser: IUser = {
  _id: senderId,
  firebaseUID: 'firebase-admin-1',
  email: 'admin@example.com',
  firstName: 'Ada',
  lastName: 'Admin',
  role: 'admin',
};

const coordinatorUser: IUser = {
  _id: senderId,
  firebaseUID: 'firebase-coord-1',
  email: 'coord@example.com',
  firstName: 'Cora',
  lastName: 'Coordinator',
  role: 'moderator',
};

const makeNotification = (
  id: string,
  type: string,
  message = 'Test message',
): NotificationResponse => ({
  _id: id,
  enitity_id: entityId,
  message,
  title: 'Test title',
  type,
  is_read: false,
  createdAt: '2026-01-01T00:00:00Z',
});

// ── Mock dependencies ─────────────────────────────────────────────────────────

const mockSession = {
  startTransaction: vi.fn(),
  commitTransaction: vi.fn(),
  abortTransaction: vi.fn(),
  endSession: vi.fn(),
  inTransaction: vi.fn(),
};

const mockClient = {
  startSession: vi.fn(),
};

const mockReviewUsersCollection = {
  findOne: vi.fn(),
};

const mockAnnamUsersCollection = {
  findOne: vi.fn(),
};

const mockNotificationRepo = {
  addNotification: vi.fn(),
  getNotifications: vi.fn(),
  getUserNotificationHistory: vi.fn(),
  getNotificationsCount: vi.fn(),
  deleteNotification: vi.fn(),
  markAsRead: vi.fn(),
  markAllAsRead: vi.fn(),
  saveSubscription: vi.fn(),
  getSubscriptionByUserId: vi.fn(),
  deleteExpiredSubscriptionForUser: vi.fn(),
  deleteExpiredSubscriptions: vi.fn(),
};

const mockUserRepo = {
  findAdmins: vi.fn(),
};

const mockMongoDatabase = {
  getClient: vi.fn(),
  getCollection: vi.fn(),
};

const mockAnnamDatabase = {
  getCollection: vi.fn(),
};

// ── Helpers ───────────────────────────────────────────────────────────────────

const createService = (annamDb?: AnnamDatabase) =>
  new NotificationService(
    mockNotificationRepo as unknown as INotificationRepository,
    mockUserRepo as unknown as IUserRepository,
    mockMongoDatabase as unknown as MongoDatabase,
    annamDb,
  );

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('NotificationService', () => {
  let service: NotificationService;

  beforeEach(() => {
    vi.resetAllMocks();

    mockSession.inTransaction.mockReturnValue(true);
    mockSession.commitTransaction.mockResolvedValue(undefined);
    mockSession.abortTransaction.mockResolvedValue(undefined);
    mockSession.endSession.mockResolvedValue(undefined);

    mockClient.startSession.mockReturnValue(mockSession);
    mockMongoDatabase.getClient.mockResolvedValue(mockClient);
    mockMongoDatabase.getCollection.mockResolvedValue(
      mockReviewUsersCollection,
    );
    mockAnnamDatabase.getCollection.mockResolvedValue(mockAnnamUsersCollection);
    vi.mocked(notifyUser).mockResolvedValue(undefined);

    service = createService(mockAnnamDatabase as unknown as AnnamDatabase);
  });

  // ── addNotification ─────────────────────────────────────────────────────────

  describe('addNotification', () => {
    it('executes within a transaction, forwards params, and returns insertedId', async () => {
      mockNotificationRepo.addNotification.mockResolvedValue({
        insertedId: 'notif-1',
      });

      const result = await service.addNotification(
        receiverId,
        entityId,
        'peer_review',
        'Please review this answer',
        'Review Assigned',
      );

      expect(mockMongoDatabase.getClient).toHaveBeenCalledTimes(1);
      expect(mockClient.startSession).toHaveBeenCalledTimes(1);
      expect(mockSession.startTransaction).toHaveBeenCalledTimes(1);
      expect(mockNotificationRepo.addNotification).toHaveBeenCalledTimes(1);
      expect(mockNotificationRepo.addNotification).toHaveBeenCalledWith(
        receiverId,
        entityId,
        'peer_review',
        'Please review this answer',
        'Review Assigned',
        mockSession,
      );
      expect(mockSession.commitTransaction).toHaveBeenCalledTimes(1);
      expect(mockSession.abortTransaction).not.toHaveBeenCalled();
      expect(mockSession.endSession).toHaveBeenCalledTimes(1);
      expect(result).toEqual({insertedId: 'notif-1'});
    });

    it('aborts the transaction, ends session, and rethrows repository errors', async () => {
      mockNotificationRepo.addNotification.mockRejectedValue(
        new Error('Insert failed'),
      );

      await expect(
        service.addNotification(
          receiverId,
          entityId,
          'peer_review',
          'Please review',
          'Review Assigned',
        ),
      ).rejects.toThrow('Insert failed');

      expect(mockSession.commitTransaction).not.toHaveBeenCalled();
      expect(mockSession.abortTransaction).toHaveBeenCalledTimes(1);
      expect(mockSession.endSession).toHaveBeenCalledTimes(1);
    });
  });

  // ── getNotifications ────────────────────────────────────────────────────────

  describe('getNotifications', () => {
    it('returns paginated notifications without filtering for non-call_agent roles', async () => {
      const notifications = [
        makeNotification('n1', 'answer_creation'),
        makeNotification('n2', 'coordinator_message'),
      ];
      const paginated = {
        notifications,
        page: 1,
        totalCount: 12,
        totalPages: 2,
      };
      mockNotificationRepo.getNotifications.mockResolvedValue(paginated);

      const result = await service.getNotifications(
        receiverId,
        1,
        10,
        'expert',
      );

      expect(mockNotificationRepo.getNotifications).toHaveBeenCalledTimes(1);
      expect(mockNotificationRepo.getNotifications).toHaveBeenCalledWith(
        receiverId,
        1,
        10,
        mockSession,
      );
      expect(result).toEqual(paginated);
      expect(mockSession.commitTransaction).toHaveBeenCalledTimes(1);
    });

    it('filters out all question status notifications for call_agent and recalculates counts', async () => {
      const blockedTypes = [
        'answer_creation',
        'peer_review',
        're-routed',
        'question_from_whatsapp',
        'question_from_ajrasakha',
        'question_delayed',
        'moderator_approval',
        'review_rejected',
        'review_modified',
        're-routed-answer-created',
        're-routed-rejected-expert',
        're-routed-rejected-moderator',
      ];
      const allowedNotifications = [
        makeNotification('k1', 'coordinator_message', 'Hello agent'),
        makeNotification('k2', 'pop_pending_approval', 'PoP upload'),
        makeNotification('k3', 'flag_notification', 'General alert'),
      ];
      const allNotifications = [
        ...blockedTypes.map((type, idx) => makeNotification(`b${idx}`, type)),
        ...allowedNotifications,
      ];

      mockNotificationRepo.getNotifications.mockResolvedValue({
        notifications: allNotifications,
        page: 1,
        totalCount: allNotifications.length,
        totalPages: 8,
      });

      const result = await service.getNotifications(
        receiverId,
        1,
        2,
        'call_agent',
      );

      expect(result).toEqual({
        notifications: allowedNotifications,
        page: 1,
        totalCount: 3,
        totalPages: 2,
      });
    });

    it('returns empty list with zero counts when call_agent has only status notifications', async () => {
      mockNotificationRepo.getNotifications.mockResolvedValue({
        notifications: [
          makeNotification('b1', 'answer_creation'),
          makeNotification('b2', 'peer_review'),
        ],
        page: 1,
        totalCount: 2,
        totalPages: 1,
      });

      const result = await service.getNotifications(
        receiverId,
        1,
        10,
        'call_agent',
      );

      expect(result).toEqual({
        notifications: [],
        page: 1,
        totalCount: 0,
        totalPages: 0,
      });
    });
  });

  // ── sendUserNotification ────────────────────────────────────────────────────

  describe('sendUserNotification', () => {
    it('throws BadRequestError on invalid target user id', async () => {
      await expect(
        service.sendUserNotification('not-an-object-id', adminUser, 'Hello'),
      ).rejects.toThrow(BadRequestError);

      await expect(
        service.sendUserNotification('', adminUser, 'Hello'),
      ).rejects.toMatchObject({
        httpCode: 400,
        message: 'Invalid target user id',
      });
    });

    it('throws BadRequestError on empty or whitespace message', async () => {
      await expect(
        service.sendUserNotification(targetAnnamId, adminUser, '   '),
      ).rejects.toMatchObject({
        httpCode: 400,
        message: 'Message is required',
      });
    });

    it('throws BadRequestError on invalid sender user id', async () => {
      const invalidSender: IUser = {...adminUser, _id: 'bad-sender'};

      await expect(
        service.sendUserNotification(targetAnnamId, invalidSender, 'Hello'),
      ).rejects.toMatchObject({
        httpCode: 400,
        message: 'Invalid sender user id',
      });
    });

    it('throws BadRequestError when Annam database is not configured', async () => {
      const serviceWithoutAnnam = createService(undefined);

      await expect(
        serviceWithoutAnnam.sendUserNotification(
          targetAnnamId,
          adminUser,
          'Hello',
        ),
      ).rejects.toMatchObject({
        httpCode: 400,
        message: 'Annam database is not configured',
      });
    });

    it('throws NotFoundError when target user does not exist in Annam DB', async () => {
      mockAnnamUsersCollection.findOne.mockResolvedValue(null);

      await expect(
        service.sendUserNotification(targetAnnamId, adminUser, 'Hello'),
      ).rejects.toThrow(NotFoundError);
    });

    it('allows admin to bypass coordinator hierarchy validation and sends notification', async () => {
      const targetUser = {
        _id: new ObjectId(targetAnnamId),
        email: 'target@example.com',
        userRole: 'farmer',
        farmerProfile: {district: 'Pune', blockName: 'Haveli'},
      };
      const receiver = {
        _id: new ObjectId(receiverId),
        email: 'target@example.com',
      };
      const subscription = {
        subscription: {endpoint: 'https://push.example.com/1'},
      };

      mockAnnamUsersCollection.findOne.mockResolvedValueOnce(targetUser);
      mockReviewUsersCollection.findOne.mockResolvedValueOnce(receiver);
      mockNotificationRepo.addNotification.mockResolvedValue({
        insertedId: 'notif-admin-1',
      });
      mockNotificationRepo.getSubscriptionByUserId.mockResolvedValue(
        subscription,
      );

      const result = await service.sendUserNotification(
        targetAnnamId,
        adminUser,
        '  Important update  ',
        '  Custom Title  ',
      );

      // Admin skips looking up a coordinator dashboard profile.
      expect(mockAnnamUsersCollection.findOne).toHaveBeenCalledTimes(1);
      expect(mockNotificationRepo.addNotification).toHaveBeenCalledWith(
        receiverId,
        senderId,
        'coordinator_message',
        'Important update',
        'Custom Title',
        mockSession,
      );
      expect(notifyUser).toHaveBeenCalledTimes(1);
      expect(notifyUser).toHaveBeenCalledWith(
        receiverId,
        'Important update',
        subscription,
        expect.any(Function),
        'Custom Title',
      );
      expect(result).toEqual({insertedId: 'notif-admin-1'});
    });

    it('throws ForbiddenError when coordinator profile is missing in Annam DB', async () => {
      mockAnnamUsersCollection.findOne
        .mockResolvedValueOnce({
          _id: new ObjectId(targetAnnamId),
          email: 'target@example.com',
          userRole: 'block_coordinator',
        })
        .mockResolvedValueOnce(null);
      mockReviewUsersCollection.findOne.mockResolvedValueOnce({
        _id: new ObjectId(receiverId),
      });

      await expect(
        service.sendUserNotification(targetAnnamId, coordinatorUser, 'Hello'),
      ).rejects.toMatchObject({
        httpCode: 403,
        message: 'Coordinator dashboard profile not found',
      });
    });

    it('throws ForbiddenError when target role is outside coordinator hierarchy', async () => {
      mockAnnamUsersCollection.findOne
        .mockResolvedValueOnce({
          _id: new ObjectId(targetAnnamId),
          email: 'target@example.com',
          userRole: 'farmer',
          farmerProfile: {district: 'Pune'},
          assignedTo: new ObjectId(coordinatorAnnamId),
        })
        .mockResolvedValueOnce({
          _id: new ObjectId(coordinatorAnnamId),
          email: coordinatorUser.email,
          userRole: 'district_coordinator',
          farmerProfile: {district: 'Pune'},
        });
      mockReviewUsersCollection.findOne.mockResolvedValueOnce({
        _id: new ObjectId(receiverId),
      });

      await expect(
        service.sendUserNotification(targetAnnamId, coordinatorUser, 'Hello'),
      ).rejects.toMatchObject({
        httpCode: 403,
        message: 'Target user role is outside this coordinator hierarchy',
      });
    });

    it('throws ForbiddenError when target is in a different district', async () => {
      mockAnnamUsersCollection.findOne
        .mockResolvedValueOnce({
          _id: new ObjectId(targetAnnamId),
          email: 'target@example.com',
          userRole: 'block_coordinator',
          farmerProfile: {district: 'Nagpur'},
          assignedTo: new ObjectId(coordinatorAnnamId),
        })
        .mockResolvedValueOnce({
          _id: new ObjectId(coordinatorAnnamId),
          email: coordinatorUser.email,
          userRole: 'district_coordinator',
          farmerProfile: {district: 'Pune'},
        });
      mockReviewUsersCollection.findOne.mockResolvedValueOnce({
        _id: new ObjectId(receiverId),
      });

      await expect(
        service.sendUserNotification(targetAnnamId, coordinatorUser, 'Hello'),
      ).rejects.toThrow(ForbiddenError);
    });

    it('throws ForbiddenError when target is in the same district but not assigned to coordinator', async () => {
      const otherCoordinatorId = '664f00000000000000000099';

      mockAnnamUsersCollection.findOne
        .mockResolvedValueOnce({
          _id: new ObjectId(targetAnnamId),
          email: 'target@example.com',
          userRole: 'block_coordinator',
          farmerProfile: {district: 'Pune'},
          assignedTo: new ObjectId(otherCoordinatorId),
        })
        .mockResolvedValueOnce({
          _id: new ObjectId(coordinatorAnnamId),
          email: coordinatorUser.email,
          userRole: 'district_coordinator',
          farmerProfile: {district: 'pune'},
          assignedCoordinators: [],
        });
      mockReviewUsersCollection.findOne.mockResolvedValueOnce({
        _id: new ObjectId(receiverId),
      });

      await expect(
        service.sendUserNotification(targetAnnamId, coordinatorUser, 'Hello'),
      ).rejects.toMatchObject({
        httpCode: 403,
        message: 'Coordinators can only notify users assigned to them',
      });
    });

    it('allows coordinator within hierarchy and assignment to send with default title', async () => {
      mockAnnamUsersCollection.findOne
        .mockResolvedValueOnce({
          _id: new ObjectId(targetAnnamId),
          email: 'target@example.com',
          userRole: 'block_coordinator',
          farmerProfile: {district: '  pune  '},
          assignedTo: new ObjectId(coordinatorAnnamId),
        })
        .mockResolvedValueOnce({
          _id: new ObjectId(coordinatorAnnamId),
          email: coordinatorUser.email,
          userRole: 'district_coordinator',
          farmerProfile: {district: 'Pune'},
        });
      mockReviewUsersCollection.findOne.mockResolvedValueOnce({
        _id: new ObjectId(receiverId),
      });
      mockNotificationRepo.addNotification.mockResolvedValue({
        insertedId: 'notif-coord-1',
      });
      mockNotificationRepo.getSubscriptionByUserId.mockResolvedValue(null);

      const result = await service.sendUserNotification(
        targetAnnamId,
        coordinatorUser,
        'Check block report',
      );

      expect(mockNotificationRepo.addNotification).toHaveBeenCalledWith(
        receiverId,
        senderId,
        'coordinator_message',
        'Check block report',
        'Message from Cora Coordinator',
        mockSession,
      );
      expect(result).toEqual({insertedId: 'notif-coord-1'});
    });
  });

  // ── sendBulkUserNotifications ───────────────────────────────────────────────

  describe('sendBulkUserNotifications', () => {
    it('throws BadRequestError when target user id list is empty or whitespace', async () => {
      await expect(
        service.sendBulkUserNotifications([], adminUser, 'Hello'),
      ).rejects.toMatchObject({
        httpCode: 400,
        message: 'At least one target user id is required',
      });

      await expect(
        service.sendBulkUserNotifications(['   ', ''], adminUser, 'Hello'),
      ).rejects.toThrow(BadRequestError);
    });

    it('deduplicates trimmed target user ids and aggregates sentCount, failedCount, and results', async () => {
      const sendSpy = vi
        .spyOn(service, 'sendUserNotification')
        .mockResolvedValueOnce({insertedId: 'notif-bulk-1'})
        .mockRejectedValueOnce(new Error('Target user not found'));

      const result = await service.sendBulkUserNotifications(
        [targetAnnamId, `  ${targetAnnamId}  `, targetAnnamId2, '   '],
        adminUser,
        'Broadcast message',
        'Announcement',
      );

      expect(sendSpy).toHaveBeenCalledTimes(2);
      expect(sendSpy).toHaveBeenNthCalledWith(
        1,
        targetAnnamId,
        adminUser,
        'Broadcast message',
        'Announcement',
      );
      expect(sendSpy).toHaveBeenNthCalledWith(
        2,
        targetAnnamId2,
        adminUser,
        'Broadcast message',
        'Announcement',
      );
      expect(result).toEqual({
        sentCount: 1,
        failedCount: 1,
        results: [
          {
            targetUserId: targetAnnamId,
            insertedId: 'notif-bulk-1',
            success: true,
          },
          {
            targetUserId: targetAnnamId2,
            success: false,
            error: 'Target user not found',
          },
        ],
      });
    });
  });
});
