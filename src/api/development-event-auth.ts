import { createHash, timingSafeEqual } from "crypto";

export function isDevelopmentEventAuthorizationValid(
  authorization: string | undefined,
  expectedAuthorization: string,
): boolean {
  const actual = authorization?.trim() ?? "";
  const expected = expectedAuthorization.trim();
  if (!actual.startsWith("Bearer ") || !expected.startsWith("Bearer ")) return false;

  const actualToken = actual.slice("Bearer ".length).trim();
  const expectedToken = expected.slice("Bearer ".length).trim();
  if (!actualToken || !expectedToken) return false;

  const actualDigest = createHash("sha256").update(actualToken, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expectedToken, "utf8").digest();
  return timingSafeEqual(actualDigest, expectedDigest);
}
