#!/bin/sh
# Docker 容器启动脚本：集中管理 JVM 参数，保持 ENTRYPOINT 简洁。
# 必须用 exec 让 java 成为 PID 1，以便接收 docker stop 的 SIGTERM 触发优雅关闭。
set -e

# JAVA_OPTS 允许现场追加 JVM 参数；"$@" 透传容器启动时附加的参数
# 注意：保持本文件为 LF 换行（CRLF 会导致 /bin/sh 报 "\r: not found"）
exec java \
  -XX:MaxRAMPercentage=75.0 \
  -XX:+UseG1GC \
  --add-opens=java.base/java.io=ALL-UNNAMED \
  --add-opens=java.base/java.lang=ALL-UNNAMED \
  --add-opens=java.base/java.lang.ref=ALL-UNNAMED \
  --add-opens=java.base/java.lang.reflect=ALL-UNNAMED \
  --add-opens=java.base/java.net=ALL-UNNAMED \
  --add-opens=java.base/java.nio=ALL-UNNAMED \
  --add-opens=java.base/java.nio.charset=ALL-UNNAMED \
  --add-opens=java.base/java.security=ALL-UNNAMED \
  --add-opens=java.base/java.text=ALL-UNNAMED \
  --add-opens=java.base/java.time=ALL-UNNAMED \
  --add-opens=java.base/java.util=ALL-UNNAMED \
  --add-opens=java.base/java.util.concurrent=ALL-UNNAMED \
  --add-opens=java.base/java.util.concurrent.atomic=ALL-UNNAMED \
  --add-opens=java.base/java.util.concurrent.locks=ALL-UNNAMED \
  --add-opens=java.base/jdk.internal.access=ALL-UNNAMED \
  --add-opens=java.base/jdk.internal.misc=ALL-UNNAMED \
  --add-opens=java.base/jdk.internal.vm=ALL-UNNAMED \
  --add-opens=java.base/sun.nio.ch=ALL-UNNAMED \
  --add-opens=java.base/sun.nio.fs=ALL-UNNAMED \
  --add-opens=java.base/sun.security.ssl=ALL-UNNAMED \
  --add-opens=java.base/sun.security.util=ALL-UNNAMED \
  --add-opens=java.base/sun.net.dns=ALL-UNNAMED \
  --add-opens=jdk.attach/sun.tools.attach=ALL-UNNAMED \
  --add-opens=jdk.compiler/com.sun.tools.javac.api=ALL-UNNAMED \
  --enable-native-access=ALL-UNNAMED \
  -Duser.timezone=Asia/Shanghai \
  -Dfile.encoding=UTF-8 \
  -Dlogging.config=file:/app/conf/logback-spring.xml \
  ${JAVA_OPTS} \
  -jar /app/app.jar \
  --spring.config.additional-location=optional:file:/app/conf/application.yml \
  "$@"
