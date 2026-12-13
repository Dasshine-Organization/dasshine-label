# 部署指南

适用于本机试用和第三方服务器（云主机、内网机器）。栈内包含 Nginx、API、PostgreSQL、Redis、Celery worker 与 beat。容器启动时会执行 `alembic upgrade head`。

## 第三方服务器

```bash
cd deploy
cp .env.example .env
```

`.env` 至少改两项：

```bash
PUBLIC_URL=http://203.0.113.10:8080
SECRET_KEY=$(openssl rand -hex 32)
```

`PUBLIC_URL` 必须是浏览器地址栏里的来源，不要末尾斜杠。用域名和 HTTPS 反代时写成 `https://label.example.com`。

```bash
chmod +x deploy.sh
./deploy.sh check
./deploy.sh up -d
./deploy.sh init-admin admin '请换成强密码' admin@example.com
```

然后只放行 Web 端口（默认 `8080`，或反代的 80/443）。PostgreSQL、Redis 绑定 `127.0.0.1`，不会出现在公网上。远程连库才把 `POSTGRES_BIND` / `REDIS_BIND` 改成 `0.0.0.0`，并自己做防火墙。

| 检查 | 地址 |
|------|------|
| 页面 | `PUBLIC_URL` |
| 存活 | `GET /health` |
| 数据库与上传目录 | `GET /ready` |

改 `PUBLIC_URL` 后要重新 `./deploy.sh up -d`。该地址会写进前端构建参数，也会作为 CORS 和点云/图像文件 URL 的前缀。

HTTPS 放在本栈前面时，反代需要转发：

- `Host`
- `X-Forwarded-For`
- `X-Forwarded-Proto`（https）
- WebSocket：`Upgrade` / `Connection`（共编 `/api/v1/ws/`）

上传限制为 1024MB，便于点云包。对象存储把 `STORAGE_BACKEND=s3` 指到 MinIO、AWS 或兼容 S3 的 OSS，见 [`docs/storage_s3.md`](./storage_s3.md)。

管理员建好后，可在 `.env` 设 `AUTH_REGISTER_ENABLED=false` 再 `./deploy.sh restart backend`，关闭公开注册。

本机试用若暂时不改密钥，可设 `ALLOW_INSECURE_DEFAULTS=1`。对外部署不要打开。

## 一键 Compose

```bash
cd deploy
cp .env.example .env
chmod +x deploy.sh
./deploy.sh up -d
```

- 前端：`PUBLIC_URL`（默认 http://localhost:8080，`HTTP_PORT`）
- API 文档：仅 `DEBUG=true` 时开放 `/docs`
- 健康：`GET /health`（存活）、`GET /ready`（DB + 上传目录）

开发栈：

```bash
./deploy.sh dev
# 前端 :3000 · 后端 :8000
```

## 点云与图像

3D 工作台默认是纯点云。任务数据里带相机图时自动打开联合标注；没有图像时，标注员也可以在页面上点「联合 2D」。不需要单独的部署组件。相机字段可以是：

- `data.cameras`：`{ id, name, image_url, width, height, intrinsics, lidar_to_camera }`
- `data.images` / `data.image_urls` / `data.image_url`

`intrinsics` 为 3×3 或 `[fx, fy, cx, cy]`。`lidar_to_camera` 为 4×4 行主序矩阵（相机系 X 右、Y 下、Z 朝前）。没有标定就用内置虚拟相机，投影只作参考，手动画的关联框会保存。

上传 ZIP 时，主名相同的点云和图像先配成一帧。同一传感器目录里的多帧（如 `velodyne/000000.bin`、`000001.bin`）收成一道序列任务，`data.frames` 保存每帧点云和相机；只有一帧时仍是单帧任务。KITTI 目录（`velodyne/`、`image_2/`、`calib.txt`）会把 `P2` 和 `Tr_velo_to_cam` 写进相机字段。导出的 KITTI / OpenPCDet / CSV 按帧写出 3D 框、`track_id`、2D 框和标定，审核预览显示有框的那一帧。

## 生产必对齐变量

| 变量 | 作用 | 注意 |
|------|------|------|
| `PUBLIC_URL` | 浏览器入口 | 第三方服务器写成 `http://IP:端口` 或 `https://域名`。改后需重新 `up` |
| `SECRET_KEY` | JWT 签名 | ≥32 随机字符。`./deploy.sh up` 会拒绝示例值 |
| `POSTGRES_BIND` / `REDIS_BIND` | 数据库监听地址 | 默认 `127.0.0.1`，不对公网开放 |
| `HTTP_BIND` / `HTTP_PORT` | Web 监听 | 默认 `0.0.0.0:8080` |
| `AUTH_REGISTER_ENABLED` | 公开注册 | 默认开。有管理员后建议关掉 |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | 访问令牌有效期 | 默认 `720`（12h）；生产建议 ≤ 1440 |
| `BACKEND_CORS_ORIGINS` | CORS | Compose 默认等于 `PUBLIC_URL`；多源用逗号分隔 |
| `UPLOAD_DIR` | 上传根目录 | 容器内 `/app/uploads`，需可写 volume |
| `FILE_SERVER_BASE_URL` | 任务 `data_url` 前缀 | 生产应指向经 Nginx 反代后的同源或 CDN |
| `DATABASE_URL` | Postgres | Compose 内用服务名 `db` |
| `DEBUG` | 文档与详细日志 | 生产 `false` |
| `RATE_LIMIT_*` | API 限流 | 见下；可设 `RATE_LIMIT_ENABLED=false` 关闭 |

## 限流

中间件对 `/api/*` 做固定窗口限流（优先 Redis，不可用则进程内存）：

| 桶 | 默认（次/分钟） | 路径 |
|----|-----------------|------|
| auth | 20 | `/auth/login`、`/auth/register` |
| claim | 40 | `POST …/claim` |
| import | 30 | `POST …/import/…` |
| api | 180 | 其余 API |

超限返回 `429`，带 `Retry-After` / `X-RateLimit-*`。`/health`、`/ready`、`/docs`、`/uploads` 不限流。

## P11 共编 / 计费 / 目录

见 [`docs/p11_collab_billing_mount.md`](./p11_collab_billing_mount.md)。迁移：`alembic upgrade head`（`20260816_p11_collab_billing`）。

## 观测

- 访问日志：JSON 行（`dasshine.access`），含 `request_id` / `duration_ms` / `status`
- 响应头：`X-Request-ID`；限流响应另含 `X-RateLimit-Limit` / `Remaining`
- 导入失败：`dataset_import_failed` 警告日志，API 返回 `errors[]` + `error_count`
- Prometheus：`GET /metrics`（claim / export / collab WS）；见 `docs/p20_scale_hardening.md`

## Celery（默认启用）

`./deploy.sh up` / `./deploy.sh dev` 会同时启动：

- `celery`：异步导出、异步 ZIP/YOLO 导入
- `celery-beat`：超时任务回收、黄金题轮换

单独重启：`./deploy.sh worker`

异步导出产物经 `FileStorageService` 写入：`STORAGE_BACKEND=local` 落在 `UPLOAD_DIR/projects/{id}/exports/`；`s3` 则 `put_object` 到桶并返回公网 `download_url`。

## 冒烟测试

```bash
cd backend
.venv/bin/pytest -q
```

## S3 兼容存储

见 [`docs/storage_s3.md`](./storage_s3.md)。`STORAGE_BACKEND=s3` 时：

- 数据集导入写入对象桶
- **异步导出**同样写入对象桶（与导入共用 `FileStorageService`）
- `/ready` 会探测 bucket
