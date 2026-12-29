# 学习助手 · 百炼智能体网页应用

本项目把已发布的百炼应用「学习助手」（`qwen3.8-flash`）封装成一个可直接在电脑和手机浏览器使用的中文聊天网站。按用户要求，项目由 Codex 直接完成，未使用 JoyCode。

浏览器只访问本站后端；百炼 `app_id`、API Key、上游鉴权与 SSE 解析均留在 Flask 服务端。API Key 只从环境变量读取，不写入代码、前端、测试、报告或版本控制。

![桌面端预览](docs/preview-desktop.png)

## 已实现

- 欢迎页、4 张可直接发送的引导问题卡、多轮输入、中文思考状态与逐字流式输出。
- 安全 Markdown：标题、列表、引用、表格、行内代码、代码块，以及本地 KaTeX 行内/行间公式（如 `$$100 \times (1+i)^n$$`）；普通货币写法不会被误判为公式。原始 HTML 只作文本显示，`javascript:` 链接不会变成可点击链接。
- 停止生成、复制回答、复制代码、失败重试、明确的中文错误提示与请求 ID。
- 本机保存最近 30 段对话；支持新建、切换、刷新恢复、删除；每段对话分别保存上游 `session_id`。
- 手机端抽屉侧栏、贴底输入框、16px 输入字号、无横向溢出；支持键盘与减少动画偏好。
- Flask 流式代理、JSON 回退、输入校验、进程内限流、安全响应头与日志脱敏。
- 单元/接口测试 27 项；真实 Edge 无头浏览器端到端检查 16 组（桌面 + 移动端）。
- 已通过真实阿里云百炼应用完成 8 个浏览器场景：预设问题、同一会话追问、长问题、能力边界拒答、停止后保留片段并恢复追问；结果见 `docs/real/real-integration-results.json`。

> **公网地址：<https://xuexi-zhushou.onrender.com>**（Render，已上线并用真实百炼返回验证）。真实凭证只存在于 Render Secret 与被忽略的本机 `.env`，不会进入交付包。`docs/preview-*.png` 是便于反复回归的模拟上游截图；`docs/real/` 是真实百炼回答、公网验证、真实耗时与脱敏证据。

## 目录

```text
xuexi-zhushou/
├── app.py                 # Flask 入口、/api/chat 流式代理、限流与错误映射
├── config.py              # 仅后端：读取 app_id、API Key 与运行参数
├── gunicorn.conf.py       # 生产：gthread 并发承载流式回答
├── requirements.txt       # 运行依赖
├── requirements-dev.txt   # 测试依赖
├── .env.example           # 后端配置占位符（真实 Key 不入库）
├── Procfile               # 通用进程启动命令
├── render.yaml            # Render Blueprint
├── Dockerfile             # 通用容器部署
├── codex_prompt.txt       # 四要素实现规格 / 实验提示词全文
├── templates/index.html   # 前端骨架
├── static/css/styles.css  # 视觉与响应式
├── static/js/app.js       # 流式解析、Markdown 安全渲染、本机记录
├── static/favicon.svg
├── tests/test_app.py      # pytest：27 项
└── docs/                  # 模拟回归预览、真实百炼截图与 JSON 结果
```

## 1. 本机配置

需要 Python 3.11 或更高版本。在 `xuexi-zhushou` 目录执行：

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
Copy-Item .env.example .env
```

打开项目根目录的 `.env`，只在等号右侧填写真实值：

```dotenv
DASHSCOPE_API_KEY=sk-你的真实Key
BAILIAN_APP_ID=9755beddfa9242bfae886289f43bcf2b
DASHSCOPE_API_BASE=https://dashscope.aliyuncs.com
BAILIAN_MODEL_LABEL=Qwen3.8-Flash
```

`.env` 已被 `.gitignore` 和 `.dockerignore` 排除。不要把真实 `.env` 发给同学、上传网盘、打包进作业或提交到 Git。若 Key 曾出现在截图、聊天或公开仓库中，应立即在百炼控制台删除并重新创建。

## 2. 本地运行

```powershell
.\.venv\Scripts\python.exe app.py
```

打开 <http://127.0.0.1:5000>。页面右上角显示「百炼服务已就绪」只表示后端已读到非空 Key；真实鉴权是否成功以实际提问结果为准。修改 `.env` 后必须重启服务。

Linux / macOS：

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements-dev.txt
python app.py
```

## 3. 真实百炼联调

