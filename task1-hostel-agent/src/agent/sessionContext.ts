export interface SessionContext {
  guestId: string;
  room: string;
}

export function readSessionContext(value: unknown): SessionContext | undefined {
  if (!value || typeof value !== "object") return undefined;
  const context = value as Record<string, unknown>;
  if (typeof context.guestId !== "string" || typeof context.room !== "string") {
    return undefined;
  }
  return { guestId: context.guestId, room: context.room };
}
