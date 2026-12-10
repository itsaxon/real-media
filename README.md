# REAL MEDIA

REAL MEDIA is a dark, dot-printed image gallery and viewer with a local image-generation workbench. The gallery, prompts, viewer and legal pages are static files. The Generate page talks to a zero-dependency Node proxy that runs on your own machine: API keys stay in that proxy's process environment and never reach the browser.

## Run it

Requires Node.js 18 or newer. There are no packages to install:

```bash
npm start
# → http://127.0.0.1:4173
```

`npm run dev` runs the same server. The proxy listens on loopback only by default. To use another port or expose it to your LAN:

```bash
PORT=8080 npm start
HOST=0.0.0.0 npm start   # LAN: anyone who can reach the port can spend against your keys
```

Open **http://127.0.0.1:4173** through the server, not `file://`, so the API proxy, prompt translations and halftone worker can load. When `HOST=0.0.0.0` is used, set a session spend limit in Generate → Settings before sharing the address.

## API keys

Keys are read by the local proxy from environment variables. They are never sent to the browser, stored in `localStorage`, written to logs, or committed to the repository. Set them in the same shell or service environment that starts `serve.mjs`:

| Provider | Billing | Environment variable |
| --- | --- | --- |
| Volcengine Ark (火山方舟) | Pay-as-you-go | `ARK_API_KEY` |
| OpenAI (GPT Image) | Pay-as-you-go | `OPEN_AI_API_KEY` |

Windows PowerShell:

```powershell
$env:ARK_API_KEY = "your-key"
npm start
```

macOS / Linux:

```bash
export ARK_API_KEY=your-key
npm start
```

After changing an environment variable, restart the proxy — or use the key-status control in the Generate settings drawer to reload the provider list.

Custom OpenAI-compatible providers can still be loaded from `providers.local.json` (copy `providers.local.example.json`) for non-secret settings such as base URL, protocol and model list. The interface does not expose provider management. **Never put API keys in that file**; it only names the environment variable to read.

## How generation works

- The browser sends prompts and settings to `/api/*` on the local proxy.
- The proxy calls the selected provider with the key from its own environment, applies the session spend limit and concurrency/rate limits, and returns images and job status.
- Generated images, recent history and UI preferences stay in the browser. Nothing is uploaded to a REAL MEDIA server.
- Errors such as a missing key, rejected key, quota, content block, timeout, rate limit or spend limit are shown as plain messages in the output stage.

## Generate type scale

The Generate view uses exactly five font sizes, defined once in `styles.css` (`:root`, next to the other tokens) and consumed only by `.gen-*` rules. **Any new Generate text must take its size from these five tiers — never a bare pixel value.**

| Variable | Value | Used for |
| --- | --- | --- |
| `--gen-fs-micro` | `10px` | Tiny mono annotations: cell numbers, units, status-row keys, labels |
| `--gen-fs-ui` | `11px` | Regular UI: chip buttons, parameter values, job capsules, drawer labels |
| `--gen-fs-strong` | `12px` | The few emphasized values: money, sizes, model names, lightbox metadata values |
| `--gen-fs-body` | `15px` | Prompt body and multiline inputs |
| `--gen-fs-time` | `18px` | Elapsed-time numerals inside cells |

Rules:

1. Inside the Generate view only these five tiers may appear — no stray 8/8.5/9/9.5/10.5/11.5/12.5/13/14px values.
2. The two bottom rows (tool row, parameter row, status row, job capsules) never exceed `--gen-fs-strong`; anything ≥13px lives only in the prompt body, the elapsed-time numerals and large image-layer titles.
3. Text sharing a row shares a size unless there is an explicit label/value hierarchy: labels take `--gen-fs-micro`, values take `--gen-fs-ui`, and money/sizes/model names may take `--gen-fs-strong`.
4. Line heights stay around 1.2–1.4 of the font size; compact single-line mono text uses `/1`.

Registered bases and exceptions:

