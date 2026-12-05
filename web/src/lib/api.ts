import type { ApiError as ApiErrorBody } from "../../../shared/types.ts";

/** Per-launch token the server injects into index.html. Sent on every /api request. */
export const token: string = document.querySelector<HTMLMetaElement>('meta[name="t3p-token"]')?.content ?? "";

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type RequestOptions = { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown };

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? "GET";
  // The server only parses JSON bodies, so every write sends one (an empty object when there is nothing to send).
  const hasBody = method !== "GET" && method !== "DELETE";
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      cache: "no-store",
      headers: { "x-t3p-token": token, ...(hasBody ? { "content-type": "application/json" } : {}) },
      body: hasBody ? JSON.stringify(options.body ?? {}) : undefined,
    });
  } catch {
    throw new ApiError(0, "network", "サーバーに接続できません。アプリが起動しているか確認してください。");
  }
  const text = await response.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!response.ok) {
    const body = (json ?? {}) as Partial<ApiErrorBody>;
    if(response.status===401 && body.code==="local_login_required")window.dispatchEvent(new Event("heroes-locked"));
    throw new ApiError(
      response.status,
      typeof body.code === "string" ? body.code : `http_${response.status}`,
      typeof body.error === "string" ? body.error : `エラーが発生しました（${response.status}）`,
    );
  }
  return json as T;
}

export const post = <T = unknown>(path: string, body: unknown = {}) => api<T>(path, { method: "POST", body });

export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** File name from Content-Disposition (RFC 5987 filename* first). */
export function dispositionName(header: string | null, fallback: string): string {
  const star = header ? /filename\*=UTF-8''([^;]+)/i.exec(header) : null;
  if (star) { try { return decodeURIComponent(star[1]!); } catch { /* fall back */ } }
  const plain = header ? /filename="([^"]+)"/i.exec(header) : null;
  return plain?.[1] ?? fallback;
}

/**
 * SPEC v3.0 §A6: export by download from this app's own page. The file is fetched with the per-launch token and saved
 * through a blob link of this page (the desktop app allows only such downloads). Nothing is written by the server.
 */
export async function download(path: string, fallbackName: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(path, { cache: "no-store", headers: { "x-t3p-token": token } });
  } catch {
    throw new ApiError(0, "network", "サーバーに接続できません。アプリが起動しているか確認してください。");
  }
  if (!response.ok) {
    let body: Partial<ApiErrorBody> = {};
    try { body = await response.json(); } catch { /* not JSON */ }
    throw new ApiError(response.status, typeof body.code === "string" ? body.code : `http_${response.status}`, typeof body.error === "string" ? body.error : `書き出せませんでした（${response.status}）`);
  }
  const name = dispositionName(response.headers.get("content-disposition"), fallbackName);
  saveBlob(await response.blob(), name);
  return name;
}

/** Saves text the page already has (a fix instruction) as a file, through a blob link of this page. */
export function saveText(name: string, text: string): void {
  saveBlob(new Blob([text], { type: "text/markdown;charset=utf-8" }), name);
}

function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}
