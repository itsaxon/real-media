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

## Features

| Area | Details |
| --- | --- |
| **Home** | Canvas wordmark "REAL MEDIA" set in halftone dots with cursor repulsion; three dotted "windows" with live reel and render-console previews; hover glints around each dotted frame; staggered fade-in. |
| **Gallery** | 25 works (27 renders) at their original aspect ratios; a work can hold several renders of the same prompt in its `shots` array and still takes one card. Masonry / justified-row layouts, three densities, category filters with animated segmented pills, reveal-from-dot-screen entrance, lazy loading, copy-prompt interaction, and back-to-top. |
| **Viewer** | Shared-element FLIP zoom, previous/next navigation, dot-print work number over a ruler, model/size metadata, reference-image swap and download, folding prompt sections, copy and "Generate now", keyboard and touch navigation. A work with more than one render gets a contact sheet of thumbnails, a `1 / 2` counter and up/down switching (arrow buttons or `↑`/`↓`) without leaving the panel. |
| **Language** | English, Japanese and Chinese, with an animated globe, sliding names, dotted underline, and a page-wide scramble wave on switch. |
| **Age gate** | NSFW category confirmation with a censor-band wipe, dotted R18 mark, red status light, keyboard trapping, and a remembered choice in `localStorage`. |
| **Generate** | Model selector with uppercase model names; prompt, negative prompt, ratio, tier, pixel size and count controls; per-size cost and session spend limit; idle / running / done / error output states; local history; settings drawer; keyboard shortcuts. |
| **Legal** | Trilingual terms and policies with a sticky contents list and active-section marker. |
| **Transitions** | Radial dot wipe from the click origin; view state is routed through the hash so refresh and back/forward work. |
| **Accessibility** | Canvas and CSS motion honor `prefers-reduced-motion`; controls keep visible focus states and labelled dialogs. |

## Notes

- **Typography**: Inter and IBM Plex Mono are served locally from `assets/fonts/`. No font requests leave the browser.
- **Media**: Gallery images are stored locally as original JPEGs served as-is, so the gallery runs offline and keeps every work's original aspect ratio and resolution.
- **Local proxy**: `serve.mjs` handles static files and `/api/*`; `server/` contains the provider adapters, job polling, spend guard and error mapping. It uses Node built-ins only.
- **Keys**: Only `process.env` is read. `providers.local.json` contains non-secret provider configuration and is gitignored along with the runtime config.
- **Privacy**: No analytics or beacons are loaded. `localStorage` stores language, layout, density, age confirmation and Generate preferences; generated history is kept in IndexedDB in the browser.
- **Age-gated content**: One NSFW entry is replaced by a neutral red halftone placeholder with the same dimensions and category count. The age-gate interaction itself is fully implemented.
- **No tracking**: There is no cookie, ad tracker or analytics service. Outside the local proxy and the provider you choose, the page sends nothing to third parties.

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
├── media/prompt/images/         # five original JPEGs (1–5) plus 22 normalized work-NN.jpg renders, served as-is; 25 works hold 27 renders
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