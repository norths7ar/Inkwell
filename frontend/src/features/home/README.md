# 首页组件

`HomeScene` 实现墨匣的创作桌面与作品展示（Showcase）。在 `frontend/` 运行 `pnpm dev` 后从应用根路径进入首页，作品与封面由后端提供。开发与构建共用 `frontend/index.html` 这一个入口。

## 使用边界

`HomeScene` 从 `books` 接收展示数据，把进入作品、新建、导入与打开全局设置交给 `onEnterWorkspace(bookId)`、`onNewBook()`、`onImportBook()`、`onOpenSettings()`。它负责场景内的选择与书籍过渡；作品加载、管理与导航由 `src/app/App.tsx` 接入。

`renderHeader({ selectedBook, returnToDesk, onOpenSettings })` 允许应用接入它的窗口标题栏，`renderShowcase({ book, onEnterWorkspace })` 允许应用接入作品信息与管理菜单。正式应用在作品详情中显示简介、字数和章节数，以及可用的文档、讨论和待审阅入口。

空书架在中央提供「添加第一本书」入口，新建与导入在该入口内选择；全局设置仍可访问。

书架每行最多摆放四本作品，小屏每行两本。作品超出当前页时，用底部箭头翻页；浏览作品详情时，底部圆点选择当前页的其他作品，左右箭头也可以跨页切换。

## 场景交互

桌面与作品详情使用同一个以作品 ID 为键的书籍元素，通过位置、尺寸和姿态过渡。悬停抬升不改变书本倾角，投影随高度扩散变淡；选中后书本在左侧归正，右侧显示作品详情。较窄的竖屏上改为上下排列。封面提取的色彩用于书背与周围的淡光。

鼠标单击等待 300 ms 后选中，在等待期内双击会取消等待并直接调用工作区入口；键盘激活立即选中。点击已选中的大封面直接进入工作区，与「继续创作」入口一致。左右方向键切书，Escape 或点击纸面空白返回书架。输入控件内的方向键保留原有行为，场景不处理外部弹窗的按键。

默认使用暖色纸面，保留自然错落、悬停和实体厚度；选中作品时不更换纸面。`appearance` 接受局部覆盖。

布局计算在 `bookLayout.ts`，点击与选择状态在 `useHomeInteraction.ts`，实体在 `BookObject.tsx`，背景及取色在 `HomeBackdrop.tsx` 和 `coverPalette.ts`。首页构图、材质与字体的依据见 [设计原则与取舍](../../../../docs/design.md)。
