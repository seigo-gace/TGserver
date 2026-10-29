import { createHash } from "crypto";

// Hash the objects actually passed to the router/ingress, not files reread by /health.
export function registrationSnapshot(registry: unknown, state: unknown, map: unknown) {
  const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  return Object.freeze({ schema: "tgzero.loaded-registration.v1", registry_sha256: digest(registry),
    state_sha256: digest(state), map_sha256: digest(map) });
}
