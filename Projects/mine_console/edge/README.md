# 车载摄像头采集参考端

本程序供一台 Linux 主机接一台授权监测的驾驶室摄像头。启动后在本机 CPU 上调用与网页相同的默认 ONNX 权重，可全天运行，也可按当地时间在指定班次接通视频。断网期间保留图片和录像，恢复连接后按原事件编号提交到工作组。值班员可在网页或安卓端查看工单和下载事件归档。

## 准备软件和模型

部署基线为 Linux x86-64、Python 3.11、OpenCV、ONNX Runtime CPU 与带 libx264 的 FFmpeg。USB 设备通过 V4L2 采集，RTSP 通过已获授权的摄像头地址采集。若使用 ARM、板载 NPU 或厂商专用相机协议，需分别验收算子、解码器、相机授权、存储与断电行为。现场应用还有夜间补光、设备散热及车辆供电等条件。

在已安装 Python 3.11 的主机执行。USB 场景把实际设备路径填进配置，推荐使用稳定的 `/dev/v4l/by-id/…`。以下路径中的源文件来自当前 `edge` 目录。

```bash
sudo apt-get update
sudo apt-get install -y ffmpeg tzdata
ffmpeg -hide_banner -encoders | grep libx264
sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin mine-edge
sudo install -d -m 755 /opt/mine-edge /opt/mine-edge/model
sudo install -d -m 700 /etc/mine-edge
sudo install -d -o mine-edge -g mine-edge -m 700 /var/lib/mine-edge
sudo install -m 644 edge_agent.py evidence.py requirements.txt prepare_model.py /opt/mine-edge/
sudo python3.11 -m venv /opt/mine-edge/runtime
sudo /opt/mine-edge/runtime/bin/pip install -r /opt/mine-edge/requirements.txt
sudo /opt/mine-edge/runtime/bin/python /opt/mine-edge/prepare_model.py /opt/mine-edge/model
```

若系统已有专用 `mine-edge` 用户可复用。若模型已在本机，直接将经过核对的 `drivecue-l.onnx` 和对应 `model.json` 复制到模型目录。下载工具核对三份分片和拼接后的 116021395 字节文件，程序还会在每次启动时核验模型 SHA-256、五类顺序、尺寸、阈值与图的输入输出。

## 配置并启动

用 `sudoedit /etc/mine-edge/node.json` 创建配置，替换机位、相机路径、正式工作组地址和专用工作组账号。只在设备的受限配置中保存密码。发送使用 HTTPS，回环地址可用于隔离验收。本地视频文件只允许向回环测试服务提交。

```json
{
  "station": "矿卡08·驾驶室",
  "camera_name": "08号车车载边缘机·驾驶员摄像头",
  "source_type": "usb",
  "source": "/dev/video0",
  "timezone": "Asia/Shanghai",
  "shift": "19:00-07:00",
  "state_dir": "/var/lib/mine-edge",
  "model": "/opt/mine-edge/model/drivecue-l.onnx",
  "manifest": "/opt/mine-edge/model/model.json",
  "workspace": "https://mine-console-workspace.vault-cloud.workers.dev",
  "account": "替换为工作组账号",
  "password": "替换为该账号密码",
  "threads": 2,
  "reserve_mib": 512,
  "max_pending": 200
}
```

全天覆盖使用 `"shift": null`。接入 RTSP 时将 `source_type` 改为 `rtsp`，在同一受限配置中填写相机提供的 RTSP 地址。服务从 systemd 的受限凭据目录读取配置，进程列表仅显示配置路径。若现场网络使用不同工作组，该服务须已支持多帧回执；队列绑定原账号和原工作组地址。

```bash
sudo chmod 600 /etc/mine-edge/node.json
sudo install -m 644 mine-edge.service /etc/systemd/system/mine-edge.service
sudo systemctl daemon-reload
sudo systemctl enable --now mine-edge
sudo systemctl status mine-edge
sudo cat /var/lib/mine-edge/health.json
sudo journalctl -u mine-edge -n 20 --no-pager
```

`systemctl stop mine-edge` 会停止取流并保存进行中的可用片段。维护后用 `systemctl start mine-edge` 恢复。配置文件更改后用 `systemctl restart mine-edge` 重新读取凭据。普通班次外，服务会释放摄像头，后台继续补传队列。现场请确认主机校时和所配时区。

## 一条线索怎样进入台账

