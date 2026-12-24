# 本地 HTML 填入飞书订阅号编辑器

导入 `examples/subscription-html-draft.flow`，连接已登录并具备目标订阅号管理权限的 OpenCLI Chrome，然后手动执行。

- 运行前点选或拖入 UTF-8 的 `.html` 或 `.htm` 文件。
- 使用所需订阅号的「新建内容」后台地址。默认沿用已有订阅号流程。作者可选。
- 标题可选。依次使用 HTML 标题、正文首个 H1、文件名。

流程检查版式，处理本地图片并填入正文，完成后停在编辑器。封面、保存和发布均由用户自行决定。

支持完整 HTML 和正文片段、静态 CSS、内嵌图片和 HTML 所在目录下的相对路径图片，包括 CSS 背景图。飞书文件分享链接会保留在正文中，能否显示取决于链接响应和浏览器权限。若链接返回预览网页，编辑器会保留已填入的正文并报告图片未加载。导入前可把这类图片换成本地图片或嵌入图片。

流程跳过 HTML 中的脚本，只导入文件已有的静态正文。只读预览在 Chrome 空白页检查本地文件，统计正文图片及资源数量。HTML 文件上限 30 MB，扣除内嵌图片后和转换后的正文各限 500 KB，每张本地图限 10 MB。

源定义在 `examples/subscription-html-draft.json`。重新打包需指定新的输出路径。

```sh
node scripts/pack-flow.mjs examples/subscription-html-draft.json /tmp/subscription-html-draft.flow
```
