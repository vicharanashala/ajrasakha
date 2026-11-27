import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotificationController } from '../controllers/NotificationController.js';

describe('NotificationController - Time-Bound Push Notifications & Retention Policies', () => {
  let controller: NotificationController;
  let mockNotificationService: any;

  const mockAdminUser = {
    _id: '664f00000000000000000040',
    role: 'admin',
    email: 'admin@ajrasakha.org',
  };

  const mockVolunteerUser = {
    _id: '664f00000000000000000041',
    role: 'volunteer',
    email: 'volunteer@ajrasakha.org',
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockNotificationService = {
      addNotification: vi.fn().mockResolvedValue({ insertedId: 'notif_100' }),
      getNotifications: vi.fn().mockResolvedValue({ notifications: [{ _id: 'notif_100', title: 'New Question' }], totalCount: 1 }),
      getDashboardUserNotifications: vi.fn().mockResolvedValue({ notifications: [], totalCount: 0 }),
      sendUserNotification: vi.fn().mockResolvedValue({ insertedId: 'notif_send_01' }),
      sendBulkUserNotifications: vi.fn().mockResolvedValue({ sentCount: 5, failedCount: 0, results: [] }),
      deleteNotifictaion: vi.fn().mockResolvedValue({ deletedCount: 1 }),
      addPushSubscription: vi.fn().mockResolvedValue({ success: true }),
    };

    controller = new NotificationController(mockNotificationService);
  });

  // =========================================================================
  // 1. NOTIFICATION CREATION & INGESTION
  // =========================================================================
  describe('addAnswer (Add Notification)', () => {
    it('SC-NOTIF-001: Successfully creates user notification with entity metadata', async () => {
      const body = {
        entityId: 'q_100',
        type: 'question_allocated',
        message: 'A new paddy question has been assigned to your authoring desk.',
        title: 'Workload Notification',
      };

      const res = await controller.addAnswer(body as any, mockVolunteerUser as any);
      expect(res).toEqual({ insertedId: 'notif_100' });
      expect(mockNotificationService.addNotification).toHaveBeenCalledWith(
        mockVolunteerUser._id,
        body.entityId,
        body.type,
        body.message,
        body.title
      );
    });
  });

  // =========================================================================
  // 2. QUERY & PAGINATION
  // =========================================================================
  describe('getNotifications & Admin Inspection', () => {
    it('SC-NOTIF-002: getNotifications returns paginated results scoped to user role', async () => {
      const query = { page: 1, limit: 10 };
      const res = await controller.getNotifications(query as any, mockVolunteerUser as any);
      expect(res.notifications).toHaveLength(1);
      expect(mockNotificationService.getNotifications).toHaveBeenCalledWith(
        mockVolunteerUser._id,
        1,
        10,
        mockVolunteerUser.role
      );
    });

    it('SC-NOTIF-003: Admin inspects target user notifications', async () => {
      const params = { userId: 'user_target_99' };
      const query = { page: 1, limit: 20 };
      await controller.getUserNotifications(params, query);
      expect(mockNotificationService.getDashboardUserNotifications).toHaveBeenCalledWith(
        'user_target_99',
        1,
        20
      );
    });
  });

  // =========================================================================
  // 3. BROADCAST & BULK DISPATCH
  // =========================================================================
  describe('Dispatches & Deletion', () => {
    it('SC-NOTIF-004: sendUserNotification dispatches alert to individual user', async () => {
      const body = { title: 'SLA Escalation', message: 'Review time SLA breached on Q-100.' };
      const res = await controller.sendUserNotification('user_1', body as any, mockAdminUser as any);
      expect(res).toEqual({ insertedId: 'notif_send_01' });
      expect(mockNotificationService.sendUserNotification).toHaveBeenCalledWith(
        'user_1',
        mockAdminUser,
        body.message,
        body.title
      );
    });

    it('SC-NOTIF-005: sendBulkUserNotifications broadcasts alerts to multiple users', async () => {
      const body = {
        userIds: ['user_1', 'user_2'],
        title: 'Platform Maintenance',
        message: 'System upgrade scheduled for 02:00 UTC.',
      };
      const res = await controller.sendBulkUserNotifications(body as any, mockAdminUser as any);
      expect(res.sentCount).toBe(5);
      expect(mockNotificationService.sendBulkUserNotifications).toHaveBeenCalledWith(
        body.userIds,
        mockAdminUser,
        body.message,
        body.title
      );
    });

    it('SC-NOTIF-006: deleteNotification removes notification document', async () => {
      const params = { notificationId: 'notif_100' };
      const res = await controller.deleteAnswer(params as any);
      expect(res).toEqual({ deletedCount: 1 });
      expect(mockNotificationService.deleteNotifictaion).toHaveBeenCalledWith('notif_100');
    });
  });
});
