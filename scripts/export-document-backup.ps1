#requires -Version 7.0
<#
.SYNOPSIS
将墨匣的作品 ZIP 原样展开到独立书稿仓库。默认处理本地配置中的全部作品。
.EXAMPLE
./scripts/export-document-backup.ps1 -Book '书名'
.NOTES
在脚本旁创建 document-backups.json（不提交），destination 可用绝对路径或相对于配置文件的路径：
[{"name":"书名","book_id":"作品 ID","destination":"D:/Backups/MyBook"}]
首次使用时选择独立的干净 Git 仓库。后续只更新 manifest.json 和清单引用的文件。
#>
[CmdletBinding()]
param(
    [string]$Book,
    [string]$ConfigPath = (Join-Path $PSScriptRoot 'document-backups.json'),
    [string]$BaseUrl = 'http://127.0.0.1:18082'
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot

function Assert-BackupTarget([string]$Root) {
    $directory = Get-Item -LiteralPath $Root -Force
    if (-not $directory.PSIsContainer -or $directory.LinkType -or
        -not (Test-Path -LiteralPath (Join-Path $Root '.git')) -or
        $Root -eq $repo -or $Root.StartsWith($repo + [IO.Path]::DirectorySeparatorChar, 'OrdinalIgnoreCase')) {
        throw "目标必须是墨匣之外的独立 Git 仓库：$Root"
    }
    $status = git -C $Root status --porcelain --untracked-files=all
    if ($LASTEXITCODE -ne 0 -or $status) { throw "无法确认工作区干净，请先核对：$Root" }
    foreach ($name in '正文', '设定', '封面', 'manifest.json') {
        $path = Join-Path $Root $name
        if (Test-Path -LiteralPath $path) {
            $item = Get-Item -LiteralPath $path -Force
            if ($item.LinkType -or ($item.PSIsContainer -and
                (Get-ChildItem -LiteralPath $path -Recurse -Force -Attributes ReparsePoint))) {
                throw "备份路径含文件系统链接：$path"
            }
        }
    }
}

function Get-DocumentHashes([string]$Root, [string]$BookId) {
    $manifestPath = Join-Path $Root 'manifest.json'
    $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding utf8 | ConvertFrom-Json
    if ($manifest.format -ne 'inkwell-book' -or $manifest.version -ne 1 -or
        $manifest.book.id -cne $BookId) {
        throw "作品清单不匹配，请核对作品 ID 和墨匣版本：$manifestPath"
    }
    $hashes = @{ 'manifest.json' = (Get-FileHash -LiteralPath $manifestPath).Hash }
    $paths = @($manifest.chapters + $manifest.entries | ForEach-Object { $_.path })
    if ($manifest.cover) { $paths += $manifest.cover }
    foreach ($name in $paths) {
        if ($name -notmatch '^(正文|设定|封面)/' -or $name -match '[:\\]|(^|/)\.{1,2}(/|$)' -or
            $hashes.ContainsKey($name)) {
            throw "清单路径无效或重复：$name"
        }
        $path = [IO.Path]::GetFullPath($name, $Root)
        if (-not $path.StartsWith($Root + [IO.Path]::DirectorySeparatorChar, 'OrdinalIgnoreCase')) {
            throw "清单路径超出备份目录：$name"
        }
        $hashes[$name] = (Get-FileHash -LiteralPath $path).Hash
    }
    return $hashes
}

function Export-DocumentBackup($Entry) {
    $target = $Entry.destination
    $id = $Entry.book_id
    $run = Join-Path $repo ('.tmp/' + (Get-Date -Format yyyyMMdd) + '-document-backup-' + [guid]::NewGuid().ToString('N'))
    $stage = Join-Path $run 'export'
    $zip = Join-Path $run 'export.zip'
    $before = Join-Path $run 'before'
    $null = New-Item -ItemType Directory -Path $run
    $url = $BaseUrl.TrimEnd('/') + '/api/books/' + [uri]::EscapeDataString($id) + '/export?format=zip'
    Invoke-WebRequest -Uri $url -OutFile $zip
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $stage)
    $new = Get-DocumentHashes $stage $id
    Assert-BackupTarget $target
    $old = @{}
    if (Test-Path -LiteralPath (Join-Path $target 'manifest.json')) {
        $old = Get-DocumentHashes $target $id
    } elseif (Get-ChildItem -LiteralPath $target -File -Filter '*-import.yaml') {
        throw "目标已有其他导入清单，请先核对书稿：$target"
    }
    $added = @($new.Keys | Where-Object { -not $old.ContainsKey($_) })
    $changed = @($new.Keys | Where-Object { $old.ContainsKey($_) -and $old[$_] -ne $new[$_] })
    $removed = @($old.Keys | Where-Object { -not $new.ContainsKey($_) })
    foreach ($name in $added) {
        if (Test-Path -LiteralPath (Join-Path $target $name)) { throw "清单外文件重名：$name" }
    }
    if (-not ($added.Count + $changed.Count + $removed.Count)) {
        Write-Output "$($Entry.name)：没有变化。"
        return
    }
    foreach ($name in ($changed + $removed)) {
        $copy = Join-Path $before $name
        $null = [IO.Directory]::CreateDirectory((Split-Path $copy))
        [IO.File]::Copy((Join-Path $target $name), $copy)
    }
    Write-Output "作品包及替换前副本：$run"
    foreach ($name in ($added + $changed | Sort-Object { $_ -eq 'manifest.json' })) {
        $path = Join-Path $target $name
        $null = [IO.Directory]::CreateDirectory((Split-Path $path))
        [IO.File]::Copy((Join-Path $stage $name), $path, $old.ContainsKey($name))
        if ((Get-FileHash -LiteralPath $path).Hash -ne $new[$name]) { throw "写入校验失败：$name" }
    }
    foreach ($name in $removed) {
        Remove-Item -LiteralPath (Join-Path $target $name) -ErrorAction Stop
    }
    Write-Output "$($Entry.name)：新增 $($added.Count)，修改 $($changed.Count)，删除 $($removed.Count)。"
}

$config = (Resolve-Path -LiteralPath $ConfigPath).Path
$books = @(Get-Content -LiteralPath $config -Raw -Encoding utf8 | ConvertFrom-Json)
if ($Book) {
    $books = @($books | Where-Object name -eq $Book)
    if ($books.Count -ne 1) { throw "书名不存在或不唯一：$Book" }
}
if (-not $books.Count) { throw '没有配置作品。' }
$targets = @{}
foreach ($entry in $books) {
    if (-not $entry.name -or -not $entry.book_id -or -not $entry.destination) {
        throw '每本书必须配置 name、book_id 和 destination。'
    }
    $entry.destination = [IO.Path]::GetFullPath($entry.destination, (Split-Path $config)).TrimEnd('\', '/')
    $targets.Add($entry.destination, $true)
    Assert-BackupTarget $entry.destination
}
foreach ($entry in $books) { Export-DocumentBackup $entry }
