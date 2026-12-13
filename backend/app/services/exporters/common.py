"""导出公共抽取逻辑。"""

from __future__ import annotations

import csv
import io
import json
import zipfile
from typing import Any, Dict, Iterable, List, Optional, Tuple

from app.services.coco_export import bbox_xywh, iter_frame_boxes


def latest_anns(task: Any) -> List[Any]:
    return [a for a in (getattr(task, "annotations", None) or []) if getattr(a, "is_latest", True)]


def ann_payload(ann: Any) -> Dict[str, Any]:
    data = getattr(ann, "data", None)
    return data if isinstance(data, dict) else {}


def task_file_name(task: Any) -> str:
    data = task.data if isinstance(getattr(task, "data", None), dict) else {}
    return str(
        data.get("file_name")
        or data.get("filename")
        or (task.data_url.split("/")[-1] if getattr(task, "data_url", None) else f"{task.id}")
    )


def task_image_size(task: Any, payload: Optional[Dict[str, Any]] = None) -> Tuple[int, int]:
    data = task.data if isinstance(getattr(task, "data", None), dict) else {}
    w = int(data.get("width") or 0)
    h = int(data.get("height") or 0)
    if w and h:
        return w, h
    session = None
    if payload:
        session = payload.get("session") if isinstance(payload.get("session"), dict) else payload
    if isinstance(session, dict):
        w = int(session.get("width") or session.get("imageWidth") or w or 0)
        h = int(session.get("height") or session.get("imageHeight") or h or 0)
    meta = getattr(task, "task_metadata", None) or {}
    if isinstance(meta, dict):
        w = int(meta.get("width") or w or 0)
        h = int(meta.get("height") or h or 0)
    return max(0, w), max(0, h)


def primary_payload(task: Any) -> Dict[str, Any]:
    """导出真源：优先 canonical_annotation_id，否则首个非空 is_latest。"""
    cid = getattr(task, "canonical_annotation_id", None)
    if cid:
        for ann in task.annotations or []:
            if getattr(ann, "id", None) == cid:
                payload = ann_payload(ann)
                if payload:
                    return payload
    for ann in latest_anns(task):
        payload = ann_payload(ann)
        if payload:
            return payload
    return {}


def modality_annotation(payload: Dict[str, Any]) -> Dict[str, Any]:
    """dasshine.modality_export.v1 → annotation 字段；或直接 modality.v1。"""
    if not payload:
        return {}
    if isinstance(payload.get("annotation"), dict):
        return payload["annotation"]
    if payload.get("schema") in ("dasshine.modality.v1", "dasshine.modality_export.v1"):
        return payload
    return payload


def modality_content(task: Any, payload: Dict[str, Any]) -> Dict[str, Any]:
    content = payload.get("content") if isinstance(payload.get("content"), dict) else {}
    data = task.data if isinstance(getattr(task, "data", None), dict) else {}
    return {
        "text": content.get("text") or data.get("text") or data.get("content") or "",
        "audio_url": content.get("audio_url") or getattr(task, "data_url", None) or data.get("audio_url"),
        "video_url": content.get("video_url") or getattr(task, "data_url", None) or data.get("video_url"),
        "image_url": content.get("image_url") or getattr(task, "data_url", None) or data.get("image_url"),
        "title": content.get("title") or data.get("title") or "",
    }


def build_class_map(label_classes: Optional[List[Dict]], discovered: Iterable[str]) -> Dict[str, int]:
    ordered: List[str] = []
    seen = set()
    if label_classes:
        for lc in label_classes:
            name = str(lc.get("name") or lc.get("id") or "")
            if name and name not in seen:
                ordered.append(name)
                seen.add(name)
    for name in discovered:
        if name and name not in seen:
            ordered.append(str(name))
            seen.add(str(name))
    return {n: i for i, n in enumerate(ordered)}


def class_names_ordered(cat_map: Dict[str, int]) -> List[str]:
    inv: Dict[int, str] = {}
    for name, idx in cat_map.items():
        if idx not in inv:
            inv[idx] = name
    return [inv[i] for i in sorted(inv)]


