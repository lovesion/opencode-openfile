# opencode-openfile

Clickable absolute paths in the OpenCode TUI: a click opens the path with the system default handler —
VSCodium on Wayland for text and code, the file manager for directories, `xdg-open` for anything else.

让 OpenCode 会话里出现的**绝对路径**变成可点击的超链接：点一下就用系统默认程序打开
（文本/代码文件 → VSCodium（Wayland）；目录 → 默认文件管理器；图片、PDF 等 → 系统默认程序；
没有默认应用时退回到打开所在目录的文件管理器）。

- `server` 部分：把你输入/粘贴的路径改写成 Markdown 链接；并可要求助手输出路径时也写成链接。
- `tui` 部分：接管这些链接的点击，按类型选择编辑器或 `xdg-open`（Linux）。

## 安装

插件目录放到任意位置，然后在全局 `~/.config/opencode/opencode.json` 的 `plugins` 里加一条：

```jsonc
{
  "plugins": [
    {
      "package": "/path/to/opencode-openfile",
      "options": {
        "assistant": true
      }
    }
  ]
}
```

OpenCode 会同时加载它的 `server` 与 `tui` 部分，保存配置后自动重载，不需要重启。

## 选项

`server` 部分的选项写在 `opencode.json` 的 `plugins` 里；`tui` 部分（编辑器、toast、debug）的选项
要写在 `~/.config/opencode/cli.json` 的 `plugins` 里，因为 2.4.4 的 TUI 只从 CLI 侧拿 options。

`cli.json`：

```jsonc
{
  "plugins": [
    {
      "package": "/path/to/opencode-openfile",
      "options": {
        "editor": [
          "codium",
          "--enable-features=UseOzonePlatform,WaylandWindowDecorations",
          "--ozone-platform=wayland"
        ],
        "editorScope": "text"
      }
    }
  ]
}
```

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `assistant` | `true` | （`opencode.json`）往系统提示里追加一条指令，让助手把绝对路径写成 `[路径](file:///路径)`，这样助手正文里的路径也能点。设为 `false` 则只处理你输入的路径。 |
| `editor` | 自动 | （`cli.json`）打开**文本文件**用的编辑器。默认自动检测：`codium` → `codium-insiders` → `code` → `code-oss` → `vscodium`，命中后带 Wayland 参数启动。也可写死成字符串 `"codium --new-window"` 或数组；`false` 表示一律交给 `xdg-open`。 |
| `editorScope` | `"text"` | （`cli.json`）`text`：只有文本/代码文件走编辑器，图片、PDF 等仍用系统默认程序；`all`：所有文件都先试编辑器。 |
| `notify` | `false` | （`cli.json`）加载时弹一个 toast（会显示识别到的编辑器），方便确认插件生效。 |
| `debug` | `false` | （`cli.json`）往系统临时目录的 `opencode-openfile.log` 写一行加载日志。 |

判断"文本文件"：先看扩展名和常见文件名（`Makefile`、`.gitignore` 等），再看 `xdg-mime query filetype` 的结果是不是 `text/*` 或 JSON/XML/YAML/SQL 之类的文本 MIME。

## 用法

- **用户输入**：直接输入或粘贴绝对路径，例如 `看看 /etc/hosts`，发送后这条消息里的路径就是链接。
- **助手输出**：助手提到绝对路径时会写成 `[路径](file:///路径)`（由系统指令要求）。
- **手动打开**：命令面板里的 **Open a path**，或斜杠命令 `/openfile /some/path`。

点击行为：

1. **目录**：`xdg-open`（你的默认文件管理器），失败时依次尝试 `kioclient5` / `dolphin` / `nautilus` / `thunar` / `nemo` / `caja` / `pcmanfm`。
2. **文本/代码文件**：用 VSCodium，并以原生 Wayland 启动（走 `--ozone-platform=wayland`，不进 XWayland）。
3. **其他文件**（图片、PDF…）：`xdg-open`，交给系统默认程序。
4. 没有默认应用时，退回到用文件管理器打开它所在的目录，并提示一句。
5. 路径不存在或全部失败时弹错误 toast。

链接末尾的 `:行号[:列号]` 会被忽略（`/a/b.ts:12` 打开的是 `/a/b.ts`）。

## 实现要点

- 链接形式有两种，TUI 部分都认：
  - `opencode-file://open/<base64url>`：插件自己生成的，路径里有空格、`#`、`?`、括号都安全；
  - `file:///abs/path` 或裸的 `/abs/path`：助手能自己写出来的形式。
- 助手正文在插件拿到之前就已经落库，**没有**可以改写展示文本的钩子，所以助手那边只能靠系统指令请求它写成链接。
- TUI 里点击链接时，宿主会用 `openUrl()` 打开，而它只接受 `http(s)`。因此 TUI 部分包装了
  `renderer.getLinkAt()`：命中本插件的链接就先自己打开并返回 `null`，宿主看不到链接、也就不会报错。
  这依赖 OpenTUI 的 `getLinkAt` 公开方法（不是稳定 API），OpenCode 升级后若失效，插件不会崩，只是点击没反应。
- 路径是否存在于磁盘上会在改写前检查，避免把 `/v1/chat/completions` 这类 URL 片段变成链接。

## 已知限制

- 只处理**绝对路径**，`~/xxx` 和相对路径不处理（`/openfile` 命令除外，它支持 `~` 和相对路径）。
- 代码块、行内代码、已有链接里的路径不会重复处理。
- 用户消息里出现的路径在**发送之后**才变成链接（钩子在提交时运行），输入框里看到的是原文。
- 只在 Linux（`xdg-open`）上验证过。

## 卸载

从 `opencode.json` 的 `plugins` 里删掉那条配置即可。

## License

MIT，见 [LICENSE](LICENSE)。
