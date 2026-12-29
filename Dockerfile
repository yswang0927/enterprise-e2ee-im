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
RUN mvn -B package -DskipTests -Dskip.installnodenpm -Dskip.npm -Dmdep.skip=true -Dassembly.skipAssembly=true

# Stage 3: Minimal hardened JDK runtime
FROM eclipse-temurin:21-jdk-alpine
RUN apk add --no-cache curl && addgroup -S matrix && adduser -S matrix -G matrix && mkdir -p /app/data/media /app/conf && chown -R matrix:matrix /app
WORKDIR /app
COPY --from=backend-build --chown=matrix:matrix /app/target/*.jar /app/app.jar
# 挂载外部 /app/conf/logback-spring.xml 即可覆盖，实现可选外部日志配置
COPY --from=backend-build --chown=matrix:matrix /app/src/main/resources/logback-spring.xml /app/conf/logback-spring.xml
# 启动脚本：集中管理 JVM 参数；清理可能的 CRLF 并赋予可执行权限
COPY docker-entrypoint.sh /app/entrypoint.sh
RUN sed -i 's/\r$//' /app/entrypoint.sh && chmod +x /app/entrypoint.sh

USER matrix
EXPOSE 8008 5701

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3   CMD curl -fsS http://localhost:8008/actuator/health/liveness || exit 1

ENTRYPOINT ["/app/entrypoint.sh"]
