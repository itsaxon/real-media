(() => {
  'use strict';

  /* Interface text in English, Japanese and Chinese. Titles set in dots, section names, model names,
   * work titles and prompts stay as they are. Each entry is [en, ja, zh]; {name} is filled from vars or
   * from the values passed to t(). Elements carry data-i18n="key" (inner HTML) and
   * data-i18n-attr="attr:key,attr:key". Anything drawn by script listens for the realmedia:lang event. */
  const D = {
    // home
    index: ['Index', 'トップ', '首页'],
    live: ['Live', '公開中', '开放中'],
    soon: ['Soon', '準備中', '筹备中'],
    section: ['Section', 'セクション', '版块'],
    enter: ['Enter', '開く', '进入'],
    status: ['Status', '状態', '状态'],
    works: ['{count} works', '{count} 作品', '{count} 件作品'],
    worksUnit: ['works', '作品', '件作品'],
    worksGo: ['{count} works <i>→</i>', '{count} 作品を見る <i>→</i>', '查看 {count} 件作品 <i>→</i>'],
    promptDesc: ['Images with their full prompts. Copy one, paste it into your generator.',
      '画像と、それを作ったプロンプトのすべて。コピーして、お使いの生成ツールに貼り付けるだけ。',
      '每张图都附完整提示词。复制下来，粘贴到你的生图工具里。'],
    promptEntry: ['Prompt entry', 'プロンプト入力', '提示词录入'],
    promptEntryDesc: ['Paste raw text for a work, format it, then save it to this machine.',
      '作品のいずれかに生テキストを貼り、整形してからこの端末に保存します。',
      '把原始文本粘贴到某件作品，格式化后保存到本机。'],
    promptEntryHint: ['Format only changes labels, order, spacing and Markdown marks. The body text is not rewritten.',
      '整形はラベル・順序・余白・Markdown記号だけを整えます。本文は書き換えません。',
      '格式化只调整标签、顺序、空白和 Markdown 标记，不改写正文。'],
    promptEntryUnavailable: ['The local prompt entry is closed.', 'ローカルプロンプト入力は閉じています。', '本地提示词录入已关闭。'],
    promptEntryFormat: ['Format', '整形', '格式化'],
    promptEntrySave: ['Save', '保存', '保存'],
    promptEntryClear: ['Clear', 'クリア', '清空'],
    promptEntrySaved: ['Saved.', '保存しました。', '已保存。'],
    promptEntrySaveFailed: ['Could not save.', '保存できませんでした。', '保存失败。'],
    promptEntryCleared: ['Cleared.', 'クリアしました。', '已清空。'],
    promptEntryFormatted: ['Formatted. Review it, then save.', '整形しました。確認して保存してください。', '已格式化，请确认后保存。'],
    promptEntryTooLong: ['Too long — 8000 characters max.', '長すぎます — 最大8000文字です。', '内容过长 — 最多 8000 字符。'],
    promptEntryPlaceholder: ['Paste the raw prompt here…', '生のプロンプトをここに貼り付け…', '把原始提示词粘贴到这里…'],
    promptEntryNoLocal: ['Not entered — the work page uses the works.js prompt.', '未入力 — 作品ページは works.js のプロンプトを使います。', '未录入 — 作品页使用 works.js 的提示词。'],
    promptEmpty: ['No prompt has been entered for this work yet.', 'この作品のプロンプトはまだ入力されていません。', '这件作品还没有录入提示词。'],
    twoWays: ['Your key', '自分のキー', '自带 Key'],
    twoWaysGo: ['Your key <i>→</i>', '自分のキー <i>→</i>', '自带 Key <i>→</i>'],
    genDesc: ['Make images with closed models, using your own API key.',
      'クローズドモデルで画像を生成。自分の API キーで。',
      '用闭源模型生图，用自己的 API Key。'],
    genLocalOnly: ['Local only', 'ローカルのみ', '仅本机可用'],
    genLocalOnlyGo: ['Run locally <i>→</i>', 'ローカルで実行 <i>→</i>', '需在本机运行 <i>→</i>'],
    empty: ['Empty', '空き', '空'],
    otherDesc: ['Notes, experiments and everything else.', 'メモ、実験、そのほかいろいろ。', '笔记、实验，以及其他一切。'],
    inPrepGo: ['In preparation <i>→</i>', '準備中 <i>→</i>', '筹备中 <i>→</i>'],

    // prompt
    masonry: ['Masonry', 'メイソンリー', '瀑布流'],
    rows: ['Rows', '行', '横排'],
    layoutAria: ['{name} layout', 'レイアウト：{name}', '{name}布局'],
    small: ['Small', '小', '小'],
    medium: ['Medium', '中', '中'],
    large: ['Large', '大', '大'],
    sizeAria: ['{name} size', 'サイズ：{name}', '{name}尺寸'],
    category: ['Category', 'カテゴリー', '分类'],
    catAll: ['All', 'すべて', '全部'],
    catPortrait: ['Portrait', 'ポートレート', '人像'],
    catAnime: ['Anime', 'アニメ', '动漫'],
    catPoster: ['Poster', 'ポスター', '海报'],
    catNsfw: ['NSFW', 'NSFW', 'NSFW'],
    catFeian: ['Outtakes', 'ボツ案', '废案'],
    ageTitle: ['Adults only', '成人向け', '仅限成年人'],
    ageText: ['This category contains sexually suggestive images. Please confirm you are 18 or older to continue.', 'このカテゴリーには性的な表現を含む画像があります。18歳以上の方のみご覧いただけます。', '此分类包含性感、成人向的图片，仅限年满 18 岁的用户查看。'],
    ageYes: ['I am 18 or older', '18歳以上です', '我已满 18 岁'],
    ageNo: ['Go back', '戻る', '返回'],
    catAria: ['{name}, {count} works', '{name}、{count} 作品', '{name}，{count} 件作品'],
    foot: ['© {year} {site} / All images AI-generated', '© {year} {site} / 画像はすべて AI 生成', '© {year} {site} / 所有图片均由 AI 生成'],
    follow: ['Follow {handle} on X ↗', 'X で {handle} をフォロー ↗', '在 X 上关注 {handle} ↗'],
    legal: ['Terms &amp; Privacy', '規約・プライバシー', '条款与隐私'],
    'tag.Portrait': ['Portrait', 'ポートレート', '人像'],
    'tag.AI Art': ['AI Art', 'AI アート', 'AI 艺术'],
    copy: ['Copy', 'コピー', '复制'],
    copied: ['Copied', 'コピー済み', '已复制'],
    copyPrompt: ['Copy prompt', 'プロンプトをコピー', '复制提示词'],
    showPrompt: ['Show prompt', 'プロンプトを表示', '显示提示词'],
    hidePrompt: ['Hide prompt', 'プロンプトを隠す', '收起提示词'],
    copyPromptOf: ['Copy prompt of {title}', '{title} のプロンプトをコピー', '复制 {title} 的提示词'],
    copyNeg: ['Copy negative prompt', 'ネガティブプロンプトをコピー', '复制反向提示词'],
    openWork: ['Open No.{no} {title}', 'No.{no} {title} を開く', '打开 No.{no} {title}'],
    negative: ['Negative', 'ネガティブ', '反向提示词'],
    copyLink: ['Copy link', 'リンクをコピー', '复制链接'],
    useIt: ['Generate with it →', 'このプロンプトで生成 →', '用它生成 →'],
    genNow: ['Generate now', '今すぐ生成', '现在生成'],
    keysLine: ['<kbd>←</kbd><kbd>→</kbd> BROWSE / <kbd>C</kbd> COPY / <kbd>ESC</kbd> CLOSE',
      '<kbd>←</kbd><kbd>→</kbd> 移動 // <kbd>C</kbd> コピー // <kbd>ESC</kbd> 閉じる',
      '<kbd>←</kbd><kbd>→</kbd> 切换 // <kbd>C</kbd> 复制 // <kbd>ESC</kbd> 关闭'],
    prev: ['Previous', '前へ', '上一张'],
    next: ['Next', '次へ', '下一张'],
    // renders of one prompt (works.js shots): counter, thumbnails and up/down switching
    shotLabel: ['Render {n} of {total}', 'レンダー {n} / {total}', '第 {n} 张 / 共 {total} 张'],
    shotPrev: ['Previous render', '前のレンダー', '上一张渲染'],
    shotNext: ['Next render', '次のレンダー', '下一张渲染'],
    shotView: ['View render {n}', 'レンダー {n} を表示', '查看第 {n} 张'],
    shotGroup: ['Renders', 'レンダー', '渲染'],
    backToTop: ['Back to top', 'トップへ戻る', '回到顶部'],
    close: ['Close', '閉じる', '关闭'],
    'meta.Date': ['Date', '日付', '日期'],
    'meta.Model': ['Model', 'モデル', '模型'],
    promptCopied: ['Prompt copied', 'プロンプトをコピーしました', '已复制提示词'],
    negCopied: ['Negative prompt copied', 'ネガティブプロンプトをコピーしました', '已复制反向提示词'],
    linkCopied: ['Link copied', 'リンクをコピーしました', '已复制链接'],
    copyFailed: ['Copy failed — select the text and copy it manually', 'コピーできませんでした。テキストを選択して手動でコピーしてください', '复制失败，请选中文字手动复制'],

    // generate
    apiKey: ['API key', 'API キー', 'API Key'],
    back: ['Back', '戻る', '返回'],

    // generate workbench
    genSettings: ['Settings', '設定', '设置'],
    genKeyOn: ['Key detected', 'キー検出済み', '已检测到 Key'],
    genKeyOff: ['Key missing', 'キー未設定', '未检测到 Key'],
    genNew: ['New', '新規', '新建'],
    genComposerAria: ['Prompt composer', 'プロンプト入力', '提示词输入'],
    genJobs: ['Jobs', '生成状況', '生成任务'],
    genSheet: ['Contact sheet', 'コンタクトシート', '印相纸'],
    genRefs: ['Refs', '参照', '引文'],
    genRefsAria: ['Site works', 'サイト作品', '站内作品'],
    genFill: ['Fill prompt', '入力欄へ', '填入提示词'],
    genLightbox: ['Lightbox', 'ライトボックス', '大图'],
    genStatusRun: ['RUN', '実行', '运行'],
    genStatusQueue: ['QUEUE', '待機', '排队'],
    genStatusSpend: ['SPEND', '使用', '花费'],
    genStatusKey: ['KEY', 'キー', '密钥'],
    genCompose: ['Compose', '作成', '创作'],
    genShortcut: ['⌘/Ctrl + Enter', '⌘/Ctrl + Enter', '⌘/Ctrl + Enter'],
    genModel: ['Model', 'モデル', '模型'],
    genSize: ['Size', 'サイズ', '尺寸'],
    genPrompt: ['Prompt', 'プロンプト', '提示词'],
    genPromptPh: ['Describe the image you want…', '画像の内容を書いてください…', '描述你想要的图片…'],
    genPaste: ['Paste', '貼り付け', '粘贴'],
    genClearPrompt: ['Clear', 'クリア', '清空'],
    genFromWork: ['From a work', '作品から', '从作品填入'],
    genNegative: ['Negative prompt', 'ネガティブプロンプト', '反向提示词'],
    genOptional: ['Optional', '任意', '可选'],
    genNegativePh: ['What to keep out', '避けたい要素', '不想出现的元素'],
    genAdvanced: ['Advanced', '詳細設定', '高级选项'],
    genRatio: ['Ratio', '比率', '比例'],
    genTier: ['Tier', '解像度', '档位'],
    genCount: ['Count', '枚数', '张数'],
    genCountMinus: ['One fewer', '1枚減らす', '减少一张'],
    genCountPlus: ['One more', '1枚増やす', '增加一张'],
    genCostUnit: ['Per image', '1枚あたり', '每张'],
    genCostTotal: ['Estimated total', '合計見込み', '预计合计'],
    genSubmit: ['Generate', '生成', '生成'],
    genCancel: ['Cancel', 'キャンセル', '取消'],
    genDelete: ['Delete', '削除', '删除'],
    genDeleteConfirm: ['Delete this render? This cannot be undone.', 'この生成画像を削除しますか？元に戻せません。', '删除这张生成图？无法撤销。'],
    genSync: ['Sync to Prompt', 'Promptへ同期', '同步到 Prompt'],
    genSyncing: ['Syncing…', '同期中…', '同步中'],
    genSynced: ['In gallery #{id}', 'ギャラリー #{id}', '已在画廊 #{id}'],
    genSyncDone: ['Synced as work {id} (local). Publish to go live.', '作品 {id} としてローカルに同期しました。公開すると反映されます。', '已同步为作品 {id}（本地）。线上需要发布后才会出现。'],
    genSyncHint: ['Local gallery — publish to go live', 'ローカル画廊 — 公開すると反映', '本地画廊 — 发布后才上线'],
    genSyncStale: ['Original expired — cannot sync', '元画像が期限切れのため同期できません', '原图已过期，无法同步'],
    genSyncFail: ['Sync failed', '同期に失敗しました', '同步失败'],
    genGripAria: ['Resize prompt area', 'プロンプト欄の高さを調整', '调整提示词区域高度'],
    genOutput: ['Output', '出力', '出图'],
    genIdle: ['Idle', '待機', '空闲'],
    genIdleHint: ['Write a prompt, set the size, then generate.', 'プロンプトを書いてサイズを選び、生成してください。', '写好提示词、选好尺寸，然后生成。'],
    genRunning: ['Running', '生成中', '生成中'],
    genRunningHint: ['Rendering takes a moment.', '生成には少し時間がかかります。', '生成需要一点时间。'],
    genProgress: ['Render progress', '生成の進行状況', '生成进度'],
    genDone: ['Done', '完了', '完成'],
    genFailed: ['Failed', '失敗', '失败'],
    genRetry: ['Retry', '再試行', '重试'],
    genImageAlt: ['Generated image', '生成された画像', '生成的图片'],
    genDownload: ['Download original', '元画像をダウンロード', '下载原图'],
    genCopyPrompt: ['Copy prompt', 'プロンプトをコピー', '复制提示词'],
    genAgain: ['Again', 'もう一度', '再来一张'],
    genTime: ['Time', '所要時間', '用时'],
    genCost: ['Cost', 'コスト', '费用'],
    genHistory: ['Recent', '最近の生成', '最近生成'],
    genHistoryHint: ['Kept in this browser', 'このブラウザに保存', '仅保存在本浏览器'],
    genClear: ['Clear', 'クリア', '清空'],
    genSpend: ['Spend', '使用額', '花费'],
    genSpendLimit: ['Session limit', 'セッション上限', '会话上限'],
    genSpendUsed: ['Spent this session', '今回の使用額', '本次已用'],
    genDrawerNote: ['Keys are read from the server environment and never shown here.',
      'キーはサーバーの環境変数から読み込まれ、ここには表示されません。',
      '密钥只从服务端环境变量读取，不会在这里显示。'],
    errKeyMissing: ['No API key found. Add the environment variable and restart the server.',
      'API キーが見つかりません。環境変数を設定してサーバーを再起動してください。',
      '没有找到 API Key。请设置环境变量并重启服务。'],
    errAuth: ['The key was rejected. Check it and try again.', 'キーが拒否されました。確認して再試行してください。', 'Key 被拒绝了，请检查后重试。'],
    errQuota: ['The account has no quota left.', 'アカウントの利用枠が残っていません。', '账户额度已用完。'],
    errBlocked: ['The model declined this prompt. Try rephrasing it.', 'モデルがこのプロンプトを拒否しました。表現を変えてお試しください。', '模型拒绝了这个提示词，换个说法试试。'],
    errTimeout: ['The provider timed out. Try again.', 'プロバイダーがタイムアウトしました。もう一度お試しください。', '提供商响应超时，请重试。'],
    errRate: ['Too many requests. Wait a moment, then try again.', 'リクエストが集中しています。少し待ってから再試行してください。', '请求太频繁，稍等片刻再试。'],
    errSpend: ['This session has reached its spend limit.', 'このセッションの利用上限に達しました。', '本次会话已达花费上限。'],
    errProvider: ['The provider returned an error. Try again.', 'プロバイダーでエラーが発生しました。もう一度お試しください。', '提供商返回错误，请重试。'],
    errBadRequest: ['The request was rejected. Check the settings and try again.', 'リクエストが拒否されました。設定を確認して再試行してください。', '请求被拒绝了，请检查设置后重试。'],

    // viewer reference + download labels
    ref: ['Reference', '参考画像', '参考图'],
    viewRef: ['View reference image', '参考画像を見る', '查看参考图'],
    download: ['Download', 'ダウンロード', '下载'],

    // generation failures; the server stores the English text, matched in failText()
    genFailedRefund: ['Generation failed. Points refunded.', '生成に失敗しました。ポイントは返還済みです。', '生成失败，点数已退回。'],
    failedShort: ['Failed. Points refunded.', '失敗しました。ポイントは返還済みです。', '失败，点数已退回。'],
    declined: ['The model declined this prompt. Points refunded.', 'モデルがこのプロンプトを拒否しました。ポイントは返還済みです。', '模型拒绝了这个提示词，点数已退回。'],
    overCap: ['This model is not available at this price right now. Points refunded. Try again later or pick another model.',
      'このモデルは現在この価格では利用できません。ポイントは返還済みです。時間をおくか、別のモデルをお試しください。',
      '这个模型目前无法按此价格使用，点数已退回。请稍后再试，或换一个模型。'],
    tempOff: ['Generation is temporarily unavailable. Points refunded.', '生成は一時的に利用できません。ポイントは返還済みです。', '生成暂时不可用，点数已退回。'],
    refundedSuffix: [' Points refunded.', ' ポイントは返還済みです。', ' 点数已退回。'],

    // server error codes (worker fail()); English keeps the server's own message
    'err.bad_email': ['', '正しいメールアドレスを入力してください。', '请输入有效的邮箱地址。'],
    'err.too_many_links': ['', 'ログインメールの送信回数が上限に達しました。1時間後にもう一度お試しください。', '登录邮件发送次数过多，请一小时后再试。'],
    'err.mail_failed': ['', 'メールを送信できませんでした。しばらくしてからもう一度お試しください。', '邮件发送失败，请稍后再试。'],
    'err.bad_token': ['', 'このログインリンクは無効、期限切れ、または使用済みです。', '这个登录链接无效、已过期或已被使用。'],
    'err.signed_out': ['', '先にログインしてください。', '请先登录。'],
    'err.empty_prompt': ['', '先にプロンプトを入力してください。', '请先写提示词。'],
    'err.long_prompt': ['', 'プロンプトは {n} 文字までです。', '提示词最多 {n} 个字符。'],
    'err.bad_spec': ['', 'このモデルはそのサイズに対応していません。', '这个模型不支持这个尺寸。'],
    'err.generation_off': ['', '生成機能はまだ準備できていません。', '生图功能尚未开通。'],
    'err.too_many_open': ['', '同時に生成できるのは {n} 枚までです。', '最多同时生成 {n} 张。'],
    'err.no_points': ['', 'ポイントが足りません。ポイントを購入してください。', '点数不足，请购买点数包。'],
    'err.payments_off': ['', '決済はまだ準備できていません。', '支付尚未开通。'],
    'err.stripe_error': ['', '決済サービスでエラーが発生しました。しばらくしてからもう一度お試しください。', '支付服务出错，请稍后再试。'],
    'err.offline': ['', '現在、生成ツールはオフラインです。', '生图服务暂时离线。'],

    // other
    inPrep: ['In preparation.', '準備中です。', '筹备中。'],
    comingSoon: ['Coming soon', '近日公開', '即将上线'],

    // the switch itself
    language: ['Language', '言語', '语言'],
  };

  const LANGS = ['en', 'ja', 'zh'];
  const HTML_LANG = { en: 'en', ja: 'ja', zh: 'zh-Hans' };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const saved = (() => { try { return JSON.parse(localStorage.getItem('realmedia.lang')); } catch (_) { return null; } })();
  const guess = (navigator.languages || [navigator.language || 'en']).map((l) => String(l).slice(0, 2).toLowerCase()).find((l) => LANGS.includes(l));
  let lang = LANGS.includes(saved) ? saved : guess || 'en';
  const vars = {};

  // {name} placeholders are escaped; the dictionary text itself may hold markup
  function t(key, v = {}) {
    const row = D[key];
    let s = row ? (row[LANGS.indexOf(lang)] || row[0]) : key;
    return s.replace(/\{(\w+)\}/g, (m, k) => (k in v ? esc(v[k]) : k in vars ? esc(vars[k]) : m));
  }
  // plain text for textContent, toasts and attributes
  const tx = (key, v) => {
    const el = document.createElement('i');
    el.innerHTML = t(key, v);
    return el.textContent;
  };
  const has = (key) => key in D;

  function apply(root = document) {
    document.documentElement.lang = HTML_LANG[lang];
    root.querySelectorAll('[data-i18n]').forEach((el) => {
      const html = t(el.dataset.i18n);
      if (el.innerHTML !== html) el.innerHTML = html;
    });
    root.querySelectorAll('[data-i18n-attr]').forEach((el) => {
      el.dataset.i18nAttr.split(',').forEach((pair) => {
        const [attr, key] = pair.split(':');
        el.setAttribute(attr, tx(key));
      });
    });
  }

  // server errors arrive with a code; generation failures arrive as the stored English sentence
  function errText(code, msg) {
    if (lang === 'en' || !has(`err.${code}`)) return msg;
    return tx(`err.${code}`, { n: (String(msg).match(/\d+/) || [''])[0] });
  }
  const FAIL = {
    'Generation failed. Points refunded.': 'genFailedRefund',
    'Failed. Points refunded.': 'failedShort',
    'The model declined this prompt. Points refunded.': 'declined',
    'This model is not available at this price right now. Points refunded. Try again later or pick another model.': 'overCap',
    'Generation is temporarily unavailable. Points refunded.': 'tempOff',
  };
  function failText(msg) {
    if (!msg) return tx('failedShort');
    if (FAIL[msg]) return tx(FAIL[msg]);
    const tail = ' Points refunded.';
    return msg.endsWith(tail) ? msg.slice(0, -tail.length) + tx('refundedSuffix') : msg;
  }

  window.REAL_MEDIA_I18N = {
    LANGS,
    get lang() { return lang; },
    vars,
    t, tx, has, apply, errText, failText,
    // the English tagline and intro live in data.js
    setEn(key, text) { if (D[key] && text) D[key][0] = text; },
    // swap the words; the switch in app.js wraps this in the transition
    set(next) {
      if (!LANGS.includes(next) || next === lang) return false;
      lang = next;
      try { localStorage.setItem('realmedia.lang', JSON.stringify(lang)); } catch (_) { /* private mode */ }
      apply();
      document.dispatchEvent(new CustomEvent('realmedia:lang', { detail: lang }));
      return true;
    },
  };
  document.documentElement.lang = HTML_LANG[lang];
})();