1. 在百炼控制台确认应用状态为「已发布」，且应用卡片的 ID 为 `9755beddfa9242bfae886289f43bcf2b`。
2. 把真实 Key 写入本机 `.env` 的 `DASHSCOPE_API_KEY=` 后重启。
3. 执行健康检查：`curl http://127.0.0.1:5000/api/health`，应返回 `"configured": true`，响应中不应出现 Key 或 app ID。
4. 在网页上依次测试：知识库内问题、同一会话追问、预设问题卡、知识库外问题、长问题、快速连续发送、错误与重试。
5. 真实测试时保存带时间、问题、是否回答、现象和处理的记录；不要把模拟上游的回答当作百炼真实结果。

命令行检查 SSE：

```bash
curl -N http://127.0.0.1:5000/api/chat \
  -H "Content-Type: application/json" \
  -d '{"message":"复利是什么？"}'
```

## 4. 部署

### 方式 A：Render Blueprint

1. 把项目推送到你的私有 Git 仓库（确认 `.env` 未被跟踪）。
2. 在 Render 新建 Blueprint 并指向仓库；`render.yaml` 会创建免费 Web Service。
3. 在表单中填写 `DASHSCOPE_API_KEY`（`sync: false`，不会写入仓库），确认 `BAILIAN_APP_ID=9755beddfa9242bfae886289f43bcf2b`。
4. 部署完成后访问 `https://<服务名>.onrender.com/api/health`，再在手机打开根地址完成 5–8 题公网测试。

### 方式 B：任意容器平台

```bash
docker build -t xuexi-zhushou .
docker run -p 8000:8000 -e DASHSCOPE_API_KEY="sk-你的真实Key" xuexi-zhushou
```

容器不会复制 `.env`，Key 由部署平台以 Secret/Environment Variable 注入。

### 生产注意事项

- 平台需注入 `DASHSCOPE_API_KEY`；`BAILIAN_APP_ID` 已在后端配置中默认指向截图应用，也可用环境变量覆盖。
- Render 等反向代理环境设 `TRUST_PROXY=1`，以便按真实访客限流；不要在直接暴露 Gunicorn 的环境盲信转发头。
- 免费实例可能休眠，首次访问会慢几秒；需要持续可访问时请选择不会休眠的实例，并保持到教师评阅结束。
- 限流是单进程内存窗口（默认 20 次/60 秒）；多实例水平扩展时应换成 Redis 等共享存储。
- 日志只记录上游 HTTP 状态、错误码与请求 ID；`config.py` 中 Key 字段禁用 `repr`，不要自行打印请求头。

## 5. 接口与安全边界

`POST /api/chat` 请求：

```json
{"message":"用生活里的例子讲讲复利","session_id":"f7eea37f0c734c20998a021b688d6de2"}
```

首次提问省略 `session_id`。成功响应是本站归一化后的 SSE：

```text
event: meta
data: {"session_id":"...","request_id":"..."}

event: delta
data: {"text":"新增文本"}

event: done
data: {"session_id":"...","finish_reason":"stop","usage":{...}}
```

流中失败会发送 `event: error`，内容是安全中文提示、稳定错误码和请求 ID。非 2xx 请求返回 `{"error":{"code":"...","message":"...","request_id":"可选"}}`。

后端实际发往百炼的请求体：

```json
{
  "input": {"prompt": "用户问题", "session_id": "同一对话的上一轮返回值"},
  "parameters": {"incremental_output": true},
  "debug": {}
}
```

请求头 `Authorization: Bearer <DASHSCOPE_API_KEY>`、`X-DashScope-SSE: enable` 只存在于 `app.py` 服务端调用中。`/api/health` 仅返回 `status`、`configured` 布尔值与模型展示名。

已实施：

- Key 仅来自服务端环境变量 `.env`；`.env`、`.env.*`（示例除外）被忽略。
- 前端文件不含应用 ID、`sk-`、上游域名、环境变量名、`api_key`、`app_id` 或 `Authorization`，并由 pytest 自动扫描。
- CSP 为 `default-src 'self'`，禁止内联脚本、外部脚本、内嵌框架与未授权连接。
- Markdown 先转义原始 HTML，只允许 `http(s)` 链接并添加 `noopener noreferrer`；代码块内容同样转义。
- 上游异常不向浏览器透传原始报错、Key 或堆栈；前端不提供填写 Key 的入口。

## 6. 自动化验证

```powershell
cd outputs\xuexi-zhushou
.\.venv\Scripts\python.exe -m pytest -q
```

2026-12-29 本机结果：`27 passed`。覆盖正常 SSE、非流式 JSON 回退、连续会话、所有输入校验、401/402/403/429/400/5xx 映射、中途错误、断流、空返回、超时、网络不可达、限流、请求体上限、安全响应头、前端凭证扫描等。

