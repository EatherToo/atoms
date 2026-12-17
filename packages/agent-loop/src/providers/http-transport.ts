import { SDKError } from "../contracts.js";

export async function requestStream(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
  fetcher: typeof fetch,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new SDKError("NETWORK", "Model network request failed", true);
  }
  if (!response.ok) {
    await response.body?.cancel();
    const delay = response.headers.get("retry-after");
    throw new SDKError(
      `HTTP_${response.status}`,
      `Model API HTTP ${response.status}`,
      [429, 500, 502, 503, 529].includes(response.status),
      delay ? { retryAfter: delay } : undefined,
    );
  }
  if (!response.body)
    throw new SDKError("INCOMPLETE_STREAM", "Empty model response body", true);
  return response;
}
