# Remote Agent

`remote-agent` 是一个本地 `daemon` + 远程 `executor` 的最小可用实现。

当前 `v1` 已打通的主链路：

- 远程 `executor` 通过 Azure Web PubSub 主动出站连接
- 本地 `daemon` 通过 Azure Web PubSub 发现 executor 并维护 inventory
- 本地 `daemon` 暴露一个 **streamable HTTP MCP server**
- 正常使用时先启动这个 MCP server，再让 Codex / Copilot 连接 `http://host:port/mcp`
- `remote.run` 支持单机远程命令执行
- `remote.cancel` 支持取消长任务

当前还没有完成的能力：

- `fs.*`
- `artifact.*`
- 交互式 `session.*`
- `git.*`
- 复杂恢复
- 复杂权限控制

## Repository Layout

```text
packages/contracts  shared protocol / schema / registry types
packages/executor   remote executor process
packages/daemon     local daemon + MCP server
```

## What Works Today

当前 MCP tools：

- `executors.list`
- `executors.get`
- `executors.find`
- `executor.instruction.set`
- `remote.run`
- `remote.cancel`
- `remote.request_status`

说明：

- 现在还没有 `remote.list_dir` / `remote.read_file` 这类文件 MCP tools。
- `executors.get` 会返回该 executor 当前的 `instruction`；如果它缺失且你已经明确知道这台机器的环境/用途，应调用 `executor.instruction.set` 做一次全量覆盖更新。
- 当前标准接法不是让 Codex / Copilot 直接拉起 stdio 进程，而是先启动 daemon 的 HTTP MCP，再连它的 `/mcp` URL。
- `stdio` 入口还保留着，但只建议本地开发和协议调试时使用。

## Prerequisites

- Node.js 22+
- npm
- 一个 Azure Web PubSub 资源
- 一个固定 hub，当前默认按 `rexec` 使用

如果你要做真实链路测试，最少需要：

- 本地机器能运行 `daemon`
- 另一台机器、VM，或另一个独立工作目录能运行 `executor`
- 同一个 Azure Web PubSub `connection string`

## Install

```bash
npm install
npm run build
```

开发阶段如果你希望像普通命令行工具一样在任意目录直接启动 `executor` 和 `daemon`，推荐额外执行一次：

```bash
npm link -w packages/executor
npm link -w packages/daemon
```

这样会把两个 workspace 包的本地 CLI 暴露到全局 `PATH`：

- `ra-exec`
- `ra-daemon`
- `ra-mcp`

之后在任意目录都可以直接运行，例如：

```powershell
ra-exec --executor-id exec-dev-01
ra-daemon
ra-mcp
```

如果你更新了源码，记得先重新构建：

```bash
npm run build
```

这些 CLI alias 现在通过 package 内的 Node launcher 启动，再转入 `dist` 构建产物。这样 `npm link` 在 Windows 上生成的 shim 也会稳定通过 `node` 执行，而不是依赖 `.js` 文件关联。

快速回归：

```bash
npm test
```

## Configuration

### Daemon Environment Variables

必填：

- `WEB_PUBSUB_CONNECTION_STRING`

常用可选项：

- `WEB_PUBSUB_HUB`
- `DAEMON_ID`
- `DAEMON_INVENTORY_LOG_INTERVAL_MS`
- `DAEMON_REGISTRY_REFRESH_INTERVAL_MS`
- `DAEMON_EXECUTOR_HEARTBEAT_INTERVAL_MS`
- `DAEMON_EXECUTOR_SUSPECT_AFTER_MS`
- `DAEMON_EXECUTOR_OFFLINE_AFTER_MS`
- `DAEMON_TOKEN_EXPIRATION_MINUTES`
- `DAEMON_VERSION`
- `DAEMON_HOSTNAME`
- `DAEMON_MCP_HOST`
- `DAEMON_MCP_PORT`
- `DAEMON_MCP_PATH`
- `DAEMON_MCP_ALLOWED_HOSTS`

`DAEMON_MCP_*` 默认值：

- `DAEMON_MCP_HOST=127.0.0.1`
- `DAEMON_MCP_PORT=8765`
- `DAEMON_MCP_PATH=/mcp`

所以标准 URL 默认就是：

```text
http://127.0.0.1:8765/mcp
```

`WEB_PUBSUB_HUB` 默认值：

- `WEB_PUBSUB_HUB=rexec`

`DAEMON_MCP_ALLOWED_HOSTS` 是逗号分隔列表，例如：

