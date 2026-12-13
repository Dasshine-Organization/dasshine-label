"""点云 3D：KITTI / OpenPCDet / CSV。"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from app.services.exporters.common import (
    dumps_json,
    iter_pointcloud_frames,
    kitti_bbox2d,
    rows_to_csv,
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


def _kitti_box_line(box: Dict[str, Any], fusion: Dict[str, Any]) -> str:
    left, top, right, bottom = kitti_bbox2d(box.get("id"), fusion)
    # KITTI: type truncated occluded alpha bbox2d h w l x y z yaw
    return (
        f"{box['label']} 0.00 0 -10.00 {left:.2f} {top:.2f} {right:.2f} {bottom:.2f} "
        f"{box['dy']:.2f} {box['dz']:.2f} {box['dx']:.2f} "
        f"{box['x']:.2f} {box['y']:.2f} {box['z']:.2f} {box['yaw']:.2f}"
    )


def export_kitti(tasks: List[Any], project_name: str, label_classes: Optional[List[Dict]] = None) -> ExportArtifact:
    _ = label_classes, project_name
    files: Dict[str, bytes] = {}
    for task in tasks:
        frames = iter_pointcloud_frames(task)
        track_lines: List[str] = []
        for frame in frames:
            stem = frame["stem"]
            fusion = frame["fusion"]
            lines = [_kitti_box_line(b, fusion) for b in frame["boxes"]]
            files[f"label_2/{stem}.txt"] = ("\n".join(lines) + ("\n" if lines else "")).encode("utf-8")
            if frame.get("data_url"):
                files[f"velodyne_urls/{stem}.txt"] = str(frame["data_url"]).encode("utf-8")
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
            for box in frame["boxes"]:
                track_id = box.get("track_id")
                track_text = str(track_id) if isinstance(track_id, int) else "-1"
                left, top, right, bottom = kitti_bbox2d(box.get("id"), fusion)
                track_lines.append(
                    f"{frame['index']} {track_text} {box['label']} 0.00 0 -10.00 "
                    f"{left:.2f} {top:.2f} {right:.2f} {bottom:.2f} "
                    f"{box['dy']:.2f} {box['dz']:.2f} {box['dx']:.2f} "
                    f"{box['x']:.2f} {box['y']:.2f} {box['z']:.2f} {box['yaw']:.2f}"
                )
        if len(frames) > 1 and track_lines:
            scene_stem = frames[0]["stem"]
            files[f"tracklets/{scene_stem}.txt"] = ("\n".join(track_lines) + "\n").encode("utf-8")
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
        frames = iter_pointcloud_frames(task)
        multi = len(frames) > 1
        for frame in frames:
            boxes = frame["boxes"]
            fusion = frame["fusion"]
            gt_boxes = [[b["x"], b["y"], b["z"], b["dx"], b["dy"], b["dz"], b["yaw"]] for b in boxes]
            infos.append(
                {
                    "point_cloud": {
                        "lidar_idx": f"{task.id}_{frame['index']}" if multi else str(task.id),
                        "num_features": 4,
                    },
                    "annos": {
                        "name": [b["label"] for b in boxes],
                        "gt_boxes_lidar": gt_boxes,
                        "score": [b.get("score") for b in boxes],
                        "box_id": [b.get("id") for b in boxes],
                        "track_id": [b.get("track_id") for b in boxes],
                        "boxes2d": fusion.get("manual_boxes") or [],
                    },
                    "cameras": fusion.get("cameras") or [],
                    "point_labels": fusion.get("point_labels") or {},
                    "frame_id": frame["stem"],
                    "frame_index": frame["index"],
                    "data_url": frame.get("data_url"),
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
        for frame in iter_pointcloud_frames(task):
            boxes = frame["boxes"]
            fusion = frame["fusion"]
            if not boxes:
                rows.append(
                    [
                        task.id, frame["file_name"], frame.get("data_url") or "", "", "", "", "", "", "", "", "", "", "", "", "", "", "",
                        frame["index"], "",
                    ]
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
                        frame["file_name"],
                        frame.get("data_url") or "",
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
                        frame["index"],
                        b.get("track_id") if b.get("track_id") is not None else "",
                    ]
                )
    text = rows_to_csv(
        [
            "task_id", "file_name", "data_url", "label", "x", "y", "z", "dx", "dy", "dz", "yaw",
            "box_id", "camera_id", "bbox_left", "bbox_top", "bbox_right", "bbox_bottom",
            "frame_index", "track_id",
        ],
        rows,
    )
    return ExportArtifact(
        content=text.encode("utf-8"),
        filename_suffix="_pointcloud.csv",
        media_type="text/csv",
    )
