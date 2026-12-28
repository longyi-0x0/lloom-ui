# 工程与页面工作区

`components/` 只放控件和根布局插槽。`RootLayout` 与 `CompactLayout` 负责背景、分栏和宿主可填充的区域。页面内容、页面状态和示例数据放在 `pages/` 或宿主自己的 `.lloom` 文件中。

## 工作区

- 双击全景中的画板进入画布，点「查看流程」进入流程。两处都可通过「‹ 全景」返回。分组由左侧工程树控制。打开页面后，在画布右上角切换「俯瞰 / 3D」，或按「状态机」查看当前页面的状态缩略图和转换连线。三种画面都沿用当前页面、平台、空间与视口。
- 俯瞰与 3D 共用左侧状态刻度、图层树和右侧预览状态。选择刻度保留当前视图，并同步更新图层栈和右侧状态。点状态机节点进入该状态的俯瞰。状态机标出初态，也显示没有转换的状态。没有具名状态的页面用一条刻度表示普通图层合成结果。
- 桌面基准为 1440 × 900。宿主按可用空间选择[紧凑布局](../../../host/lloom-design/docs/desktop/workspace.lloom)，保持设计内容的尺寸与状态。所有画布操作提供菜单或键盘入口，焦点可见，关闭弹窗后焦点回到触发点。按钮标明动作，状态同时用文字与图形区分。
- 导出时明确版本、状态、尺寸、格式和路径。导出不应用草稿。移动或删除页面、修改引用前先展示受影响的页面和流程。
- [Wave 示例工程](../../../host/lloom-design/examples/wave/lloom.design.json)的 8 页在桌面端三个空间组成 11 张画板。新建向导用四页起步稿，[共享页面](examples/wave.lloom)另有审阅用的唱片提案。

## 跨视图走查

| 起点 | 路径 |
| --- | --- |
| [约束面板](pages/page.lloom) | PageWorkspace 的 ConstraintsPage → ConstraintsAnnotated → ConstraintsArtwork → ConstraintsArtworkSource → ConstraintsArtwork。另从 ConstraintsPage 和 ConstraintsAnnotated 分别打开源码再返回。 |
| [页面画布](../../../host/lloom-design/docs/desktop/design.lloom) | 工程「工作区/画布」打开 PageCanvas。先用左侧刻度切换状态，再切到 3D，用刻度改选暂停，打开状态机，点缓冲中的俯瞰图。切到播放队列，检查普通图层的单条刻度、3D 和无转换的状态机。 |
| [事件与运行](pages/page.lloom) | 从画布「交互」进入 Bindings，再走 Graph → Connect → Edit。另走 ComponentGraph 往返、Output → Flow → Choices 和 Run → Paused → Resumed → Queue。热点看 FlashRun、AltRun、PinnedRun、TracePaused。 |

图与面板使用固定样例。点击连接点模拟拖动，第二次点击空白模拟淡出，点击 Alt 键帽模拟按下和松开。运行器能识别键盘事件类型，声明里无法区分具体按键。自动发现热点、计时、表单写回和日志采集需在真实宿主验收。

桌面、Web 与 Codex 全局入口共用 [PageWorkspace 页面工作区](pages/page.lloom) 和 [Project 工程全景](pages/project.lloom)。页面状态、状态刻度、图层与属性、封面放大、俯瞰、3D、状态机、绑定编辑、流程和运行沿用同一套声明。改动这些能力时，从三个入口走查同一条路径。