- `.gen-view` and `.gen-confirm` set `font-size: var(--gen-fs-ui); line-height: 1.3` as the inheritance base, so unstyled containers never fall back to the 14px body default.
- The delete confirmation registers `.gen-confirm__title` at `--gen-fs-ui` and `.gen-confirm__text` at `--gen-fs-strong`.
- Icon-like glyphs stay on the scale: `+/−` (`.gen-count__btn`) uses `--gen-fs-strong`, the cell `✕` (`.gen-cell__cancel`) uses `--gen-fs-ui`, and the capsule `✕` drops to `--gen-fs-micro` inside its 16px button.
- `.gen-cell__error-detail` carries `!important` because `generate.js` sets an inline 9px on that `<small>`; the scale wins without touching the script.
- Narrow screens (≤600px) adjust spacing only — the type scale never shrinks there; the job row stays hidden at that width by the existing mobile design.

Reproduce the computed-size assertions (headless, synthetic jobs, no real generation):

```bash
PORT=4198 node tmp/verify/server-fake-running.mjs   # test-only server wrapper
node tmp/verify/type-scale.mjs --port 4198          # five-tier assertions at 1280×800 and 390×844
```

## Features

| Area | Details |
| --- | --- |
| **Home** | Canvas wordmark "REAL MEDIA" set in halftone dots with cursor repulsion; three dotted "windows" with live reel and render-console previews; hover glints around each dotted frame; staggered fade-in. |
| **Gallery** | 25 works (27 renders) at their original aspect ratios; a work can hold several renders of the same prompt in its `shots` array and still takes one card. Masonry / justified-row layouts, three densities, category filters with animated segmented pills, reveal-from-dot-screen entrance, lazy loading, copy-prompt interaction, and back-to-top. |
| **Viewer** | Shared-element FLIP zoom, previous/next navigation, wheel zoom about the cursor over the stage (drag to pan, double-click to fit again), dot-print work number over a ruler, model/size metadata, reference-image swap and download, folding prompt sections, copy and "Generate now", keyboard and touch navigation. A work with more than one render gets a contact sheet of thumbnails, a `1 / 2` counter and up/down switching (arrow buttons or `↑`/`↓`) without leaving the panel. |
| **Language** | English, Japanese and Chinese, with an animated globe, sliding names, dotted underline, and a page-wide scramble wave on switch. |
| **Age gate** | NSFW category confirmation with a censor-band wipe, dotted R18 mark, red status light, keyboard trapping, and a remembered choice in `localStorage`. |
| **Generate** | Model selector with uppercase model names; prompt, negative prompt, ratio, tier, pixel size and count controls; per-size cost and session spend limit; idle / running / done / error output states; local history; settings drawer; keyboard shortcuts. |
| **Legal** | Trilingual terms and policies with a sticky contents list and active-section marker. |
| **Transitions** | Radial dot wipe from the click origin; view state is routed through the hash so refresh and back/forward work. |
| **Accessibility** | Canvas and CSS motion honor `prefers-reduced-motion`; controls keep visible focus states and labelled dialogs. |

## Notes

- **Typography**: Inter and IBM Plex Mono are served locally from `assets/fonts/`. No font requests leave the browser.
- **Media**: `media/prompt/images/` keeps the originals untouched. `media/prompt/thumbs/` holds derived WebP copies for the grid: `md` at a 960 px long edge and `sm/` at 480 px. Cards use `srcset`/`sizes`; the viewer and `shots` use the original files.
- **Local proxy**: `serve.mjs` handles static files and `/api/*`; `server/` contains the provider adapters, job polling, spend guard and error mapping. It uses Node built-ins only.
- **Keys**: Only `process.env` is read. `providers.local.json` contains non-secret provider configuration and is gitignored along with the runtime config.
- **Privacy**: No analytics or beacons are loaded. `localStorage` stores language, layout, density, age confirmation and Generate preferences; generated history is kept in IndexedDB in the browser.
- **Age-gated content**: One NSFW entry is replaced by a neutral red halftone placeholder with the same dimensions and category count. The age-gate interaction itself is fully implemented.
- **No tracking**: There is no cookie, ad tracker or analytics service. Outside the local proxy and the provider you choose, the page sends nothing to third parties.

