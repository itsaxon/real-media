# REAL MEDIA

REAL MEDIA is a fully client-side image gallery and viewer: a dark, dot-printed visual language, canvas-driven wordmarks, prompt browsing, and trilingual legal pages. Everything runs in the browser from static files and local data, with no application backend.

## Run it

Requires Node.js 18 or newer. There are no packages to install:

```bash
npm start
# → http://127.0.0.1:4173
```

Alternatively, serve this folder with any static file server:

```bash
python -m http.server 4173
```

Open **http://127.0.0.1:4173**. Use a server rather than `file://` so the prompt translations and halftone worker can be fetched.

## Features

| Area | Details |
| --- | --- |
| **Home** | Canvas wordmark "REAL MEDIA" set in halftone dots with cursor repulsion; three dotted "windows" with live reel and render-console previews; hover glints around each dotted frame; staggered fade-in. |
| **Gallery** | 189 works at their original aspect ratios, masonry / justified-row layouts, three densities, category filters with animated segmented pills, reveal-from-dot-screen entrance, lazy loading, copy-prompt interaction, and back-to-top. |
| **Viewer** | Shared-element FLIP zoom, sequential previous/next navigation, dot-print work number over a ruler, model/size metadata, reference-image swap and download, folding prompt sections, copy and "Generate now", keyboard and touch navigation. |
| **Language** | English, Japanese and Chinese, with an animated globe, sliding names, dotted underline, and a page-wide scramble wave on switch. |
| **Age gate** | NSFW category confirmation with a censor-band wipe, dotted R18 mark, red status light, keyboard trapping, and a remembered choice in `localStorage`. |
| **Generate** | Studio chooser with a rolling price board, split-flap number flicker, affiliate cards, and a closed studio window. |
| **Legal** | Trilingual terms and policies with a sticky contents list and active-section marker. |
| **Transitions** | Radial dot wipe from the click origin; view state is routed through the hash so refresh and back/forward work. |
| **Accessibility** | Canvas and CSS motion honor `prefers-reduced-motion`. |

## Notes

- **Typography**: Inter and IBM Plex Mono are served locally from `assets/fonts/` at the same weights and metrics used by the design. No font requests leave the browser.
- **Media**: Gallery images are stored locally as optimized WebP originals and JPEG thumbnails, so the site runs offline and keeps every work's original aspect ratio.
- **Studio**: The in-house generator is not open yet, so the studio window shows a red light and `SOON`, and `#studio` resolves to the Generate chooser. The hidden markup is kept for completeness; no server calls are made.
- **Age-gated content**: One NSFW entry is replaced by a neutral red halftone placeholder with the same dimensions and category count. The age-gate interaction itself is fully implemented.
- **Privacy**: The legal page is included in all three languages and describes this static, no-tracking build.
- **No tracking**: No analytics or beacons are loaded. `localStorage` is used only for language, layout, density and age confirmation.

## Structure

```
real-media/
├── index.html            # app shell with all views
├── legal.html            # trilingual terms and policies
├── styles.css            # design system, responsive layout, transitions
├── fonts.css             # local @font-face declarations
├── app.js                # gallery, canvas type, halftone, viewer, routing
├── works.js              # localized works (paths and prompts)
├── data.js               # site copy, partner links, price board
├── i18n.js               # EN / JA / ZH interface dictionary
├── prompts/              # EN + JA prompt translations (lazy loaded)
├── media/
│   ├── full/             # viewer images (WebP)
│   ├── thumb/            # grid thumbnails (JPEG)
│   └── refs/             # reference images for selected works
├── assets/fonts/         # local woff2 files
└── serve.mjs             # zero-dependency static server
```

## Browser support

Built and tested in current Chromium (Chrome/Edge), and uses features supported by current Firefox and Safari: Canvas 2D, Web Animations API, `ResizeObserver`, `IntersectionObserver`, `:has()`, container queries, CSS `clamp()`, `backdrop-filter` and `mask-image`. Halftone generation degrades to a plain photo when workers or OffscreenCanvas are unavailable.

## License

The source code and configuration are licensed under Apache-2.0; see [LICENSE](LICENSE). Gallery images, prompts, and other third-party content are excluded from that license and remain the property of their respective rights holders; see [NOTICE](NOTICE). Confirm the necessary permissions before redistributing that content.

---

## 中文说明

**REAL MEDIA** 是一个完全运行在浏览器里的静态图库与图片查看器，采用点阵视觉语言，包含提示词浏览和三语条款页面。没有应用后端，也不加载统计或第三方资源请求。

**运行**（需要 Node.js 18+，无需安装依赖）：

```bash
npm start
```

然后打开 <http://127.0.0.1:4173>。也可以用任意静态服务器，例如 `python -m http.server 4173`。请通过服务器打开，不要直接双击 `index.html`，这样语言文件和 halftone Worker 才能正常加载。

**包含内容**：点阵 Canvas 字标、首页三个窗口与滚动/悬停动效、瀑布流与横排布局、三档尺寸、分类切换、点阵显影入场、卡片悬停与复制反馈、图片详情 FLIP 缩放、左右切换、参考图切换、提示词折叠、三语切换与文字重排波动、页面点阵擦除转场、R18 年龄确认、Generate 价格翻牌、条款页等。字体与图片均已本地化。

**说明**：内置生图 Studio 目前尚未开放，卡片显示 `SOON`；唯一的 NSFW 作品以同尺寸的中性红色半调占位图代替，不包含成人图像，年龄确认动效完整保留。

代码与配置使用 Apache-2.0 许可；图库图片、提示词及其他第三方内容不在该许可范围内，版权归各自权利人所有，再发布前请确认相应授权。
