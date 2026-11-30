import type { UserContext } from "../types/express.js";

export type ResolvedUserContext = UserContext & { email?: string; fullName?: string };

interface CachedAuthEntry {
  context: ResolvedUserContext;
  expiresAt: number;
}

const AUTH_CONTEXT_CACHE_TTL_MS = 30_000;
const AUTH_CONTEXT_CACHE_MAX_ENTRIES = 2_000;

const authContextCache = new Map<string, CachedAuthEntry>();
const authResolveInFlight = new Map<string, Promise<ResolvedUserContext | undefined>>();

function pruneExpiredEntries(now: number): void {
  for (const [key, entry] of authContextCache.entries()) {
    if (entry.expiresAt <= now) {
      authContextCache.delete(key);
    }
  }
}

export function getCachedAuthContext(tokenDigest: string): ResolvedUserContext | undefined {
  const entry = authContextCache.get(tokenDigest);
  if (!entry) {
    return undefined;
  }
  if (entry.expiresAt <= Date.now()) {
    authContextCache.delete(tokenDigest);
    return undefined;
  }
  return entry.context;
}

export function setCachedAuthContext(
  tokenDigest: string,
  context: ResolvedUserContext,
  tokenExpMs?: number
): void {
  const now = Date.now();
  const ttlExpiresAt = now + AUTH_CONTEXT_CACHE_TTL_MS;
  const expiresAt = tokenExpMs ? Math.min(ttlExpiresAt, tokenExpMs) : ttlExpiresAt;
  if (expiresAt <= now) {
    return;
  }
  if (authContextCache.size >= AUTH_CONTEXT_CACHE_MAX_ENTRIES) {
    pruneExpiredEntries(now);
    while (authContextCache.size >= AUTH_CONTEXT_CACHE_MAX_ENTRIES) {
      const oldest = authContextCache.keys().next().value;
      if (!oldest) {
        break;
      }
      authContextCache.delete(oldest);
    }
  }
  authContextCache.set(tokenDigest, { context, expiresAt });
}

export function deleteCachedAuthContext(tokenDigest: string): void {
  authContextCache.delete(tokenDigest);
}

/**
 * Deduplicates concurrent auth resolutions for the exact same access token
 * (e.g. 6-8 parallel API requests fired together on initial dashboard mount).
 */
export function resolveWithInFlightDedupe(
  tokenDigest: string,
  loader: () => Promise<ResolvedUserContext | undefined>
): Promise<ResolvedUserContext | undefined> {
  const existing = authResolveInFlight.get(tokenDigest);
  if (existing) {
    return existing;
  }
  const promise = loader().finally(() => {
    authResolveInFlight.delete(tokenDigest);
  });
  authResolveInFlight.set(tokenDigest, promise);
  return promise;
}

export function invalidateAuthContextCache(filter?: { tenantId?: string; userId?: string }): void {
  if (!filter || (!filter.tenantId && !filter.userId)) {
    authContextCache.clear();
    return;
  }
  for (const [key, entry] of authContextCache.entries()) {
    if (filter.userId && entry.context.userId === filter.userId) {
      authContextCache.delete(key);
      continue;
    }
    if (filter.tenantId && !filter.userId && entry.context.tenantId === filter.tenantId) {
      authContextCache.delete(key);
    }
  }
}
