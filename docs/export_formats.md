# 导出格式矩阵

项目级导出：`GET /api/v1/export/{project_id}?format=…&status=approved`

`GET /api/v1/export/{project_id}/stats` 返回当前 `category` 可用的格式列表（三种主流 + `raw_json`）。

| 模态 | 格式 1 | 格式 2 | 格式 3 |
|------|--------|--------|--------|
| `image_2d` | `coco` | `yolo` (ZIP) | `voc` (ZIP) |
| `pointcloud_3d` | `kitti` (ZIP) | `openpcdet` | `csv` |

点云 ZIP：每一帧一个 `label_2`。2D 框来自关联到主相机（`image_2` / `cam_front` / 第一路）的手动画框；有标定则写 `calib/`，相机图地址写 `image_urls/`，相机、2D 框和点类别写 `fusion/*.json`。多帧序列另写 `tracklets/{首帧}.txt`（KITTI tracking：`frame track_id …`）。OpenPCDet 每个帧一条 info，带 `frame_index` 和 `track_id`。CSV 同样带上 `frame_index` 和 `track_id`。

导入：点云 ZIP 里主名相同的点云和图像（KITTI 的 `velodyne/000001.bin` + `image_2/000001.png`，或同一目录一帧）先配成一帧。同一传感器目录下的多帧（`velodyne/000000.bin`、`000001.bin`）收成一道序列任务，`data.frames` 带每帧的 `point_cloud_url` 和相机；只有一帧时仍是单帧任务。`data.cameras` 带首帧图像，若有 `calib.txt` 则写入 `intrinsics` 与 `lidar_to_camera`。配不上的图像不会拆成独立题目。
| `nlp` | `jsonl` | `conll` | `csv` |
| `audio` | `jsonl` | `rttm` | `csv` |
| `video` | `jsonl` | `webvtt` | `csv` |
| `ocr` | `jsonl` | `coco_text` | `paddleocr` |
| `multimodal` | `jsonl` | `sharegpt` | `csv` |
| `embodied` | `json` (v7) | `lerobot_dataset` (ZIP) | `tfrecord` (ZIP) |

具身：P0–P3 见对应文档；P4 [`docs/embodied_p4.md`](./embodied_p4.md)。  
`rlds` / `hdf5` / `lerobot_jsonl` / `torque_csv` 仍可用（兼容）。Episode 导入：`POST /projects/{id}/import/embodied`。

实现目录：`backend/app/services/exporters/`。前端入口：项目任务页与各模态工作区「导出数据」菜单（`ProjectExportMenu`）。
