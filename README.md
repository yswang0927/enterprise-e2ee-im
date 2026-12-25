# Enterprise E2EE IM — Matrix C-S v3 兼容企业级服务端

面向企业私有化与信创多库场景（去联邦）的 **Matrix Client-Server v3** 兼容即时通讯服务端，基于 **Spring Boot 4 (Java 21) + PostgreSQL 16 (兼容标准 ANSI SQL) + 嵌入式 Hazelcast 5.7 + React / `matrix-js-sdk` (Rust `vodozemac` WASM)** 构建，已验证兼容自研前端及 **Cinny / Element Web** 等标准 Matrix 客户端。

---

## 核心特性总览

### 1. 端到端加密（E2EE）与密码学安全
* **完整 Olm / Megolm 闭环**：支持设备密钥上传与查询（`/keys/upload`、`/keys/query`）、`FOR UPDATE SKIP LOCKED` 原子 OTK 认领与加锁 Fallback Key 兜底（`/keys/claim`）、`to_device` 单事务原子 `txnId` 幂等（`/sendToDevice/{type}/{txnId}`）。
* **JDK 21 原生 Ed25519 验签（`MatrixCryptoUtil`）**：零第三方密码学依赖，按 Matrix Canonical JSON 规范校验设备公钥自签名、跨签信任链（`master_key` -> `self_signing_key` / `user_signing_key`）及 `/keys/signatures/upload` 调用方身份与签名。
* **UIAA 二次认证**：替换跨签 `master_key`、用户修改密码、注销账号时触发标准 Matrix `401` UIAA（`m.login.password`）流程。
* **服务端加密密钥备份（SSSS / `/room_keys/*`）**：支持客户端通过 256-bit Recovery Key 备份与跨设备恢复历史 Megolm 会话密钥；服务端全程仅存密文与公钥，数据库静态泄露无法解密聊天内容与加密附件。
* **细粒度权限与防提权**：严格校验 `m.room.join_rules`、`m.room.power_levels`（含 `kick`、`invite`、`redact`、`state_default`、`users`、`events` 及 `notifications.room` 防提权）、禁止修改已开启的 `m.room.encryption`、设备列表变更按共享房间隔离。
* **媒体防 XSS 与配额**：媒体下载全量鉴权，强制 `X-Content-Type-Options: nosniff` + `Content-Security-Policy: sandbox`，对 HTML / SVG / JS / XML 强制降级为 `application/octet-stream` 与 `attachment`；支持单文件上限、单用户总配额与可选房间级 ACL。

### 2. 账号治理、限流防爆破与审计
* **账号全生命周期管理**：
  * Matrix 标准接口：用户名可用性检查（`/register/available`）、可控自助注册（`/register`，默认关闭，支持配置邀请口令）、UIAA 改密（`/account/password`）、全端登出（`/logout/all`）、账号自注销（`/account/deactivate`）。
  * 企业管理接口（`/_matrix/admin/v1/*`，需 `ADMIN` 角色）：分页用户管理、管理员建号、启停用（禁用即时吊销全端 Token 与设备）、重置密码、手工解除登录锁定、分页审计日志检索。
* **BCrypt 密码与 Token 过期**：密码采用 `BCrypt(10)`（兼容历史 SHA-256 账号无感透明升级）；Access Token 默认 7 天过期并定时清理。
* **集群级限流与防爆破（`LoginRateLimiter`）**：基于 Hazelcast `EntryProcessor` 实现 IP 维度滑动窗口限流和账号维度失败锁定，**在 BCrypt 校验之前拦截**，彻底防止高并发撞库打满 CPU，超限返回标准 Matrix `429 M_LIMIT_EXCEEDED` 与 `retry_after_ms`。
* **独立事务操作审计（`AuditService`）**：记录登录成败/锁定/限流、注册、改密、登出、跨签上传、踢人、敏感状态变更、撤回及全部管理员操作至 `im_audit_logs` 与 `AUDIT` 日志通道（使用 `REQUIRES_NEW` 独立事务，外层回滚不丢安全审计；严禁记录明文密码、Token 或消息明文）。

