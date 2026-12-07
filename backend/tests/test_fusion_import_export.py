"""联合帧导入配对与点云导出完整性。"""

from __future__ import annotations

import io
import json
import zipfile
from types import SimpleNamespace

from app.services.exporters import build_export
from app.services.fusion_frames import parse_kitti_calib, plan_fusion_zip


def test_plan_kitti_style_zip():
    frames = plan_fusion_zip(
        [
            "velodyne/000001.bin",
            "image_2/000001.png",
            "image_3/000001.png",
            "calib/000001.txt",
            "image_2/000099.png",
        ]
    )
    assert frames is not None
    by_key = {frame["key"]: frame for frame in frames}
    assert by_key["000001"]["cloud"] == "velodyne/000001.bin"
    assert set(by_key["000001"]["images"]) == {"image_2/000001.png", "image_3/000001.png"}
    assert by_key["000001"]["calib"] == "calib/000001.txt"
    assert "000099" not in by_key


def test_plan_folder_frame_and_lidar_only():
    frames = plan_fusion_zip(
        ["0007/lidar.pcd", "0007/cam_front.jpg", "0007/cam_left.jpg"]
    )
    assert frames is not None
    assert frames[0]["key"] == "lidar"
    assert len(frames[0]["images"]) == 2
    assert plan_fusion_zip(["only/scan.pcd", "notes.txt"]) is None


def test_parse_kitti_calib():
    parsed = parse_kitti_calib(
        "P2: 700 0 480 0 0 700 270 0 0 0 1 0\n"
        "Tr_velo_to_cam: 0 0 1 0 -1 0 0 0 0 -1 0 0\n"
    )
    assert parsed is not None
    assert parsed["intrinsics"][0] == 700
    assert parsed["intrinsics"][4] == 700
    assert parsed["lidar_to_camera"][2] == 1
    assert parsed["lidar_to_camera"][-1] == 1


def _ann(data):
    return SimpleNamespace(id="a1", annotator_id=1, version=1, work_time=1, is_latest=True, data=data)


def test_kitti_export_includes_linked_box_and_calib():
    payload = {
        "schema": "dasshine.pointcloud_export.v1",
        "session": {
            "boxes3d": [
                {
                    "id": "b1",
                    "label": "Car",
                    "center": {"x": 1, "y": 2, "z": 3},
                    "size": {"x": 4, "y": 1.5, "z": 2},
                    "rotation": {"z": 0.1},
                }
            ],
            "fusion": {
                "cameras": [
                    {
                        "id": "image_2",
                        "image_url": "http://files/000001.png",
                        "intrinsics": [700, 0, 480, 0, 700, 270, 0, 0, 1],
                        "lidar_to_camera": [0, 0, 1, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 0, 1],
                    }
                ],
                "manualBoxes": [
                    {"id": "m1", "cameraId": "image_2", "box3dId": "b1", "x": 10, "y": 20, "w": 30, "h": 40}
                ],
            },
            "pointLabels": {"12": "Car"},
        },
    }
    task = SimpleNamespace(
        id=1,
        data={"file_name": "000001.bin"},
        data_url="http://files/000001.bin",
        annotations=[_ann(payload)],
        status=SimpleNamespace(value="approved"),
        is_golden=False,
        task_metadata={},
    )
    kitti = build_export("pointcloud_3d", "kitti", [task], "pc", [])
    with zipfile.ZipFile(io.BytesIO(kitti.content)) as zf:
        label = zf.read("label_2/000001.txt").decode("utf-8")
        assert "10.00 20.00 40.00 60.00" in label
        calib = zf.read("calib/000001.txt").decode("utf-8")
        assert "Tr_velo_to_cam:" in calib
        fusion = json.loads(zf.read("fusion/000001.json").decode("utf-8"))
        assert fusion["point_labels"]["12"] == "Car"
        assert "000001.png" in zf.read("image_urls/000001.txt").decode("utf-8")
    op = json.loads(build_export("pointcloud_3d", "openpcdet", [task], "pc", []).content.decode("utf-8"))
    assert op["infos"][0]["annos"]["boxes2d"][0]["box3dId"] == "b1"
    csv_text = build_export("pointcloud_3d", "csv", [task], "pc", []).content.decode("utf-8")
    assert "bbox_left" in csv_text
    assert "10" in csv_text
