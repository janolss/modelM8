export type UnlockMode = "confirm_phrase" | "restart" | "open";
export type LockSource = "explicit" | "create_repository";

export interface WriteScopePolicy {
  requireLockBeforeWrite: boolean;
  autoLockOnCreate: boolean;
  unlockMode: UnlockMode;
  /** Required when unlockMode is confirm_phrase. Not exposed in tool descriptions. */
  unlockPhrase?: string;
  denyRepositoryIds: string[];
  allowUnknownRepositoryName?: boolean;
  /** Case-insensitive exact name match (trimmed). */
  denyRepositoryNames: string[];
}

export interface WriteScopeSnapshot {
  locked: boolean;
  repositoryId: string | null;
  repositoryName: string | null;
  lockedAt: string | null;
  lockSource: LockSource | null;
  denyRepositoryIds: string[];
  denyRepositoryNames: string[];
  policy: {
    unlockMode: UnlockMode;
    autoLockOnCreate: boolean;
    requireLockBeforeWrite: boolean;
    unlockPhraseConfigured: boolean;
  };
}

export class WriteScopeError extends Error {
  readonly code:
    | "not_locked"
    | "repo_mismatch"
    | "denied"
    | "already_locked"
    | "unlock_rejected"
    | "name_unknown"
    | "name_mismatch"
    | "invalid";

  constructor(code: WriteScopeError["code"], message: string) {
    super(message);
    this.name = "WriteScopeError";
    this.code = code;
  }
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * Repository IDs are UUIDs, and 2c8 resolves them regardless of case. Every comparison, the deny
 * list and the stored lock use this form, so an ID in other letter case or with spaces cannot slip
 * past a denial or a lock.
 */
export function normalizeRepositoryId(repositoryId: string): string {
  return repositoryId.trim().toLowerCase();
}

/** The 2c8 Lite draft repository alias. modelM8 never writes there. */
function isDraftAlias(repositoryId: string | undefined): boolean {
  return repositoryId?.trim().toLowerCase() === "draft";
}

const DRAFT_REFUSED =
  "Write blocked: the 2c8 Lite draft repository is not a write target. " +
  "modelM8 writes only to the locked target repository.";

export class WriteScope {
  private repositoryId: string | null = null;
  private repositoryName: string | null = null;
  private lockedAt: string | null = null;
  private lockSource: LockSource | null = null;
  private creating: string | null = null;

  private readonly deniedIds: ReadonlySet<string>;

  constructor(private readonly policy: WriteScopePolicy) {
    this.deniedIds = new Set(policy.denyRepositoryIds.map(normalizeRepositoryId));
  }

  /** Lets create_repository finish the repository it has just made, locked or not. */
  async whileCreating<T>(repositoryId: string, finish: () => Promise<T>): Promise<T> {
    this.creating = normalizeRepositoryId(repositoryId);
    try {
      return await finish();
    } finally {
      this.creating = null;
    }
  }

  getPolicy(): WriteScopePolicy {
    return this.policy;
  }

  snapshot(): WriteScopeSnapshot {
    return {
      locked: this.repositoryId !== null,
      repositoryId: this.repositoryId,
      repositoryName: this.repositoryName,
      lockedAt: this.lockedAt,
      lockSource: this.lockSource,
      denyRepositoryIds: [...this.policy.denyRepositoryIds],
      denyRepositoryNames: [...this.policy.denyRepositoryNames],
      policy: {
        unlockMode: this.policy.unlockMode,
        autoLockOnCreate: this.policy.autoLockOnCreate,
        requireLockBeforeWrite: this.policy.requireLockBeforeWrite,
        unlockPhraseConfigured: Boolean(this.policy.unlockPhrase),
      },
    };
  }

  isDeniedId(repositoryId: string): boolean {
    return this.deniedIds.has(normalizeRepositoryId(repositoryId));
  }

  isDeniedName(repositoryName: string): boolean {
    const n = normalizeName(repositoryName);
    return this.policy.denyRepositoryNames.some((d) => normalizeName(d) === n);
  }

