import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { onTestFinished, vi } from "vitest";

const networkFetch = globalThis.fetch;

export async function liveWorkspace() {
  const python = resolve(
    "../.venv",
    process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
  );
  if (!existsSync(python)) throw new Error("请先在项目根目录运行 uv sync --locked");
  const server = spawn(python, ["-m", "tests.workflow_server"], {
    cwd: resolve(".."),
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  const closed = once(server, "close");
  onTestFinished(async () => {
    server.stdin.end();
    const [code] = await closed;
    if (code !== 0) throw new Error(`墨匣测试服务异常退出：${code}`);
  });
  const output = createInterface({ input: server.stdout });
  const line = await output[Symbol.asyncIterator]().next();
  if (line.done) throw new Error("墨匣测试服务启动失败");
  const origin = line.value;
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    const url = new URL(input, origin);
    if (url.origin !== origin) throw new Error("测试只允许访问隔离实例");
    return networkFetch(url, init);
  });
  async function api<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch("/api" + path, {
      headers: { "Content-Type": "application/json" },
      ...init,
    });
    if (!response.ok) throw new Error(path + ": " + (await response.text()));
    return response.json();
  }
  const post = (path: string, body: object) =>
    api<{ id: string }>(path, { method: "POST", body: JSON.stringify(body) });
  const { id: bookId } = await post("/books", { title: "四季" });
  return { bookId, api, post };
}
