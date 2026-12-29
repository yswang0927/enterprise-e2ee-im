#!/bin/bash

# 获取当前脚本的绝对路径
PRG="$0"
while [ -h "$PRG" ]; do
  ls=`ls -ld "$PRG"`
  link=`expr "$ls" : '.*-> \(.*\)$'`
  if expr "$link" : '/.*' > /dev/null; then
    PRG="$link"
  else
    PRG=`dirname "$PRG"`/"$link"
  fi
done
PRG_DIR="$(cd -P "$(dirname "$PRG")" && pwd)"

# echo with colors
infoLog() {
  time=`date "+%Y-%m-%d %H:%M:%S"`
  echo -e "\e[39m [$time] INFO    : $1 \e[0m"
}
successLog() {
  time=`date "+%Y-%m-%d %H:%M:%S"`
  echo -e "\e[32m [$time] SUCCESS : $1 \e[0m"
}
warnLog() {
  time=`date "+%Y-%m-%d %H:%M:%S"`
  echo -e "\e[33m [$time] WARNING : $1 \e[0m"
}
errorLog() {
  time=`date "+%Y-%m-%d %H:%M:%S"`
  echo -e "\e[31m [$time] ERROR   : $1 \e[0m"
}

# 通用函数：检查命令是否存在
# 例如: if available "wget"; then echo "wget 已安装" fi
available() { command -v $1 >/dev/null; }
require() {
    local MISSING=''
    for TOOL in $*; do
        if ! available $TOOL; then
            MISSING="$MISSING $TOOL"
        fi
    done

    echo $MISSING
}
# Demo
#NEEDS=$(require curl unzip)
#if [ -n "$NEEDS" ]; then
#    echo "ERROR: The following tools are required but missing:"
#    for NEED in $NEEDS; do
#        echo "  - $NEED"
#    done
#    exit 1
#fi

#SUDO=
#if [ "$(id -u)" -ne 0 ]; then
#    if ! available sudo; then
#        error "This script requires superuser permissions. Please re-run as root."
#    fi
#    SUDO="sudo"
#fi

detect_os() {
  case "$(uname -s 2>/dev/null || true)" in
    Darwin) echo "Darwin" ;;
    Linux) echo "Linux" ;;
    *) echo "unsupported" ;;
  esac
}

detect_arch() {
  local arch="$(uname -m 2>/dev/null)"
  case "$arch" in
    x86_64|amd64) echo "x86_64" ;;
    arm64|aarch64) echo "aarch64" ;;
    *) echo "$arch" ;;
  esac
}

# 根据PID文件检测进程是否存在
check_process() {
  local pid_file="$1"
  if [ ! -f "$pid_file" ]; then
    return 1
  fi

  local pid=$(cat "$pid_file")
  if [ -z "$pid" ] || ! [[ "$pid" =~ ^[0-9]+$ ]]; then
    return 1
  fi

  if kill -0 "$pid" > /dev/null 2>&1; then
    return 0
  else
    return 1
  fi
}

os="$(detect_os)"
os_arch="$(detect_arch)"

APP_HOME="$PRG_DIR"
CONF_DIR="$APP_HOME/conf"
EMBED_JAVA_HOME="$APP_HOME/jdk"
APP_PID_FILE="$APP_HOME/run.pid"
LOG_DIR="$APP_HOME/logs"
LOG_FILE="$LOG_DIR/run.log"

# Search app jar
APP_JAR_PATTERN="e2ee-im-*.jar"
APP_JAR=$(ls "$APP_HOME"/lib/$APP_JAR_PATTERN 2>/dev/null | tail -n 1)
if [ -z "$APP_JAR" ]; then
  errorLog "jar file: '$APP_HOME/lib/$APP_JAR_PATTERN' not found."
  exit 1
fi

if [ ! -d "$LOG_DIR" ]; then
  mkdir -p "$LOG_DIR"
fi

prepare_jdk() {
  if [ ! -d "$EMBED_JAVA_HOME" ]; then
    # Search jdk-linux-*.tar.gz
    JDK_FILE_PATTERN="jdk-linux-*.tar.gz"
    JDK_FILE=$(ls "$APP_HOME"/$JDK_FILE_PATTERN 2>/dev/null | tail -n 1)
    if [ -f "$JDK_FILE" ]; then
      tar xzf "$JDK_FILE" -C "$APP_HOME" || { errorLog "Failed to extract JDK: $JDK_FILE"; exit 1; }
    fi
  fi
}