```text
localhost,127.0.0.1,daemon.example.com
```

### Executor Environment Variables

`executor` 支持三种接入方式：

1. `WEB_PUBSUB_CONNECTION_STRING` + 可选 `WEB_PUBSUB_HUB`
2. `EXECUTOR_CLIENT_ACCESS_URL`
3. `WEB_PUBSUB_ENDPOINT` + 可选 `WEB_PUBSUB_HUB`

当前最稳定、最方便的真实使用方式是第 1 种，也就是让 executor 用 `connection string` 本地签发 client token。`WEB_PUBSUB_HUB` 现在默认就是 `rexec`，不填时自动使用这个值。

必填：

- `EXECUTOR_ID`，或启动参数 `--executor-id <id>` / `--id <id>`
- 三种接入方式中的任意一种

常用可选项：

- `EXECUTOR_TAGS`
- `EXECUTOR_HEARTBEAT_INTERVAL_MS`
- `EXECUTOR_TOKEN_EXPIRATION_MINUTES`
- `EXECUTOR_VERSION`
- `EXECUTOR_HOSTNAME`
- `EXECUTOR_OS`
- `EXECUTOR_ARCH`

`EXECUTOR_TAGS` 格式：

```text
env=dev,region=use,role=builder
```

## Standard Startup

### 1. Build Once

```bash
npm install
npm run build
```

### 2. Start An Executor

推荐在另一台机器、VM，或者至少另一个独立目录中启动。

如果你已经做过上面的 `npm link`，也可以直接用 `ra-exec`，不需要切回仓库目录。

Windows PowerShell:

```powershell
$env:EXECUTOR_TAGS = "env=dev,region=local"
$env:WEB_PUBSUB_CONNECTION_STRING = "Endpoint=...;AccessKey=...;Version=1.0;"
node .\packages\executor\dist\main.js --executor-id exec-dev-01
```

等价的已 link 命令：

```powershell
$env:EXECUTOR_TAGS = "env=dev,region=local"
$env:WEB_PUBSUB_CONNECTION_STRING = "Endpoint=...;AccessKey=...;Version=1.0;"
ra-exec --executor-id exec-dev-01
```

开发态：

```powershell
$env:EXECUTOR_TAGS = "env=dev,region=local"
$env:WEB_PUBSUB_CONNECTION_STRING = "Endpoint=...;AccessKey=...;Version=1.0;"
npx tsx .\packages\executor\src\main.ts --executor-id exec-dev-01
```

### 3. Start The Streamable HTTP MCP Server

这是正常标准启动方式。Codex / Copilot 都应该连这个 HTTP MCP URL，而不是直接接 `main.js`，也不是默认走 stdio。

稳定使用推荐直接跑构建产物：

```powershell
$env:DAEMON_ID = "daemon-local-01"
$env:WEB_PUBSUB_CONNECTION_STRING = "Endpoint=...;AccessKey=...;Version=1.0;"
node .\packages\daemon\dist\mcp-main.js
```

如果你已经做过上面的 `npm link`，也可以在任意目录直接运行：

```powershell
$env:DAEMON_ID = "daemon-local-01"
$env:WEB_PUBSUB_CONNECTION_STRING = "Endpoint=...;AccessKey=...;Version=1.0;"
ra-mcp
```

注意：`ra-daemon` 绑定的是纯 daemon 入口，也就是 `packages/daemon/src/main.ts` 对应的命令执行/诊断进程，不会启动 HTTP MCP server。开发阶段如果你想像普通命令一样直接拉起纯 daemon，可在任意目录执行：

```powershell
$env:DAEMON_ID = "daemon-local-01"
$env:WEB_PUBSUB_CONNECTION_STRING = "Endpoint=...;AccessKey=...;Version=1.0;"
ra-daemon
```

等价地，也可以直接用 workspace script：

```powershell
$env:DAEMON_ID = "daemon-local-01"
$env:WEB_PUBSUB_CONNECTION_STRING = "Endpoint=...;AccessKey=...;Version=1.0;"
npm run start -w packages/daemon
```

开发态：

```powershell
$env:DAEMON_ID = "daemon-local-01"
$env:WEB_PUBSUB_CONNECTION_STRING = "Endpoint=...;AccessKey=...;Version=1.0;"
npm run dev:http -w packages/daemon
```

启动成功后，daemon 会在 `stderr` 打出类似日志：

