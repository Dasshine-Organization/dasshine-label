"""点云 3D：KITTI / OpenPCDet / CSV。"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from app.services.exporters.common import (
    dumps_json,
    extract_boxes3d,
    extract_fusion,
    kitti_bbox2d,
    rows_to_csv,
    task_file_name,
    zip_files,
)
from app.services.exporters.types import ExportArtifact


def _kitti_calib_text(cameras: List[Dict]) -> Optional[bytes]:
    primary = None
    for cam in cameras:
        cid = str(cam.get("id") or "")
        if cid in {"image_2", "cam_front", "cam0", "front"} or "front" in cid:
            primary = cam
            break
    if primary is None and cameras:
        primary = cameras[0]
    if not primary:
        return None
    intr = primary.get("intrinsics")
    tr = primary.get("lidar_to_camera") or primary.get("lidarToCamera")
    if not isinstance(tr, list) or len(tr) < 12:
        return None
    if isinstance(intr, list) and len(intr) >= 9:
        fx, _, cx, _, fy, cy, _, _, _ = intr[:9]
    else:
        fx = float(primary.get("fx") or 0)
        fy = float(primary.get("fy") or fx)
        cx = float(primary.get("cx") or 0)
        cy = float(primary.get("cy") or 0)
    p2 = f"{fx:.6f} 0.000000 {cx:.6f} 0.000000 0.000000 {fy:.6f} {cy:.6f} 0.000000 0.000000 0.000000 1.000000 0.000000"
    tr_txt = " ".join(f"{float(tr[i]):.6f}" for i in range(12))
    return f"P2: {p2}\nTr_velo_to_cam: {tr_txt}\n".encode("utf-8")


def export_kitti(tasks: List[Any], project_name: str, label_classes: Optional[List[Dict]] = None) -> ExportArtifact:
    _ = label_classes, project_name
    files: Dict[str, bytes] = {}
    for task in tasks:
        stem = task_file_name(task).rsplit(".", 1)[0]
        fusion = extract_fusion(task)
        lines: List[str] = []
        for b in extract_boxes3d(task):
            left, top, right, bottom = kitti_bbox2d(b.get("id"), fusion)
            # KITTI: type truncated occluded alpha bbox2d h w l x y z yaw
            line = (
                f"{b['label']} 0.00 0 -10.00 {left:.2f} {top:.2f} {right:.2f} {bottom:.2f} "
                f"{b['dy']:.2f} {b['dz']:.2f} {b['dx']:.2f} "
                f"{b['x']:.2f} {b['y']:.2f} {b['z']:.2f} {b['yaw']:.2f}"
            )
            lines.append(line)
        files[f"label_2/{stem}.txt"] = ("\n".join(lines) + ("\n" if lines else "")).encode("utf-8")
        if getattr(task, "data_url", None):
            files[f"velodyne_urls/{stem}.txt"] = str(task.data_url).encode("utf-8")
        calib = _kitti_calib_text(fusion.get("cameras") or [])
        if calib:
            files[f"calib/{stem}.txt"] = calib
        image_lines = []
        for cam in fusion.get("cameras") or []:
            url = cam.get("image_url") or cam.get("imageUrl") or ""
            if url:
                image_lines.append(f"{cam.get('id') or 'cam'}\t{url}")
        if image_lines:
            files[f"image_urls/{stem}.txt"] = ("\n".join(image_lines) + "\n").encode("utf-8")
        if fusion.get("manual_boxes") or fusion.get("point_labels") or fusion.get("cameras"):
            files[f"fusion/{stem}.json"] = dumps_json(
                {
                    "cameras": fusion.get("cameras") or [],
                    "manual_boxes": fusion.get("manual_boxes") or [],
                    "point_labels": fusion.get("point_labels") or {},
                }
            )
    return ExportArtifact(
        content=zip_files(files),
        filename_suffix="_kitti.zip",
        media_type="application/zip",
    )


def export_openpcdet(
    tasks: List[Any], project_name: str, label_classes: Optional[List[Dict]] = None
) -> ExportArtifact:
    _ = label_classes
    infos = []
    for task in tasks:
        boxes = extract_boxes3d(task)
        fusion = extract_fusion(task)
        gt_boxes = [[b["x"], b["y"], b["z"], b["dx"], b["dy"], b["dz"], b["yaw"]] for b in boxes]
        infos.append(
            {
                "point_cloud": {
                    "lidar_idx": str(task.id),
                    "num_features": 4,
                },
                "annos": {
                    "name": [b["label"] for b in boxes],
                    "gt_boxes_lidar": gt_boxes,
                    "score": [b.get("score") for b in boxes],
                    "box_id": [b.get("id") for b in boxes],
                    "boxes2d": fusion.get("manual_boxes") or [],
                },
                "cameras": fusion.get("cameras") or [],
                "point_labels": fusion.get("point_labels") or {},
                "frame_id": task_file_name(task),
                "data_url": getattr(task, "data_url", None),
                "task_id": task.id,
            }
        )
    payload = {
        "schema": "dasshine.openpcdet_lite.v1",
        "project": project_name,
        "infos": infos,
    }
    return ExportArtifact(
        content=dumps_json(payload),
        filename_suffix="_openpcdet.json",
        media_type="application/json",
    )


def export_pointcloud_csv(
    tasks: List[Any], project_name: str, label_classes: Optional[List[Dict]] = None
) -> ExportArtifact:
    _ = label_classes, project_name
    rows: List[List[Any]] = []
    for task in tasks:
        boxes = extract_boxes3d(task)
        fusion = extract_fusion(task)
        if not boxes:
            rows.append(
                [task.id, task_file_name(task), getattr(task, "data_url", ""), "", "", "", "", "", "", "", "", "", "", "", "", "", ""]
            )
            continue
        for b in boxes:
            left, top, right, bottom = kitti_bbox2d(b.get("id"), fusion)
            cam = ""
            for box2d in fusion.get("manual_boxes") or []:
                linked = box2d.get("box3dId") if box2d.get("box3dId") is not None else box2d.get("box3d_id")
                if linked is not None and str(linked) == str(b.get("id")):
                    cam = str(box2d.get("cameraId") or box2d.get("camera_id") or "")
                    break
            rows.append(
                [
                    task.id,
                    task_file_name(task),
                    getattr(task, "data_url", ""),
                    b["label"],
                    b["x"],
                    b["y"],
                    b["z"],
                    b["dx"],
                    b["dy"],
                    b["dz"],
                    b["yaw"],
                    b.get("id") or "",
                    cam,
                    left,
                    top,
                    right,
                    bottom,
                ]
            )
    text = rows_to_csv(
        ["task_id", "file_name", "data_url", "label", "x", "y", "z", "dx", "dy", "dz", "yaw", "box_id", "camera_id", "bbox_left", "bbox_top", "bbox_right", "bbox_bottom"],
        rows,
    )
    return ExportArtifact(
        content=text.encode("utf-8"),
        filename_suffix="_pointcloud.csv",
        media_type="text/csv",
    )
