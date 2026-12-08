import { Plugin } from "@opencode/plugin/tui"
import { spawn } from "node:child_process"
import { appendFileSync, existsSync } from "node:fs"
import { stat } from "node:fs/promises"
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve } from "node:path"
import { homedir, tmpdir } from "node:os"
import { pathFromLink } from "./shared"

/** Native Wayland instead of XWayland for Electron editors. */
const WAYLAND_FLAGS = ["--enable-features=UseOzonePlatform,WaylandWindowDecorations", "--ozone-platform=wayland"]

/** Where the opt-in debug line lands. */
const DEBUG_LOG = join(tmpdir(), "opencode-openfile.log")

/** Editors tried in order when no `editor` option is given. */
const EDITOR_CANDIDATES = ["codium", "codium-insiders", "code", "code-oss", "vscodium"]

/** Fallback file managers, used when the desktop default cannot open a directory. */
const FILE_MANAGERS = [
  "xdg-open",
  "kioclient5",
  "kioclient",
  "dolphin",
  "nautilus",
  "thunar",
  "nemo",
  "caja",
  "pcmanfm-qt",
  "pcmanfm",
]

/** MIME types that hold text even though they are not `text/*`. */
const TEXT_MIME = [
  "text/",
  "application/json",
  "application/xml",
  "application/x-shellscript",
  "application/x-sh",
  "application/javascript",
  "application/x-javascript",
  "application/x-yaml",
  "application/yaml",
  "application/toml",
  "application/x-toml",
  "application/sql",
  "application/x-desktop",
  "application/x-python",
  "application/x-ruby",
  "application/x-perl",
  "application/x-php",
  "application/x-lua",
  "application/csv",
  "inode/x-empty",
]

const TEXT_EXTENSIONS = new Set([
  ".txt", ".text", ".md", ".markdown", ".mdx", ".rst", ".adoc", ".org", ".tex",
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts",
  ".json", ".jsonc", ".json5", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".env",
  ".sh", ".bash", ".zsh", ".fish", ".ksh", ".ps1", ".bat", ".cmd",
  ".py", ".rb", ".go", ".rs", ".c", ".h", ".cc", ".cpp", ".hpp", ".cxx", ".hh",
  ".java", ".kt", ".kts", ".swift", ".m", ".php", ".lua", ".pl", ".r", ".jl",
  ".scala", ".cs", ".fs", ".ex", ".exs", ".erl", ".hrl", ".hs", ".clj", ".cljs", ".dart", ".zig",
  ".sql", ".graphql", ".gql", ".proto", ".thrift",
  ".css", ".scss", ".sass", ".less", ".html", ".htm", ".xhtml", ".vue", ".svelte", ".astro",
  ".xml", ".svg", ".xsd", ".xsl",
  ".nix", ".cmake", ".mk", ".make", ".gradle", ".sbt", ".bazel",
  ".vim", ".el", ".lisp", ".scm", ".asm", ".s",
  ".csv", ".tsv", ".log", ".diff", ".patch", ".lock", ".service", ".desktop", ".gitignore",
])

/** Extension-less text files worth opening in the editor rather than `xdg-open`. */
const TEXT_BASENAMES = new Set([
  "Makefile", "Dockerfile", "Containerfile", "CMakeLists.txt", "Rakefile", "Gemfile", "Procfile",
  "LICENSE", "README", "CHANGELOG", "AUTHORS", "NOTICE", "PKGBUILD", ".gitignore", ".gitconfig",
  ".editorconfig", ".env", ".profile", ".bashrc", ".zshrc", ".vimrc",
])

type Toast = {
  show(input: {
    title?: string
    message: string
    variant?: "success" | "error" | "info" | "warning"
    duration?: number
  }): void
}

type Command = { command: string; args: string[] }

/**
 * Runs a launcher and reports whether it accepted the target. A launcher that
 * keeps running (an editor starting its daemon, some file managers) counts as
 * success once it is still alive past the timeout.
 */
function launch(command: string, args: string[], timeoutMs = 5000): Promise<boolean> {
  return new Promise((done) => {
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      done(ok)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(command, args, { stdio: "ignore", detached: true })
    } catch {
      finish(false)
      return
    }
    const timer = setTimeout(() => {
      child.unref()
      finish(true)
    }, timeoutMs)
    child.once("error", () => {
      clearTimeout(timer)
      finish(false)
    })
    child.once("exit", (code) => {
      clearTimeout(timer)
      finish(code === 0)
    })
  })
}

/** Reads a short command output (used for `xdg-mime query filetype`). */
function capture(command: string, args: string[], timeoutMs = 3000): Promise<string | undefined> {
  return new Promise((done) => {
    let settled = false
    const finish = (value?: string) => {
      if (settled) return
      settled = true
      done(value)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"] })
    } catch {
      finish()
      return
    }
    let out = ""
    const timer = setTimeout(() => {
      child.kill()
      finish(out.trim() || undefined)
    }, timeoutMs)
    child.stdout?.on("data", (chunk: unknown) => {
      out += String(chunk)
    })
    child.once("error", () => {
      clearTimeout(timer)
      finish()
    })
    child.once("close", () => {
      clearTimeout(timer)
      finish(out.trim() || undefined)
    })
  })
}

export function hasCommand(command: string): boolean {
  if (command.includes("/")) return existsSync(command)
  const search = (process.env.PATH ?? "").split(delimiter).filter(Boolean)
  return search.some((directory) => existsSync(join(directory, command)))
}

