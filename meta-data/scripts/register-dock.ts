import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, parse, resolve } from "node:path";

type Binding = { id: string; path: string };
type Context = {
  serviceUrl: string;
  executionId?: string;
  inputs?: Binding[];
  outputRule?: { id: string }[];
  host(operation: "read_json", args: { path: string }): Promise<unknown>;
  host(operation: "material", args: { id: string; document: unknown }): Promise<Binding>;
};
const TIMEOUT_MS = 10_000;
class RegistrationError extends Error {
  constructor(readonly code: string, message: string, readonly details?: unknown) { super(message); }
}
function reject(code: string, message: string): never { throw new RegistrationError(code, message); }
function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function samePath(a: string, b: string): boolean { return resolve(a).toLowerCase() === resolve(b).toLowerCase(); }
function absolute(value: unknown): string {
  if (typeof value !== "string" || !isAbsolute(value) || !/^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/.test(value) || /[\x00-\x1f]/.test(value) || value.startsWith("\\\\?\\") || value.startsWith("\\\\.\\") || value.split(/[\\/]/).some(part => part === "." || part === ".." || /[. ]$/.test(part)) || /:/.test(value.slice(2))) {
    reject("unsafe-path", "必须提供无设备前缀、路径穿越或歧义分量的 Windows 绝对目录路径。");
  }
  return value;
}
async function directory(path: string): Promise<string> {
  const full = resolve(path);
  let current = parse(full).root;
  for (const part of full.slice(current.length).split(/[\\/]/).filter(Boolean)) {
    current = join(current, part);
    const stat = await lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(await realpath(current), current)) reject("unsafe-path", `目录不存在、包含链接或被重定向：${current}`);
  }
  return realpath(full);
}
function query(git: string, cwd: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  const { promise, resolve: accept, reject: fail } = Promise.withResolvers<string>();
  execFile(git, ["-c", "core.hooksPath=/dev/null", "-C", cwd, ...args], { cwd, env, windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 65_536, encoding: "utf8" }, (error, stdout, stderr) => {
    if (error) fail(new RegistrationError("git-verification-failed", message(error), { stderr }));
    else accept(stdout.trim());
  });
  return promise;
}
async function dockClient({ serviceUrl, executionId }: Context) {
  const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(serviceUrl)?.[1];
  if (!port || Number(port) > 65535) reject("invalid-service-url", "Dock 接口必须使用本机 127.0.0.1 监听地址和端口。");

  let token: string | undefined;
  if (executionId === undefined) {
    token = process.env.PI_ARGONAUTS_API_TOKEN;
  } else {
    // Never require the service or the Agents it launches to inherit a script secret.
    const root = process.env.LOCALAPPDATA;
    if (!root || !/^[A-Za-z]:[\\/]/.test(root)) reject("dock-token-unavailable", "无法定位本机用户的 LOCALAPPDATA。");
    try {
      const folder = await directory(join(root, "pi-argonauts", "register-dock"));
      const file = join(folder, port + ".token");
      if ((await lstat(file)).isFile()) token = (await Bun.file(file).text()).trim();
    } catch {
      reject("dock-token-unavailable", "请为当前端口配置 register-dock 专用的主界面 API Token 文件。");
    }
  }
  if (!token || !/^api_[A-Za-z0-9._~-]+$/.test(token)) reject("invalid-dock-token", "缺少有效的主界面 API Token，不能使用浏览器或 Agent 凭据。");
  const authorization = "Bearer " + token;
  return async (method: "GET" | "POST", body?: Binding) => {
    const response = await fetch(serviceUrl + "/api/docks", {
      method, redirect: "error", proxy: false, verbose: false, signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { Authorization: authorization, ...(body && { "Content-Type": "application/json" }) },
      body: body && JSON.stringify(body),
    }).catch(() => reject("dock-http-failed", "连接本机 Dock 接口失败、超时或收到重定向。"));
    if (!response.ok) {
      await response.body?.cancel();
      throw new RegistrationError("dock-http-failed", "Dock 接口返回 HTTP " + response.status + "。", { status: response.status });
    }
    const text = await response.text();
    let document: unknown;
    try { document = JSON.parse(text); }
    catch { reject("invalid-dock-response", "Dock 接口未返回合法 JSON。"); }
    return { status: response.status, document };
  };
}
function validName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}
const styles = ["diamond", "chevron", "ring", "corners", "checker"];
function dockBinding(document: unknown, id: string): Binding | undefined {
  if (!exact(document, ["creation", "groups", "groupOrder", "docks"]) || !Array.isArray(document.groups) ||
      !Array.isArray(document.groupOrder) || !Array.isArray(document.docks)) {
    reject("invalid-dock-response", "Dock 响应缺少完整登记快照。");
  }
  const { creation } = document;
  if (!object(creation) || !(
    (creation.available === true && exact(creation, ["available", "parentDirectory"]) && typeof creation.parentDirectory === "string") ||
    (creation.available === false && exact(creation, ["available", "reason"]) && typeof creation.reason === "string")
  )) reject("invalid-dock-response", "Dock 响应包含无效的创建能力。");

  const groups = new Set<string>();
  const names = new Set<string>();
  for (const group of document.groups) {
    if (!exact(group, ["id", "name", "style"]) || !validName(group.id) || groups.has(group.id) ||
        !validName(group.name) || names.has(group.name) || typeof group.style !== "string" || !styles.includes(group.style)) {
      reject("invalid-dock-response", "Dock 响应包含无效或重复分组。");
    }
    groups.add(group.id);
    names.add(group.name);
  }
  const ranks = new Map<string | null, number>();
  for (const groupId of document.groupOrder) {
    if (ranks.has(groupId) || (groupId !== null && !groups.has(groupId))) reject("invalid-dock-response", "Dock 响应包含无效的分组顺序。");
    ranks.set(groupId, ranks.size);
  }
  if (ranks.size !== groups.size + 1) reject("invalid-dock-response", "Dock 响应的分组顺序不完整。");

  const seen = new Set<string>();
  let previous = -1;
  let binding: Binding | undefined;
  for (const item of document.docks) {
    if (!object(item) || Object.keys(item).some(key => key !== "id" && key !== "path" && key !== "sourceDockId" && key !== "groupId") ||
        !validName(item.id) || typeof item.path !== "string" || !isAbsolute(item.path) || seen.has(item.id) ||
        ("sourceDockId" in item && !validName(item.sourceDockId)) || (item.groupId !== null && !validName(item.groupId))) {
      reject("invalid-dock-response", "Dock 响应包含无效或重复登记项。");
    }
    const rank = ranks.get(item.groupId);
    if (rank === undefined || rank < previous) reject("invalid-dock-response", "Dock 登记项的归属与分组顺序不一致。");
    previous = rank;
    seen.add(item.id);
    if (item.id === id) binding = { id, path: item.path };
  }
  return binding;
}