```text
mcp streamable http listening
url=http://127.0.0.1:8765/mcp
```

### 4. Optional: Start The Plain Daemon Diagnostic Process

如果你只是先验证 discovery 或 direct remote run，不接 MCP，可以单独启动纯 daemon：

```powershell
$env:DAEMON_ID = "daemon-local-01"
$env:WEB_PUBSUB_CONNECTION_STRING = "Endpoint=...;AccessKey=...;Version=1.0;"
node .\packages\daemon\dist\main.js
```

这个入口不会启动 HTTP MCP server。

### 5. Optional: Use The Stdio MCP Entry During Development

`stdio` 入口只保留给开发和协议调试。

构建产物：

```powershell
npm run start:stdio -w packages/daemon
```

开发态：

```powershell
npm run dev:stdio -w packages/daemon
```

## Codex Configuration

Codex 正常接法应当指向已经启动好的 streamable HTTP MCP URL。

典型的 `~/.codex/config.toml`：

```toml
[mcp_servers.remote_agent]
url = "http://127.0.0.1:8765/mcp"
```

如果你把 daemon 绑在别的地址，就把这里改成对应的 `http://host:port/path`。

建议：

- 先单独启动 `remote-agent` 的 HTTP MCP server
- 再让 Codex 连接这个 URL
- 不要把真实的 `WEB_PUBSUB_CONNECTION_STRING` 提交进仓库
- 如果后面加了反向代理、认证头或 HTTPS，再在 Codex MCP 配置层补对应字段

验证顺序：

1. 启动 executor
2. 启动 `mcp-main.js`
3. 在 Codex 里确认 `remote_agent` 已连接
4. 先跑 `executors.list`
5. 再跑一个无害的 `remote.run`

推荐先做这两个 prompt：

```text
列出当前在线的 executors。
```

```text
对 exec-dev-01 执行一个无害目录列举命令。
如果是 Windows 用 dir /b，如果是 Linux/macOS 用 ls -1。
```

如果你已经明确知道某台 executor 的用途，也可以先写入 instruction：

```text
Use executors.get for exec-dev-01.
If the executor instruction is missing, set it to a full replacement instruction that explains the executor's environment and intended use.
```

## GitHub Copilot Configuration

GitHub Copilot 也应当连同一个 HTTP MCP URL。

推荐做法：

1. 先单独启动 `remote-agent` 的 streamable HTTP MCP server
2. 在 Copilot 的 MCP 配置里添加一个 `type = http` 的 server
3. 把 URL 指到 `http://127.0.0.1:8765/mcp`

如果你主要使用 VS Code，可在命令面板里打开 `MCP: Open User Configuration`，把 `remote-agent` 配成一个远程 HTTP server。典型配置形态如下：

```json
{
  "servers": {
    "remote-agent": {
      "type": "http",
      "url": "http://127.0.0.1:8765/mcp"
    }
  }
}
```

如果你主要使用 Copilot CLI，思路一样：新增一个 HTTP MCP server，URL 填同一个 `/mcp` 地址。

验证顺序：

1. 确认 executor 已上线
2. 确认 daemon 日志里已经打印 `mcp streamable http listening`
3. 在 Copilot 里先调用 `executors.list`
4. 再跑一次无害目录列举

推荐测试 prompt：

```text
Use the remote-agent MCP server to list available executors.
```

```text
Use the remote-agent MCP server to run a harmless directory listing on executor exec-dev-01.
Use dir /b on Windows and ls -1 on Unix-like systems.
```

## Testing

### Unit And Package-Level Tests

```bash
npm test
```

覆盖：

- contracts schema
- daemon registry / routing
- daemon MCP in-memory / streamable HTTP integration
- executor config / discovery / task runner

### Build Check

```bash
npm run build
```

这能验证：

- TypeScript 类型
- declaration emit
- workspace 级构建是否仍然健康

### Live Integration Test

这个测试会真实启动：

- 一个本地 streamable HTTP MCP daemon
- 一个在独立临时工作目录中的 executor
- 一个 official MCP client

并通过 Azure Web PubSub 验证：

- executor 发现
- 无害目录列举
- 长任务取消

运行方式：

```powershell
$env:REMOTE_AGENT_LIVE_WEB_PUBSUB_CONNECTION_STRING = "Endpoint=...;AccessKey=...;Version=1.0;"
$env:REMOTE_AGENT_LIVE_WEB_PUBSUB_HUB = "rexec"
npm run test:integration
```