async function openDirectory(directory: string): Promise<boolean> {
  for (const manager of FILE_MANAGERS) {
    if (!hasCommand(manager)) continue
    if (await launch(manager, [directory])) return true
  }
  return false
}

function expand(input: string, cwd: string): string {
  const trimmed = input.trim().replace(/^['"]|['"]$/g, "")
  const path = trimmed === "~" ? homedir() : trimmed.startsWith("~/") ? join(homedir(), trimmed.slice(2)) : trimmed
  return isAbsolute(path) ? path : resolve(cwd, path)
}

export function commandFrom(value: unknown): Command | undefined {
  if (typeof value === "string" && value.trim()) {
    const [command, ...args] = value.trim().split(/\s+/)
    return command ? { command, args } : undefined
  }
  if (Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string")) {
    const [command, ...args] = value as string[]
    return command ? { command, args } : undefined
  }
  return undefined
}

/** `editor: false` disables it, a string/array overrides it, otherwise auto-detect. */
export function resolveEditor(configured: unknown): Command | undefined {
  if (configured === false) return undefined
  const explicit = commandFrom(configured)
  if (explicit) return explicit
  for (const candidate of EDITOR_CANDIDATES) {
    if (hasCommand(candidate)) return { command: candidate, args: WAYLAND_FLAGS }
  }
  return undefined
}

export async function isTextFile(path: string): Promise<boolean> {
  const extension = extname(path).toLowerCase()
  if (TEXT_EXTENSIONS.has(extension)) return true
  if (TEXT_BASENAMES.has(basename(path))) return true
  const mime = await capture("xdg-mime", ["query", "filetype", path])
  if (mime) return TEXT_MIME.some((prefix) => mime.startsWith(prefix))
  return false
}

type Settings = {
  editor: Command | undefined
  /** `text` sends only text files to the editor, `all` sends every file. */
  scope: "text" | "all"
}

async function openTarget(raw: string, cwd: string, toast: Toast, settings: Settings): Promise<void> {
  const target = expand(raw, cwd)
  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(target)
  } catch {
    toast.show({ title: "OpenFile", message: `Path does not exist: ${target}`, variant: "error", duration: 5000 })
    return
  }

  if (info.isDirectory()) {
    if (await openDirectory(target)) return
    toast.show({ title: "OpenFile", message: `Could not open ${target}`, variant: "error", duration: 5000 })
    return
  }

  const editor = settings.editor
  if (editor && (settings.scope === "all" || (await isTextFile(target)))) {
    if (await launch(editor.command, [...editor.args, target])) return
  }

  if (await launch("xdg-open", [target])) return

  const directory = dirname(target)
  if (await openDirectory(directory)) {
    toast.show({
      title: "OpenFile",
      message: `No default app for ${target}, opened ${directory}`,
      variant: "warning",
      duration: 5000,
    })
    return
  }
  toast.show({ title: "OpenFile", message: `Could not open ${target}`, variant: "error", duration: 5000 })
}

type LinkRenderer = {
  getLinkAt?: (x: number, y: number) => string | null
}

export default Plugin.define({
  id: "opencode-openfile",
  setup(context) {
    const options = (context.options ?? {}) as Record<string, unknown>
    const cwd = () => context.location?.directory ?? context.data.location.default()?.directory ?? process.cwd()
    const toast = context.ui.toast as unknown as Toast
    const settings: Settings = {
      editor: resolveEditor(options.editor),
      scope: options.editorScope === "all" ? "all" : "text",
    }

    // The host opens clicked links with openUrl(), which only accepts http(s).
    // Wrapping getLinkAt lets us claim our own links first: the host then sees
    // no link at all and stays quiet, and the path opens through the desktop.
    const renderer = context.renderer as unknown as LinkRenderer
    const original = renderer.getLinkAt
    let restore: (() => void) | undefined
    if (typeof original === "function") {
      const patched = (x: number, y: number): string | null => {
        const url = original.call(renderer, x, y)
        if (typeof url !== "string") return url
        const path = pathFromLink(url)
        if (path === undefined) return url
        void openTarget(path, cwd(), toast, settings)
        return null
      }
      renderer.getLinkAt = patched
      restore = () => {
        if (renderer.getLinkAt === patched) renderer.getLinkAt = original
      }
    } else {
      toast.show({
        title: "OpenFile",
        message: "This OpenCode build does not expose renderer.getLinkAt(); clicking paths is disabled",
        variant: "warning",
        duration: 6000,
      })
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "openfile.open",
          title: "Open a path",
          group: "OpenFile",
          palette: true,
          slash: { name: "openfile", arguments: true },
          run: async (input?: string) => {
            let target = input?.trim()
            if (!target) {
              target = await context.ui.dialog.prompt({ title: "Open path", placeholder: "/absolute/path" })
            }
            if (!target?.trim()) return
            await openTarget(target, cwd(), toast, settings)
          },
        },
      ],
    }))

    try {
      if (options.debug === true) {
        appendFileSync(
          DEBUG_LOG,
          `${new Date().toISOString()} setup linkHook=${typeof original === "function"} editor=${settings.editor?.command ?? "none"}\n`,
        )
      }
      if (options.notify === true) {
        toast.show({
          title: "OpenFile",
          message: `Loaded, editor: ${settings.editor?.command ?? "system default"}`,
          variant: "success",
          duration: 3000,
        })
      }
    } catch {}

    return () => restore?.()
  },
})