export default async function registerDock(context: Context) {
  let stage = "validate";
  let dockId: string | undefined;
  let path: string | undefined;
  let request: Awaited<ReturnType<typeof dockClient>> | undefined;
  let postAttempted = false;
  const effects: Record<string, unknown> = { registration: "not_attempted", observation: "not_attempted", material: "not_attempted" };
  try {
    if (process.platform !== "win32") reject("unsupported-platform", "本脚本面向 Windows 后端。");
    if (!Array.isArray(context.inputs) || context.inputs.length !== 1 || context.inputs[0].id !== "cloned_repository" || !isAbsolute(context.inputs[0].path)) reject("invalid-input-bindings", "必须且只能绑定一个绝对地址输入 cloned_repository。");
    if (!Array.isArray(context.outputRule) || context.outputRule.length !== 1 || context.outputRule[0].id !== "registered_dock") reject("invalid-output-rules", "必须且只能声明输出 registered_dock。");
    request = await dockClient(context);
    const input = await context.host("read_json", { path: context.inputs[0].path });
    if (!exact(input, ["owner", "repo", "repository_id", "ssh_url", "parent_directory", "repository_directory", "head_commit", "checks"])) reject("invalid-cloned-repository", "cloned_repository 必须使用 G1 的完整 JSON 输出字段。");
    if (typeof input.owner !== "string" || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(input.owner) || input.owner.includes("--") || typeof input.repo !== "string" || !/^[A-Za-z0-9_.-]{1,100}$/.test(input.repo) || input.repo === "." || input.repo === ".." || input.repo.endsWith(".") || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(input.repo)) reject("invalid-repository-identity", "owner/repo 不是安全、明确的 GitHub 仓库身份。");
    dockId = `${input.owner}/${input.repo}`;
    if (input.repository_id !== dockId || input.ssh_url !== `git@github.com:${dockId}.git` || typeof input.head_commit !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(input.head_commit)) reject("invalid-repository-identity", "仓库身份、SSH URL 或 HEAD 字段不一致。");
    if (!exact(input.checks, ["git_exit_code", "origin_matches", "path_matches", "is_shallow"]) || input.checks.git_exit_code !== 0 || input.checks.origin_matches !== true || input.checks.path_matches !== true || input.checks.is_shallow !== true) reject("unverified-clone", "G1 材料未声明完整成功核实事实。");
    const parent = absolute(input.parent_directory);
    path = absolute(input.repository_directory);
    if (!samePath(join(parent, input.repo), path)) reject("repository-path-mismatch", "仓库必须位于指定父目录的 repo 直接子目录。");
    stage = "verify_repository";
    const parentPath = await directory(parent);
    path = await directory(path);
    if (!samePath(join(parentPath, input.repo), path)) reject("repository-path-mismatch", "真实仓库路径不符合直接子目录要求。");
    await directory(join(path, ".git"));
    const before = await lstat(path);
    const checkDirectory = async () => {
      const actual = await directory(path!);
      const now = await lstat(actual);
      if (now.dev !== before.dev || now.ino !== before.ino) reject("repository-changed", "仓库目录在登记期间被替换。");
    };
    const git = Bun.which("git");
    if (!git) reject("git-unavailable", "后端 PATH 必须预先提供 Git。");
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_") && key.toUpperCase() !== "PI_ARGONAUTS_API_TOKEN"));
    Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" });
    const top = await query(git, path, ["rev-parse", "--show-toplevel"], env);
    const origin = await query(git, path, ["config", "--local", "--no-includes", "--get-all", "remote.origin.url"], env);
    const head = await query(git, path, ["rev-parse", "--verify", "HEAD^{commit}"], env);
    const shallow = await query(git, path, ["rev-parse", "--is-shallow-repository"], env);
    if (!samePath(top, path) || origin !== input.ssh_url || head !== input.head_commit || shallow !== "true") reject("repository-verification-failed", "实际 Git 根目录、origin、HEAD 或浅仓库事实与 G1 材料不符。");
    await checkDirectory();
    stage = "preflight";
    if (dockBinding((await request("GET")).document, dockId)) reject("dock-already-registered", "Dock ID 已登记；不复用、覆盖、改绑或生成替代 ID。");
    await checkDirectory();
    stage = "register";
    postAttempted = true;
    effects.registration = "unknown";
    const posted = await request("POST", { id: dockId, path });
    const returned = dockBinding(posted.document, dockId);
    if (!returned || !samePath(returned.path, path)) reject("registration-response-mismatch", "登记响应未包含预期绑定；不重投或回滚。");
    effects.registration = "succeeded";
    stage = "read_back";
    const readBack = dockBinding((await request("GET")).document, dockId);
    effects.observation = readBack ? "registered" : "not_registered";
    if (readBack) effects.binding = readBack;
    if (!readBack || !samePath(readBack.path, path)) reject("dock-readback-mismatch", "登记后的公开读回与预期绑定不一致。");
    await checkDirectory();
    stage = "material";
    effects.material = "unknown";
    const output = await context.host("material", { id: "registered_dock", document: {
      service_url: context.serviceUrl, dock_id: dockId, repository_id: dockId, repository_directory: path,
      ssh_url: input.ssh_url, head_commit: head, binding: readBack,
      checks: { repository_verified: true, post_status: posted.status, read_back_matches: true },
    } });
    if (output.id !== "registered_dock" || !isAbsolute(output.path)) reject("invalid-host-output", "宿主返回了无效 registered_dock 输出绑定。");
    effects.material = "succeeded";
    return { status: "success", outputs: [output] };
  } catch (error) {
    if (postAttempted && request && effects.observation === "not_attempted") {
      try {
        const found = dockBinding((await request("GET")).document, dockId!);
        effects.observation = found ? "registered" : "not_registered";
        if (found) effects.binding = found;
        effects.expected_binding_matches = !!found && !!path && samePath(found.path, path);
      } catch (observation) { effects.observation = "unknown"; effects.observation_error = message(observation); }
    }
    if (object(error) && typeof error.path === "string") effects.material_path = error.path;
    return { status: "failure", outputs: [], failure: {
      stage, code: object(error) && "code" in error ? String(error.code) : "execution-failed", message: message(error),
      ...(error instanceof RegistrationError && error.details !== undefined ? { details: error.details } : {}), effects,
    } };
  }
}
