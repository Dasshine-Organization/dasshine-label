"""把 ZIP 里的点云、相机图和 KITTI 标定收成帧。

配对规则：
- 点云与图像文件名主名相同（000001.bin + 000001.png，或 image_2/000001.png）
- 或同目录一帧：000001/lidar.pcd + 000001/cam.png（目录名等于点云主名）
- calib/000001.txt 或根目录 calib.txt 写入 intrinsics 与 lidar_to_camera

同一传感器目录下的多帧（velodyne/000000.bin、000001.bin）归成一个 scene。
只有一帧、或点云之间对不上图像时，仍按单文件导入。
"""

from __future__ import annotations

import os
from typing import Dict, List, Optional

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tiff", ".gif"}
PCD_EXTS = {".pcd", ".bin", ".ply", ".las"}
SENSOR_DIRS = {
    "velodyne",
    "lidar",
    "pointcloud",
    "point_cloud",
    "lidar_point_cloud",
    "lidar_point_cloud_0",
    "scans",
}


def _stem(path: str) -> str:
    return os.path.splitext(os.path.basename(path.replace("\\", "/")))[0]


def _parent(path: str) -> str:
    parts = path.replace("\\", "/").split("/")
    return parts[-2] if len(parts) >= 2 else ""


def parse_kitti_calib(text: str) -> Optional[dict]:
    """解析 KITTI calib.txt 中的 P2 与 Tr_velo_to_cam。"""
    rows: Dict[str, List[float]] = {}
    for line in text.splitlines():
        if ":" not in line:
            continue
        key, raw = line.split(":", 1)
        nums: List[float] = []
        ok = True
        for part in raw.split():
            try:
                nums.append(float(part))
            except ValueError:
                ok = False
                break
        if ok and nums:
            rows[key.strip()] = nums
    tr = rows.get("Tr_velo_to_cam") or rows.get("Tr_velo_to_cam0")
    if not tr or len(tr) < 12:
        return None
    lidar = [
        tr[0], tr[1], tr[2], tr[3],
        tr[4], tr[5], tr[6], tr[7],
        tr[8], tr[9], tr[10], tr[11],
        0.0, 0.0, 0.0, 1.0,
    ]
    p = rows.get("P2") or rows.get("P0") or rows.get("P1")
    intrinsics = None
    if p and len(p) >= 12:
        intrinsics = [p[0], p[1], p[2], p[4], p[5], p[6], p[8], p[9], p[10]]
    return {"lidar_to_camera": lidar, "intrinsics": intrinsics}


def plan_fusion_zip(names: List[str]) -> Optional[List[dict]]:
    """有点云且至少一张图能配上时返回帧列表，否则返回 None（走原来的单文件导入）。"""
    clouds = []
    images = []
    calibs = []
    for name in names:
        if name.endswith("/"):
            continue
        ext = os.path.splitext(name)[1].lower()
        base = os.path.basename(name).lower()
        if ext in PCD_EXTS:
            clouds.append(name)
        elif ext in IMAGE_EXTS:
            images.append(name)
        elif ext == ".txt" and ("calib" in name.replace("\\", "/").lower() or base.startswith("calib")):
            calibs.append(name)
    if not clouds or not images:
        return None

    by_stem: Dict[str, str] = {}
    for cloud in clouds:
        by_stem.setdefault(_stem(cloud), cloud)

    clouds_in_dir: Dict[str, List[str]] = {}
    for cloud in clouds:
        clouds_in_dir.setdefault(_parent(cloud), []).append(cloud)
    parent_to_stem = {
        parent: _stem(items[0])
        for parent, items in clouds_in_dir.items()
        if parent and len(items) == 1
    }

    frames: Dict[str, dict] = {
        stem: {"key": stem, "cloud": cloud, "images": [], "calib": None}
        for stem, cloud in by_stem.items()
    }
    matched_images = 0
    for image in images:
        stem = _stem(image)
        parent = _parent(image)
        key = stem if stem in frames else parent_to_stem.get(parent)
        if key is None and "_" in stem:
            head = stem.split("_", 1)[0]
            if head in frames:
                key = head
        if key is None:
            continue
        frames[key]["images"].append(image)
        matched_images += 1
    if matched_images == 0:
        return None

    calib_by_stem = {_stem(path): path for path in calibs}
    shared = next((path for path in calibs if _stem(path).lower() == "calib"), None)
    for frame in frames.values():
        frame["calib"] = calib_by_stem.get(frame["key"]) or shared
    return list(frames.values())


def scene_key_for_cloud(path: str) -> str:
    """同一传感器目录下的点云共用一个 scene。velodyne/ 这类目录名不计入 scene。"""
    parts = [part for part in path.replace("\\", "/").split("/") if part and part not in {".", ".."}]
    dirs = parts[:-1]
    if dirs and dirs[-1].lower() in SENSOR_DIRS:
        dirs = dirs[:-1]
    return "/".join(dirs)


def _frame_sort_key(frame: dict) -> tuple:
    key = str(frame.get("key") or "")
    if key.isdigit():
        return (0, int(key), key)
    return (1, 0, key)


def group_frames_into_scenes(frames: List[dict]) -> List[List[dict]]:
    """按点云所在序列目录分组，组内按帧号排序。"""
    groups: Dict[str, List[dict]] = {}
    order: List[str] = []
    for frame in frames:
        key = scene_key_for_cloud(str(frame.get("cloud") or ""))
        if key not in groups:
            groups[key] = []
            order.append(key)
        groups[key].append(frame)
    return [sorted(groups[key], key=_frame_sort_key) for key in order]


def plan_lidar_sequence(names: List[str]) -> Optional[List[dict]]:
    """没有相机图、但同一目录里有多帧点云时，返回可组成 scene 的帧列表。"""
    clouds: List[str] = []
    calibs: List[str] = []
    for name in names:
        if name.endswith("/"):
            continue
        ext = os.path.splitext(name)[1].lower()
        base = os.path.basename(name).lower()
        if ext in IMAGE_EXTS:
            return None
        if ext in PCD_EXTS:
            clouds.append(name)
        elif ext == ".txt" and ("calib" in name.replace("\\", "/").lower() or base.startswith("calib")):
            calibs.append(name)
    if len(clouds) < 2:
        return None

    calib_by_stem = {_stem(path): path for path in calibs}
    shared = next((path for path in calibs if _stem(path).lower() == "calib"), None)
    frames: List[dict] = []
    seen = set()
    for cloud in clouds:
        key = _stem(cloud)
        if key in seen:
            continue
        seen.add(key)
        frames.append({
            "key": key,
            "cloud": cloud,
            "images": [],
            "calib": calib_by_stem.get(key) or shared,
        })
    scenes = group_frames_into_scenes(frames)
    if not any(len(scene) >= 2 for scene in scenes):
        return None
    return frames
