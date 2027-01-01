# Enterprise E2EE IM — Android App（Capacitor）

用 Capacitor 将 `frontend/` 的 Vite 构建产物打包为 Android App。前端逻辑零改动复用，
平台差异由 `frontend/src/platform/bridge.js` 的 Capacitor 分支（`window.Capacitor.Plugins.*`）处理。

## 环境要求

- Node.js ≥ 20、npm
- JDK 17、Android Studio（或仅 Android SDK 34 + Gradle）
- Android 平台设备/模拟器（API 22+）

## 构建步骤

```bash
cd mobile
npm install              # 安装 Capacitor CLI 与插件

npm run build:web        # 构建 frontend → frontend/dist
npm run cap:android      # 首次执行：生成 android/ 原生工程（只需一次）
npm run cap:sync         # 每次前端重新构建后同步产物到 android 工程
npm run cap:open         # 用 Android Studio 打开工程（可运行/签名）
# 或直接命令行构建 Debug 包：
npm run build:android    # 产物: android/app/build/outputs/apk/debug/app-debug.apk
```

## 配置说明（capacitor.config.json）

| 项 | 值 | 说明 |
|---|---|---|
| `appId` | `com.enterprise.e2eeim` | 应用包名 |
| `webDir` | `../frontend/dist` | 前端构建产物（cap sync 会拷贝进 android/assets） |
| `server.cleartext` | `true` | 允许 http（内网/测试 homeserver）；**生产建议 https 并关闭** |
| `android.webContentsDebuggingEnabled` | `false` | 生产关闭 WebView 调试 |

## 前端平台分支（bridge.js）

移动端通过 Capacitor 注入的 `window.Capacitor.Plugins.*` 调用原生能力，
**frontend 不需要安装任何 capacitor npm 依赖**：

| 能力 | Android 实现 |
|---|---|
| Session 存储 | WebView localStorage（App 沙盒内持久）；TODO: Keystore 加密 |
| Homeserver 地址 | `@capacitor/preferences`（首次登录输入后持久，启动自动恢复） |
| 解密媒体缓存 | `@capacitor/filesystem` → App 数据目录 `media/<userId>/<sha256key>`，与桌面端目录语义一致 |
| 文件打开/保存 | Filesystem 写临时文件 + `@capacitor/share` 系统分享面板 |
| 通知 | `@capacitor/local-notifications`（点击 extras 带 roomId/eventId 跳转会话） |
| 设备名 | `@capacitor/device`（如 "Android Pixel 7"） |
| 本地搜索 | 暂用 Web fallback（内存 timeline 检索）；TODO: SQLite FTS5 |
| Service Worker | 已禁用（`main.jsx`），离线能力由原生打包保证 |

## 首次生成 android 工程后的手动调整（建议）

1. `android/app/src/main/AndroidManifest.xml`：
   - `application` 加 `android:allowBackup="false"`、`android:dataExtractionRules` 默认即可
     （E2EE 应用不应参与云备份，避免密钥文件泄露）；
2. 应用图标/启动屏：替换 `android/app/src/main/res/mipmap-*/ic_launcher*.png`
   （源图可用 `frontend/public/assets/icon.png` 1024×1024）；
3. 应用名：`android/app/src/main/res/values/strings.xml` 的 `app_name`（默认已取 "E2EE IM"）；
4. 生产签名：`android/app/build.gradle` 配置 signingConfig + keystore（自行保管）。

## 如果 build:android 提示下载gradle.zip失败，修改为国内镜像

```
# 编辑 mobile/android/gradle/wrapper/gradle-wrapper.properties
# 注意：gradle-8.x只支持 jdk17
distributionUrl=https\://mirrors.cloud.tencent.com/gradle/gradle-8.2.1-all.zip
```

## 如果 build:android 提示缺少 Android SDK 路径

- 方式一：已装 Android Studio（最常见）
SDK 通常在 ~/Android/Sdk，直接写 local.properties：

```
echo "sdk.dir=/home/xk/Android/Sdk" > mobile/android/local.properties
```

- 方式二：用环境变量（写进 ~/.bashrc 固化）

```
export ANDROID_HOME=/home/xk/Android/Sdk
export PATH=$PATH:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin
```

- 方式三：还没装 SDK(只装命令行工具，不需要 Android Studio)

```
mkdir -p ~/android-sdk/cmdline-tools
cd ~/android-sdk/cmdline-tools
# 从 https://developer.android.com/studio#command-line-tools-only 下载 Linux 版 zip，解压为 latest/
mv commandline-tools latest

# 装编译所需组件
export ANDROID_HOME=/home/xk/android-sdk
yes | sdkmanager --licenses
sdkmanager "platform-tools" "platforms;android-34" "build-tools;34.0.0"

```

- 安装了Android Studio，打开项目运行到模拟器，配置ServerUrl:http://localhost:8008访问不了：
```
Android 官方模拟器专门保留了 10.0.2.2 这个 IP 用来代表宿主机（电脑）的 localhost。
因此需要配置为: http://10.0.2.2:8008
```

## 推送通知（后续大项）

消息推送需要服务端 Matrix Push Gateway（FCM）+ 客户端注册 pusher：
- 服务端：自研 Java Homeserver 增加 push gateway 模块（或部署 sygnal）；
- 客户端：增加 `@capacitor/push-notifications` + FCM 凭据，bridge 增加注册接口；
- 详见架构讨论记录。

## 已知限制 / TODO

- [ ] Session 用 Android Keystore 加密存储（当前明文存 App 沙盒 localStorage）
- [ ] 本地消息搜索 SQLite FTS5（对齐桌面端 searchDb.js）
- [ ] 应用启动屏（Splash Screen 插件）
- [ ] iOS 平台（bridge.js 的 Capacitor 分支已按双端编写，iOS 壳未创建）
