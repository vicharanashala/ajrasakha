import type { Response } from 'express';

// Thread-safe map of active per-user SSE alert streams: Map<userId, Set<Response>>
const agentSseConnections = new Map<string, Set<Response>>();

export function registerAgentSse(userId: string, res: Response): () => void {
  if (!agentSseConnections.has(userId)) {
    agentSseConnections.set(userId, new Set());
  }
  agentSseConnections.get(userId)!.add(res);

  return () => {
    const set = agentSseConnections.get(userId);
    if (set) {
      set.delete(res);
      if (set.size === 0) {
        agentSseConnections.delete(userId);
      }
    }
  };
}

export function sendSseAlertToAgent(agentUserId: string, payload: any): number {
  if (!agentUserId) return 0;
  const clientSet = agentSseConnections.get(agentUserId);
  if (!clientSet || clientSet.size === 0) return 0;

  let deliveredCount = 0;
  const dataString = `data: ${JSON.stringify(payload)}\n\n`;
  clientSet.forEach((res) => {
    try {
      res.write(dataString);
      deliveredCount++;
    } catch (err) {
      console.warn(`[SSE] Failed to write alert to user ${agentUserId}:`, err);
    }
  });
  return deliveredCount;
}
