/**
 * Dev-only Express middleware that intercepts API routes and returns mock data
 * when SKIP_DB_CONNECTION=true (no MongoDB available).
 *
 * This lets collaborators explore the UI without real credentials.
 * NEVER use this in production — it is guarded by NODE_ENV=development.
 */
import { Router, Request, Response } from 'express';

const MOCK_USER_ID = '000000000000000000000001';

const mockUser = {
  _id: MOCK_USER_ID,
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
  incentive: 0,
  penalty: 0,
  preference: {
    state: 'Maharashtra',
    district: 'Pune',
    crop: 'Rice',
    domain: ['Crop Protection', 'Soil Health'],
  },
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const mockQuestions = [
  {
    _id: '660000000000000000000001',
    question: 'What is the best practice for rice cultivation in kharif season?',
    status: 'open',
    totalAnswersCount: 0,
    priority: 'medium',
    source: 'AJRASAKHA',
    isAutoAllocate: true,
    details: {
      state: 'Maharashtra',
      district: 'Pune',
      crop: 'Rice',
      season: 'Kharif',
      domain: ['Crop Protection'],
    },
    createdAt: new Date(Date.now() - 86400000).toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    _id: '660000000000000000000002',
    question: 'How to manage fall armyworm in maize crops?',
    status: 'in-review',
    totalAnswersCount: 1,
    priority: 'high',
    source: 'WHATSAPP',
    isAutoAllocate: true,
    details: {
      state: 'Karnataka',
      district: 'Belgaum',
      crop: 'Maize',
      season: 'Rabi',
      domain: ['Pest Management'],
    },
    createdAt: new Date(Date.now() - 172800000).toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    _id: '660000000000000000000003',
    question: 'What organic fertilizers are recommended for tomato farming?',
    status: 'closed',
    totalAnswersCount: 2,
    priority: 'low',
    source: 'AGRI_EXPERT',
    isAutoAllocate: false,
    details: {
      state: 'Tamil Nadu',
      district: 'Coimbatore',
      crop: 'Tomato',
      season: 'Kharif',
      domain: ['Soil Health'],
    },
    closedAt: new Date(Date.now() - 43200000).toISOString(),
    createdAt: new Date(Date.now() - 259200000).toISOString(),
    updatedAt: new Date().toISOString(),
  },
];

export function createDevMockRouter(): Router {
  const router = Router();

  console.log('[DEV] 🧪 Mock API middleware active — returning fake data for all routes');

  // ── GET /api/users/me ──
  router.get('/api/users/me', (_req: Request, res: Response) => {
    res.json(mockUser);
  });

  // ── GET /api/users/review-level ──
  router.get('/api/users/review-level', (_req: Request, res: Response) => {
    res.json([
      {
        Review_level: 'Author',
        pendingcount: 7,
        completedcount: 42,
        approvedCount: 30,
        rejectedCount: 5,
        modifiedCount: 7,
        delayedQuestion: 0,
      },
    ]);
  });

  // ── GET /api/users/all ──
  router.get('/api/users/all', (_req: Request, res: Response) => {
    res.json({
      myPreference: mockUser.preference,
      users: [mockUser],
      totalUsers: 1,
      totalPages: 1,
    });
  });

  // ── GET /api/users/moderators ──
  router.get('/api/users/moderators', (_req: Request, res: Response) => {
    res.json([
      { ...mockUser, _id: '000000000000000000000002', firstName: 'Demo', lastName: 'Moderator', role: 'moderator', email: 'moderator@ajrasakha.dev' },
    ]);
  });

  // ── GET /api/users/list ──
  router.get('/api/users/list', (_req: Request, res: Response) => {
    res.json([mockUser]);
  });

  // ── PUT /api/users ──
  router.put('/api/users', (req: Request, res: Response) => {
    res.json({ ...mockUser, ...req.body });
  });

  // ── GET /api/users/working-hours ──
  router.get('/api/users/working-hours', (_req: Request, res: Response) => {
    res.json({ totalHours: 120, averageHoursPerDay: 6, daysWorked: 20 });
  });

  // ── GET /api/users/by-role ──
  router.get('/api/users/by-role', (_req: Request, res: Response) => {
    res.json([mockUser]);
  });

  // ── GET /api/notifications ──
  router.get('/api/notifications', (_req: Request, res: Response) => {
    res.json({
      notifications: [
        {
          _id: '770000000000000000000001',
          userId: MOCK_USER_ID,
          title: 'Welcome to Ajrasakha!',
          type: 'answer_creation',
          message: 'You have been onboarded as a dev expert. This is mock data for local development.',
          is_read: false,
          createdAt: new Date().toISOString(),
        },
        {
          _id: '770000000000000000000002',
          userId: MOCK_USER_ID,
          title: 'New question assigned',
          type: 'question_from_ajrasakha',
          message: 'A new question about rice cultivation has been assigned to you.',
          is_read: true,
          createdAt: new Date(Date.now() - 3600000).toISOString(),
        },
      ],
      total: 2,
      page: 1,
      limit: 10,
    });
  });

  // ── POST /api/notifications ──
  router.post('/api/notifications', (_req: Request, res: Response) => {
    res.status(201).json({ success: true });
  });

  // ── PATCH /api/notifications/:id ──
  router.patch('/api/notifications/:id', (_req: Request, res: Response) => {
    res.json({ success: true });
  });

  // ── PATCH /api/notifications (mark all read) ──
  router.patch('/api/notifications', (_req: Request, res: Response) => {
    res.json({ success: true });
  });

  // ── DELETE /api/notifications/:id ──
  router.delete('/api/notifications/:id', (_req: Request, res: Response) => {
    res.json({ success: true });
  });

  // ── POST /api/notifications/subscriptions ──
  router.post('/api/notifications/subscriptions', (_req: Request, res: Response) => {
    res.status(201).json({ success: true });
  });

  // ── GET /api/questions (list) ──
  router.get('/api/questions', (req: Request, res: Response) => {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 10;
    res.json({
      questions: mockQuestions,
      total: mockQuestions.length,
      page,
      limit,
    });
  });

  // ── POST /api/questions/detailed ──
  router.post('/api/questions/detailed', (req: Request, res: Response) => {
    const page = parseInt(req.body?.page as string) || 1;
    const limit = parseInt(req.body?.limit as string) || 10;
    res.json({
      questions: mockQuestions,
      total: mockQuestions.length,
      page,
      limit,
    });
  });

  // ── GET /api/questions/:id ──
  router.get('/api/questions/:id', (req: Request, res: Response) => {
    const q = mockQuestions.find(q => q._id === req.params.id) || {
      ...mockQuestions[0],
      _id: req.params.id,
    };
    res.json(q);
  });

  // ── GET /api/questions/stats ──
  router.get('/api/questions/stats', (_req: Request, res: Response) => {
    res.json({
      total: 150,
      open: 45,
      inReview: 30,
      closed: 60,
      delayed: 5,
      reRouted: 10,
    });
  });

  // ── GET /api/answers ──
  router.get('/api/answers', (_req: Request, res: Response) => {
    res.json([]);
  });

  // ── GET /api/answers/question/:questionId ──
  router.get('/api/answers/question/:questionId', (_req: Request, res: Response) => {
    res.json([]);
  });

  // ── GET /api/comments ──
  router.get('/api/comments', (_req: Request, res: Response) => {
    res.json([]);
  });

  // ── GET /api/requests ──
  router.get('/api/requests', (_req: Request, res: Response) => {
    res.json({ requests: [], total: 0, page: 1, limit: 10 });
  });

  // ── GET /api/crops ──
  router.get('/api/crops', (_req: Request, res: Response) => {
    res.json([
      { _id: 'crop001', name: 'Rice', category: 'Cereals' },
      { _id: 'crop002', name: 'Wheat', category: 'Cereals' },
      { _id: 'crop003', name: 'Maize', category: 'Cereals' },
      { _id: 'crop004', name: 'Tomato', category: 'Vegetables' },
      { _id: 'crop005', name: 'Cotton', category: 'Cash Crops' },
    ]);
  });

  // ── GET /api/location/* ──
  router.get('/api/location/states', (_req: Request, res: Response) => {
    res.json([
      { name: 'Maharashtra' },
      { name: 'Karnataka' },
      { name: 'Tamil Nadu' },
      { name: 'Uttar Pradesh' },
      { name: 'Punjab' },
    ]);
  });

  router.get('/api/location/districts', (_req: Request, res: Response) => {
    res.json([
      { name: 'Pune' },
      { name: 'Mumbai' },
      { name: 'Nagpur' },
    ]);
  });

  // ── POST /api/auth/* (signup, login helpers) ──
  router.post('/api/auth/signup', (_req: Request, res: Response) => {
    res.json({ message: 'Dev mode: signup simulated', user: { uid: 'dev-new-user', email: _req.body?.email } });
  });

  router.post('/api/auth/google-signup', (_req: Request, res: Response) => {
    res.json({ message: 'Dev mode: Google signup simulated' });
  });

  router.post('/api/auth/sync-user', (_req: Request, res: Response) => {
    res.json(mockUser);
  });

  router.post('/api/auth/forgot-password', (_req: Request, res: Response) => {
    res.json({ message: 'Dev mode: password reset email simulated' });
  });

  // ── GET /api/performance/* ──
  router.get('/api/performance/expert', (_req: Request, res: Response) => {
    res.json({
      totalAnswered: 25,
      approved: 20,
      rejected: 3,
      modified: 2,
      avgResponseTime: '2h 15m',
    });
  });

  // ── GET /api/audit-trails ──
  router.get('/api/audit-trails', (_req: Request, res: Response) => {
    res.json({ trails: [], total: 0 });
  });

  // ── Catch-all for any other API route — return empty success ──
  router.use('/api', (req: Request, res: Response) => {
    console.log(`[DEV MOCK] Unhandled ${req.method} ${req.originalUrl} — returning empty response`);
    if (req.method === 'GET') {
      res.json([]);
    } else {
      res.json({ success: true, message: 'Dev mock: operation simulated' });
    }
  });

  return router;
}