1. 采集进程独立解码，按约 5–6 张/秒向主程序提交画面，最长边缩到 960 像素。拥堵时优先传递最新画面。主线程在上次推理完成后、距上次提交至少 0.75 秒，从新画面中选一张送入模型。CPU 负载会改变实际采样间隔。模型使用 PIL RGB 双线性等比缩放、114 灰色填边、uint8 NCHW 640×640，按冻结阈值 0.21 筛框并映射回抓拍像素坐标。
2. 同类连续两次有效推理均命中，生成事件并持久保存触发帧。连续出现只登记一次，两次连续有效推理均未出现该类才重新允许触发。并发出现的其他类别可以另起事件。同一推理时刻同时达标的类别放在同一事件。逐字节一致的画面不增加命中数。连续约 4 秒完全相同的画面记为冻结待核，约 8 秒没有新输入则重连。固定空驾驶室也可能触发静止提示。
3. 后续约 6 秒画面按实际采集时刻编码为无声 H.264 MP4，同时保留最多三张 JPEG。相同内容只保留一次。停机、断流、分辨率改变或编码失败时，记录真实可用的图片、短片及时长。检测框对应触发图；其余图片供人工查看上下文。来源时间采用主机接收画面的 UTC 时刻，另存设备时区和工作组收件时刻。
4. SQLite 先提交触发证据，再原子提交完成的多帧和短片。突然断电时，已提交的触发抓拍在重启后可补传。正编码且尚未提交的片段可能缺失。只有服务器确认包含相同事件 ID、工单 ID 和逐帧 SHA-256 后才释放本地待传内容。丢回执会按原号、原文件重传。认证、接口、空间或文件校验失败时保留待传记录并退避。保留空间或待传上限触发时暂停新增采集。
5. 摄像头只产生待复核线索；确认是否存在违规、处置动作与闭环由工作组填写。不得从哈欠直接判定疲劳驾驶，或从头侧设备单帧直接判定违规通话。请保留夜间、遮挡、强逆光和震动场景的人工回查。

## 值班交接和恢复核查

`health.json` 每约 1 秒更新，包含采集状态、最后有效画面、推理状态/耗时、当前会话、待传数、剩余磁盘与最后回执。检查文件的更新时间，可识别整机已停或程序退出。每次采集会话的班次起点、最后画面与最后不同画面时间、结束原因和推理次数保存在 `evidence.sqlite3` 的 `coverage` 表，含冻结、断流与异常进程结束。会话开始仅说明开始连接；判断观测覆盖应同时看实际画面记录。全天模式按本地日历日运行，跨午夜夜班以起班日期交班。服务当前不会将本机覆盖表自动汇成工作组车队工时、里程或事故率。设备停机、相机离线或补传未完成，都可能使平台在相应期间没有事件。

## 合成视频验收与 GitHub Actions

```bash
python3.11 -m venv /tmp/mine-edge-qa
/tmp/mine-edge-qa/bin/pip install -r requirements.txt
/tmp/mine-edge-qa/bin/python prepare_model.py /tmp/mine-edge-model
/tmp/mine-edge-qa/bin/python acceptance.py --kit /tmp/mine-edge-model
```

脚本只在临时目录生成视频、数据库与测试配置，不操作真实摄像头。第一段调用真实默认权重核验 CPU 推理；第二段使用可控类别输出以核验录制、三帧与去重，不能用来计算识别精度。在 Linux 上还向独立测试进程发出 SIGTERM 与 SIGKILL，分别核验部分录像落盘和重启后触发帧恢复。配置有本地隔离 Worker 时，通过 `MINE_WORKER_TEST_URL` 指定回环 URL、`MINE_EDGE_TEST_PASSWORD` 指定该临时服务的 driver 密码，可核验同号重传与私有归档。

将 `edge/linux-acceptance.yml` 复制为 `.github/workflows/mine-edge-qa.yml`，把本目录 Python 文件、requirements、服务单元与本说明放在 `Projects/mine_console/edge/`。实际 Worker 依赖放在 `Projects/mine_console/` 原有位置，包括 `workspace-worker.mjs`、`workspace-http.mjs`、`camera-evidence.mjs`、`management-worker.mjs`、`publication-relay.mjs`、`wrangler.toml` 和 `web/{store,paths,field-routes-data,default-model,baseline-models,management-metrics,image-input,infer}.js`、`web/vendor/ort.wasm.min.mjs` 及其配套运行时与许可。指定分支的边缘程序或依赖发生推送时，Ubuntu CI 使用公开模型、随机临时账号与本地 workerd 执行上述两段验收。流程不依赖仓库机密、不接入真实矿区工作组。

部署接口参考 [ONNX Runtime CPU](https://onnxruntime.ai/docs/get-started/with-python.html)、[OpenCV Video I/O](https://docs.opencv.org/4.x/d4/d15/group__videoio__flags__base.html) 和 [systemd 凭据目录](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html)。

CI 的 `edge/ci_worker.cjs` 也应按原路径复制。它在回环接口运行经打包的正式 Worker 和 SQLite Durable Object，供鉴权上传测试使用。Ubuntu 验收先在无后端环境运行真实 CPU、离线和进程恢复检查，随后启动工作组测试服务。CI 从博客部署分支检出公开权重分片并独立核验；现场首次装机仍可用下载命令。
