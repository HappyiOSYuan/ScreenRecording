# 发布

应用内更新读 GitHub `HappyiOSYuan/ScreenRecording` 的 **latest release**。少传一个文件，对应平台就更新不了。

## 步骤

1. 改 `package.json` 的版本号（lock 一起更新），版本号必须比上一版大。
2. 检查：`npm run typecheck`、`npm test`、`npm run test:e2e`、`npm run test:updater`。
3. mac 包：在装有签名证书「ScreenRecording Local Signing」的机器上 `npm run dist`。两个架构必须在这一条命令里一起打，否则 `latest-mac.yml` 只剩一个架构。
4. Windows 包：从 CI `windows-app` 下载 `ScreenRecording-win-x64`，把里面三个文件放进 `dist/`。
5. `npm run check:release`。报错就不要发布。
6. 在 GitHub 建 Release，标签 `v<版本>`，上传下面的文件，发布说明写在正文里（更新面板显示它）。

所有打包命令都带 `--publish never`，不会自动上传。

## 必须上传的文件（`dist/` 里）

| 文件 | 用途 |
|---|---|
| `ScreenRecording-<版本>-arm64.dmg`、`-x64.dmg` | 手动安装（mac） |
| `ScreenRecording-<版本>-arm64.zip`、`-x64.zip` | 应用内更新下载（mac） |
| `latest-mac.yml` | 应用内更新读（mac） |
| `ScreenRecording-<版本>-win-x64.exe` | 安装和应用内更新（Windows） |
| `ScreenRecording-<版本>-win-x64.exe.blockmap` | 差量下载（Windows） |
| `latest.yml` | 应用内更新读（Windows） |

mac 的 `.blockmap` 文件不用传。

## 注意

- 不要发成 pre-release 或 draft：latest release 不包含它们。测试版要发成 pre-release，避免推给所有人。
- mac 包换了签名证书后，旧版会拒绝更新（签名者不一致），用户要手动装一次，录屏权限也要重新授权。证书和私钥要备份。
- 1.1.3 及以前没有更新功能，用户要手动装一次 1.2。

## 开发时测试更新

只在未打包时生效：`SCREENRECORDING_UPDATE_FEED`（放着 yml 和安装包的目录或 http 地址）、`SCREENRECORDING_UPDATE_BUNDLE`（当作「正在运行的应用」的 .app，绝不要指向 `/Applications`）、`SCREENRECORDING_UPDATE_DIR`、`SCREENRECORDING_UPDATE_TRASH`。