### 3. 标准客户端兼容（Cinny / Element Web）
* 支持持久化 `/sync` 过滤器（`/user/{userId}/filter`，生效 `timeline.limit`、`lazy_load_members` 及分节开关）、房间级 `account_data`（`GET/PUT`、`m.fully_read`、`m.tag`）、`m.typing`、`m.presence`、`m.receipt`、`/read_markers`、实算未读角标 `unread_notifications`、`/redact` 消息撤回、`/event`、`/context`、`/relations`（表情回应 / 编辑 / 线程）、`/joined_rooms`、`/forget`、媒体 `/config` 与 `/thumbnail`。
* 跨库 1v1 单聊幂等去重：基于 `im_rooms.dm_pair_key VARCHAR(256)` 标准唯一约束 + `TransactionTemplate(REQUIRES_NEW)` 捕获冲突自动转 `join`，100% 不绑定特定数据库方言。

### 4. 高性能与嵌入式 Hazelcast 集群化
* **零 N+1 `/sync` 引擎**：所有房间时间线、状态、成员摘要、房间 `account_data`、已读回执与未读数均改写为 `NamedParameterJdbcTemplate` 批量查询 + 标准 ANSI SQL `ROW_NUMBER()` 窗口函数（移除 PG 专属 `DISTINCT ON`）；采用 Register-before-Check Dekker 协议将空闲长轮询 DB 扫描减半，超时返回零 DB 查询。
* **跨节点实时唤醒与分布式缓存（Hazelcast 5.7）**：
  * `SyncNotifier` 通过 Hazelcast `ITopic` 实现跨节点长轮询毫秒级唤醒。
  * `RoomStateCache` 采用 **Epoch 围栏 + `EntryProcessor` 条件回填**，杜绝并发状态写入时的旧数据回填竞态。
  * `EphemeralService` 通过分区原子 `EntryProcessor` 更新 Typing 状态与全局单调 `ephemeral_seq`（零 CAS 自旋、无多用户覆盖丢更新）。
  * 支持 `matrix.cluster.mode=local` 一键切换单机无端口模式。
* **数据生命周期与冷热归档（`MaintenanceService`）**：由分布式租约保护（集群内单节点执行），定时分批清理过期 `im_to_device_txns`、已认领 `im_one_time_keys`、孤儿/过期 `im_to_device_messages`、历史 `im_device_list_changes` 与过期 `im_audit_logs`；每日 02:30 将超期非状态事件（`state_key IS NULL`）原子归档至 `im_events_archive`（另附 `scripts/pg-partition-im-events.sql` 供超大规模 PG 分区参考）。
* **可观测性与健康探针**：内置 Spring Boot 4 Actuator + Micrometer Prometheus（`/actuator/health/liveness`、`/actuator/health/readiness`、`/actuator/prometheus`），含 `hazelcastCluster`、`mediaStorage` 自定义健康检查与登录/消息/长轮询活跃数/归档业务指标。

---

## 快速启动

### 环境要求
* **JDK 21**、**Maven 3.9+**、**PostgreSQL 16**（或其他兼容 Liquibase 与 ANSI SQL 窗口函数的关系型数据库）
* 前端开发需 **Node.js 20+**

### 1. 启动 PostgreSQL
```bash
docker compose up -d postgres
```

### 2. 编译测试并启动后端（端口 8008）
```bash
mvn test
mvn spring-boot:run
```
首次启动 Liquibase 自动执行 `001` ~ `008` 变更集，并初始化 4 个测试账号（密码均为 `123456`，启动后自动升级为 BCrypt 哈希）：
* `@alice:im.local`（`ADMIN` 角色）
* `@bob:im.local`（`USER`）
* `@charlie:im.local`（`USER`）
* `@david:im.local`（`USER`）

> 生产环境上线前请务必修改或停用默认测试账号密码。

### 3. 启动前端调试页面（端口 5173）
```bash
cd frontend
npm ci
npm run dev
```

---

## 双节点集群部署

### 本地双进程验证
```bash
# 节点 A (HTTP 8008, Hazelcast 5701)
mvn spring-boot:run -Dspring-boot.run.arguments="--server.port=8008"

# 节点 B (HTTP 8009, Hazelcast 5702)
mvn spring-boot:run -Dspring-boot.run.arguments="--server.port=8009 --matrix.cluster.port=5702"
```
看到节点 B 日志输出 `Started embedded Hazelcast node [... members=2]` 即组网成功。单机开发若无需组网，可加参数 `--matrix.cluster.mode=local`。

