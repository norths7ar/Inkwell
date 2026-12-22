import { z } from "zod";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const failureSchema = z.object({
  detail: z
    .union([
      z.string(),
      z.object({
        message: z.string().optional(),
        code: z.string().optional(),
      }),
      z.array(
        z.object({
          loc: z.array(z.union([z.string(), z.number()])),
          msg: z.string(),
          type: z.string().optional(),
        }),
      ),
    ])
    .optional(),
  error: z.object({ message: z.string(), category: z.string() }).optional(),
});

const fieldLabels: Record<string, string> = {
  title: "标题",
  content: "正文",
  name: "名称",
  cover: "封面",
  category: "分类",
  visibility: "可见范围",
  rules_markdown: "写作规则",
  model_id: "模型 ID",
  base_url: "API 地址",
  description: "说明",
};
function validationMessage(issue: { loc: (string | number)[]; msg: string; type?: string }) {
  const field = String(issue.loc.at(-1));
  if (
    field === "title" &&
    ["missing", "string_too_short", "string_pattern_mismatch"].includes(issue.type ?? "")
  )
    return "请填写标题。";
  const label = fieldLabels[field];
  return label ? label + "：" + issue.msg : issue.msg;
}

async function checkResponse(response: Response): Promise<void> {
  if (!response.ok) {
    const raw: unknown = await response.json().catch(() => null);
    const parsed = failureSchema.safeParse(raw);
    let message = `请求失败（${response.status}）`;
    if (parsed.success) {
      const { detail, error } = parsed.data;
      message = error
        ? error.message
        : typeof detail === "string"
          ? detail
          : Array.isArray(detail)
            ? [...new Set(detail.map(validationMessage))].join(" ") || message
            : detail?.message || message;
    }
    throw new ApiError(response.status, message);
  }
}

async function fetchApi(path: string, options: RequestInit) {
  try {
    return await fetch(`/api${path}`, options);
  } catch (cause) {
    if (options.signal?.aborted || !(cause instanceof TypeError)) throw cause;
    throw new Error("无法连接墨匣，请检查服务是否运行后重试。", { cause });
  }
}

export async function head(path: string, signal: AbortSignal): Promise<Headers> {
  const response = await fetchApi(path, { method: "HEAD", signal });
  await checkResponse(response);
  return response.headers;
}

async function parseResponse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  await checkResponse(response);
  const data: unknown = response.status === 204 ? null : await response.json();
  return schema.parse(data);
}

export async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const response = await fetchApi(path, {
    method: options.method ?? "GET",
    signal: options.signal,
    headers: options.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  return parseResponse(response, schema);
}

export async function upload<T>(
  path: string,
  schema: z.ZodType<T>,
  file: File,
  method = "PUT",
  contentType?: string,
): Promise<T> {
  const response = await fetchApi(path, {
    method,
    headers: { "Content-Type": contentType || file.type || "application/octet-stream" },
    body: file,
  });
  return parseResponse(response, schema);
}
export const remove = (path: string) => request(path, z.null(), { method: "DELETE" });
export function errorText(error: unknown): string {
  if (error instanceof z.ZodError || error instanceof SyntaxError)
    return "收到的数据不完整，请刷新后重试。";
  if (error instanceof TypeError) return "操作未完成，请重试。";
  if (error instanceof ApiError && !/\p{Script=Han}/u.test(error.message)) {
    if (error.status === 404) return "找不到这项内容，请刷新后重试。";
    return "操作失败，请重试（" + error.status + "）。";
  }
  return error instanceof Error ? error.message : "操作失败，请重试。";
}
