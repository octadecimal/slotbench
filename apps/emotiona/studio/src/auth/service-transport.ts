import { reportUnauthenticated } from "./client";

export async function sendStudioRequest(
  path:
    | "/api/studio/lines-feasibility"
    | "/api/studio/lines-scenario"
    | "/api/studio/seeded-round"
    | "/api/studio/feature-test"
    | "/api/studio/playtest/natural"
    | "/api/studio/playtest/counter-state"
    | "/api/studio/playtest/counter-spin"
    | "/api/studio/round-counter/analysis"
    | "/api/studio/round-counter/runs"
    | "/api/studio/round-counter/runs/cancel"
    | "/api/studio/round-counter/package",
  body: string,
  signal: AbortSignal,
  /** Lets the request finish after the page that sent it has gone. */
  keepalive = false,
): Promise<Response> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal,
    keepalive,
  });
  if (response.status === 401 && !signal.aborted) reportUnauthenticated();
  return response;
}
