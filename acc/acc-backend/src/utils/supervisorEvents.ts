import type { Response } from 'express';

// Thread-safe map of active supervisor/admin SSE streams: Map<userId, Set<Response>>
const supervisorSseConnections = new Map<string, Set<Response>>();

export function registerSupervisorSse(userId: string, res: Response): () => void {
  if (!supervisorSseConnections.has(userId)) {
    supervisorSseConnections.set(userId, new Set());
  }
  supervisorSseConnections.get(userId)!.add(res);

  return () => {
    const set = supervisorSseConnections.get(userId);
    if (set) {
      set.delete(res);
      if (set.size === 0) {
        supervisorSseConnections.delete(userId);
      }
    }
  };
}

export function broadcastToSupervisors(eventType: string, payload: Record<string, any> = {}): number {
  if (supervisorSseConnections.size === 0) return 0;

  let deliveredCount = 0;
  const dataString = `data: ${JSON.stringify({
    type: eventType,
    timestamp: new Date().toISOString(),
    ...payload,
  })}\n\n`;

  supervisorSseConnections.forEach((clientSet, userId) => {
    clientSet.forEach((res) => {
      try {
        res.write(dataString);
        deliveredCount++;
      } catch (err) {
        console.warn(`[SUPERVISOR-SSE] Failed to push event to supervisor ${userId}:`, err);
      }
    });
  });

  return deliveredCount;
}

export function getDateKeyIST(date: Date = new Date()): string {
  // 'en-CA' produces YYYY-MM-DD cleanly in the specified timezone
  return date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

export function getStartOfDayIST(date: Date = new Date()): Date {
  const dateKey = getDateKeyIST(date);
  return new Date(`${dateKey}T00:00:00.000+05:30`);
}
