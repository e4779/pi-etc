> Read this before `take_screenshot` or any call with a `filePath`: where the file may land on this door and OS, how to view it, element versus full page.

# Screenshots

> **Prefer `take_snapshot` for verification** — the a11y tree text is cheaper, more precise,
> and doesn't need a vision-capable model. Use screenshots only when you need to see
> colors/layout/visual regressions.

`take_screenshot` writes to `filePath`. Under **door B** the path must be inside an
allowed workspace root, otherwise you get `Access denied: path … is not within any of
the configured workspace roots`; **door A** may write anywhere. Call notation: `tool_name({ ...args... })` — legend in [../SKILL.md](../SKILL.md).

## Where to save

| Door | Writable by default |
|---|---|
| **B — and any other MCP client** | only `os.tmpdir()`. `chrome-devtools-mcp` (v1.12.0+) sets `DEFAULT_FILESYSTEM_ROOT = [os.tmpdir()]` — the **only** workspace root unless the server is launched with `--workspace=<path>`. The MCP `roots` capability from the client is ignored in practice. |
| **A — the CLI** | everything: the daemon has full filesystem access by default (`--allowUnrestrictedPaths=false` at `start` restricts it). Still prefer one scratch directory per session. |

### Door B and other MCP clients, per OS

| OS | `os.tmpdir()` | What works | What does NOT |
|---|---|---|---|
| **Linux** | `/tmp` | `/tmp/…` | `$HOME`, project dir, arbitrary |
| **macOS** | `$TMPDIR` (`/var/folders/<hash>/T/`) | `$TMPDIR/…` | `/tmp` (→ `/private/tmp`), `$HOME`, project dir |
| **FreeBSD** | `TMPDIR`, else `/tmp` | `os.tmpdir()/…` | `$HOME`, project dir, arbitrary |

**⚠️ macOS trap:** `/tmp` is a symlink to `/private/tmp` and is NOT the `os.tmpdir()`
root — it is rejected even though it "looks like" the temp dir. `$HOME` and the project
directory are also rejected — they are not roots. Only `$TMPDIR` works. Verified on
macOS; the FreeBSD row was verified on FreeBSD.

**Rule: always resolve `os.tmpdir()` first, don't hardcode `/tmp`.** Resolve it once in
the shell and reuse it — one directory per session, because a bare `/tmp/<name>` is
shared by every concurrent session on the machine:

```bash
tmp="$(node -p 'require("os").tmpdir()')/chrome-devtools-$PI_SESSION_ID"
mkdir -p "$tmp"    # pi passes PI_SESSION_ID to bash; without it: tmp=$(mktemp -d)
# Linux:  /tmp/chrome-devtools-<session id>
# macOS:  $TMPDIR/chrome-devtools-<session id>

# door A
chrome-devtools take_screenshot 1 --filePath "$tmp/page.png"
chrome-devtools take_screenshot 1 --uid "1_5" --filePath "$tmp/el.png"
chrome-devtools take_screenshot 1 --fullPage true --filePath "$tmp/full.png"
chrome-devtools take_screenshot 1 --format jpeg --quality 70 --filePath "$tmp/page.jpeg"

# door B
mcporter call chrome-devtools.take_screenshot --args "{\"pageId\":1,\"filePath\":\"$tmp/page.png\"}"
mcporter call chrome-devtools.take_screenshot --args "{\"pageId\":1,\"uid\":\"1_5\",\"filePath\":\"$tmp/el.png\"}"
mcporter call chrome-devtools.take_screenshot --args "{\"pageId\":1,\"fullPage\":true,\"filePath\":\"$tmp/full.png\"}"
mcporter call chrome-devtools.take_screenshot --args "{\"pageId\":1,\"format\":\"jpeg\",\"quality\":70,\"filePath\":\"$tmp/page.jpeg\"}"
```

The file extension follows `format`, not the path you passed: `--filePath q.jpg --format
jpeg` saved `q.jpeg` (verified live on door A). Name the file accordingly, or open the
path the tool reports (`Saved screenshot to …`).

### To broaden the roots (trusted local client only)

Door A needs nothing — full filesystem access is its default. Under door B launch the
server with `--workspace=<path>` (repeatable) or `--workspace=/` (deprecated, full FS):
a server-side flag in `~/.mcporter/mcporter.json` `mcpServers`, not a runtime argument —
edit the config, then `mcporter daemon restart`. Don't do this for shared/CI environments.

## How to view the screenshot

Read the file with your `read` tool — but **only vision-capable models see images**. A
non-vision model gets
`[Current model does not support images. The image will be omitted from this request.]`
instead of the picture.

> **If you can't see, ask someone who can.** Delegate to a vision-capable subagent, or ask
> the user. Don't guess what a screenshot shows — either see it or have it described to you.

## Element screenshots vs full page

`uid: "1_5"` screenshots **just that element** (clipped to its bounding box). Without
`uid`, you get the **current viewport**. `fullPage: true` captures the entire scrollable
page (incompatible with `uid`). `quality` applies to JPEG and WebP only; PNG ignores it.

A relative `--filePath` is resolved by the daemon against the directory it was started
from — pass absolute paths. A background tab may never produce frames (headless, virtual
displays): bring it to front first (`select_page({ pageId, bringToFront: true })`), or the
screenshot waits out the 60 s client timeout.
