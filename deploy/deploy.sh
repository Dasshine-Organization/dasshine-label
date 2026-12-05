#!/usr/bin/env bash
# Dasshine Label — Docker Compose 部署脚本
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

COMPOSE_FILE="docker-compose.yml"
ENV_FILE=".env"
PROJECT_NAME="dasshine-label"

red() { printf '\033[0;31m%s\033[0m\n' "$*"; }
green() { printf '\033[0;32m%s\033[0m\n' "$*"; }
yellow() { printf '\033[1;33m%s\033[0m\n' "$*"; }

usage() {
  cat <<'EOF'
用法: ./deploy.sh <命令> [选项]

命令:
  up          构建并启动生产栈（适合本机或第三方服务器）
  dev         启动开发栈（Vite :3000 + API 热重载 :8000 + Celery）
  check       检查 .env 是否满足对外部署（不启动容器）
  init-admin  在已启动的生产栈里创建管理员：init-admin <用户名> <密码> [邮箱]
  down        停止并移除容器（保留数据卷）
  down -v     停止并删除数据卷（清空数据库与上传文件）
  build       仅构建镜像
  logs        查看日志（可跟服务名，如 logs backend）
  ps          查看容器状态
  restart     重启服务
  worker      单独重启 Celery Worker / Beat（生产栈）

示例:
  ./deploy.sh check
  ./deploy.sh up -d
  ./deploy.sh init-admin admin '请换成强密码'
  ./deploy.sh dev
  ./deploy.sh logs -f backend
  ./deploy.sh worker

环境:
  首次运行前会从 .env.example 生成 .env。
  第三方服务器请把 PUBLIC_URL 改成 http://<IP或域名>:端口 或 https://域名，
  SECRET_KEY 用 openssl rand -hex 32。数据库和 Redis 默认只监听 127.0.0.1。
EOF
}

ensure_env() {
  if [[ ! -f "$ENV_FILE" ]]; then
    if [[ -f .env.example ]]; then
      cp .env.example "$ENV_FILE"
      yellow "已生成 $ENV_FILE。第三方部署请先改 PUBLIC_URL 与 SECRET_KEY，再执行 ./deploy.sh up -d。"
    else
      red "缺少 $ENV_FILE，请先创建环境配置。"
      exit 1
    fi
  fi
}

load_env() {
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
}

check_prod() {
  local key="${SECRET_KEY:-}"
  local url="${PUBLIC_URL:-}"
  local bad=0
  if [[ -z "$url" ]]; then
    red "PUBLIC_URL 为空。请设成浏览器访问地址，例如 http://<服务器IP>:${HTTP_PORT:-8080}"
    bad=1
  fi
  if [[ ${#key} -lt 32 || "$key" == change-me* ]]; then
    if [[ "${ALLOW_INSECURE_DEFAULTS:-0}" == "1" ]]; then
      yellow "SECRET_KEY 仍是示例值或短于 32 位（ALLOW_INSECURE_DEFAULTS=1，仅适合本机）。"
    else
      red "SECRET_KEY 无效。请执行 openssl rand -hex 32 写入 .env 后再启动。"
      red "仅本机试用可临时设置 ALLOW_INSECURE_DEFAULTS=1。"
      bad=1
    fi
  fi
  if [[ "$url" == http://localhost* || "$url" == http://127.0.0.1* ]]; then
    yellow "PUBLIC_URL=$url 只适合本机浏览器。其他机器访问请改成服务器 IP 或域名后重新 up。"
  fi
  if [[ "$bad" -ne 0 ]]; then
    exit 1
  fi
  green "环境检查通过。对外地址: $url"
}

init_admin() {
  local user="${1:-}"
  local pass="${2:-}"
  local email="${3:-${user}@localhost}"
  if [[ -z "$user" || -z "$pass" ]]; then
    red "用法: ./deploy.sh init-admin <用户名> <密码> [邮箱]"
    exit 1
  fi
  if [[ ${#pass} -lt 6 ]]; then
    red "密码至少 6 位"
    exit 1
  fi
  green "创建管理员 $user ..."
  compose exec -T \
    -e ADMIN_USER="$user" \
    -e ADMIN_PASSWORD="$pass" \
    -e ADMIN_EMAIL="$email" \
    backend python - <<'PY'
import os
from app.core.database import SessionLocal
from app.core.security import get_password_hash
from app.models.user import User, UserRole, UserStatus
from app.models import project as _project  # noqa: F401
from app.models import task as _task  # noqa: F401
from app.models import annotation as _annotation  # noqa: F401
from app.models import embodied as _embodied  # noqa: F401
from app.services.organization_service import OrganizationService

username = os.environ["ADMIN_USER"]
password = os.environ["ADMIN_PASSWORD"]
email = os.environ["ADMIN_EMAIL"]
db = SessionLocal()
try:
    existing = db.query(User).filter((User.username == username) | (User.email == email)).first()
    if existing:
        raise SystemExit(f"用户已存在: {existing.username}")
    user = User(
        username=username,
        email=email,
        hashed_password=get_password_hash(password),
        full_name="管理员",
        role=UserRole.ADMIN,
        status=UserStatus.ACTIVE,
        level="expert",
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    OrganizationService(db).ensure_personal_org(user)
    print(f"已创建管理员 {user.username} id={user.id}")
finally:
    db.close()
PY
}

compose() {
  docker compose --env-file "$ENV_FILE" -p "$PROJECT_NAME" -f "$COMPOSE_FILE" "$@"
}

compose_dev() {
  docker compose --env-file "$ENV_FILE" -p "${PROJECT_NAME}-dev" -f docker-compose.dev.yml "$@"
}

cmd="${1:-}"
shift || true

case "$cmd" in
  up)
    ensure_env
    load_env
    check_prod
    green "启动生产环境..."
    compose build
    compose up -d "$@"
    green "访问: ${PUBLIC_URL}"
    green "健康检查: ${PUBLIC_URL}/health"
    if [[ "${DEBUG:-false}" == "true" ]]; then
      green "API 文档: ${PUBLIC_URL}/docs"
    fi
    ;;
  dev)
    ensure_env
    load_env
    green "启动开发环境..."
    compose_dev up -d --build "$@"
    green "前端: http://localhost:3000"
    green "后端: http://localhost:8000  文档: http://localhost:8000/docs"
    ;;
  check)
    ensure_env
    load_env
    check_prod
    ;;
  init-admin)
    ensure_env
    load_env
    init_admin "$@"
    ;;
  down)
    if [[ "${1:-}" == "-v" ]]; then
      compose down -v
      compose_dev down -v 2>/dev/null || true
    else
      compose down "$@"
      compose_dev down 2>/dev/null || true
    fi
    ;;
  build)
    ensure_env
    compose build "$@"
    ;;
  logs)
    ensure_env
    if compose_dev ps -q 2>/dev/null | grep -q .; then
      compose_dev logs "$@"
    else
      compose logs "$@"
    fi
    ;;
  ps)
    compose ps "$@" 2>/dev/null || true
    compose_dev ps "$@" 2>/dev/null || true
    ;;
  restart)
    ensure_env
    compose restart "$@"
    ;;
  worker)
    ensure_env
    green "重启 Celery Worker / Beat..."
    compose up -d celery celery-beat "$@"
    ;;
  help|-h|--help|"")
    usage
    ;;
  *)
    red "未知命令: $cmd"
    usage
    exit 1
    ;;
esac