  /**
   * Enforce write scope for a mutating call targeting repositoryId.
   * No-op when writes are unrestricted and unlocked with requireLockBeforeWrite=false.
   */
  assertWritable(rawRepositoryId: string): void {
    if (!rawRepositoryId?.trim()) {
      throw new WriteScopeError("invalid", "Write blocked: repositoryId is missing or empty.");
    }
    const repositoryId = normalizeRepositoryId(rawRepositoryId);

    if (isDraftAlias(repositoryId)) {
      throw new WriteScopeError("denied", DRAFT_REFUSED);
    }

    if (this.isDeniedId(repositoryId)) {
      throw new WriteScopeError(
        "denied",
        `Write blocked: repositoryId ${repositoryId} is on the write deny list. ` +
          "Call get_write_scope. Do not retry other repositories.",
      );
    }

    if (repositoryId === this.creating) {
      return;
    }

    if (this.repositoryId === null) {
      if (this.policy.requireLockBeforeWrite) {
        throw new WriteScopeError(
          "not_locked",
          "Write blocked: write scope is unlocked. " +
            "Call lock_write_repository with the confirmed target repositoryId first " +
            "(or create_repository, which auto-locks when enabled). " +
            "Call get_write_scope. Do not retry other repositories.",
        );
      }
      return;
    }

    if (repositoryId !== this.repositoryId) {
      throw new WriteScopeError(
        "repo_mismatch",
        `Write blocked: repositoryId ${repositoryId} is outside write scope ` +
          `(locked to ${this.repositoryId}` +
          `${this.repositoryName ? ` ${this.repositoryName}` : ""}). ` +
          "Call get_write_scope. Do not retry other repositories.",
      );
    }
  }

  /**
   * Mutations without pathParams.repositoryId still
   * require an active lock when requireLockBeforeWrite is enabled.
   */
  assertLockedForUnscopedMutation(context = "mutation"): void {
    if (this.repositoryId !== null) {
      return;
    }
    if (!this.policy.requireLockBeforeWrite) {
      return;
    }
    throw new WriteScopeError(
      "not_locked",
      `Write blocked: ${context} requires a locked write scope. ` +
        "Call lock_write_repository with the confirmed target repositoryId first " +
        "(or create_repository, which auto-locks when unlocked). " +
        "Call get_write_scope. Do not retry other repositories.",
    );
  }

  /**
   * create_repository is only allowed while unlocked (then auto-lock may apply).
   */
  assertCanCreateRepository(): void {
    if (this.repositoryId !== null) {
      throw new WriteScopeError(
        "already_locked",
        `Cannot create_repository while write scope is locked to ${this.repositoryId}` +
          `${this.repositoryName ? ` (${this.repositoryName})` : ""}. ` +
          "Unlock first (per server unlock policy), then create or lock the intended repository.",
      );
    }
  }

  lock(args: {
    repositoryId: string;
    repositoryName?: string;
    source?: LockSource;
  }): WriteScopeSnapshot {
    const id = normalizeRepositoryId(args.repositoryId);
    if (!id) {
      throw new WriteScopeError("invalid", "repositoryId is required to lock write scope.");
    }

    if (this.isDeniedId(id)) {
      throw new WriteScopeError("denied", `Cannot lock write scope to denied repositoryId ${id}.`);
    }

    if (
      this.policy.denyRepositoryNames.length &&
      !args.repositoryName?.trim() &&
      !this.policy.allowUnknownRepositoryName
    ) {
      throw new WriteScopeError(
        "name_unknown",
        "name_unknown: Cannot lock with a name deny list until the repository name is known.",
      );
    }
    if (args.repositoryName && this.isDeniedName(args.repositoryName)) {
      throw new WriteScopeError(
        "denied",
        `Cannot lock write scope to denied repository name "${args.repositoryName}".`,
      );
    }

    if (this.repositoryId !== null && this.repositoryId !== id) {
      throw new WriteScopeError(
        "already_locked",
        `Write scope is already locked to ${this.repositoryId}` +
          `${this.repositoryName ? ` (${this.repositoryName})` : ""}. ` +
          "Unlock first (per server unlock policy), then lock the new repository.",
      );
    }

    if (this.repositoryId === id) {
      // Refresh optional name if provided
      if (args.repositoryName) {
        this.repositoryName = args.repositoryName;
      }
      return this.snapshot();
    }

    this.repositoryId = id;
    this.repositoryName = args.repositoryName ?? null;
    this.lockedAt = new Date().toISOString();
    this.lockSource = args.source ?? "explicit";
    return this.snapshot();
  }

