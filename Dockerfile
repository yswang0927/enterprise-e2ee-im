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
# 复用 Stage 1 的前端产物，跳过 frontend-maven-plugin 的 node 安装与 npm 构建
RUN mvn -B package -DskipTests -Dskip.installnodenpm -Dskip.npm

# Stage 3: Minimal hardened JDK runtime
FROM eclipse-temurin:21-jdk-alpine
RUN apk add --no-cache curl     && addgroup -S matrix && adduser -S matrix -G matrix     && mkdir -p /app/data/media /app/conf && chown -R matrix:matrix /app
WORKDIR /app
COPY --from=backend-build --chown=matrix:matrix /app/target/*.jar /app/app.jar
# 预置默认日志配置到 /app/conf，使 -Dlogging.config 指向的文件始终存在；
# 挂载外部 /app/conf/logback-spring.xml 即可覆盖，实现可选外部日志配置
COPY --from=backend-build --chown=matrix:matrix /app/src/main/resources/logback-spring.xml /app/conf/logback-spring.xml

USER matrix
EXPOSE 8008 5701

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3   CMD curl -fsS http://localhost:8008/actuator/health/liveness || exit 1

# JVM 参数与本地 package-files/im.sh 对齐（Java 21 强封装开放 + native access），
# 内存改用 MaxRAMPercentage 以自适应容器限制；java 直接作为 PID 1 以接收 SIGTERM 优雅关闭。
# 不设 prod profile（保持 stdout 日志供 docker logs 采集）。
# 通过 --spring.config.additional-location 支持可选的外部配置（挂载到 /app/conf/application.yml），
# optional: 前缀表示文件不存在时也不报错；外部文件优先级高于 jar 内默认 application.yml，
# 只需覆盖需要的项，避免用大量环境变量传参。
# -Dlogging.config 指向预置的 /app/conf/logback-spring.xml（挂载同名文件即可覆盖）；
# 注意 Logback 的 logging.config 不走 ConfigData，不支持 optional: 前缀，故必须保证文件存在。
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