start() {
  if check_process "$APP_PID_FILE"; then
    warnLog "E2EE-IM is already running"
    exit 0
  fi

  prepare_jdk

  # 防止 LOG_FILE 无限增长
  [ -f "$LOG_FILE" ] && mv "$LOG_FILE" "${LOG_FILE}.$(date +%Y%m%d%H%M%S)"

  infoLog "Starting E2EE-IM..."

  JAVA_CMD="$EMBED_JAVA_HOME/bin/java"

  nohup "$JAVA_CMD" -server \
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
    -Xms2g -Xmx2g \
    -XX:ReservedCodeCacheSize=256m -XX:InitialCodeCacheSize=256m \
    -XX:MetaspaceSize=256m -XX:MaxMetaspaceSize=512m -XX:MaxDirectMemorySize=2g \
    -XX:+UseG1GC -XX:MaxGCPauseMillis=200 -XX:InitiatingHeapOccupancyPercent=45 \
    -XX:+UseStringDeduplication -XX:+AlwaysPreTouch -XX:+ParallelRefProcEnabled \
    -XX:+DisableExplicitGC -Xlog:gc*,safepoint,gc+age=info:file=${LOG_DIR}/gc-%t.log:time,level,tid,tags:filecount=5,filesize=50m \
    -XX:+HeapDumpOnOutOfMemoryError -XX:HeapDumpPath=${LOG_DIR}/oom.dump \
    -Duser.timezone=Asia/Shanghai -Dfile.encoding=UTF-8 -Dspring.profiles.active=prod \
    -Dapp.home="${APP_HOME}" -Dlog.path="${LOG_DIR}" -Dlogging.config=file:${CONF_DIR}/logback-spring.xml \
    -jar "${APP_JAR}" --spring.config.additional-location="optional:file:${CONF_DIR}/application.yml" > "$LOG_FILE" 2>&1 &

  echo $! > "$APP_PID_FILE"

  # 后台 tail 日志，供实时查看
  tail -f "$LOG_FILE" &
  TAIL_PID=$!

  # 循环检测
  sleep 10
  max_loop=20
  while [ $max_loop -gt 0 ]; do
    if check_process "$APP_PID_FILE"; then
      break
    fi
    max_loop=$((max_loop-1))
    sleep 2
  done

  # 停止 tail
  kill "$TAIL_PID" 2>/dev/null
  wait "$TAIL_PID" 2>/dev/null

  if check_process "$APP_PID_FILE"; then
    successLog "E2EE-IM started successfully"
  else
    errorLog "E2EE-IM start failed, see log: $LOG_FILE"
    exit 1
  fi
}

stop() {
  if check_process "$APP_PID_FILE"; then
    local pid
    pid=$(cat "$APP_PID_FILE")
    infoLog "Stopping E2EE-IM..."
    kill "$pid"
    sleep 2

    max_loop=20
    while [ $max_loop -gt 0 ]; do
      if check_process "$APP_PID_FILE"; then
        sleep 2
        max_loop=$((max_loop-1))
      else
        break
      fi
    done

    if check_process "$APP_PID_FILE"; then
      # kill -9 强制停止
      kill -9 "$pid"
      sleep 2
      if check_process "$APP_PID_FILE"; then
        errorLog "E2EE-IM stop failed"
        return 1
      else
        successLog "E2EE-IM stopped"
        rm -f "$APP_PID_FILE"
        return 0
      fi
    else
      successLog "E2EE-IM stopped"
      rm -f "$APP_PID_FILE"
    fi
    return 0
  else
    warnLog "E2EE-IM is not running"
    return 1
  fi
}

restart() {
  stop || { errorLog "E2EE-IM stop failed, aborting restart"; exit 1; }
  sleep 2
  start
}

status() {
  if check_process "$APP_PID_FILE"; then
    local pid=$(cat "$APP_PID_FILE")
    successLog "E2EE-IM is running (PID: $pid)"
  else
    warnLog "E2EE-IM is not running"
  fi
}

case "$1" in
  start)
    start
    ;;
  stop)
    stop
    ;;
  restart)
    restart
    ;;
  status)
    status
    ;;
  *)
    echo "Usage: $0 {start|stop|restart|status}"
    exit 1
    ;;
esac

exit 0

