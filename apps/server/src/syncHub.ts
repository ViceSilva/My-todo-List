import type { SyncNotice } from "@todo/core";

interface Socket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

interface Entry {
  sessionId: string;
  socket: Socket;
}

/**
 * Connected devices per user. Call `notify` after every commit that took a `seq`
 * (pushes here; server jobs too) so devices know to pull.
 */
export class SyncHub {
  private readonly sockets = new Map<string, Set<Entry>>();

  add(userId: string, sessionId: string, socket: Socket): () => void {
    let set = this.sockets.get(userId);
    if (!set) this.sockets.set(userId, (set = new Set()));
    const entry = { sessionId, socket };
    set.add(entry);
    return () => {
      set.delete(entry);
      if (set.size === 0 && this.sockets.get(userId) === set) this.sockets.delete(userId);
    };
  }

  notify(userId: string, seq: number): void {
    const msg = JSON.stringify({ type: "seq", seq } satisfies SyncNotice);
    for (const { socket } of this.sockets.get(userId) ?? []) {
      if (socket.readyState === 1 /* OPEN */) socket.send(msg);
    }
  }

  /** Closes every socket opened with this session; call when the session ends. */
  closeSession(userId: string, sessionId: string): void {
    for (const entry of [...(this.sockets.get(userId) ?? [])]) {
      if (entry.sessionId === sessionId) entry.socket.close(4401, "session ended");
    }
  }
}
