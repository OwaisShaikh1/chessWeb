export async function request<T>(
  path: string,
  options: {
    token?: string;
    method?: "GET" | "POST";
    body?: unknown;
  } = {}
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? "GET",
      headers: {
        ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {})
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) })
    });
  } catch {
    throw new Error("server_unavailable");
  }

  const text = await response.text();
  let result: unknown;
  if (text) {
    try {
      result = JSON.parse(text);
    } catch {
      if (!response.ok) {
        throw new Error(`server_error_${response.status}`);
      }
      throw new Error("invalid_server_response");
    }
  } else if (!response.ok) {
    throw new Error(`server_error_${response.status}`);
  } else {
    throw new Error("empty_server_response");
  }

  if (!response.ok) {
    const error =
      typeof result === "object" &&
      result !== null &&
      "error" in result &&
      typeof result.error === "string"
        ? result.error
        : `server_error_${response.status}`;
    throw new Error(error);
  }
  if (typeof result !== "object" || result === null) {
    throw new Error("invalid_server_response");
  }
  return result as T;
}