  /**
   * Auto-lock after create_repository when policy allows and scope is unlocked.
   * Returns null when no lock change was made.
   */
  tryAutoLockOnCreate(args: {
    repositoryId: string;
    repositoryName?: string;
  }): WriteScopeSnapshot | null {
    if (!this.policy.autoLockOnCreate) {
      return null;
    }
    if (this.repositoryId !== null) {
      return null;
    }
    return this.lock({
      repositoryId: args.repositoryId,
      repositoryName: args.repositoryName,
      source: "create_repository",
    });
  }

  /**
   * Clear the lock after the locked repository itself was deleted, so the
   * next write needs a new explicit lock. Does nothing for other repositories.
   */
  releaseDeletedRepository(repositoryId: string): WriteScopeSnapshot {
    if (this.repositoryId === normalizeRepositoryId(repositoryId)) {
      this.repositoryId = null;
      this.repositoryName = null;
      this.lockedAt = null;
      this.lockSource = null;
    }
    return this.snapshot();
  }

  unlock(confirm?: string): WriteScopeSnapshot {
    if (this.repositoryId === null) {
      return this.snapshot();
    }

    switch (this.policy.unlockMode) {
      case "restart":
        throw new WriteScopeError(
          "unlock_rejected",
          "Unlock rejected: unlockMode=restart. Restart the modelM8 process/container to clear write scope.",
        );
      case "open":
        break;
      case "confirm_phrase": {
        const phrase = this.policy.unlockPhrase;
        if (!phrase) {
          throw new WriteScopeError(
            "unlock_rejected",
            "Unlock rejected: unlockMode=confirm_phrase but no unlock phrase is configured. " +
              "Set TWO_C8_WRITE_UNLOCK_PHRASE or restart modelM8 to clear write scope.",
          );
        }
        if (confirm !== phrase) {
          throw new WriteScopeError(
            "unlock_rejected",
            "Unlock rejected: confirm phrase does not match. " +
              "Operator must supply the configured phrase, or restart modelM8.",
          );
        }
        break;
      }
      default:
        throw new WriteScopeError("unlock_rejected", `Unlock rejected: unknown unlockMode.`);
    }

    this.repositoryId = null;
    this.repositoryName = null;
    this.lockedAt = null;
    this.lockSource = null;
    return this.snapshot();
  }
}

/** Extract repository UUID from create_repository API payloads. */
export function extractCreatedRepositoryId(created: unknown): string | undefined {
  if (!created || typeof created !== "object") {
    return undefined;
  }
  const o = created as Record<string, unknown>;
  for (const key of ["id", "uuid", "repositoryId"] as const) {
    const v = o[key];
    if (typeof v === "string" && v.trim()) {
      return v.trim();
    }
  }
  return undefined;
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function normalizedApiPath(path: string | undefined): string {
  return (path ?? "").split("?")[0]?.replace(/\/+$/, "") || "";
}

function safePathSegment(value: string | undefined): boolean {
  return Boolean(value && value !== "." && value !== ".." && !/[/%\\]/.test(value));
}

export function isDraftApiPath(path: string | undefined): boolean {
  return /\/repositories\/draft(\/|$)/i.test(path ?? "");
}

export function isCreateRepositoryApiPath(path: string | undefined): boolean {
  return normalizedApiPath(path) === "/api/v1/repositories";
}

/**
 * POST endpoints that only read: resolving documents, checking relation
 * scripts and executing queries, lists, matrices and relations. Read tools are
 * never scoped, so these must not need a lock either. Every path parameter
 * must be a plain segment.
 */
const READ_ONLY_POST_PATHS = new Set([
  "/api/v1/repositories/{repositoryId}/documents/sources/{sourceId}/documents/resolve",
  "/api/v1/repositories/{repositoryId}/relations/check",
  "/api/v1/repositories/{repositoryId}/relations/{relationId}/check",
  "/api/v1/repositories/{repositoryId}/queries/execute",
  "/api/v1/repositories/{repositoryId}/lists/execute",
  "/api/v1/repositories/{repositoryId}/lists/{listId}/execute",
  "/api/v1/repositories/{repositoryId}/matrices/{matrixId}/execute",
  "/api/v1/repositories/{repositoryId}/relations/execute",
  "/api/v1/repositories/{repositoryId}/relations/{relationId}/execute",
]);

function isReadOnlyPost(
  method: string,
  options: { path?: string; pathParams?: Record<string, string> },
): boolean {
  if (method !== "POST" || !options.path || !READ_ONLY_POST_PATHS.has(options.path)) {
    return false;
  }
  const names = [...options.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? "");
  return names.every((name) => safePathSegment(options.pathParams?.[name]));
}

/**
 * Safetynet for TwoC8Client: assert pathParams.repositoryId on mutating calls.
 * Refuses draft paths, checks create_repository and common body target fields.
 */
export function assertClientWriteScope(
  scope: WriteScope,
  options: {
    method?: string;
    path?: string;
    pathParams?: Record<string, string>;
    body?: unknown;
  },
): void {
  const method = (options.method ?? "GET").toUpperCase();
  if (!MUTATING.has(method) || isReadOnlyPost(method, options)) {
    return;
  }

  if (isCreateRepositoryApiPath(options.path)) {
    scope.assertCanCreateRepository();
    return;
  }

  if (isDraftApiPath(options.path) || isDraftAlias(options.pathParams?.repositoryId)) {
    throw new WriteScopeError("denied", DRAFT_REFUSED);
  }

  let asserted = false;
  const fromPath = options.pathParams?.repositoryId;
  if (fromPath) {
    scope.assertWritable(fromPath);
    asserted = true;
  }

  if (options.body && typeof options.body === "object" && !Array.isArray(options.body)) {
    const body = options.body as Record<string, unknown>;
    for (const key of [
      "targetRepositoryId",
      "targetRepository",
      "destinationRepositoryId",
      "repository",
    ] as const) {
      const v = body[key];
      if (typeof v === "string" && v.trim()) {
        scope.assertWritable(v.trim());
        asserted = true;
      } else if (v && typeof v === "object" && !Array.isArray(v)) {
        const id = (v as Record<string, unknown>).id;
        if (typeof id === "string" && id.trim()) {
          scope.assertWritable(id.trim());
          asserted = true;
        }
      }
    }
  }

  // Fail closed: mutating call with no identifiable repository still needs a lock.
  if (!asserted) {
    scope.assertLockedForUnscopedMutation("unscoped mutating API call");
  }
}

/** Build policy/state from AppConfig — share one instance per process (required for HTTP). */
export function createWriteScopeFromConfig(config: {
  requireLockBeforeWrite: boolean;
  autoLockOnCreate: boolean;
  unlockMode: UnlockMode;
  unlockPhrase?: string;
  denyRepositoryIds: string[];
  allowUnknownRepositoryName?: boolean;
  denyRepositoryNames: string[];
}): WriteScope {
  return new WriteScope({
    requireLockBeforeWrite: config.requireLockBeforeWrite,
    autoLockOnCreate: config.autoLockOnCreate,
    unlockMode: config.unlockMode,
    unlockPhrase: config.unlockPhrase,
    denyRepositoryIds: config.denyRepositoryIds,
    allowUnknownRepositoryName: config.allowUnknownRepositoryName,
    denyRepositoryNames: config.denyRepositoryNames,
  });
}