浏览器端到端由 Playwright + 本机 Edge 无头模式执行。可重复回归用模拟上游 16 组断言全部通过，覆盖桌面与 390×844 视口、预设问题发送、流式输出、Markdown 安全、复制、连续追问、新建/切换/刷新恢复/删除、停止生成、错误重试、移动侧栏与横向溢出。

真实百炼联调结果：

- 实际应用挂载《货币金融学》（米什金）课程知识库；8 个场景的真实问题、回答摘要、首字延迟、总耗时与 DOM 结构见 `docs/real/real-integration-results.json`。
- `docs/real/real-desktop-answer.png`、`real-followup-answer.png`：桌面端真实回答与同一会话追问；首轮 19.92 s、追问 25.34 s，追问请求确实携带与首轮相同的 `session_id`。
- `docs/real/real-boundary-campus-card.png`：询问个人校园卡余额时明确说明无法访问实时个人数据、不会编造；询问班级调课通知原文时也明确拒答。
- `docs/real/real-stopped-partial.png`、`real-after-stop-recovery.png`：真实生成中停止后保留 38 字符片段、显示停止提示与复制按钮；立即追问正常完成。
- `docs/real/real-mobile-emulation-answer.png` 是 390×844 浏览器视口模拟的真实回答，不等同于实体手机通过公网链接测试。
- 真实测试未在浏览器存储或前端资源中发现 `sk-` 凭证；交付压缩包会再次排除 `.env`。
- **Render 公网部署已上线：**`https://xuexi-zhushou.onrender.com/api/health` 返回 HTTP 200 与 `configured: true`；公网真实问答返回 `meta × 1、delta × 48、done × 1`、`finish_reason: stop`、152 字符且无错误事件。详见 `docs/real/deployment-info.json`、`public-desktop-answer.png` 与 `public-browser-verification.json`。

预览由真实页面渲染生成：

- `docs/preview-desktop.png`：1440×900 桌面首屏（模拟上游回归）
- `docs/preview-answer.png`：桌面端 Markdown 回答（模拟上游回归）
- `docs/preview-mobile.png`：390×844 手机首屏（模拟上游回归）
- `docs/preview-mobile-chat.png`：手机端连续回答（模拟上游回归）
- `docs/real/`：真实百炼回答、公网页面、Render 上线记录、追问、停止恢复与边界拒答截图及 JSON
- `docs/evidence/bailian-api-key-redacted.png`：只保留 `sk-ws-***` 的 API-KEY 管理页脱敏裁图
- `docs/evidence/phone-test-before-formula-fix.jpg`：实体手机经 Render 公网链接的真实测试截图；它暴露了初版直接显示 LaTeX 源码的问题，随后已用本地 KaTeX 修复并重新部署

## 7. 常见问题

| 现象 | 处理 |
| --- | --- |
| 页面显示「服务尚未配置」 | 检查 `.env` 是否有非空 `DASHSCOPE_API_KEY`，重启后端，访问 `/api/health` |
| 页面显示「服务鉴权失败」 | Key 错误或失效；在百炼重新创建 Key，更新后端 Secret 并重启/重新部署 |
| 提问后提示额度不足 | 检查百炼账号余额、应用配额与模型可用性 |
| 第二句没有接着上下文 | 确认不要清理站点数据、同一段历史记录内追问；看响应 `meta.session_id` 是否存在 |
| 回答一半停止 | 这是正常停止功能；复制已生成部分或重新提问 |
| 部署后首次打开慢 | Render 免费实例休眠后冷启动；等待数秒，生产评阅建议常驻实例 |

## 8. 实验材料说明

- `codex_prompt.txt` 是本次直接交给 Codex 的四要素实现规格全文，可在报告中注明「因用户要求不使用 JoyCode，改由 Codex 按同一四要素直接实现」。
- `docs/preview-*.png` 是模拟上游回归截图；`docs/real/` 是真实百炼回答与测试证据。报告中已分别标注，不能混用。
- 真实桌面浏览器 8 个场景已完成；**实体手机经持久公网链接的复测**、**至少 1 位同学的原话反馈及据此修改重部署**仍须真实完成后填写，不能代造。
- `outputs/实验报告_低代码智能体开发_EX07智能体网页发布_202602104044李欣阳.docx`：已填班级、学号、姓名、公网链接、真实百炼测试、Render 上线证据与脱敏凭证截图；目前只剩实体手机公网复测、同学原话反馈及据此修改重部署的记录需要真实完成后补齐，之后删除首页「定稿前」提示并提交。
