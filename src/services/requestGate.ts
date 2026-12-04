// ─── Request gate ─────────────────────────────────────────────
//
// Every request to a model goes through synapseService, which asks this gate
// first:
// - when the host suspends writes (an audit plugin whose server stopped
//   answering…), nothing is sent: an action that cannot be recorded must not
//   happen;
// - each request sent is reported to the host's event bus as
//   `oneneurone:request` (model, size, never the text), for whoever keeps an
//   audit trail. Only when a dossier is open: an event needs one.
// Wired by plugin-slots.ts (external) and plugin.ts (workspace). Without a
// host, the gate lets everything through and reports nothing.

export interface RequestGateHost {
  /** Reason writes are suspended, or null */
  writeLock: () => string | null;
  emit: (type: string, dossierId: string, meta?: Record<string, unknown>) => void;
  currentDossierId: () => string | null | undefined;
  /** Message shown when a request is refused */
  blockedMessage?: (reason: string) => string;
}

export class RequestBlockedError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(host?.blockedMessage?.(reason) ?? reason);
    this.name = 'RequestBlockedError';
    this.reason = reason;
  }
}

let host: RequestGateHost | null = null;

export function setRequestGateHost(next: RequestGateHost | null): void {
  host = next;
}

/** Reason requests are refused, or null when they may go */
export function requestBlockedReason(): string | null {
  try {
    return host?.writeLock() ?? null;
  } catch {
    return null;
  }
}

/** Throws when the host suspends writes */
export function assertRequestAllowed(): void {
  const reason = requestBlockedReason();
  if (reason) throw new RequestBlockedError(reason);
}

/** A request is about to leave: report it (model and size, never the content) */
export function reportRequest(meta: { model: string; bytes: number; streaming: boolean; remote: boolean }): void {
  if (!host) return;
  try {
    const dossierId = host.currentDossierId();
    if (dossierId) host.emit('oneneurone:request', dossierId, meta);
  } catch {
    // reporting must never break a request
  }
}
