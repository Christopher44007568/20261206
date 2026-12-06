import type { BatchResponse, StubCall } from "../types";

async function requestJSON<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });
  if (!response.ok) {
    let message = `接口返回 ${response.status}`;
    try {
      const payload = (await response.json()) as { error?: string };
      if (payload.error) {
        message = payload.error;
      }
    } catch {
      // Keep the status-based fallback message.
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

export function pullNextStubRecord(): Promise<StubCall> {
  return requestJSON<StubCall>("/api/stub/records/next");
}

export function processStubBatch(
  existingBusinessIds: string[],
  limit = 4,
): Promise<BatchResponse> {
  return requestJSON<BatchResponse>("/api/stub/batch", {
    method: "POST",
    body: JSON.stringify({ existingBusinessIds, limit }),
  });
}

export function resetStub(): Promise<{ status: string; callOrder: number }> {
  return requestJSON<{ status: string; callOrder: number }>("/api/stub/reset", {
    method: "POST",
    body: "{}",
  });
}
