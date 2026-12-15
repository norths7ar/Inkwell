# Windows 桌面入口

在 Windows x64 上使用 .NET Framework 4.8 和 WebView2 Runtime。先按[项目说明](../README.md)准备仓库的 Python 虚拟环境和前端构建产物。无需手动运行前台服务。

在仓库根目录将 Microsoft.Web.WebView2 的 NuGet 包解压到项目引用的目录，再构建窗口：

```powershell
$version = '1.0.2365.46'
New-Item -ItemType Directory -Force .tmp | Out-Null
$archive = ".tmp/$(Get-Date -Format yyyyMMdd)-webview2.zip"
Invoke-WebRequest "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -OutFile $archive
Expand-Archive $archive -DestinationPath "desktop/packages/Microsoft.Web.WebView2.$version" -Force
& "$env:WINDIR/Microsoft.NET/Framework64/v4.0.30319/MSBuild.exe" desktop/Inkwell.Desktop.csproj /nologo /v:minimal
```

双击 `desktop/bin/Release/Inkwell.exe`。程序按所在仓库定位 `.venv` 和前端资源，请保留目录结构。重复启动会唤起同一数据目录的已有窗口。关闭窗口不会停止服务。

桌面入口通过服务管理器在 `127.0.0.1` 启动或复用服务。通常用 `INKWELL_DATA_DIR` 和 `INKWELL_PORT` 与网页入口共享配置；默认使用仓库的 `data/` 和端口 18082。浏览器访问同一地址即可打开网页端。

并行使用不同工作树时，在各自忽略的 `desktop/inkwell-port.txt` 中填写不同端口。设置这个文件后，桌面入口使用该工作树自己的 `data/`，避免继承主实例的数据目录。也可在同目录添加忽略的 `inkwell-data-dir.txt` 显式指定数据路径；相对路径以仓库根目录为基准。
