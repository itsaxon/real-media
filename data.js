/*
 * 站点信息在这个文件里，改完刷新页面即可。
 *
 * 作品列表在 works.js，由 tools/import_export.py 从 gallery-export.zip 生成，不要手改。
 * 每一项可用字段：
 *   id        链接里的编号，分享链接形如 index.html#001
 *   title     标题
 *   image     原图路径；thumb 缩略图路径（网格用缩略图、详情用原图）
 *   width / height  原图像素尺寸
 *   prompt    提示词（点击复制的内容）；negative 反向提示词（可选）
 *   tags      分类，会自动生成顶部筛选
 *   params    任意参数，按键值显示在详情里，如 { Model: "..." }
 *   date      日期；post 原帖链接
 *   slot      空位预览（如 "16:9"），只占位置、不可点开，以后换成真图即可
 */
window.GALLERY = {
  site: {
    name: "REAL MEDIA",
    handle: "@REALMEDIA",
    x: "https://x.com/REALMEDIA",
    tagline: "Images, and the words that made them.",
    intro: "Every piece here ships with its full prompt. Hit copy, paste it into your generator, and make it yours.",
  },

  works: window.GALLERY_WORKS || [],
};
