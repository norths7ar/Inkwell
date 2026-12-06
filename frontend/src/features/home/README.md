# 首页组件

`HomeScene` 实现墨匣的创作桌面与作品展示（Showcase）。在 `frontend/` 运行 `pnpm dev` 后从应用根路径进入首页，作品与封面由后端提供。开发与构建共用 `frontend/index.html` 这一个入口。

## 使用边界

`HomeScene` 从 `books` 接收展示数据，把进入作品、新建、导入与打开全局设置交给 `onEnterWorkspace(bookId)`、`onNewBook()`、`onImportBook()`、`onOpenSettings()`。它负责场景内的选择与书籍过渡；作品加载、管理与导航由 `src/app/App.tsx` 接入。

`renderShowcase({ book, onEnterWorkspace })` 允许应用接入作品信息与管理菜单，不影响书籍实体及其过渡。正式应用在这里挂载 `BookShowcase`：它从这本书的工作区会话中取出选中的文档，通过 API 读取文档标题及更新时间。没有可显示的文档时，仍显示书名、字数和章节数，并提供「开始写作」入口。

空书架以居中的品牌和「添加第一本书」入口组织，新建与导入在该入口内选择；全局设置仍可访问。

首页构图面向 1–4 本作品；更大作品库的组织方式尚未设计。

## 场景交互

桌面与 Showcase 始终使用同一个以作品 ID 为键的书籍元素，通过位置、尺寸和姿态过渡。悬停抬升不改变书本倾角，投影随高度扩散变淡；选中后书本完全归正。背景颜色从各自封面提取，材质纹理只在材质变化时生成。

鼠标单击等待 300 ms 后选中，在等待期内双击会取消等待并直接调用工作区入口；键盘激活立即选中。点击 Showcase 中已选中的大封面直接进入工作区，与继续写作入口一致。Showcase 内左右方向键切书，Escape 返回桌面。点击桌面空白仍保留场景快捷键；输入控件内的方向键保留原有行为，场景不处理外部弹窗的按键。

默认纸面、关闭桌面环境光，保留自然错落、悬停和实体厚度。`appearance` 接受局部覆盖。

布局计算在 `bookLayout.ts`，点击与选择状态在 `useHomeInteraction.ts`，实体在 `BookObject.tsx`，背景及取色在 `HomeBackdrop.tsx` 和 `coverPalette.ts`。首页构图、材质与字体的依据见 [设计原则与取舍](../../../../docs/design.md)。
