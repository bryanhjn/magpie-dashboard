#!/bin/sh
# 每天拉取一次 Magpie 镜像。镜像真的换了才重建 Magpie 和两个伴生容器。
# 依赖 docker.sock 和与宿主机同路径的 compose 目录挂载，见 ../updater.fragment.yml。
set -eu

MAGPIE_SERVICE="${MAGPIE_SERVICE:-magpie}"
MAGPIE_CONTAINER="${MAGPIE_CONTAINER:-magpie}"
WATCH_SERVICES="${WATCH_SERVICES:-magpie-watch magpie-dashboard-web}"
UPDATE_AT="${UPDATE_AT:-04:30}"

log() {
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

# 配置不对时不要退出：restart 策略会让它反复重启刷日志。
# 保持容器在运行，把原因留在 logs 里，等人来改挂载。
idle() {
  log "$*"
  exec sleep infinity
}

label() {
  value="$(docker inspect -f "{{ index .Config.Labels \"$1\" }}" "$MAGPIE_CONTAINER" 2>/dev/null || true)"
  # 标签不存在时模板输出 <no value>。
  case "$value" in
    '' | '<no value>') printf '' ;;
    *) printf '%s' "$value" ;;
  esac
}

# 优先用环境变量，读不到标签时用户可以直接写死。
PROJECT="${COMPOSE_PROJECT:-$(label com.docker.compose.project)}"
WORKDIR="${COMPOSE_WORKDIR:-$(label com.docker.compose.project.working_dir)}"
CONFIG="${COMPOSE_FILES:-$(label com.docker.compose.project.config_files)}"

if [ -z "$PROJECT" ] || [ -z "$CONFIG" ]; then
  idle "cannot read compose project from container '$MAGPIE_CONTAINER'; set COMPOSE_PROJECT and COMPOSE_FILES (comma separated)"
fi

if [ -z "$WORKDIR" ]; then
  WORKDIR="$(dirname "$(printf '%s' "$CONFIG" | cut -d, -f1)")"
fi

if [ -z "$WORKDIR" ] || [ ! -d "$WORKDIR" ]; then
  idle "compose directory '$WORKDIR' is not mounted at the same path in this container"
fi

# compose 可能由多个文件组成，标签里用逗号分隔；COMPOSE_FILE 在 Linux 上用冒号。
COMPOSE_FILE="$(printf '%s' "$CONFIG" | tr ',' ':')"
export COMPOSE_FILE

compose() {
  docker compose -p "$PROJECT" --project-directory "$WORKDIR" "$@"
}

# 容器上的 .Image 是它启动时用的镜像 ID；标签 pull 之后可能指向新镜像。
IMAGE_REF="$(docker inspect -f '{{.Config.Image}}' "$MAGPIE_CONTAINER" 2>/dev/null || true)"
if [ -z "$IMAGE_REF" ]; then
  idle "cannot read image reference from container '$MAGPIE_CONTAINER'"
fi

running_image() {
  docker inspect -f '{{.Image}}' "$MAGPIE_CONTAINER" 2>/dev/null || printf 'none'
}

tagged_image() {
  docker image inspect -f '{{.Id}}' "$IMAGE_REF" 2>/dev/null || printf 'none'
}

update() {
  before="$(running_image)"
  log "pulling $MAGPIE_SERVICE"
  if ! compose pull "$MAGPIE_SERVICE"; then
    log "pull failed; containers left as they are"
    return 1
  fi
  after="$(tagged_image)"
  if [ "$before" = "$after" ]; then
    log "magpie already runs the latest image"
    return 0
  fi
  log "new magpie image ($after); recreating $MAGPIE_SERVICE"
  if ! compose up -d "$MAGPIE_SERVICE"; then
    log "recreating $MAGPIE_SERVICE failed"
    return 1
  fi
  # 伴生容器共用 magpie 的网络命名空间，magpie 换了容器就必须跟着换。
  log "recreating $WATCH_SERVICES"
  # shellcheck disable=SC2086
  if ! compose up -d --force-recreate --no-deps $WATCH_SERVICES; then
    log "recreating companions failed"
    return 1
  fi
  log "update done"
}

# 手动触发：docker exec magpie-updater /usr/local/bin/run.sh once
if [ "${1:-}" = "once" ]; then
  log "manual run"
  update
  exit $?
fi

if [ "$UPDATE_AT" = "off" ]; then
  log "UPDATE_AT=off, updater stays idle"
  exec sleep infinity
fi

if [ "${UPDATE_ON_START:-false}" = "true" ]; then
  log "UPDATE_ON_START=true, running once now"
  update || true
fi

last=""
log "waiting for $UPDATE_AT (container time: $(date '+%H:%M %Z'))"
while true; do
  now="$(date '+%H:%M')"
  day="$(date '+%Y-%m-%d')"
  if [ "$now" = "$UPDATE_AT" ] && [ "$last" != "$day" ]; then
    last="$day"
    update || true
  fi
  sleep 20
done
