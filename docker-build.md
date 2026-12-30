## 1. 本地构建镜像

在项目根目录执行（Dockerfile 为 3 阶段构建，需联网拉取 `node:22-alpine`、`maven:3.9-eclipse-temurin-21-alpine`、`eclipse-temurin:21-jdk-alpine`，并下载 npm/maven 依赖）：

```
cd /path/enterprise-e2ee-im-2027
docker build -t e2ee-im:1.0.0 .
```

若现场机器 CPU 架构与本地不同（如本地 x86_64、现场 arm64），用 `--platform` 指定现场架构构建，否则运行时报 `exec format error`：

```
docker build --platform linux/arm64 -t e2ee-im:1.0.0 .
```

## 2. 导出为 .tar.gz

```
docker save e2ee-im:1.0.0 | gzip > docker-e2ee-im-1.0.0.tar.gz
```

## 3. 现场导入

```
docker load -i docker-e2ee-im-1.0.0.tar.gz
docker images | grep e2ee-im
```

## 4. 现场运行

镜像内不含 `PostgreSQL`，需现场先准备 PG（可用 `docker-compose.yml` 里的 `postgres` 服务，或外部已有 PG）。单节点启动示例：

```
# 创建宿主机数据目录，并授予权限，因为容器内用户为 matrix，否则服务端会提示报错：无写入权限
mkdir -p /opt/e2ee-im/conf
mkdir -p /opt/e2ee-im/media

# a.查镜像内 matrix 的 UID:GID
docker run --rm --entrypoint sh e2ee-im:1.0.0 -c 'id matrix'

# b.按查到的 uid:gid 授权宿主机目录（示例为 100:101，请替换为实际值）
sudo chown -R 100:101 /opt/e2ee-im/conf
sudo chown -R 100:101 /opt/e2ee-im/media

docker run -d --name e2ee-im \
  -p 8008:8008 -p 5701:5701 \
  -e IM_DB_URL='jdbc:postgresql://<PG地址>:5432/matrix_im' \
  -e IM_DB_USERNAME='im_user' \
  -e IM_DB_PASSWORD='im_password' \
  -e MATRIX_SERVER_NAME='im.local' \
  -e MATRIX_PUBLIC_BASE_URL='http://<现场IP>:8008' \
  -e MATRIX_MEDIA_DIR='/app/data/media' \
  -v /opt/e2ee-im/conf:/app/conf \
  -v /opt/e2ee-im/media:/app/data/media \
  e2ee-im:1.0.0
```

- 外部配置覆盖：把 `application.yml` 放入宿主机 `/opt/e2ee-im/conf/`，对应 ENTRYPOINT 的 `--spring.config.additional-location=optional:file:/app/conf/application.yml`（只写需覆盖的项）；如需自定义日志，放 `logback-spring.xml` 到同目录，对应 `-Dlogging.config=file:/app/conf/logback-spring.xml` 。

- 健康检查：`curl http://localhost:8008/actuator/health/liveness`；就绪检查用 `/actuator/health/readiness`（含 db/hazelcastCluster/mediaStorage）。

- 日志：`docker logs -f e2ee-im`（默认 `dev` profile 走 stdout）。

- 集群部署：参考 `docker-compose.yml` 的 `--profile cluster` 双节点配置，设置 `MATRIX_CLUSTER_MODE=hazelcast` 与 `MATRIX_CLUSTER_MEMBERS_*`。


## 注意事项
1. **架构一致**：`docker save` 导出的是单一平台镜像，务必保证构建 `--platform` 与现场一致。

2. **tag 与凭据**：用明确版本号 tag（如:`1.0.0`）而非 `latest` 便于现场追溯；若现场无外网，镜像已自包含前端与 JDK，运行期无需联网。

3. **数据库 schema**：应用启动时 Liquibase 自动执行 `db.changelog-master.xml` 建表，无需手动初始化。

4. **时间/编码**：ENTRYPOINT 已固定 `Asia/Shanghai + UTF-8`；若现场需其它时区可挂载外部配置或改 ENTRYPOINT。