## Performance

Cold-load numbers at 1440×900 from `node tools/perf/measure.mjs` (headless Chrome, HTTP cache cleared before every scenario). Raw runs are in `tmp/perf/baseline.json` and `tmp/perf/after.json`.

| Metric | Before | After | Change |
| --- | ---: | ---: | ---: |
| Home requests | 22 | 17 | 1.3× fewer |
| Home transfer | 7.39 MB | 349 kB | 21.7× less |
| Gallery requests | 36 | 33 | 1.1× fewer |
| Gallery transfer | 19.60 MB | 774 kB | 25.9× less |
| Gallery first-screen images decoded | 2.14 s | 2.08 s | unchanged (intro wait dominates) |
| DOMContentLoaded / load (gallery) | 90 / 99 ms | 90 / 101 ms | unchanged |
| LCP (gallery) | 296 ms | 288 ms | unchanged |
| Detail stage visible | 42 ms | 41 ms | unchanged |
| Detail original on `#v-img` | 47 ms | 952 ms | see note |
| Generate view visible | 660 ms | 648 ms | unchanged (620 ms wipe) |
| Wordmark / gallery frames | 16.66 ms, 0 drops | 16.67 ms, 0–1 drops | 60 fps both |

The detail number moved because the baseline had already downloaded that work's 1.3 MB original for the home reel; the optimized page shows the card thumb at 41 ms and swaps the original after the existing 860 ms opening zoom (the local file transfer itself is ~5 ms). Generate is gated by the intentional 620 ms dot wipe; only its script transfer fell (156 kB → 37 kB).

**First-screen budget.** Home is ~349 kB and makes no gallery-image request: only four `sm` copies feed the Prompt window's dot preview. The gallery is ~774 kB.

**Image strategy.** Originals are untouched. `python tools/perf/make-thumbs.py` (Pillow is needed only to rebuild) writes `media/prompt/thumbs/<name>.webp` (960 px long edge) and `.../sm/<name>.webp` (480 px), WebP quality 82. `works.js` points `thumb` at the md file and keeps `image` as the original; `app.js` builds `srcset` from the real widths (≈270w / ≈540w for 9:16), sets `sizes` from the laid-out card, marks the first eight cards `fetchpriority="high"` and leaves the rest `loading="lazy"`. Card URLs are only assigned once the Prompt view is visible, so the hidden gallery cannot fetch anything on Home. The viewer and `shots` still use originals.

**Cache and compression.** `serve.mjs` serves Brotli/gzip for HTML/CSS/JS/JSON/SVG (quality 6, cached in memory after the first hit), adds an ETag and answers `If-None-Match` with 304. HTML is `no-cache`; unfingerprinted assets get `no-store`; only a name with a content fingerprint gets `max-age=31536000, immutable`. When serving HTML it appends each local script/stylesheet's mtime as `?v=`, so an edited file is requested under a new URL instead of a cached one. Images and woff2 files are not recompressed. GitHub Pages controls its own headers, so the portable gain is the 16.8× smaller image set (25 originals: 21.75 MB; all derived md + sm: 1.29 MB), not the local cache policy.

**Animation.** Each dot canvas reads its colour once per build instead of every frame, frames stop when their view is hidden (rAF pauses natively in a hidden tab), and the halftone worker waits for the `<img>` decode before its `force-cache` fetch so the same file is not downloaded twice. Home reel previews load on `prime()`/hover, not at page load.

Reproduce:

```bash
node tools/perf/measure.mjs --out tmp/perf/after.json --label after   # needs PORT=4198 server
node tools/perf/regress.mjs --port 4198                              # functional assertions
python tools/perf/make-thumbs.py                                     # rebuild derived images
```

## Structure