## Manual Smoke

### Smoke 1: Discovery

先启动一个 executor，再启动 HTTP MCP daemon。

预期：

- daemon 日志里出现 `discovery probe published`
- daemon 日志里出现对应 executor 的 inventory
- MCP client 调 `executors.get` 能拿到该 executor

### Smoke 2: Direct Remote Run Without MCP

这个模式适合先排除 MCP 层：

```powershell
$env:DAEMON_ID = "daemon-smoke-02"
$env:WEB_PUBSUB_CONNECTION_STRING = "Endpoint=...;AccessKey=...;Version=1.0;"
$env:DAEMON_RUN_EXECUTOR_ID = "exec-smoke-01"
$env:DAEMON_RUN_COMMAND = "echo hello-from-daemon"
node .\packages\daemon\dist\main.js
```

预期：

- daemon 打印 `remote run result`
- `stdout` 含 `hello-from-daemon`

### Smoke 3: Harmless MCP Run

当前没有 `fs.list` MCP tool，所以目录列举要通过命令做。

Windows:

```text
Use tool remote.run with:
- executorId: exec-smoke-01
- command: dir /b
```

Linux/macOS:

```text
Use tool remote.run with:
- executorId: exec-smoke-01
- command: ls -1
```

预期：

- 返回 `ok = true`
- `stdout` 里有目录名

### Smoke 4: MCP Cancel

Windows:

```text
Use tool remote.run with:
- executorId: exec-smoke-01
- command: ping -n 30 127.0.0.1 >nul
- waitForCompletion: false
```

拿到 `requestId` 后：

```text
Use tool remote.cancel with:
- requestId: <the request id>
```

然后轮询：

```text
Use tool remote.request_status with:
- requestId: <the request id>
```

预期：

- 最终 `status = completed`
- `ok = false`
- `exitCode = null`

## Troubleshooting

### MCP client 能连上，但看不到 executors

先检查：

- executor 是否已经启动
- `WEB_PUBSUB_HUB` 是否一致
- executor 和 daemon 是否都使用同一个 Web PubSub resource
- daemon 日志里是否有 `discovery probe published`
- executor 日志里是否有 `hello published`

### 能发现 executor，但 `remote.run` 失败

先分层排查：

1. 不经过 MCP，直接用 `DAEMON_RUN_EXECUTOR_ID` + `DAEMON_RUN_COMMAND` 跑 daemon
2. 如果直连成功，再排查 MCP URL 配置
3. 如果直连也失败，看 executor stderr / daemon stderr

### HTTP MCP 连不上

重点检查：

- `mcp-main.js` 是否已经启动
- `DAEMON_MCP_HOST` / `DAEMON_MCP_PORT` / `DAEMON_MCP_PATH` 是否和客户端配置一致
- 你填给 Codex / Copilot 的是不是完整 URL
- 如果 daemon 绑在 `0.0.0.0`，客户端实际应连可访问地址，而不是字面上的 `0.0.0.0`
- 如果配置了 `DAEMON_MCP_ALLOWED_HOSTS`，请求 host 是否在允许列表里

### Stdio MCP 连接后立刻断开

如果你是在开发态故意走 stdio，再检查：

- 是否启动了 `mcp-stdio-main.js`
- 是否有普通日志写进了 `stdout`
- `command` / `args` 路径是否正确

### 取消命令看起来没生效

当前推荐的取消方式是：

1. `remote.run` 时传 `waitForCompletion: false`
2. 拿到 `requestId`
3. 调 `remote.cancel`
4. 再轮询 `remote.request_status`

## Security Notes

- `WEB_PUBSUB_CONNECTION_STRING` 是高权限秘密，不要写进仓库。
- 当前默认的 HTTP MCP 地址是本地无认证形态，适合本机使用和开发环境，不适合直接裸露到公网。
- 如果后续要通过反向代理或公网地址暴露 MCP，需要在代理层补 HTTPS、认证和访问控制。
- 如果后续要多人共用，不建议长期停留在当前 `v1` 的开发期信任模型。

## Current Status

如果你只想知道“现在最该怎么用”：

1. `npm install`
2. `npm run build`
3. 启动一个 executor
4. 启动 `node packages/daemon/dist/mcp-main.js`
5. 在 Codex 或 Copilot 里把 MCP server 指到 `http://127.0.0.1:8765/mcp`
6. 先跑 `executors.list`
7. 再跑一次无害的 `remote.run`
