# syntax=docker/dockerfile:1

# Stage 1: Build React + matrix-js-sdk frontend
FROM node:22-alpine AS frontend-build
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# Stage 2: Build Spring Boot 4 backend (Java 21)
FROM maven:3.9-eclipse-temurin-21-alpine AS backend-build
WORKDIR /app
COPY pom.xml ./
RUN mvn -B -q dependency:go-offline
COPY src ./src
COPY --from=frontend-build /app/src/main/resources/static ./src/main/resources/static
# 复用 Stage 1 的前端产物，跳过 frontend-maven-plugin 的 node 安装与 npm 构建；
# -Dmdep.skip 跳过 maven-dependency-plugin:copy-jdk（拉取本地自建的 openjdk:jdk-linux 依赖，
#   Docker 镜像自带 JDK 无需该步骤）；-Dassembly.skipAssembly 跳过 maven-assembly-plugin:make-assembly
#   （本地发行包才需要的 tar.gz 组装，Docker 只需 spring-boot repackage 出的 jar）
RUN mvn -B package -DskipTests \
  -Dskip.installnodenpm -Dskip.npm \
  -Dmdep.skip=true -Dassembly.skipAssembly=true

# Stage 3: Minimal hardened JDK runtime
FROM eclipse-temurin:21-jdk-alpine
RUN apk add --no-cache curl     && addgroup -S matrix && adduser -S matrix -G matrix     && mkdir -p /app/data/media /app/conf && chown -R matrix:matrix /app
WORKDIR /app
COPY --from=backend-build --chown=matrix:matrix /app/target/*.jar /app/app.jar
# 挂载外部 /app/conf/logback-spring.xml 即可覆盖，实现可选外部日志配置
COPY --from=backend-build --chown=matrix:matrix /app/src/main/resources/logback-spring.xml /app/conf/logback-spring.xml

USER matrix
EXPOSE 8008 5701

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3   CMD curl -fsS http://localhost:8008/actuator/health/liveness || exit 1

ENTRYPOINT ["java", \
  "-XX:MaxRAMPercentage=75.0", \
  "-XX:+UseG1GC", \
  "--add-opens=java.base/java.io=ALL-UNNAMED", \
  "--add-opens=java.base/java.lang=ALL-UNNAMED", \
  "--add-opens=java.base/java.lang.ref=ALL-UNNAMED", \
  "--add-opens=java.base/java.lang.reflect=ALL-UNNAMED", \
  "--add-opens=java.base/java.net=ALL-UNNAMED", \
  "--add-opens=java.base/java.nio=ALL-UNNAMED", \
  "--add-opens=java.base/java.nio.charset=ALL-UNNAMED", \
  "--add-opens=java.base/java.security=ALL-UNNAMED", \
  "--add-opens=java.base/java.text=ALL-UNNAMED", \
  "--add-opens=java.base/java.time=ALL-UNNAMED", \
  "--add-opens=java.base/java.util=ALL-UNNAMED", \
  "--add-opens=java.base/java.util.concurrent=ALL-UNNAMED", \
  "--add-opens=java.base/java.util.concurrent.atomic=ALL-UNNAMED", \
  "--add-opens=java.base/java.util.concurrent.locks=ALL-UNNAMED", \
  "--add-opens=java.base/jdk.internal.access=ALL-UNNAMED", \
  "--add-opens=java.base/jdk.internal.misc=ALL-UNNAMED", \
  "--add-opens=java.base/jdk.internal.vm=ALL-UNNAMED", \
  "--add-opens=java.base/sun.nio.ch=ALL-UNNAMED", \
  "--add-opens=java.base/sun.nio.fs=ALL-UNNAMED", \
  "--add-opens=java.base/sun.security.ssl=ALL-UNNAMED", \
  "--add-opens=java.base/sun.security.util=ALL-UNNAMED", \
  "--add-opens=java.base/sun.net.dns=ALL-UNNAMED", \
  "--add-opens=jdk.attach/sun.tools.attach=ALL-UNNAMED", \
  "--add-opens=jdk.compiler/com.sun.tools.javac.api=ALL-UNNAMED", \
  "--enable-native-access=ALL-UNNAMED", \
  "-Duser.timezone=Asia/Shanghai", \
  "-Dfile.encoding=UTF-8", \
  "-Dlogging.config=file:/app/conf/logback-spring.xml", \
  "-jar", "/app/app.jar", \
  "--spring.config.additional-location=optional:file:/app/conf/application.yml"]
