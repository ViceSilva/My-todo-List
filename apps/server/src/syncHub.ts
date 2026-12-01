import type { SyncNotice } from "@todo/core";

interface Socket {
  readonly readyState: number;
  send(data: string): void;
}

/**
 * Connected devices per user. Call `notify` after every commit that took a `seq`
 * (pushes here; server jobs too) so devices know to pull.
 */
export class SyncHub {
  private readonly sockets = new Map<string, Set<Socket>>();

  add(userId: string, socket: Socket): () => void {
    let set = this.sockets.get(userId);
    if (!set) this.sockets.set(userId, (set = new Set()));
    set.add(socket);
    return () => {
      set.delete(socket);
      if (set.size === 0) this.sockets.delete(userId);
    };
  }

  notify(userId: string, seq: number): void {
    const msg = JSON.stringify({ type: "seq", seq } satisfies SyncNotice);
    for (const socket of this.sockets.get(userId) ?? []) {
      if (socket.readyState === 1 /* OPEN */) socket.send(msg);
    }
  }
}
