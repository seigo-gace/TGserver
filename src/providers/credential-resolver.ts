export interface CredentialResolver {
  resolve(credentialRef: string): string | Promise<string>;
}

export class CredentialResolutionError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "CredentialResolutionError";
  }
}

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new CredentialResolutionError(code);
  return normalized;
}

export const DEFAULT_ALLOWED_ENV_CREDENTIAL_REFS = new Set<string>([
  "env:TGS_VNEXT_BOT_A_TOKEN",
  "env:TGS_VNEXT_BOT_B_TOKEN",
]);

/**
 * Resolves an explicitly allow-listed environment credential reference without
 * persisting or logging the underlying secret. The durable Provider/Bot registry
 * stores only the opaque reference.
 *
 * The allow-list is part of the runtime composition boundary. A database value
 * cannot select an arbitrary process environment variable such as DATABASE_URL,
 * service credentials, or unrelated API keys.
 *
 * This adapter is intentionally independent from legacy `config.ts` so vNext
 * disabled mode does not eagerly read Bot credentials. A future Vault/KMS-backed
 * resolver can implement the same interface without changing Provider code.
 */
export class EnvironmentCredentialResolver implements CredentialResolver {
  constructor(
    private readonly env: Readonly<Record<string, string | undefined>> = process.env,
    private readonly allowedRefs: ReadonlySet<string> = DEFAULT_ALLOWED_ENV_CREDENTIAL_REFS,
  ) {}

  resolve(credentialRef: string): string {
    const ref = required(credentialRef, "CREDENTIAL_REF_REQUIRED");
    const match = /^env:([A-Z][A-Z0-9_]{2,127})$/.exec(ref);
    if (!match) throw new CredentialResolutionError("CREDENTIAL_REF_UNSUPPORTED");
    if (!this.allowedRefs.has(ref)) {
      throw new CredentialResolutionError("CREDENTIAL_REF_NOT_ALLOWED");
    }

    const value = this.env[match[1]]?.trim() ?? "";
    if (!value) throw new CredentialResolutionError("CREDENTIAL_NOT_CONFIGURED");
    return value;
  }
}