```
real-media/
├── index.html                   # app shell with all views
├── legal.html                   # trilingual terms and policies
├── styles.css                   # design system, responsive layout, transitions
├── fonts.css                    # local @font-face declarations
├── app.js                       # gallery, canvas type, halftone, viewer, routing
├── generate.js                  # Generate workbench controller
├── works.js                     # localized works (paths, prompts, renders)
├── data.js                      # site copy
├── i18n.js                      # EN / JA / ZH interface dictionary
├── prompts/                     # EN + JA prompt translations (lazy loaded)
├── media/prompt/images/         # five original JPEGs (1–5) plus 22 normalized work-NN.jpg renders, served as-is
├── media/prompt/thumbs/         # derived WebP grid copies: md at 960 px, sm/ at 480 px long edge
├── tools/perf/                  # thumbnail builder, cold-load benchmark, functional regression
├── assets/fonts/                # local woff2 files
├── serve.mjs                    # static server + local /api proxy
├── server/                      # provider adapters, jobs, spend and rate limits
├── server/adapters/             # Ark and OpenAI-compatible protocols
├── providers.local.example.json # non-secret custom provider example
└── providers.local.json         # optional local config; gitignored, never keys
```

## Browser support

Built and tested in current Chromium (Chrome/Edge), and uses features supported by current Firefox and Safari: Canvas 2D, Web Animations API, `ResizeObserver`, `IntersectionObserver`, `:has()`, container queries, CSS `clamp()`, `backdrop-filter`, `mask-image` and IndexedDB. Halftone generation degrades to a plain photo when workers or OffscreenCanvas are unavailable.

## License

The source code and configuration are licensed under Apache-2.0; see [LICENSE](LICENSE). Gallery images, prompts, and other third-party content are excluded from that license and remain the property of their respective rights holders; see [NOTICE](NOTICE). Confirm the necessary permissions before redistributing that content.

---

## 中文说明

**REAL MEDIA** 是一个采用点阵视觉语言的图库与图片查看器，并带有一个本机运行的生图工作台。图库、提示词、查看器与条款页都是静态文件；Generate 页面通过本机零依赖 Node 代理请求图片模型，API Key 只存在于代理进程的环境变量里，不会进入浏览器。

**运行**（需要 Node.js 18+，无需安装依赖）：

```bash
npm start
# → http://127.0.0.1:4173
```

默认只监听本机。换端口用 `PORT=8080 npm start`；要让局域网访问，用 `HOST=0.0.0.0 npm start`，并先在 Generate 的设置里设好本次会话的消费上限，因为能访问该端口的人都可以消耗你的额度。请通过服务器打开，不要直接双击 `index.html`，否则 API 代理、语言文件和 halftone Worker 无法正常加载。

**环境变量**（在启动 `serve.mjs` 的同一个终端或服务环境里设置）：

| 提供商 | 计费 | 环境变量 |
| --- | --- | --- |
| 火山方舟 | 按量付费 | `ARK_API_KEY` |
| OpenAI（GPT Image） | 按量付费 | `OPEN_AI_API_KEY` |

PowerShell：

```powershell
$env:ARK_API_KEY = "你的 key"
npm start
```

macOS / Linux：

```bash
export ARK_API_KEY=你的key
npm start
```

修改环境变量后重启代理，或在 Generate 设置的 key 状态处重新检测。自定义 OpenAI 兼容提供商仍可通过 `providers.local.json`（可从 `providers.local.example.json` 复制）在服务端加载，只放 base URL、协议、模型列表等非密钥配置；界面不提供提供商管理入口。**绝不要写入 API Key**。

**说明**：生图请求走本机 `/api/*` 代理，密钥不会下发到浏览器、不会写日志、不会入库；生成记录和界面偏好只留在浏览器。页面没有推荐卡片或联盟佣金链接；字体与图片均已本地化，也没有统计、Cookie 或广告追踪。

代码与配置使用 Apache-2.0 许可；图库图片、提示词及其他第三方内容不在该许可范围内，版权归各自权利人所有，再发布前请确认相应授权。