### Docker 容器化与集群编排
```bash
# 构建多阶段镜像（内含前端构建产物）
docker build -t matrix-enterprise-im:latest .

# 一键拉起 PostgreSQL + 双节点集群
docker compose --profile cluster up -d --build
```

---

## 接入 Cinny / Element Web（Nginx HTTPS 反代示例）

Cinny 等现代客户端在不填协议头时默认走 HTTPS。生产与本地联调建议在应用前挂 Nginx 终结 TLS，并将 `/_matrix/client/v3/sync` 读取超时调至大于服务端 `sync-max-timeout-ms`（30s）：

```nginx
upstream matrix_im_cluster {
    server 127.0.0.1:8008;
    server 127.0.0.1:8009;
    keepalive 64;
}

server {
    listen 443 ssl;
    server_name im.example.com;

    ssl_certificate     /etc/nginx/certs/im.crt;
    ssl_certificate_key /etc/nginx/certs/im.key;
    client_max_body_size 64M;

    # 限制 /actuator 仅内网监控网段访问
    location /actuator/ {
        allow 10.0.0.0/8;
        allow 127.0.0.1;
        deny all;
        proxy_pass http://matrix_im_cluster;
    }

    location / {
        proxy_pass http://matrix_im_cluster;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 90s;
        proxy_buffering off;
    }
}
```
在反代后部署时，请在 `application.yml` 中配置：
* `matrix.public-base-url: https://im.example.com`
* `matrix.security.trust-proxy-headers: true`

---

## 关键 API 与运维端点

### 账号与管理 API
| 方法与路径 | 鉴权 | 说明 |
| :--- | :--- | :--- |
| `GET /_matrix/client/v3/register/available?username=` | 公开 | 校验用户名格式与唯一性 |
| `POST /_matrix/client/v3/register` | 公开（受开关与限流控制） | 自助注册（可选 `registration_token`） |
| `POST /_matrix/client/v3/login` | 公开（受 IP 限流与失败锁定保护） | 密码登录签发设备与 Token |
| `POST /_matrix/client/v3/account/password` | Bearer + UIAA | 修改当前用户密码（可选踢出其他设备） |
| `POST /_matrix/client/v3/account/deactivate` | Bearer + UIAA | 停用当前账号并吊销全端密钥 |
| `POST /_matrix/client/v3/logout/all` | Bearer | 登出当前用户所有设备 |
| `GET /_matrix/admin/v1/users` | ADMIN | 分页查询企业用户列表 |
| `POST /_matrix/admin/v1/users` | ADMIN | 管理员创建用户 |
| `PUT /_matrix/admin/v1/users/{userId}` | ADMIN | 修改资料/角色/启停用状态 |
| `POST /_matrix/admin/v1/users/{userId}/reset-password` | ADMIN | 管理员重置密码并可选踢出设备 |
| `POST /_matrix/admin/v1/users/{userId}/unlock` | ADMIN | 手工解除登录防爆破锁定 |
| `GET /_matrix/admin/v1/audit-logs` | ADMIN | 按操作人/动作/目标/时间范围查询审计日志 |

### 监控与健康探针
| 端点 | 用途 |
| :--- | :--- |
| `GET /actuator/health/liveness` | Kubernetes 存活探针 |
| `GET /actuator/health/readiness` | Kubernetes 就绪探针（含 `db`、`hazelcastCluster`、`mediaStorage`） |
| `GET /actuator/prometheus` | Prometheus 指标抓取（含 `matrix_sync_active_longpolls`、`matrix_auth_login_total`、`matrix_events_sent_total`、`matrix_events_archived_total`、`matrix_audit_events_total`） |

---

## 关键配置项（`application.yml`）

* `matrix.security.*`：自助注册开关与邀请口令、密码最小长度、登录 IP 限流阈值与窗口、账号失败锁定次数与时长、是否信任反代 IP 头。
* `matrix.cluster.*`：集群模式（`hazelcast` / `local`）、集群名、端口、发现方式（`tcp-ip` / `multicast`）与成员列表。
* `matrix.cache.*`：房间状态缓存 TTL 与每节点上限、设备密钥计数缓存 TTL。
* `matrix.maintenance.*`：`im_to_device_txns` / 已认领 OTK / 设备变更 / 过期媒体 / 审计日志保留期，以及 `im_events` 冷归档天数（`event-archive-after-days`，设 `0` 可关闭）。
