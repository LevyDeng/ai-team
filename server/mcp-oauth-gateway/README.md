# MCP OAuth 2.1 远程网关

为远程手机网页工作台（`/app/`）以及 Gemini 网页版或其他支持 OAuth 2.1 + PKCE 的远程 MCP 客户端提供受保护的 HTTPS 网关，后端通过 SSH 反向隧道连接本机 AI 小队。

## 核心保护

- 网关仅监听 `127.0.0.1:18080`，通过 Caddy / Nginx / Cloudflare Tunnel 等反向代理暴露 HTTPS。
- 支持 RFC 9728（`/.well-known/oauth-protected-resource`）、RFC 8414（`/.well-known/oauth-authorization-server`）、RFC 7591（`/register`）与 OAuth 2.1 + PKCE（`S256`）授权，且 `/authorize` 强制校验网关授权密码。
- 默认白名单仅放行只读工具（`ControlStatus,DisplayInventory,Screenshot,Snapshot`），在 `tools/list` 和 `tools/call` 两处同时拦截非白名单工具。
- 从 `TUNNEL_ENV_FILE`（如 `/home/<user>/.windows-mcp/tunnel.env`）动态读取 `WINDOWS_MCP_URL`、`WINDOWS_MCP_SECRET` 与 `PHONE_BRIDGE_URL`，不把静态密钥暴露给公网客户端。

## 公网远程访问自建指引（通用）

不需要绑定任何特定云厂商或域名商，按以下通用步骤即可自建，也可自由替换各环节组件：

### 准备条件

1. **一台可连外网的 Linux 服务器**：任意支持 SSH 登录并可公网访问的 Linux 环境均可（云主机、轻量应用服务器、自有公网主机或具备内网穿透出口的主机皆可）。
2. **一个域名或子域名**（下文以 `mcp.example.com` 为例）：在任意 DNS 服务商后台添加一条 **A 记录** 指向服务器公网 IPv4（IPv6 则加 AAAA；若使用隧道/CDN 平台则按对应方式配置 CNAME）。
3. **服务器运行环境**：安装 **Node.js 20+**（推荐 22）即可直接运行；也可改用 Docker 容器运行。

> **免服务器 / 免域名替代方案**：如果不需要公网 HTTPS 域名，也可以使用 Tailscale / ZeroTier 等异地组网工具把手机和电脑放进同一虚拟局域网，直接通过 AI 小队的「局域网连接服务」访问。

### 步骤 1：在服务器启动网关（通用示例：Node.js）

将本目录的 `gateway.cjs` 上传到服务器（例如 `~/mcp-gateway/gateway.cjs`），建议使用与 AI 小队「位置」相同的 SSH 用户运行，以直接读取 `~/.windows-mcp/tunnel.env`：

```bash
ISSUER="https://<你的域名>" \
LISTEN_HOST="127.0.0.1" \
LISTEN_PORT="18080" \
PHONE_BRIDGE_ENABLED="1" \
STATE_FILE="$HOME/mcp-gateway/oauth-state.json" \
TUNNEL_ENV_FILE="$HOME/.windows-mcp/tunnel.env" \
node ~/mcp-gateway/gateway.cjs
```

- **常驻后台与替代方案**：可用 `systemd`、`pm2` 或 `supervisor` 守护进程；也可用本目录 `Dockerfile` 运行 Docker 容器（需加 `--network host`，并将 `~/.windows-mcp` **目录**挂载到 `/run/windows-mcp:ro`，避免原子替换 `tunnel.env` 时句柄失效）。
- 如果同时要通过 OAuth 接入远程 MCP 客户端，额外配置环境变量 `AUTH_PASSWORD_HASH`（授权密码的 SHA-256 十六进制摘要）。

### 步骤 2：配置 HTTPS 与 WebSocket 反向代理（最简示例：Caddy）

反代需将域名转发至本机回环地址 `127.0.0.1:18080` 并支持 WebSocket。以 **Caddy** 为例（自动签发/续期 HTTPS 证书、原生支持 WebSocket，服务器需放行 80 / 443 端口）：

```caddy
mcp.example.com {
    reverse_proxy 127.0.0.1:18080
}
```

- **可替代方案**：
  - **Nginx**：将上游反代到 `127.0.0.1:18080`，并开启 `proxy_http_version 1.1`、`Upgrade`、`Connection "upgrade"`、`X-Real-IP`、`X-Forwarded-Proto` 与较长的 `proxy_read_timeout`（如 `3600s`），证书可用 Certbot / acme.sh 签发。
  - **Traefik / 宝塔 / 1Panel**：添加反向代理指向本机 `127.0.0.1:18080` 并开启 WebSocket 与 HTTPS。
  - **Cloudflare Tunnel**：无需开放服务器 80/443 端口，直接将域名路由到本机 `127.0.0.1:18080`。

### 步骤 3：在 AI 小队中连接并验证

1. 在 AI 小队左侧「位置」中添加该服务器的 SSH 连接，开启「同步远端配置（tunnel.env）」并启动隧道。
2. 打开左侧底部「手机连接 → 公网远程访问」，填写 HTTPS 域名（如 `mcp.example.com`），点击「保存并启用公网访问」。手机打开显示的公网地址，使用连接密钥或一次性二维码登录。
3. 在浏览器访问你的域名的 `/healthz` 路径，看到 `"ok": true` 与 `"phoneBridgeConfigured": true` 即表示公网链路已就绪。

## Project directory access

The container enables project-directory tools by default. On a Linux SSH location in AI Team, enable remote configuration sync and start the MCP tunnel. AI Team then creates a separate loopback SSH forward for directory approvals. The gateway reads its address and credential from the same protected tunnel environment file.

Refresh the tool schema in Gemini Developer Mode. Ask Gemini to request read or read-write access to the absolute path of an existing Windows project directory. Confirm the request in AI Team. Gemini can check approval and reuse the returned request ID for subsequent file operations. Access ends when you revoke it in the location panel, stop the tunnel, or exit AI Team.

The local service checks the approved root and relative path for every operation. The file tools support listing, metadata, bounded text search, and reading and writing UTF-8 files up to 128 KiB. They reject links and protected paths. Updates require the revision returned by a read. Use the revision `create` for a new file.

The gateway binds each request ID to its OAuth authorization. Gemini does not provide a verified chat identifier. Keep the request ID in the conversation where it was issued. Gemini controls its own confirmation prompts for write operations.

## Project command approval

Update AI Team, restart the synced MCP tunnel, and refresh the schema in Gemini Developer Mode. Ask Gemini to request a Windows project directory and up to six exact commands. Each command lists a program and individual arguments. Approve the displayed list in AI Team. The same authorization ID can run those command numbers again. Revoke it separately from file access in the location panel.

AI Team requires Docker Desktop running Linux containers. The supported runtimes use locally available `node:22-bookworm-slim` for `node` or `npm`, and `python:3.12-slim` for `python` or `python3`. The gateway does not offer the host PowerShell tool. Each execution takes a filtered project snapshot of up to 128 MiB and runs on a disposable, offline copy. Host dependencies, protected paths, and Git metadata are omitted. The command has up to 90 seconds and returns its exit code and bounded output. Changes and build artifacts inside the container are discarded.