def zip_files(files: Dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return buf.getvalue()


def rows_to_csv(headers: List[str], rows: List[List[Any]]) -> str:
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(headers)
    for row in rows:
        w.writerow(row)
    return out.getvalue()


def dumps_json(obj: Any) -> bytes:
    return json.dumps(obj, ensure_ascii=False, indent=2).encode("utf-8")


def dumps_jsonl(rows: Iterable[Dict[str, Any]]) -> bytes:
    lines = [json.dumps(r, ensure_ascii=False) for r in rows]
    return ("\n".join(lines) + ("\n" if lines else "")).encode("utf-8")


def extract_boxes2d(task: Any) -> List[Dict[str, Any]]:
    boxes: List[Dict[str, Any]] = []
    cid = getattr(task, "canonical_annotation_id", None)
    anns = latest_anns(task)
    if cid:
        anns = [a for a in (task.annotations or []) if getattr(a, "id", None) == cid] or anns
    for ann in anns:
        boxes.extend(iter_frame_boxes(ann_payload(ann)))
    return boxes


def _pointcloud_session(task: Any) -> Dict[str, Any]:
    cid = getattr(task, "canonical_annotation_id", None)
    anns = latest_anns(task)
    if cid:
        anns = [a for a in (task.annotations or []) if getattr(a, "id", None) == cid] or anns
    for ann in anns:
        payload = ann_payload(ann)
        session = payload.get("session") if isinstance(payload.get("session"), dict) else payload
        if isinstance(session, dict):
            return session
    return {}


def _normalize_box3d(raw: Dict[str, Any], frame_index: int) -> Dict[str, Any]:
    center = raw.get("center") or {}
    size = raw.get("size") or {}
    rot = raw.get("rotation") or {}
    track = raw.get("trackId")
    if track is None:
        track = raw.get("track_id")
    track_id = None
    if isinstance(track, bool):
        track_id = None
    elif isinstance(track, (int, float)):
        track_id = int(track)
    return {
        "id": raw.get("id"),
        "label": str(raw.get("label") or "Unknown"),
        "x": float(center.get("x", 0) or 0),
        "y": float(center.get("y", 0) or 0),
        "z": float(center.get("z", 0) or 0),
        "dx": float(size.get("x") or size.get("width") or size.get("l") or 0),
        "dy": float(size.get("y") or size.get("height") or size.get("h") or 0),
        "dz": float(size.get("z") or size.get("depth") or size.get("w") or 0),
        "yaw": float(rot.get("z") or rot.get("yaw") or 0),
        "score": raw.get("score"),
        "frame_index": frame_index,
        "track_id": track_id,
    }


def _frame_stem(task: Any, task_frame: Any, index: int, used: set) -> str:
    name = ""
    if isinstance(task_frame, dict):
        name = str(task_frame.get("filename") or task_frame.get("file_name") or task_frame.get("key") or "")
    if not name and index == 0:
        name = task_file_name(task)
    if not name:
        name = f"frame_{index:06d}"
    stem = name.rsplit(".", 1)[0] or f"frame_{index:06d}"
    unique = stem
    n = 2
    while unique in used:
        unique = f"{stem}_{n}"
        n += 1
    used.add(unique)
    return unique


def _frame_fusion(
    task: Any,
    session: Dict[str, Any],
    index: int,
    ann_frame: Optional[Dict[str, Any]],
    task_frame: Any,
    use_session_defaults: bool,
) -> Dict[str, Any]:
    data = getattr(task, "data", None) or {}
    if not isinstance(data, dict):
        data = {}
    cameras: List[Dict[str, Any]] = []
    if isinstance(task_frame, dict) and isinstance(task_frame.get("cameras"), list):
        cameras = [c for c in task_frame["cameras"] if isinstance(c, dict)]
    elif index == 0 and isinstance(data.get("cameras"), list):
        cameras = [c for c in data["cameras"] if isinstance(c, dict)]
    manual: List[Dict[str, Any]] = []
    point_labels: Dict[str, Any] = {}
    fusion = ann_frame.get("fusion") if isinstance(ann_frame, dict) and isinstance(ann_frame.get("fusion"), dict) else {}
    if not fusion and use_session_defaults and isinstance(session.get("fusion"), dict):
        fusion = session["fusion"]
    if isinstance(fusion.get("cameras"), list) and fusion.get("cameras"):
        cameras = [c for c in fusion["cameras"] if isinstance(c, dict)]
    boxes = fusion.get("manualBoxes") or fusion.get("boxes2d") or []
    if isinstance(boxes, list):
        manual = [b for b in boxes if isinstance(b, dict)]
    if isinstance(ann_frame, dict) and isinstance(ann_frame.get("pointLabels"), dict):
        point_labels = ann_frame["pointLabels"]
    elif use_session_defaults and isinstance(session.get("pointLabels"), dict):
        point_labels = session["pointLabels"]
    return {"cameras": cameras, "manual_boxes": manual, "point_labels": point_labels}


def iter_pointcloud_frames(task: Any) -> List[Dict[str, Any]]:
    """按帧展开点云标注。没有序列时退回单帧 boxes3d。"""
    session = _pointcloud_session(task)
    data = getattr(task, "data", None) or {}
    if not isinstance(data, dict):
        data = {}
    task_frames = data.get("frames") if isinstance(data.get("frames"), list) else []
    ann_frames = session.get("frames") if isinstance(session.get("frames"), list) else []
    count = max(len(task_frames), len(ann_frames), 1)
    used: set = set()
    rows: List[Dict[str, Any]] = []
    for index in range(count):
        task_frame = task_frames[index] if index < len(task_frames) else None
        ann_frame = ann_frames[index] if index < len(ann_frames) and isinstance(ann_frames[index], dict) else None
        raw_boxes: List[Any] = []
        if isinstance(ann_frame, dict) and isinstance(ann_frame.get("boxes3d"), list):
            raw_boxes = ann_frame["boxes3d"]
        elif not ann_frames and index == 0 and isinstance(session.get("boxes3d"), list):
            raw_boxes = session["boxes3d"]
        use_defaults = ann_frame is None and not ann_frames and index == 0
        fusion = _frame_fusion(task, session, index, ann_frame, task_frame, use_defaults)
        url = None
        if isinstance(task_frame, dict):
            url = task_frame.get("point_cloud_url") or task_frame.get("data_url") or task_frame.get("url")
        if not url and index == 0:
            url = getattr(task, "data_url", None)
        boxes = [_normalize_box3d(b, index) for b in raw_boxes if isinstance(b, dict)]
        stem = _frame_stem(task, task_frame, index, used)
        file_name = ""
        if isinstance(task_frame, dict):
            file_name = str(task_frame.get("filename") or task_frame.get("file_name") or "")
        if not file_name and index == 0:
            file_name = task_file_name(task)
        if not file_name:
            file_name = stem
        rows.append(
            {
                "index": index,
                "stem": stem,
                "file_name": file_name,
                "data_url": url,
                "raw_boxes": [b for b in raw_boxes if isinstance(b, dict)],
                "boxes": boxes,
                "fusion": fusion,
            }
        )
    return rows


def extract_boxes3d(task: Any) -> List[Dict[str, Any]]:
    """统一 boxes3d session 与 CRUD cuboid。序列任务会把各帧的框摊平，并带上 frame_index / track_id。"""
    out: List[Dict[str, Any]] = []
    for frame in iter_pointcloud_frames(task):
        out.extend(frame["boxes"])
    if out:
        return out
    cid = getattr(task, "canonical_annotation_id", None)
    anns = latest_anns(task)
    if cid:
        anns = [a for a in (task.annotations or []) if getattr(a, "id", None) == cid] or anns
    for ann in anns:
        payload = ann_payload(ann)
        if payload.get("type") == "cuboid":
            pos = payload.get("position") or {}
            size = payload.get("size") or {}
            rot = payload.get("rotation") or {}
            out.append(
                {
                    "label": str(payload.get("label") or "Unknown"),
                    "x": float(pos.get("x", 0)),
                    "y": float(pos.get("y", 0)),
                    "z": float(pos.get("z", 0)),
                    "dx": float(size.get("depth") or size.get("x") or 0),
                    "dy": float(size.get("height") or size.get("y") or 0),
                    "dz": float(size.get("width") or size.get("z") or 0),
                    "yaw": float(rot.get("yaw") or rot.get("z") or 0),
                    "score": payload.get("score"),
                    "frame_index": 0,
                    "track_id": None,
                }
            )
    return out


def extract_fusion(task: Any) -> Dict[str, Any]:
    """联合标注：相机（任务数据或会话）、手动画的 2D 框、点类别。"""
    data = getattr(task, "data", None) or {}
    if not isinstance(data, dict):
        data = {}
    cameras = data.get("cameras") if isinstance(data.get("cameras"), list) else []
    manual: List[Dict[str, Any]] = []
    point_labels: Dict[str, Any] = {}
    cid = getattr(task, "canonical_annotation_id", None)
    anns = latest_anns(task)
    if cid:
        anns = [a for a in (task.annotations or []) if getattr(a, "id", None) == cid] or anns
    for ann in anns:
        payload = ann_payload(ann)
        if not isinstance(payload, dict):
            continue
        session = payload.get("session") if isinstance(payload.get("session"), dict) else payload
        if not isinstance(session, dict):
            continue
        fusion = session.get("fusion") if isinstance(session.get("fusion"), dict) else {}
        if isinstance(fusion.get("cameras"), list) and fusion.get("cameras"):
            cameras = fusion["cameras"]
        boxes = fusion.get("manualBoxes") or fusion.get("boxes2d") or []
        if isinstance(boxes, list):
            manual = [b for b in boxes if isinstance(b, dict)]
        labels = session.get("pointLabels")
        if isinstance(labels, dict):
            point_labels = labels
        if manual or cameras or point_labels:
            break
    return {"cameras": cameras, "manual_boxes": manual, "point_labels": point_labels}


def _primary_camera_id(cameras: List[Dict[str, Any]]) -> Optional[str]:
    for cam in cameras:
        cid = str(cam.get("id") or "")
        if cid in {"image_2", "cam_front", "cam0", "front"} or "front" in cid:
            return cid
    if cameras:
        return str(cameras[0].get("id") or "")
    return None


def kitti_bbox2d(box_id: Any, fusion: Dict[str, Any]) -> tuple:
    """关联到主相机的手动画框，转成 KITTI left,top,right,bottom。没有则全 0。"""
    cam_id = _primary_camera_id(fusion.get("cameras") or [])
    for box in fusion.get("manual_boxes") or []:
        linked = box.get("box3dId") if box.get("box3dId") is not None else box.get("box3d_id")
        if box_id is not None and linked is not None and str(linked) != str(box_id):
            continue
        box_cam = str(box.get("cameraId") or box.get("camera_id") or "")
        if cam_id and box_cam and box_cam != cam_id:
            continue
        try:
            x = float(box.get("x") or 0)
            y = float(box.get("y") or 0)
            w = float(box.get("w") or box.get("width") or 0)
            h = float(box.get("h") or box.get("height") or 0)
        except (TypeError, ValueError):
            continue
        if w <= 0 or h <= 0:
            continue
        return x, y, x + w, y + h
    return 0.0, 0.0, 0.0, 0.0


# re-export for exporters
__all__ = [
    "ann_payload",
    "bbox_xywh",
    "build_class_map",
    "class_names_ordered",
    "dumps_json",
    "dumps_jsonl",
    "extract_boxes2d",
    "extract_boxes3d",
    "extract_fusion",
    "iter_pointcloud_frames",
    "kitti_bbox2d",
    "iter_frame_boxes",
    "latest_anns",
    "modality_annotation",
    "modality_content",
    "primary_payload",
    "rows_to_csv",
    "task_file_name",
    "task_image_size",
    "zip_files",
]
