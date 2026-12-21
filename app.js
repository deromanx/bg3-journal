/* ============================================================
   BG3 冒險日誌 v5 — 前端邏輯
   功能：日誌閱讀 / 統計儀表板 / 里程碑時間軸 / 本集戰報
   ============================================================ */

// ── 角色名稱對照（單一來源）────────────────────────────────
const CHAR_ROSTER = {
  '影心': '影心', '游尚傑': '影心', '影': '影心',
  '阿斯代倫': '阿斯代倫', '林昱宇': '阿斯代倫', '阿': '阿斯代倫',
  '曹': '曹', '曹祐誠': '曹',
  '卡拉克': '卡拉克', '丁丁': '卡拉克', '卡': '卡拉克',
  '貓咕咕': '貓咕咕', '昱如': '貓咕咕', '貓': '貓咕咕',
};
const CHAR_ORDER = [...new Set(Object.values(CHAR_ROSTER))];
const CHARS_SET  = new Set(CHAR_ORDER);

// ── 羅馬數字（故事章節）────────────────────────────────────
// 章名單一來源：sessions-meta 的 chapter（extract.py 產生的中文數字）。
// 故事集舊用羅馬數字且只到 XX、又按陣列位置編號，會與日誌集數錯開
const chapterOf = sid => sessions.find(s => s.id === sid)?.chapter || `第${sid}集`;

// ── 視圖 ID 清單（新增視圖時在此加入即可）────────────────────
const VIEW_IDS = ['welcome', 'session-view', 'hero-band',
  'characters-view', 'stats-view', 'milestones-view', 'story-view', 'quiz-view'];

let sessions      = [];
let milestones    = [];
let awards        = {};

// sessions 倒序（最新在前）記憶化：sessions 載入後固定，多處重用免重複 slice/reverse。
let _revSessions = null;
const reversedSessions = () => (_revSessions ||= sessions.slice().reverse());
let charStats     = { characters: [] };
let roastStats    = { matrix: [], highlights: [] };
let praiseStats   = { matrix: [], highlights: [] };
let ffStats       = { incidents: [], total: 0 };
let sessionStats  = {};   // 每集數據摘要（gen_session_stats.py）
let _ffFilter     = '全部';
let _ffSort       = 'desc';
let storyData     = { chapters: [] };
let currentId     = null;
let currentView   = 'journal';
let _ignoreHash   = false;
let _statsRendered = false;
let _milestonesRendered = false;
let _storyRendered = false;
const _viewScrollTop = {};
const _contentCache = {};
const _contentPromises = {};   // 同集內容的 in-flight fetch，避免重複請求
const _dataFailed = new Set();
let _shortReadTimer = null;

// ── 閱讀設定（字級與夜間模式，localStorage 持久化） ────────
const FONT_SIZES = ['m', 'l', 'xl'];
const FS_KEY = 'bg3:fontsize';
const NIGHT_KEY = 'bg3:night';
const LAST_READ_KEY = 'bg3:last-read';

function getFontSize() {
  try {
    const v = localStorage.getItem(FS_KEY);
    return FONT_SIZES.includes(v) ? v : 'm';
  } catch { return 'm'; }
}
function getNightMode() {
  try { return localStorage.getItem(NIGHT_KEY) === '1'; } catch { return false; }
}
function applyReadSettings() {
  const fs = getFontSize();
  const night = getNightMode();
  document.body.dataset.fontsize = fs;
  document.body.classList.toggle('night', night);
  const idx = FONT_SIZES.indexOf(fs);
  document.querySelectorAll('.rs-btn[data-rs="font-dec"]').forEach(b => { b.disabled = idx <= 0; });
  document.querySelectorAll('.rs-btn[data-rs="font-inc"]').forEach(b => { b.disabled = idx >= FONT_SIZES.length - 1; });
  document.querySelectorAll('.rs-btn[data-rs="night"]').forEach(b => {
    b.setAttribute('aria-pressed', night ? 'true' : 'false');
    b.classList.toggle('active', night);
  });
}
function stepFontSize(delta) {
  const idx = Math.min(Math.max(FONT_SIZES.indexOf(getFontSize()) + delta, 0), FONT_SIZES.length - 1);
  try { localStorage.setItem(FS_KEY, FONT_SIZES[idx]); } catch {}
  applyReadSettings();
}
function toggleNightMode() {
  const next = !getNightMode();
  try { localStorage.setItem(NIGHT_KEY, next ? '1' : '0'); } catch {}
  applyReadSettings();
}
function renderReadSettingsHtml() {
  const fs = getFontSize();
  const night = getNightMode();
  const idx = FONT_SIZES.indexOf(fs);
  return `<div class="read-settings" role="group" aria-label="閱讀設定">
    <button type="button" class="rs-btn" data-rs="font-dec" ${act('stepFontSize', -1)} aria-label="縮小字級" title="縮小字級"${idx <= 0 ? ' disabled' : ''}>A−</button>
    <button type="button" class="rs-btn" data-rs="font-inc" ${act('stepFontSize', 1)} aria-label="放大字級" title="放大字級"${idx >= FONT_SIZES.length - 1 ? ' disabled' : ''}>A＋</button>
    <button type="button" class="rs-btn${night ? ' active' : ''}" data-rs="night" ${act('toggleNightMode')} aria-pressed="${night ? 'true' : 'false'}" aria-label="夜間閱讀模式" title="夜間閱讀模式">☾</button>
  </div>`;
}

// ── Toast 簡短通知（無效 hash 等） ─────────────────────────
let _toastTimer = null;
function showToast(msg, ms = 3200) {
  let el = document.getElementById('app-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'app-toast';
    el.className = 'app-toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('visible');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => el.classList.remove('visible'), ms);
}

// ── 通用跳轉輔助：產生可鍵盤操作的 .xlink 按鈕 ──────────────
function xSessionBtn(sid, label, cls = '') {
  if (!sid) return esc(label || '');
  return `<button type="button" class="xlink${cls ? ' ' + cls : ''}" ${act('loadSession', +sid)} aria-label="前往第 ${+sid} 集">${esc(label)}</button>`;
}
function xCharBtn(char, label, cls = '') {
  const c = CHAR_ROSTER[char] || char;
  if (!c || !CHARS_SET.has(c)) return esc(label || char || '');
  return `<button type="button" class="xlink${cls ? ' ' + cls : ''}" ${act('openCharacter', c)} aria-label="查看${esc(c)}角色檔案">${esc(label || c)}</button>`;
}

// ── 資料載入（首屏只抓必要檔，其餘分頁切換時延遲載入）────────
// GitHub Pages 對 JSON 固定快取 10 分鐘；index.html 的 data-version 隨資料更新遞增
// （bump_versions.py），附在每個資料請求上，避免新版 app.js 讀到舊快取資料
const DATA_V = document.querySelector('meta[name="data-version"]')?.content || '0';
const dataUrl = path => `${path}?d=${DATA_V}`;
const DATA_SOURCES = {
  awards:      { url: 'data/awards.json',          fallback: {},
                 assign: d => { awards = d; } },
  milestones:  { url: 'data/milestones.json',      fallback: [],
                 assign: d => { milestones = d; } },
  charStats:   { url: 'data/character-stats.json', fallback: { characters: [] },
                 assign: d => { charStats = d; } },
  roastStats:  { url: 'data/roast-stats.json',     fallback: { matrix: [], highlights: [] },
                 assign: d => {
                   roastStats = d;
                   // 為每條語錄附加穩定 index，供 onclick 引用
                   (roastStats.quotes || roastStats.highlights || []).forEach((q, i) => { q._idx = i; });
                 } },
  praiseStats: { url: 'data/praise-stats.json',    fallback: { matrix: [], highlights: [] },
                 assign: d => {
                   praiseStats = d;
                   (praiseStats.quotes || []).forEach((q, i) => { q._pidx = i; });
                 } },
  sessionStats:{ url: 'data/session-stats.json',   fallback: {},
                 assign: d => { sessionStats = d; } },
  ffStats:     { url: 'data/ff-stats.json',        fallback: { incidents: [], total: 0 },
                 assign: d => { ffStats = d; } },
  // 故事只抓章節目錄；各章全文由 loadStoryChapter() 捲動接近時再抓
  storyData:   { url: 'data/story/index.json',     fallback: { chapters: [] },
                 assign: d => { storyData = d; } },
  quizBank:    { url: 'data/quiz/bank.json',       fallback: { questions: [] },
                 assign: d => { quizBank = d.questions || []; } },
};
const _dataPromises = {};

function loadData(...keys) {
  return Promise.all(keys.map(k => {
    if (!_dataPromises[k]) {
      const s = DATA_SOURCES[k];
      _dataPromises[k] = fetch(dataUrl(s.url))
        .then(r => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json();
        })
        .then(d => {
          _dataFailed.delete(k);
          s.assign(d);
          return d;
        })
        .catch(() => {
          // 失敗：套用 fallback 供本次渲染，但記錄失敗並清掉快取，讓下次呼叫能重試
          _dataFailed.add(k);
          s.assign(s.fallback);
          delete _dataPromises[k];
          return s.fallback;
        });
    }
    return _dataPromises[k];
  })).then(res => {
    res.failed = keys.filter(k => _dataFailed.has(k));
    return res;
  });
}

function renderViewError(container, label, retryAction, retryArgs = []) {
  if (!container) return;
  container.innerHTML = `<div class="view-error" role="alert">
    <p>無法載入${esc(label)}，請檢查網路連線後再試一次。</p>
    <button type="button" class="retry-btn" ${act(retryAction, ...retryArgs)}>重試</button>
  </div>`;
}
function renderViewLoading(container, label = '載入中…') {
  if (!container) return;
  container.innerHTML = `<div class="view-loading" role="status" aria-live="polite">✦ ${esc(label)} ✦</div>`;
}

// ── 首屏載入：側欄 + 本集戰報所需 ──────────────────────────
function initApp() {
  applyReadSettings();
  Promise.all([
    fetch(dataUrl('data/sessions-meta.json')).then(r => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    }),
    loadData('awards'),
  ])
  .then(([sessionsData]) => {
    sessions = sessionsData;
    _revSessions = null;   // 重設記憶化（防 sessions 再指派時殘留舊序）
    renderSidebar();
    updateNavProgress();
    updateWelcome();
    restoreFromHash();
  })
  .catch(() => {
    const list = document.getElementById('session-list');
    if (list) {
      list.innerHTML =
        '<li class="view-error" style="margin:12px 10px;padding:14px 12px;font-size:12px;text-align:center">' +
        '無法載入章節清單，請稍後重試。' +
        '<div style="margin-top:8px"><button type="button" class="retry-btn" data-act="initApp">重試</button></div></li>';
    }
  });
}
initApp();

// ── Hash 路由 ──────────────────────────────────────────────
function _setHash(h) {
  if (location.hash === h) return;
  _ignoreHash = true;
  location.hash = h;
}

const ALL_VIEWS = ['journal', 'characters', 'stats', 'milestones', 'story', 'quiz'];

// ── 分頁標題（隨章節/視圖更新，利於多分頁辨識與書籤） ──────
const BASE_TITLE = '前進柏德之門 — 冒險日誌';
const VIEW_TITLES = { characters: '冒險隊伍', stats: '統計', milestones: '里程碑', story: '瓦羅的故事集', quiz: '週測' };
function updateTitle(prefix) {
  document.title = prefix ? `${prefix}｜前進柏德之門` : BASE_TITLE;
}

// 封面橫幅：雙門檻（>90 收合、<20 展開）避免邊界抖動，並用 rAF 節流
function initHeroCompact() {
  let pending = false;
  let lastTarget = null;
  document.addEventListener('scroll', e => {
    const t = e.target;
    if (!(t instanceof Element) || !(t.id === 'session-view' || t.classList.contains('content-scroll'))) return;
    lastTarget = t;
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      if (!lastTarget) return;
      const y = lastTarget.scrollTop;
      if (y > 90) document.body.classList.add('hb-compact');
      else if (y < 20) document.body.classList.remove('hb-compact');
    });
  }, { capture: true, passive: true });
}
initHeroCompact();

// ── 統一關閉所有開啟中的彈窗／燈箱 ────────────────────────
function closeAllModals() {
  if (document.getElementById('lb-overlay')?.classList.contains('lb-open')) closeLightbox();
  if (document.getElementById('rm-overlay')?.classList.contains('rm-open')) closeQuoteModal('roast');
  if (document.getElementById('pm-overlay')?.classList.contains('pm-open')) closeQuoteModal('praise');
  if (document.getElementById('dro-overlay')?.classList.contains('dro-open')) closeDeathRoulette();
  if (document.getElementById('rv-overlay')?.classList.contains('rv-open')) closeRivalryPoster();
}

function getLastRead() {
  try {
    const obj = JSON.parse(localStorage.getItem(LAST_READ_KEY) || 'null');
    if (obj && typeof obj.id === 'number') return obj;
  } catch {}
  return null;
}
let _lastReadTimer = null;
function saveLastRead(id, pct) {
  if (!id) return;
  try { localStorage.setItem(LAST_READ_KEY, JSON.stringify({ id, pct: Math.round(Math.min(1, Math.max(0, pct)) * 1000) / 1000 })); } catch {}
}
function ensureWelcomeCoverLoaded() {
  const img = document.querySelector('#welcome .welcome-cover-img[data-src]');
  if (img && !img.getAttribute('src')) {
    img.setAttribute('src', img.dataset.src);
  }
}
function updateWelcome() {
  const _latest = reversedSessions().find(s => !s.placeholder);
  const _first = sessions.find(s => !s.placeholder);
  const _latestEl = document.getElementById('welcome-latest');
  if (_latestEl && _latest) _latestEl.textContent = `最新・第 ${_latest.id} 集《${_latest.title}》`;

  const castEl = document.getElementById('welcome-cast-roles');
  if (castEl) {
    castEl.innerHTML = CHAR_ORDER.map(c => xCharBtn(c, c)).join(' · ');
  }

  const actionsEl = document.getElementById('welcome-actions');
  if (!actionsEl || !_latest || !_first) return;
  const readSet = getReadSet();
  const last = getLastRead();
  const lastS = last ? sessions.find(s => s.id === last.id && !s.placeholder) : null;
  if (readSet.size > 0 || lastS) {
    const resumeS = lastS || _latest;
    const isLatest = resumeS.id === _latest.id;
    actionsEl.innerHTML = `
      <button type="button" class="welcome-cta" ${act('loadSession', resumeS.id, lastS ? last.pct : 0)}>
        <span class="cta-arrow" aria-hidden="true">⚔︎</span> 繼續閱讀 ${esc(resumeS.chapter)}
      </button>
      ${isLatest ? '' : `<button type="button" class="welcome-cta welcome-cta-secondary" ${act('loadSession', _latest.id)}>最新一集・${esc(_latest.chapter)}</button>`}`;
  } else {
    actionsEl.innerHTML = `
      <button type="button" class="welcome-cta" ${act('loadSession', _first.id)}>
        <span class="cta-arrow" aria-hidden="true">⚔︎</span> 從${esc(_first.chapter)}開始
      </button>
      <button type="button" class="welcome-cta welcome-cta-secondary" ${act('loadSession', _latest.id)}>閱讀最新一集</button>`;
  }
}

function saveCurrentViewScroll() {
  if (currentView === 'stats') {
    const el = document.getElementById('stats-view');
    if (el) _viewScrollTop.stats = el.scrollTop;
  } else if (currentView === 'story') {
    const el = document.getElementById('story-view');
    if (el) _viewScrollTop.story = el.scrollTop;
  } else if (currentView === 'milestones') {
    const el = document.getElementById('milestones-view');
    if (el) _viewScrollTop.milestones = el.scrollTop;
  }
}

function syncSidebarTabs(activeView) {
  document.querySelectorAll('.stab').forEach(b => {
    const on = b.dataset.view === activeView;
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
}

function focusViewHeading(view) {
  const sel = view === 'journal' ? '#header-title' : `#${view}-inner .sub-title`;
  const el = document.querySelector(sel);
  if (el) {
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    el.focus({ preventScroll: true });
  }
}

function hideAllViews() {
  quizStopTimer();   // 作答中切走：停表，回來時重新從週測首頁開始
  clearTimeout(_shortReadTimer);
  document.body.classList.remove('hb-compact');
  VIEW_IDS.forEach(id => document.getElementById(id)?.classList.add('hidden'));
}

function goHome() {
  closeAllModals();
  saveCurrentViewScroll();
  currentId = null;
  currentView = 'journal';
  document.body.dataset.view = 'home';
  _setHash('#home');
  updateTitle(null);
  syncSidebarTabs('journal');
  hideAllViews();
  ensureWelcomeCoverLoaded();
  updateWelcome();
  const _wEl = document.getElementById('welcome');
  _wEl.classList.remove('hidden');
  _wEl.style.animation = 'none'; void _wEl.offsetHeight; _wEl.style.animation = '';
  document.querySelectorAll('.session-item').forEach(el => {
    el.classList.remove('active');
    el.removeAttribute('aria-current');
  });
  const journalNav = document.getElementById('journal-nav');
  if (journalNav) journalNav.classList.remove('hidden-nav');
  const storyNav = document.getElementById('story-nav');
  if (storyNav) storyNav.classList.add('hidden-nav');
  closeSidebarIfMobile();
}

function restoreFromHash() {
  closeAllModals();
  const h = location.hash;
  if (/^#s\d+$/.test(h)) {
    const id = parseInt(h.slice(2));
    if (sessions.find(s => s.id === id)) { loadSession(id); return; }
    showToast(`找不到第 ${id} 集，已為你開啟最新章節`);
    const latest = reversedSessions().find(s => !s.placeholder) || sessions[sessions.length - 1];
    if (latest) loadSession(latest.id);
    return;
  }
  if (h.startsWith('#characters/')) {
    let raw = '';
    try { raw = decodeURIComponent(h.slice('#characters/'.length)); } catch { raw = h.slice('#characters/'.length); }
    const mapped = CHAR_ROSTER[raw] || raw;
    if (mapped) _selectedChar = mapped;
    showView('characters', { charName: mapped || undefined });
    return;
  }
  if (h === '#characters') { showView('characters'); return; }
  if (h === '#stats')      { showView('stats');      return; }
  if (h === '#milestones') { showView('milestones'); return; }
  if (h === '#story')      { showView('story');      return; }
  if (h === '#quiz')       { showView('quiz');       return; }
  if (/^#story-\d+$/.test(h)) { openStoryChapter(parseInt(h.slice(7))); return; }
  if (h === '#home')       { goHome(); return; }
  if (h && h !== '#') {
    showToast('找不到該頁面，已為你回到日誌');
  }
  // 無 hash 進站動線：
  // 首次造訪（無已讀、無上次閱讀）→ #welcome
  // 回訪者：最新一集未讀 → 開最新一集；否則 → 回到上次閱讀的集數與位置
  const readSet = getReadSet();
  const last = getLastRead();
  const latest = reversedSessions().find(s => !s.placeholder) || sessions[sessions.length - 1];
  if (readSet.size === 0 && !last) {
    goHome();
    return;
  }
  if (latest && !readSet.has(latest.id)) {
    loadSession(latest.id);
    return;
  }
  if (last && sessions.find(s => s.id === last.id)) {
    loadSession(last.id, last.pct || 0);
    return;
  }
  if (latest) loadSession(latest.id);
}

// ── 視圖切換 ──────────────────────────────────────────────
function showView(view, opts = {}) {
  closeAllModals();
  saveCurrentViewScroll();
  currentView = view;
  const isJournal = view === 'journal';
  const showWelcome = isJournal && currentId === null;
  document.body.dataset.view = showWelcome ? 'home' : view;
  syncSidebarTabs(view);
  hideAllViews();
  if (!showWelcome) document.getElementById('hero-band').classList.remove('hidden');
  if (showWelcome) {
    ensureWelcomeCoverLoaded();
    updateWelcome();
    document.getElementById('welcome').classList.remove('hidden');
  }
  if (isJournal && currentId !== null) {
    document.getElementById('session-view').classList.remove('hidden');
    const curS = sessions.find(s => s.id === currentId);
    if (curS) updateTitle(`${curS.chapter}・${curS.title}`);
  }
  if (view === 'characters') document.getElementById('characters-view').classList.remove('hidden');
  if (view === 'stats')      document.getElementById('stats-view').classList.remove('hidden');
  if (view === 'milestones') document.getElementById('milestones-view').classList.remove('hidden');
  if (view === 'story')      document.getElementById('story-view').classList.remove('hidden');
  if (view === 'quiz')       document.getElementById('quiz-view').classList.remove('hidden');

  // 章節列表只在日誌分頁顯示，故事目錄只在故事分頁顯示
  const journalNav = document.getElementById('journal-nav');
  if (journalNav) journalNav.classList.toggle('hidden-nav', view !== 'journal');
  const storyNav = document.getElementById('story-nav');
  if (storyNav) storyNav.classList.toggle('hidden-nav', view !== 'story');

  if (view === 'characters') {
    const inner = document.getElementById('characters-inner');
    const targetChar = opts.charName || _selectedChar || null;
    if (targetChar) _selectedChar = targetChar;
    _setHash(targetChar ? '#characters/' + encodeURIComponent(targetChar) : '#characters');
    if (!inner?.children.length) renderViewLoading(inner, '載入角色檔案…');
    loadData('charStats', 'roastStats', 'ffStats').then(res => {
      if (currentView !== 'characters') return;
      if (res.failed?.includes('charStats') && !(charStats.characters || []).length) {
        renderViewError(inner, '角色資料', 'showView', ['characters']);
        return;
      }
      renderCharacters(targetChar);
      requestAnimationFrame(() => focusViewHeading('characters'));
    });
  }
  if (view === 'stats') {
    const inner = document.getElementById('stats-inner');
    _setHash('#stats');
    if (!_statsRendered) renderViewLoading(inner, '載入統計資料…');
    loadData('charStats', 'roastStats', 'praiseStats', 'ffStats').then(res => {
      if (currentView !== 'stats') return;
      if (res.failed?.length && !_statsRendered && !(charStats.characters || []).length) {
        renderViewError(inner, '統計資料', 'showView', ['stats']);
        return;
      }
      renderStats();
      if (_viewScrollTop.stats && !opts.skipRestoreScroll) {
        const sv = document.getElementById('stats-view');
        if (sv) requestAnimationFrame(() => { sv.scrollTop = _viewScrollTop.stats; });
      }
      requestAnimationFrame(() => focusViewHeading('stats'));
    });
  }
  if (view === 'milestones') {
    const inner = document.getElementById('milestones-inner');
    _setHash('#milestones');
    if (!_milestonesRendered) renderViewLoading(inner, '載入里程碑…');
    loadData('milestones').then(res => {
      if (currentView !== 'milestones') return;
      if (res.failed?.includes('milestones') && !milestones.length) {
        renderViewError(inner, '里程碑資料', 'showView', ['milestones']);
        return;
      }
      if (!_milestonesRendered) {
        renderMilestones();
      } else if (_viewScrollTop.milestones) {
        const mv = document.getElementById('milestones-view');
        if (mv) requestAnimationFrame(() => { mv.scrollTop = _viewScrollTop.milestones; });
      }
      requestAnimationFrame(() => focusViewHeading('milestones'));
    });
  }
  if (view === 'story') {
    const inner = document.getElementById('story-inner');
    if (!opts.skipHash) _setHash('#story');
    if (!_storyRendered) renderViewLoading(inner, '載入故事集…');
    loadData('storyData').then(res => {
      if (currentView !== 'story') return;
      if (res.failed?.includes('storyData') && !(storyData.chapters || []).length) {
        renderViewError(inner, '故事資料', 'showView', ['story']);
        return;
      }
      if (!_storyRendered) {
        renderStory();
        renderStoryNav();
      } else if (_viewScrollTop.story && !opts.skipRestoreScroll) {
        const stv = document.getElementById('story-view');
        if (stv) requestAnimationFrame(() => { stv.scrollTop = _viewScrollTop.story; });
      }
      applyReadSettings();
      if (!opts.skipRestoreScroll) requestAnimationFrame(() => focusViewHeading('story'));
    });
  }
  if (view === 'quiz') {
    const inner = document.getElementById('quiz-inner');
    _setHash('#quiz');
    if (!quizBank.length) renderViewLoading(inner, '載入週測題庫…');
    // 選項頭像、章名都靠 sessions（首屏已載入）；題庫首次切到週測才抓
    loadData('quizBank').then(res => {
      if (currentView !== 'quiz') return;
      if (res.failed?.includes('quizBank') && !quizBank.length) {
        renderViewError(inner, '週測題庫', 'showView', ['quiz']);
        return;
      }
      renderQuiz();
      requestAnimationFrame(() => focusViewHeading('quiz'));
    });
  }
  if (view === 'journal') {
    _setHash(currentId ? '#s' + currentId : '#home');
    if (!showWelcome) requestAnimationFrame(() => focusViewHeading('journal'));
  }

  if (VIEW_TITLES[view]) updateTitle(VIEW_TITLES[view]);
  else if (view === 'journal' && currentId === null) updateTitle(null);

  // Force fade-in animation restart on each view switch
  const _targetId = view === 'journal'
    ? (showWelcome ? 'welcome' : 'session-view')
    : (view + '-view');
  const _targetEl = document.getElementById(_targetId);
  if (_targetEl && !_targetEl.classList.contains('hidden')) {
    _targetEl.style.animation = 'none';
    void _targetEl.offsetHeight;
    _targetEl.style.animation = '';
  }
  closeSidebarIfMobile();
}

// ── 跨分頁便捷跳轉 ────────────────────────────────────────
function openCharacter(charName) {
  const c = CHAR_ROSTER[charName] || charName;
  if (!c) return;
  showView('characters', { charName: c });
}

function openStatsQuotesForChar(charName, kind = 'roast') {
  const c = CHAR_ROSTER[charName] || charName;
  showView('stats', { skipRestoreScroll: true });
  loadData('charStats', 'roastStats', 'praiseStats', 'ffStats').then(() => {
    if (kind === 'praise') {
      _praiseFilter.clear();
      _praisePairFilter = null;
      _praiseFilter.add(c);
      _praiseFiltered = _praiseAll().filter(q => [...asArr(q.from), ...asArr(q.to)].includes(c));
      _praisePage = 1;
    } else {
      _roastFilter.clear();
      _roastPairFilter = null;
      _roastFilter.add(c);
      _roastFiltered = _roastAll().filter(q => [...asArr(q.from), ...asArr(q.to)].includes(c));
      _roastPage = 1;
    }
    renderStats();
    // 同步篩選按鈕 UI 與清單
    if (kind === 'praise') {
      document.querySelectorAll('.pq-filter-btn').forEach(btn => {
        const on = _praiseFilter.has(btn.dataset.char);
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      document.getElementById('pq-clear-btn')?.classList.toggle('hidden', _praiseFilter.size === 0);
      applyPraiseGrid();
      requestAnimationFrame(() => scrollToStat('pq-section'));
    } else {
      document.querySelectorAll('#rq-section .rq-filter-btn').forEach(btn => {
        const on = _roastFilter.has(btn.dataset.char);
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      document.getElementById('rq-clear-btn')?.classList.toggle('hidden', _roastFilter.size === 0);
      applyRoastGrid();
      requestAnimationFrame(() => scrollToStat('rq-section'));
    }
  });
}

// ── 分享本集（複製 s/{id}.html stub，讓 LINE/FB 抓到每集專屬預覽卡） ──
function shareSession() {
  if (currentId === null) return;
  const session = sessions.find(s => s.id === currentId);
  const url = `${location.origin}${location.pathname.replace(/[^/]*$/, '')}s/${currentId}.html`;
  if (navigator.share) {
    navigator.share({ title: `${session.chapter}・${session.title}`, url }).catch(() => {});
    return;
  }
  const btn = document.getElementById('share-btn');
  const done = () => {
    btn.textContent = '✓ 已複製連結';
    setTimeout(() => { btn.innerHTML = `${icon('link')} 分享本集`; }, 1600);
  };
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(url).then(done).catch(() => prompt('複製此連結：', url));
  } else {
    prompt('複製此連結：', url);
  }
}

// ── 側欄（最新集在最上方）──────────────────────────────────
// ── 已讀章節（localStorage 持久化） ──────────────────────
const READ_KEY = 'bg3:read-sessions';
function getReadSet() {
  try { return new Set(JSON.parse(localStorage.getItem(READ_KEY) || '[]')); }
  catch { return new Set(); }
}
function markSessionRead(id) {
  const set = getReadSet();
  if (set.has(id)) return;
  set.add(id);
  try { localStorage.setItem(READ_KEY, JSON.stringify([...set])); } catch {}
  document.querySelector(`.session-item[data-id="${id}"]`)?.classList.add('read');
  updateNavProgress();
}
function updateNavProgress() {
  const el = document.getElementById('nav-progress');
  if (!el) return;
  const completed = sessions.filter(s => !s.placeholder);
  if (!completed.length) { el.textContent = ''; return; }
  const readSet = getReadSet();
  const n = completed.filter(s => readSet.has(s.id)).length;
  el.textContent = `已讀 ${n} / ${completed.length}`;
}

function renderSidebar() {
  const list = document.getElementById('session-list');
  const readSet = getReadSet();
  list.innerHTML = reversedSessions().map(s => `
    <li class="session-item${s.placeholder ? ' placeholder' : ''}${readSet.has(s.id) ? ' read' : ''}"
        data-id="${s.id}" tabindex="0" role="button"
        ${act('loadSession', s.id)}
        title="${esc(s.title)}">
      <div class="item-chapter">${esc(s.chapter)}</div>
      <div class="item-date">${s.date?.replace(/-/g, '.') ?? ''}</div>
      <div class="item-title">${esc(s.title)}</div>
    </li>`
  ).join('');
  updateNavProgress();
}

// ── 單集字數、閱讀時間與段落目錄 ──────────────────────────
function countContentChars(items) {
  if (!Array.isArray(items)) return 0;
  let total = 0;
  items.forEach(it => {
    if (it && it.t !== 'img' && it.v) total += String(it.v).replace(/\s+/g, '').length;
  });
  return total;
}

function updateSessionMetaAndToc(items) {
  const rtEl = document.getElementById('header-readtime');
  const tocEl = document.getElementById('session-toc');
  const listEl = document.getElementById('toc-list');
  if (!items?.length) {
    if (rtEl) rtEl.textContent = '';
    if (tocEl) tocEl.classList.add('hidden');
    return;
  }
  const chars = countContentChars(items);
  const mins = Math.max(1, Math.round(chars / 400));
  if (rtEl) rtEl.textContent = chars ? `約 ${mins} 分鐘・${chars.toLocaleString()} 字` : '';

  if (tocEl && listEl) {
    const headings = [...document.querySelectorAll('#session-body h2.section-h1, #session-body h3.section-h2')];
    if (headings.length < 2) {
      tocEl.classList.add('hidden');
      tocEl.removeAttribute('open');
      listEl.innerHTML = '';
    } else {
      listEl.innerHTML = headings.map((h, i) => {
        const hid = `sec-${i}`;
        h.id = hid;
        const cls = h.tagName === 'H2' ? 'toc-h1' : 'toc-h2';
        return `<li class="${cls}"><a href="#${hid}" ${act('scrollToSection', hid)}>${esc(h.textContent.trim())}</a></li>`;
      }).join('');
      tocEl.classList.remove('hidden');
      tocEl.removeAttribute('open');
    }
  }
}

function scrollToSection(hid) {
  const target = document.getElementById(hid);
  const sv = document.getElementById('session-view');
  if (!target || !sv) return;
  const hero = document.getElementById('hero-band');
  const offset = (hero && !hero.classList.contains('hidden') ? hero.getBoundingClientRect().height : 0) + 16;
  const top = target.getBoundingClientRect().top - sv.getBoundingClientRect().top + sv.scrollTop - offset;
  sv.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
}

function scheduleShortReadMark(id) {
  clearTimeout(_shortReadTimer);
  const session = sessions.find(s => s.id === id);
  if (!session || session.placeholder) return;
  const view = document.getElementById('session-view');
  if (!view) return;
  if (view.scrollHeight <= view.clientHeight + 8) {
    _shortReadTimer = setTimeout(() => {
      if (currentView === 'journal' && currentId === id) markSessionRead(id);
    }, 8000);
  }
}

// ── 載入場次 ──────────────────────────────────────────────
function loadSession(id, restorePct = 0) {
  const session = sessions.find(s => s.id === id);
  if (!session) return;
  closeAllModals();
  saveCurrentViewScroll();
  clearTimeout(_shortReadTimer);
  currentId = id;
  _setHash('#s' + id);
  updateTitle(`${session.chapter}・${session.title}`);

  // 切回日誌視圖
  currentView = 'journal';
  document.body.dataset.view = 'journal';
  syncSidebarTabs('journal');
  hideAllViews();
  document.getElementById('hero-band').classList.remove('hidden');
  document.getElementById('journal-nav')?.classList.remove('hidden-nav');
  document.getElementById('story-nav')?.classList.add('hidden-nav');

  document.querySelectorAll('.session-item').forEach(el => {
    const on = +el.dataset.id === id;
    el.classList.toggle('active', on);
    if (on) el.setAttribute('aria-current', 'true');
    else el.removeAttribute('aria-current');
  });
  document.querySelector('.session-item.active')?.scrollIntoView({ block: 'nearest' });

  const view = document.getElementById('session-view');
  view.classList.add('hidden');
  const applyScrollAndFocus = () => {
    const maxScroll = Math.max(0, view.scrollHeight - view.clientHeight);
    const targetTop = restorePct > 0 ? Math.round(maxScroll * restorePct) : 0;
    view.scrollTo({ top: targetTop, behavior: 'instant' });
    updateProgress();
    scheduleShortReadMark(id);
  };
  requestAnimationFrame(() => {
    view.classList.remove('hidden');
    // 換集一律瞬間回頂或還原閱讀位置；behavior:'instant' 覆蓋 CSS scroll-behavior:smooth
    applyScrollAndFocus();
    document.getElementById('header-title')?.focus({ preventScroll: true });
  });

  document.getElementById('header-chapter').textContent = session.chapter;
  document.getElementById('header-title').textContent   = session.title;
  document.getElementById('header-date').textContent    = session.dateDisplay ?? '';
  document.getElementById('header-readtime').textContent = '';
  document.getElementById('session-toc')?.classList.add('hidden');
  document.getElementById('share-btn')?.classList.toggle('hidden', !!session.placeholder);
  applyReadSettings();
  updateStoryLink(id);

  renderAwardCard(id);

  const body = document.getElementById('session-body');
  if (session.placeholder) {
    body.innerHTML = '<p class="body-status">✦ 本集日誌尚待記錄… ✦</p>';
  } else if (_contentCache[id]) {
    body.innerHTML = renderContent(_contentCache[id]);
    updateSessionMetaAndToc(_contentCache[id]);
    if (restorePct > 0) requestAnimationFrame(applyScrollAndFocus);
  } else {
    body.innerHTML = '<p class="body-status view-loading">✦ 載入中… ✦</p>';
    // 同集去重：多次點擊只發一次請求
    _contentPromises[id] ||= fetch(dataUrl(`data/sessions/${id}.json`))
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      });
    _contentPromises[id]
      .then(content => {
        _contentCache[id] = content;
        if (currentId === id) {
          body.innerHTML = renderContent(content);
          updateSessionMetaAndToc(content);
          requestAnimationFrame(applyScrollAndFocus);
        }
      })
      .catch(() => {
        delete _contentPromises[id];   // 失敗後允許重試
        if (currentId === id) {
          renderViewError(body, '本集內容', 'loadSession', [id, restorePct]);
        }
      });
  }

  const idx = sessions.findIndex(s => s.id === id);
  const prevS = sessions[idx - 1] ?? null;
  const nextS = sessions[idx + 1] ?? null;

  const prevBtn = document.getElementById('prev-btn');
  const nextBtn = document.getElementById('next-btn');
  prevBtn.disabled = !prevS;
  nextBtn.disabled = !nextS;

  const setCard = (chapterEl, titleEl, s) => {
    document.getElementById(chapterEl).textContent = s ? s.chapter : '';
    document.getElementById(titleEl).textContent   = s ? s.title   : '';
  };
  setCard('sf-prev-chapter', 'sf-prev-title', prevS);
  setCard('sf-next-chapter', 'sf-next-title', nextS);

  const prog = document.getElementById('footer-progress');
  if (prog) prog.innerHTML = `${idx + 1}<span class="fp-sep"> / </span>${sessions.length}`;

  if (!session.placeholder) saveLastRead(id, restorePct || 0);
  closeSidebarIfMobile();
}

// ── 本集戰報 ──────────────────────────────────────────────

function extractChar(str) {
  if (!str) return null;
  // 「游尚傑（影心）」→ 影心；或直接是角色名
  const m = str.match(/[（(](.+?)[）)]/);
  if (m && CHARS_SET.has(m[1])) return m[1];
  for (const c of CHARS_SET) if (str.includes(c)) return c;
  return null;
}

// 角色頭像 <img>（單一來源）：size=null 不帶寬高屬性，withAlt 以角色名當 alt
function avImg(char, size = 64, withAlt = false) {
  const dim = size ? `width="${size}" height="${size}" ` : '';
  return `<img ${dim}src="data/images/avatars/${esc(char)}.webp" alt="${withAlt ? esc(char) : ''}" loading="lazy" decoding="async" onerror="this.style.display='none'">`;
}

function awAvatar(char) {
  if (!char) return '';
  return `<span class="aw-av av-${esc(char)}">${avImg(char, 64, true)}</span>`;
}

function renderAwardCard(sessionId) {
  const card  = document.getElementById('award-card');
  const award = awards[String(sessionId)];
  if (!award) { card.classList.add('hidden'); return; }

  const highlight = award.highlight
    ? `<div class="aw-highlight">${esc(award.highlight)}</div>` : '';

  const mvpChar   = extractChar(award.mvp);
  const quoteChar = extractChar(award.best_quote_by);

  const items = [
    award.mvp ? `
      <div class="aw-item">
        ${mvpChar ? awAvatar(mvpChar) : `<span class="aw-icon">${icon('trophy')}</span>`}
        <span class="aw-key">MVP</span>
        <span class="aw-val">${mvpChar ? xCharBtn(mvpChar, award.mvp) : esc(award.mvp)}</span>
        ${award.mvp_reason ? `<span class="aw-sub">${esc(award.mvp_reason)}</span>` : ''}
      </div>` : '',
    award.best_quote ? `
      <div class="aw-item">
        ${quoteChar ? awAvatar(quoteChar) : `<span class="aw-icon">${icon('chat')}</span>`}
        <span class="aw-key">最佳金句</span>
        <span class="aw-val aw-quote">「${esc(award.best_quote)}」</span>
      </div>` : '',
    award.worst_moment ? `
      <div class="aw-item">
        <span class="aw-icon">${icon('skull')}</span>
        <span class="aw-key">最慘時刻</span>
        <span class="aw-val aw-val-long">${esc(award.worst_moment)}</span>
      </div>` : '',
  ].filter(Boolean).join('');

  card.classList.remove('hidden');
  card.innerHTML = `
    <div class="award-card">
      <div class="award-label">✦ 本集戰報</div>
      ${highlight}
      <div class="award-body">${items}</div>
      <div class="aw-stats" id="aw-stats"></div>
    </div>`;
  loadData('sessionStats').then(() => {
    if (currentId === sessionId) renderSessionStatsRow(sessionId);
  });
}

// ── 本集數據列（戰報底部；點擊跳到統計頁對應區塊） ──────────
function renderSessionStatsRow(sessionId) {
  const row = document.getElementById('aw-stats');
  const st = sessionStats?.[sessionId];
  if (!row || !st) return;
  const fallenTip = Object.entries(st.fallen_by || {}).map(([c, n]) => `${c} ×${n}`).join('、');
  const duelTip = (st.duels || []).map(d => d.draw
    ? `${d.chars.join(' vs ')}（平手）` : `${d.winner} 勝 ${d.loser}`).join('\n');
  const pill = (icon, label, value, aria, target, tip) => `
    <button class="aw-stat${aria.startsWith('0') ? ' aw-stat-zero' : ''}" ${act('gotoStat', target)}
            ${tip ? `data-tip="${esc(tip)}"` : ''} aria-label="${esc(`${label} ${aria}，前往統計`)}">
      <span class="aw-stat-icon" aria-hidden="true">${icon}</span>
      <span class="aw-stat-label">${label}</span>
      <span class="aw-stat-num">${value}</span>
    </button>`;
  const fallenNum = st.downed ? `${st.deaths}<small>＋${st.downed} 倒地</small>` : st.deaths;
  const fallenAria = st.downed ? `${st.deaths} 次、倒地 ${st.downed} 次` : `${st.deaths} 次`;
  row.innerHTML = [
    pill(icon('skull'), '陣亡', fallenNum, st.deaths + st.downed ? fallenAria : '0 次', 'stat-death', fallenTip),
    pill(icon('swords'), '決鬥', st.duels.length, `${st.duels.length} 場`, 'stat-duel', duelTip),
    pill(icon('chat'), '靠北', st.roasts, `${st.roasts} 次`, 'stat-roast'),
    pill(icon('star'), '稱讚', st.praises, `${st.praises} 次`, 'stat-praise'),
    pill(icon('flame'), '友傷', st.ff, `${st.ff} 次`, 'stat-ff'),
  ].join('');
}

// 從日誌頁跳到統計頁某區塊：統計頁渲染完才捲動
function gotoStat(id) {
  showView('stats');
  loadData('charStats', 'roastStats', 'praiseStats', 'ffStats')
    .then(() => requestAnimationFrame(() => scrollToStat(id)));
}

// ── 閱讀進度條（rAF 節流）＋ 已讀判定與上次閱讀記憶 ─────────
let _progressTick = false;
function updateProgress() {
  if (_progressTick) return;
  _progressTick = true;
  requestAnimationFrame(() => {
    _progressTick = false;
    const view = document.getElementById('session-view');
    const bar  = document.getElementById('progress-bar');
    if (!view || !bar) return;
    const maxScroll = view.scrollHeight - view.clientHeight;
    const ratio = maxScroll <= 0 ? 1 : Math.min(1, Math.max(0, view.scrollTop / maxScroll));
    bar.style.width = (ratio * 100) + '%';
    if (currentView === 'journal' && currentId !== null) {
      const s = sessions.find(x => x.id === currentId);
      if (s && !s.placeholder) {
        if (maxScroll > 8 && (ratio >= 0.5 || view.scrollTop >= maxScroll - 8)) {
          markSessionRead(currentId);
        }
        clearTimeout(_lastReadTimer);
        const sid = currentId;
        _lastReadTimer = setTimeout(() => {
          if (currentView === 'journal' && currentId === sid) saveLastRead(sid, ratio);
        }, 350);
      }
    }
  });
}

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('session-view')
    ?.addEventListener('scroll', updateProgress, { passive: true });
  initTooltip();
  initMatrixHover();
  initKeyboard();
  initBackToTop();
  initLightbox();
  initModalFocusTrap();
  initActions();
  initQuizKeys();
  window.addEventListener('hashchange', () => {
    if (_ignoreHash) { _ignoreHash = false; return; }
    restoreFromHash();
  });
});

function initBackToTop() {
  const btn = document.getElementById('back-to-top');
  if (!btn) return;
  let tick = false;
  const handler = function() {
    const el = this;
    if (tick) return;
    tick = true;
    requestAnimationFrame(() => {
      tick = false;
      btn.classList.toggle('visible', el.scrollTop > 400);
    });
  };
  document.getElementById('session-view')?.addEventListener('scroll', handler, { passive: true });
  document.querySelectorAll('.content-scroll').forEach(el => el.addEventListener('scroll', handler, { passive: true }));
}

function scrollToTop() {
  const sv = document.getElementById('session-view');
  const active = (sv && !sv.classList.contains('hidden'))
    ? sv
    : document.querySelector('.content-scroll:not(.hidden)');
  active?.scrollTo({ top: 0, behavior: 'smooth' });
}

// ── 鍵盤導航 ──────────────────────────────────────────────
// 任一彈窗（燈箱 lb / 語錄 rm·pm / 死亡輪盤 dro / 宿敵海報 rv）開著時，
// 方向鍵與 j/k 不應操作背後的頁面
function isModalOpen() {
  return !!document.querySelector('.lb-open, .rm-open, .pm-open, .dro-open, .rv-open');
}

// ── 彈窗可及性：對話框語意 + 焦點管理 ─────────────────────
// 開啟：標 role=dialog / aria-modal、記下觸發元素、焦點移入彈窗；
// 開著時 Tab 只在彈窗內循環；關閉：焦點還給觸發元素（鍵盤使用者不會迷路）
const _FOCUSABLE = 'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

function _modalOpened(overlay, label) {
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', label);
  const app = document.getElementById('app');
  if (app) app.inert = true;
  if (!overlay.contains(document.activeElement)) overlay._returnFocus = document.activeElement;
  overlay.querySelector(_FOCUSABLE)?.focus({ preventScroll: true });
}

function _modalClosed(overlay) {
  const app = document.getElementById('app');
  if (app) {
    const others = document.querySelectorAll('.lb-open:not(.lb-closing), .rm-open:not(.rm-closing), .pm-open:not(.pm-closing), .dro-open:not(.dro-closing), .rv-open:not(.rv-closing)');
    const stillOpen = [...others].some(el => el !== overlay);
    if (!stillOpen) app.inert = false;
  }
  const ret = overlay._returnFocus;
  overlay._returnFocus = null;
  if (ret && document.contains(ret)) ret.focus({ preventScroll: true });
}

function initModalFocusTrap() {
  document.addEventListener('keydown', e => {
    if (e.key !== 'Tab') return;
    const overlay = document.querySelector('.lb-open, .rm-open, .pm-open, .dro-open, .rv-open');
    if (!overlay) return;
    const items = [...overlay.querySelectorAll(_FOCUSABLE)].filter(el => el.offsetParent !== null);
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0], last = items[items.length - 1];
    if (!overlay.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
}

function initKeyboard() {
  document.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    // 手機抽屜側欄 Esc 關閉並還原焦點到漢堡鈕
    if (e.key === 'Escape' && !isModalOpen()) {
      const sb = document.getElementById('sidebar');
      if (sb?.classList.contains('open')) {
        e.preventDefault();
        toggleSidebar();
        document.getElementById('sidebar-toggle')?.focus({ preventScroll: true });
        return;
      }
    }
    // 角色頁頭像按鈕左右方向鍵切換角色
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !isModalOpen() && e.target.closest?.('.cp-portrait-row')) {
      const chars = charStats.characters || [];
      const idx = chars.findIndex(c => c.char === _selectedChar);
      const nextIdx = idx + (e.key === 'ArrowRight' ? 1 : -1);
      if (idx >= 0 && nextIdx >= 0 && nextIdx < chars.length) {
        e.preventDefault();
        renderCharacters(chars[nextIdx].char, { focusBtn: true });
      }
      return;
    }
    // role="button" 的非 button 元素：Enter / Space 觸發點擊
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[role="button"]:not(button):not(a)')) {
      e.preventDefault(); e.target.click(); return;
    }
    if (isModalOpen()) return;
    if (e.key === 'ArrowLeft'  && currentView === 'journal' && currentId !== null) {
      e.preventDefault(); navigateSession(-1);
    }
    if (e.key === 'ArrowRight' && currentView === 'journal' && currentId !== null) {
      e.preventDefault(); navigateSession(1);
    }
    const scrollEl = document.querySelector('#session-view:not(.hidden)') ||
                     document.querySelector('.content-scroll:not(.hidden)');
    if (scrollEl) {
      if (e.key === 'j') scrollEl.scrollBy({ top:  100, behavior: 'smooth' });
      if (e.key === 'k') scrollEl.scrollBy({ top: -100, behavior: 'smooth' });
    }
  });
}

// ── Tooltip 系統（安全 textContent + 快取尺寸 + 觸控點擊固定 + 鍵盤焦點） ──
function initTooltip() {
  const isTouch = window.matchMedia('(hover: none)').matches;
  const tip = document.createElement('div');
  tip.id = 'tooltip';
  tip.setAttribute('role', 'tooltip');
  document.body.appendChild(tip);
  let active = null;
  let pinned = false;
  let tipW = 0, tipH = 0;
  let moveTick = false;
  let lastX = 0, lastY = 0;

  const showTip = el => {
    active = el;
    tip.textContent = el.dataset.tip || '';
    tip.classList.add('visible');
    tipW = tip.offsetWidth;
    tipH = tip.offsetHeight;
  };
  const hideTip = () => {
    active = null;
    pinned = false;
    tip.classList.remove('visible', 'tip-pinned');
  };
  const placeAt = (cx, cy) => {
    const pad = 12;
    const x = Math.min(Math.max(pad, cx), Math.max(pad, window.innerWidth - tipW - pad));
    const y = Math.min(Math.max(pad, cy), Math.max(pad, window.innerHeight - tipH - pad));
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  };

  if (isTouch) {
    // 觸控裝置：點擊 [data-tip] 顯示/收合，點別處或捲動關閉
    const ensureFocusable = root => {
      root.querySelectorAll?.('[data-tip]:not(button):not(a):not([tabindex])').forEach(el => {
        el.setAttribute('tabindex', '0');
      });
    };
    ensureFocusable(document);
    document.addEventListener('click', e => {
      const el = e.target.closest('[data-tip]');
      if (!el) { if (pinned) hideTip(); return; }
      if (pinned && active === el) { hideTip(); return; }
      // 若本身是會導航/開彈窗的按鈕則不強行擋點擊，只顯示提示於上方
      showTip(el);
      pinned = true;
      tip.classList.add('tip-pinned');
      const r = el.getBoundingClientRect();
      placeAt(r.left, r.bottom + 8);
    });
    document.addEventListener('scroll', () => { if (pinned) hideTip(); }, { capture: true, passive: true });
  } else {
    document.addEventListener('mouseover', e => {
      const el = e.target.closest('[data-tip]');
      if (!el || el === active) return;
      showTip(el);
    });
    document.addEventListener('mousemove', e => {
      if (!active || pinned) return;
      lastX = e.clientX + 14;
      lastY = e.clientY - 8;
      if (moveTick) return;
      moveTick = true;
      requestAnimationFrame(() => {
        moveTick = false;
        if (active && !pinned) placeAt(lastX, lastY);
      });
    });
    document.addEventListener('mouseout', e => {
      if (active && !pinned && !active.contains(e.relatedTarget)) hideTip();
    });
  }

  document.addEventListener('focusin', e => {
    const el = e.target.closest?.('[data-tip]');
    if (!el || el === active) return;
    showTip(el);
    const r = el.getBoundingClientRect();
    placeAt(r.left, r.bottom + 8);
  });
  document.addEventListener('focusout', e => {
    if (active && !pinned && !active.contains(e.relatedTarget)) hideTip();
  });
}

// ── 對戰矩陣 hover 行列高亮 ──────────────────────────────
function initMatrixHover() {
  document.addEventListener('mouseover', e => {
    const cell = e.target.closest('.mm-cell,.mm-empty,.mm-self');
    if (!cell) return;
    const tbl = cell.closest('.matchup-matrix');
    if (!tbl) return;
    const row = cell.parentElement;
    const colIdx = Array.from(row.cells).indexOf(cell);
    tbl.querySelectorAll('.mm-hdr').forEach((th, i) =>
      th.classList.toggle('mm-col-active', i === colIdx - 1));
    tbl.querySelectorAll('.mm-row-hdr').forEach(th =>
      th.classList.toggle('mm-row-active', th.parentElement === row));
  });
  document.addEventListener('mouseout', e => {
    const cell = e.target.closest('.mm-cell,.mm-empty,.mm-self');
    if (!cell) return;
    const tbl = cell.closest('.matchup-matrix');
    if (!tbl || tbl.contains(e.relatedTarget)) return;
    tbl.querySelectorAll('.mm-hdr,.mm-row-hdr')
      .forEach(el => el.classList.remove('mm-col-active','mm-row-active'));
  });
}

// ── 前後集 ────────────────────────────────────────────────
function navigateSession(delta) {
  const idx  = sessions.findIndex(s => s.id === currentId);
  const next = sessions[idx + delta];
  if (next) loadSession(next.id);
}

// ── 手機側欄 ──────────────────────────────────────────────
function toggleSidebar() {
  const sidebar  = document.getElementById('sidebar');
  const overlay  = document.getElementById('sidebar-overlay');
  const btn      = document.getElementById('sidebar-toggle');
  const isOpen   = sidebar.classList.toggle('open');
  btn?.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  if (overlay) {
    overlay.style.display  = isOpen ? 'block' : 'none';
    // force reflow so opacity transition fires
    overlay.getBoundingClientRect();
    overlay.style.opacity  = isOpen ? '1' : '0';
  }
  if (isOpen && window.innerWidth <= MOBILE_BREAKPOINT) {
    sidebar.querySelector('#sidebar-brand, .stab')?.focus({ preventScroll: true });
  }
}

// 平板/手機版（與 style.css 的 1023px 斷點一致）點選章節後收起側欄。
// 用「關閉」而非 toggle：側欄已關時呼叫也不會反過來把它打開
const MOBILE_BREAKPOINT = 1023;
function closeSidebarIfMobile() {
  if (window.innerWidth > MOBILE_BREAKPOINT) return;
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('sidebar-toggle')?.setAttribute('aria-expanded', 'false');
  const ov = document.getElementById('sidebar-overlay');
  if (ov) { ov.style.opacity = '0'; ov.style.display = 'none'; }
}

// ══════════════════════════════════════════════════════════
// 統計儀表板
// ══════════════════════════════════════════════════════════
function scrollToStat(id) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function computeBaseStats() {
  const completed = sessions.filter(s => !s.placeholder);
  if (!completed.length) return null;
  const first = completed[0];
  const last  = completed[completed.length - 1];
  const weeks = Math.round(
    (new Date(last.date) - new Date(first.date)) / (7 * 24 * 60 * 60 * 1000)
  );
  return { count: completed.length, weeks };
}

// ══════════════════════════════════════════════════════════
// 共用：把集數映射到固定寬度軌道上的 x%（兩端內縮，避免圓點被切）
// ══════════════════════════════════════════════════════════
function swimSessionAxis() {
  const sids = sessions.filter(s => !s.placeholder).map(s => s.id).sort((a, b) => a - b);
  const first = sids[0], last = sids[sids.length - 1];
  const span = Math.max(1, last - first);
  const xOf = sid => 3 + (sid - first) / span * 94;   // 內縮到 3%–97%
  // 座標軸刻度：最多取 6 個平均分佈的集數
  const n = Math.min(sids.length, 6);
  const tickSids = [...new Set(
    Array.from({ length: n }, (_, i) => sids[Math.round(i * (sids.length - 1) / (n - 1 || 1))])
  )];
  const axis = tickSids.map(sid =>
    `<span class="swim-tick" style="left:${xOf(sid).toFixed(2)}%">S${sid}</span>`).join('');
  return { sids, xOf, axisHtml: axis };
}

// ══════════════════════════════════════════════════════════
// 死亡時間軸：每位角色一條泳道，緋紅圓點＝陣亡（點大小隨當集死亡數），點擊看死因
// 以百分比定位，集數再多也不會撐寬，只會變密。
// ══════════════════════════════════════════════════════════
function renderDeathTimeline(chars) {
  const { sids, xOf, axisHtml } = swimSessionAxis();
  if (!sids.length) return '';

  const perSessionTotal = {};
  const rows = chars.map(c => {
    const bySession = {};
    (c.death_notes || []).forEach(note => {
      const m = String(note).match(/^第(\d+)集\s*(.*)$/);
      if (!m) return;
      const sid = +m[1];
      (bySession[sid] = bySession[sid] || []).push(m[2] || String(note));
      perSessionTotal[sid] = (perSessionTotal[sid] || 0) + 1;
    });
    return { char: c.char, deaths: c.deaths || 0, bySession };
  });

  const totalDeaths = rows.reduce((s, r) => s + Object.values(r.bySession).reduce((a, v) => a + v.length, 0), 0);
  if (!totalDeaths) return '';
  let deadliest = null;
  for (const sid of sids) {
    const n = perSessionTotal[sid] || 0;
    if (!deadliest || n > deadliest.n) deadliest = { sid, n };
  }
  const safest = rows.slice().sort((a, b) => a.deaths - b.deaths)[0];

  const lanes = rows.map(r => {
    const dots = Object.entries(r.bySession).map(([sid, causes]) => {
      const s = +sid;
      const tip = `第${s}集\n` + causes.map(x => '・' + x).join('\n');
      const cap = `<span class="dtl-cap-who">${xCharBtn(r.char, r.char)}</span>${xSessionBtn(s, 'S' + s, 'dtl-cap-sid')}` +
                  causes.map(x => `<span class="dtl-cap-cause">${icon('skull')} ${esc(x)}</span>`).join('');
      const multi = causes.length > 1;
      return `<button type="button" class="swim-dot${multi ? ' swim-dot-multi' : ''}" style="left:${xOf(s).toFixed(2)}%"
                 data-tip="${esc(tip)}" data-cap="${esc(cap)}" ${act('showDeathCause')}
                 aria-label="${esc(r.char)} 第${s}集陣亡 ${causes.length} 次">${multi ? `<span class="swim-dn">${causes.length}</span>` : ''}</button>`;
    }).join('');
    return `<div class="swim-lane">
        <div class="swim-name">
          <span class="swim-av av-${esc(r.char)}">${avImg(r.char)}</span>
          <span class="swim-nm">${xCharBtn(r.char, r.char)}</span>
          <span class="swim-badge" title="累計陣亡">${r.deaths}</span>
        </div>
        <div class="swim-track"><span class="swim-rail"></span>${dots}</div>
      </div>`;
  }).join('');

  return `
    <div class="stats-section">
      <h2 class="stats-section-title">死亡時間軸</h2>
      <div class="dtl-summary">
        全隊累計 <strong>${totalDeaths}</strong> 次陣亡 ·
        最血腥 <strong>${xSessionBtn(deadliest.sid, 'S' + deadliest.sid)}</strong>（${deadliest.n} 死） ·
        最耐命 <strong>${xCharBtn(safest.char, safest.char)}</strong>（${safest.deaths} 死）
      </div>
      <div class="swim swim-scroll" style="--track-min:${sids.length * 16}px">
        <div class="swim-lane swim-axis-row"><span class="swim-name"></span><div class="swim-track">${axisHtml}</div></div>
        ${lanes}
      </div>
      <div class="dtl-caption" id="dtl-caption" aria-live="polite"><span class="dtl-cap-hint">點圓點看死因，圓點越大＝該集死越多次</span></div>
    </div>`;
}

// 點擊死亡圓點：在下方 caption 顯示死因（觸控裝置沒有 hover tooltip，靠這個）
function showDeathCause(el) {
  const cap = document.getElementById('dtl-caption');
  if (!cap) return;
  cap.innerHTML = el.dataset.cap || '';
  cap.closest('.stats-section')?.querySelectorAll('.swim-dot.dtl-sel')
    .forEach(x => x.classList.remove('dtl-sel'));
  el.classList.add('dtl-sel');
}

function renderStats() {
  if (_statsRendered) {
    // 再次進入統計頁：保留既有篩選、排序與頁碼，只確保按鈕狀態與列表同步
    applyRoastGrid();
    applyPraiseGrid();
    requestAnimationFrame(() => updateStatsJumpnavState());
    return;
  }

  const inner = document.getElementById('stats-inner');
  const base  = computeBaseStats();
  if (!base) { inner.innerHTML = '<p class="empty-note">尚無資料</p>'; return; }

  const chars = charStats.characters || [];
  if (!chars.length) {
    renderViewError(inner, '統計資料', 'showView', ['stats']);
    return;
  }

  // 死亡卡（依死亡次數降序）
  const byDeaths = chars.slice().sort((a, b) => b.deaths - a.deaths);
  const maxDeaths = Math.max(...byDeaths.map(c => c.deaths), 1);

  const deathCards = byDeaths.map(c => {
    const intensity = c.deaths === 0 ? '' : c.deaths === maxDeaths ? ' dc-max' : c.deaths >= maxDeaths * 0.6 ? ' dc-high' : '';
    const deathTip = c.deaths === 0 ? '尚未陣亡' : (c.death_notes || []).join('\n');
    return `
      <div class="death-card${intensity}" data-tip="${esc(deathTip)}">
        <div class="dc-avatar av-${esc(c.char)}">
          ${avImg(c.char)}
        </div>
        <div class="dc-name-wrap">
          <span class="dc-char">${xCharBtn(c.char, c.char)}</span>
          <span class="dc-player">${esc(c.player)}</span>
        </div>
        <div class="dc-skull">${icon('skull')}</div>
        <div class="dc-count">${c.deaths}</div>
        <div class="dc-unit">次陣亡</div>
        ${c.downed ? `<div class="dc-downed" title="僅計日誌明確記載的倒地，實際次數遠多於此">另有 ${c.downed} 次倒地紀錄</div>` : ''}
        ${c.death_narrative ? `<p class="dc-narrative">${escInject(c.death_narrative, c)}</p>` : ''}
      </div>`;
  }).join('');

  // 決鬥排行（依勝率排序，不含平手場次計算勝率）
  const withDuels = chars.filter(c => ((c.duels?.wins || 0) + (c.duels?.losses || 0)) > 0)
    .slice().sort((a, b) => {
      const ra = a.duels.wins / (a.duels.wins + a.duels.losses);
      const rb = b.duels.wins / (b.duels.wins + b.duels.losses);
      return rb - ra || b.duels.wins - a.duels.wins;
    });

  const duelRows = withDuels.map((c, rank) => {
    const draws = c.duels.draws || 0;
    const decisive = c.duels.wins + c.duels.losses;
    const total  = decisive + draws;
    const pct    = decisive ? Math.round(c.duels.wins / decisive * 100) : 0;
    const wPct   = total ? Math.round(c.duels.wins    / total * 100) : 0;
    const lPct   = total ? Math.round(c.duels.losses  / total * 100) : 0;
    const dPct   = total ? 100 - wPct - lPct : 0;
    const medal  = rank === 0 ? '🥇' : rank === 1 ? '🥈' : rank === 2 ? '🥉' : '';
    const hlArr = c.duels.highlights || [];
    const duelTip = hlArr.length
      ? hlArr.slice(-3).map(h => `S${h.session_id}：${h.text}`).join('\n').slice(0, 250)
      : '';
    return `
      <div class="duel-row" data-tip="${esc(duelTip)}">
        <div class="dr-av av-${esc(c.char)}">
          ${avImg(c.char)}
        </div>
        <div class="dr-rank">${medal || (rank + 1)}</div>
        <div class="dr-name">
          <span class="dr-char">${xCharBtn(c.char, c.char)}</span>
          <span class="dr-player">${esc(c.player)}</span>
        </div>
        <div class="dr-record">
          <span class="dr-w">${c.duels.wins}勝</span>
          <span class="dr-l">${c.duels.losses}敗</span>
          ${draws > 0 ? `<span class="dr-d">${draws}平</span>` : ''}
          <span class="dr-total">${total}場</span>
        </div>
        <div class="dr-bar-wrap">
          <div class="dr-stack">
            <div class="dr-seg dr-seg-w" style="width:0" data-w="${wPct}%"></div>
            ${dPct > 0 ? `<div class="dr-seg dr-seg-d" style="width:0" data-w="${dPct}%"></div>` : ''}
            <div class="dr-seg dr-seg-l" style="width:0" data-w="${lPct}%"></div>
          </div>
        </div>
        <div class="dr-pct">${pct}%</div>
      </div>`;
  }).join('');

  // 對戰矩陣
  const matchupData = charStats.matchups || [];
  const mmMap = {};
  chars.forEach(a => { mmMap[a.char] = {}; chars.forEach(b => { mmMap[a.char][b.char] = null; }); });
  matchupData.forEach(m => {
    const [ca, cb] = m.chars;
    const [wa, wb] = m.wins;
    const d = m.draws || 0;
    mmMap[ca][cb] = { w: wa, l: wb, d };
    mmMap[cb][ca] = { w: wb, l: wa, d };
  });

  const mmHeaders = chars.map(c => `
    <th class="mm-hdr">
      <div class="mm-hav av-${esc(c.char)}">
        ${avImg(c.char)}
      </div>
      <span class="mm-hchar">${esc(c.char)}</span>
    </th>`).join('');

  const mmRows = chars.map(rowC => {
    const cells = chars.map(colC => {
      if (rowC.char === colC.char) return `<td class="mm-self"></td>`;
      const rec = mmMap[rowC.char]?.[colC.char];
      const rvAct = `${act('openRivalryPoster', rowC.char, colC.char)} style="cursor:pointer" tabindex="0" role="button"`;
      if (!rec) return `<td class="mm-empty" data-tip="${esc(rowC.char)} vs ${esc(colC.char)}&#10;無正式對戰記錄&#10;點擊查看宿敵海報" aria-label="${esc(rowC.char)} 對 ${esc(colC.char)}，無正式對戰記錄，開啟宿敵海報" ${rvAct}>—</td>`;
      const cls = rec.w > rec.l ? 'mm-win' : rec.l > rec.w ? 'mm-lose' : 'mm-even';
      const decisive = rec.w + rec.l;
      const pct = decisive ? Math.round(rec.w / decisive * 100) : 0;
      const tip = `${esc(rowC.char)} vs ${esc(colC.char)}&#10;${rec.w}勝 ${rec.l}敗${rec.d ? ` ${rec.d}平` : ''}&#10;勝率 ${pct}%（勝/決定局）&#10;點擊查看宿敵海報`;
      return `<td class="mm-cell ${cls}" data-tip="${tip}" aria-label="${esc(rowC.char)} 對 ${esc(colC.char)}：${rec.w}勝 ${rec.l}敗${rec.d ? ` ${rec.d}平` : ''}，開啟宿敵海報" ${rvAct}>
        <span class="mm-w">${rec.w}</span><span class="mm-sep">/</span><span class="mm-l">${rec.l}</span>${rec.d > 0 ? `<span class="mm-d">${rec.d}平</span>` : ''}
      </td>`;
    }).join('');
    return `<tr>
      <th class="mm-row-hdr">
        <div class="mm-rav av-${esc(rowC.char)}">
          ${avImg(rowC.char)}
        </div>
        <div class="mm-rnames">
          <span class="mm-rchar">${xCharBtn(rowC.char, rowC.char)}</span>
          <span class="mm-rplayer">${esc(rowC.player)}</span>
        </div>
      </th>${cells}</tr>`;
  }).join('');

  const matchupGrid = matchupData.length ? `
      <h2 class="stats-section-title" style="margin-top:1.5rem">對戰組合戰績</h2>
      <div class="matchup-note-row">↓ 列 = 攻方視角 &nbsp;·&nbsp; 格內：<span class="mm-w-ex">勝</span> / <span class="mm-l-ex">敗</span> &nbsp;·&nbsp; 點選格子查看詳情與宿敵海報</div>
      <div class="matchup-wrap">
        <table class="matchup-matrix">
          <thead><tr><th class="mm-corner">vs</th>${mmHeaders}</tr></thead>
          <tbody>${mmRows}</tbody>
        </table>
      </div>
      <p class="duel-note">* 源自日誌表格記錄；部分場次數據可能略有出入</p>` : '';

  // MVP 排行（依次數降序）
  const byMvp = chars.slice().sort((a, b) => (b.mvp_count || 0) - (a.mvp_count || 0));
  const maxMvp = Math.max(...byMvp.map(c => c.mvp_count || 0), 1);
  const mvpRows = byMvp.map((c, rank) => {
    const count = c.mvp_count || 0;
    const medal = rank === 0 ? '🥇' : rank === 1 ? '🥈' : rank === 2 ? '🥉' : '';
    const pct = Math.round(count / maxMvp * 100);
    // 找出這個角色哪幾集拿到 MVP
    const mvpSessions = Object.entries(awards)
      .filter(([, a]) => a.mvp && a.mvp.includes(c.char))
      .map(([sid, a]) => `S${sid}：${a.mvp_reason || ''}`)
      .join('\n');
    const tip = count === 0 ? '尚未獲選 MVP' : mvpSessions;
    return `
      <div class="duel-row" data-tip="${esc(tip)}">
        <div class="dr-av av-${esc(c.char)}">
          ${avImg(c.char)}
        </div>
        <div class="dr-rank">${medal || (rank + 1)}</div>
        <div class="dr-name">
          <span class="dr-char">${xCharBtn(c.char, c.char)}</span>
          <span class="dr-player">${esc(c.player)}</span>
        </div>
        <div class="dr-record"></div>
        <div class="dr-bar-wrap">
          <div class="dr-bar" style="width:0" data-w="${pct}%"></div>
        </div>
        <div class="dr-pct">${count} 次</div>
      </div>`;
  }).join('');

  const ffSection = renderFriendlyFire();

  inner.innerHTML = `
    <div class="sub-header">
      <div class="sub-rule"><span class="rule-line"></span><h1 class="sub-title">冒 險 統 計</h1><span class="rule-line"></span></div>
    </div>

    <nav class="stats-jumpnav" aria-label="統計區塊">
      ${[
        ['stat-death', 'skull', '死亡'],
        ffSection ? ['stat-ff', 'flame', '友傷'] : null,
        ['stat-mvp', 'trophy', 'MVP'],
        duelRows ? ['stat-duel', 'swords', '決鬥'] : null,
        ['stat-roast', 'chat', '靠北'],
        ['stat-praise', 'star', '稱讚'],
        ['stat-activity', 'trend', '活躍度'],
      ].filter(Boolean).map(([id, ic, label]) =>
        `<button type="button" class="sjn-btn" data-target="${id}" ${act('scrollToStat', id)}>${icon(ic)} ${label}</button>`).join('')}
    </nav>

    <div class="hero-stats-row">
      <div class="hero-stat">
        <div class="hero-icon">${icon('swords')}</div>
        <div class="hero-num" data-count="${base.count}">0</div>
        <div class="hero-label">場冒險</div>
      </div>
      <div class="hero-sep">✦</div>
      <div class="hero-stat">
        <div class="hero-icon">${icon('compass')}</div>
        <div class="hero-num" data-count="${base.weeks}">0</div>
        <div class="hero-label">冒險週數</div>
      </div>
    </div>

    <div class="stat-group" id="stat-death">
      <div class="stats-section">
        <div class="stats-section-title-row">
          <h2 class="stats-section-title">各角色死亡次數</h2>
          <button type="button" class="dro-trigger" ${act('openDeathRoulette')} title="隨機抽一句死法">${icon('wheel')} 死法輪盤</button>
        </div>
        <div class="death-grid">${deathCards}</div>
      </div>
      ${renderDeathTimeline(chars)}
      ${ffSection}
    </div>

    <div class="stat-group" id="stat-mvp">
      <div class="stats-section">
        <h2 class="stats-section-title">各集 MVP 獲選次數</h2>
        <div class="duel-board">${mvpRows}</div>
      </div>
    </div>

    ${duelRows ? `
    <div class="stat-group" id="stat-duel">
      <div class="stats-section">
        <h2 class="stats-section-title">決鬥戰績排行</h2>
        <div class="duel-board">${duelRows}</div>
        <div class="duel-bar-legend">
          <span class="dbl-dot dbl-w"></span>勝
          <span class="dbl-dot dbl-d"></span>平
          <span class="dbl-dot dbl-l"></span>敗
          <span class="dbl-note">（勝率僅計決定局，不含平局）</span>
        </div>
      </div>
      ${matchupData.length ? `<div class="stats-section">${renderMatchupSplits(matchupData)}${matchupGrid}</div>` : ''}
    </div>` : ''}

    <div class="stat-group" id="stat-roast">
      ${renderRoastSection()}
    </div>

    <div class="stat-group" id="stat-praise">
      ${renderPraiseSection()}
    </div>

    <div class="stat-group" id="stat-activity">
      ${renderGrowthGrid(chars)}
    </div>`;

  _statsRendered = true;
  requestAnimationFrame(() => {
    initStatsAnimations(inner); ffInit(); initStatsScrollSpy(inner);
    initStatsJumpnavOverflow(inner);
    // 對戰組合表超出寬度時加右緣淡出提示；捲到最右就拿掉
    inner.querySelectorAll('.matchup-wrap').forEach(w => {
      const upd = () => w.classList.toggle('is-scrollable', w.scrollWidth - w.clientWidth - w.scrollLeft > 4);
      upd();
      w.addEventListener('scroll', upd, { passive: true });
    });
  });
}

let _jumpnavResizeBound = false;
function updateStatsJumpnavState() {
  const nav = document.querySelector('#stats-inner .stats-jumpnav');
  if (!nav) return;
  const scrollable = nav.scrollWidth > nav.clientWidth + 2;
  const atEnd = !scrollable || (nav.scrollWidth - nav.clientWidth - nav.scrollLeft <= 4);
  nav.classList.toggle('is-scrollable', scrollable);
  nav.classList.toggle('at-end', atEnd);
}
function initStatsJumpnavOverflow(inner) {
  const nav = inner?.querySelector('.stats-jumpnav');
  if (!nav) return;
  let tick = false;
  const upd = () => {
    if (tick) return;
    tick = true;
    requestAnimationFrame(() => { tick = false; updateStatsJumpnavState(); });
  };
  updateStatsJumpnavState();
  nav.addEventListener('scroll', upd, { passive: true });
  if (!_jumpnavResizeBound) {
    _jumpnavResizeBound = true;
    window.addEventListener('resize', upd, { passive: true });
  }
}

// 統計頁跳轉列（sticky）標示目前所在區塊
let _statsSpy = null;
function initStatsScrollSpy(inner) {
  _statsSpy?.disconnect();
  const root = document.getElementById('stats-view');
  const btns = [...inner.querySelectorAll('.sjn-btn[data-target]')];
  const targets = btns.map(b => document.getElementById(b.dataset.target)).filter(Boolean);
  if (!root || !targets.length || typeof IntersectionObserver === 'undefined') return;
  const visible = new Set();
  _statsSpy = new IntersectionObserver(entries => {
    entries.forEach(en => en.isIntersecting ? visible.add(en.target.id) : visible.delete(en.target.id));
    // 取文件順序中第一個可見的區塊（友傷在死亡區塊內，可見時優先標友傷）
    const order = targets.map(t => t.id);
    const vis = order.filter(id => visible.has(id));
    const current = vis.includes('stat-ff') ? 'stat-ff' : vis[0];
    if (!current) return;
    btns.forEach(b => {
      const on = b.dataset.target === current;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    });
  }, { root, rootMargin: '-70px 0px -55% 0px', threshold: 0 });
  targets.forEach(t => _statsSpy.observe(t));
}

// ══════════════════════════════════════════════════════════
// 統計頁動畫
// ══════════════════════════════════════════════════════════
function initStatsAnimations(container) {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // 數字 count-up 和頂部英雄區：減少動態時直接顯示終值
  container.querySelectorAll('.hero-num[data-count]').forEach(el => {
    const target = parseInt(el.dataset.count);
    if (reduceMotion) el.textContent = String(target);
    else countUp(el, target, 800);
  });

  if (reduceMotion) {
    container.querySelectorAll('[data-w]').forEach(el => {
      el.style.width = el.dataset.w;
      el.style.setProperty('--bar-w', el.dataset.w);
    });
    container.querySelectorAll('.rg-arrow').forEach(path => {
      path.setAttribute('marker-end', 'url(#rg-ah)');
    });
    return;
  }

  // 死亡卡 / 友軍卡 stagger fade-in：立即觸發
  container.querySelectorAll('.death-card, .ff-card').forEach((el, i) => {
    el.style.animationDelay = `${i * 55}ms`;
    el.classList.add('si-fade-in');
  });

  // bar 動畫：IntersectionObserver，滾動到該 stat-group 才觸發
  const scrollRoot = container.closest('.content-scroll') || null;
  const observer = new IntersectionObserver((entries, obs) => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      entry.target.querySelectorAll('[data-w]').forEach(el => {
        el.style.setProperty('--bar-w', el.dataset.w);
        el.classList.add('bar-anim');
      });
      obs.unobserve(entry.target);
    });
  }, { root: scrollRoot, threshold: 0.15 });

  container.querySelectorAll('.stat-group, .stats-section').forEach(g => {
    observer.observe(g);
  });

  // Arrow draw animation: set initial hidden state, then animate on scroll-into-view
  container.querySelectorAll('.rg-arrow').forEach(path => {
    const len = path.getTotalLength?.() || 0;
    path.style.strokeDasharray = `${len}`;
    path.style.strokeDashoffset = `${len}`;
  });
  const rgWrap = container.querySelector('.rg-wrap');
  if (rgWrap) {
    const rgObs = new IntersectionObserver((entries, rgO) => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        // Double rAF: ensure initial dashoffset state is painted before transition starts
        requestAnimationFrame(() => requestAnimationFrame(() => {
          entry.target.querySelectorAll('.rg-arrow').forEach((path, i) => {
            setTimeout(() => {
              path.style.strokeDashoffset = '0';
              const onEnd = e => {
                if (e.propertyName === 'stroke-dashoffset') {
                  path.setAttribute('marker-end', 'url(#rg-ah)');
                  path.removeEventListener('transitionend', onEnd);
                }
              };
              path.addEventListener('transitionend', onEnd);
              setTimeout(() => path.setAttribute('marker-end', 'url(#rg-ah)'), 1300);
            }, i * 90);
          });
        }));
        rgO.unobserve(entry.target);
      });
    }, { root: scrollRoot, threshold: 0.1 });
    rgObs.observe(rgWrap);
  }
}

function countUp(el, target, duration) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.textContent = String(target);
    return;
  }
  const start = performance.now();
  function step(now) {
    const t = Math.min((now - start) / duration, 1);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = Math.round(eased * target);
    if (t < 1) requestAnimationFrame(step);
  }
  el.textContent = '0';
  requestAnimationFrame(step);
}

// ══════════════════════════════════════════════════════════
// 友軍傷害榜
// ══════════════════════════════════════════════════════════
function renderFriendlyFire() {
  if (!ffStats?.incidents?.length) return '';
  const incidents = ffStats.incidents;

  // Build counts
  const perpCount = {}, victimCount = {};
  CHAR_ORDER.forEach(c => { perpCount[c] = 0; victimCount[c] = 0; });
  incidents.forEach(inc => {
    if (inc.perp   in perpCount)   perpCount[inc.perp]++;
    if (inc.victim in victimCount) victimCount[inc.victim]++;
  });
  const maxPerp   = Math.max(...Object.values(perpCount), 1);
  const maxVictim = Math.max(...Object.values(victimCount), 1);

  const perpSorted   = [...CHAR_ORDER].sort((a,b) => perpCount[b]   - perpCount[a]);
  const victimSorted = [...CHAR_ORDER].sort((a,b) => victimCount[b] - victimCount[a]);

  function miniBar(char, count, max, isPerp) {
    const pct = (count / max * 100).toFixed(1);
    const barClass = isPerp ? 'ff-mini-bar-perp' : 'ff-mini-bar-victim';
    return `
      <div class="ff-mini-row">
        <div class="ff-mini-av av-${esc(char)}">
          ${avImg(char)}
        </div>
        <div class="ff-mini-info">
          <div class="ff-mini-name">${esc(char)}</div>
          <div class="rb-bar-track"><div class="${barClass}" data-w="${pct}%" style="width:0"></div></div>
        </div>
        <span class="ff-mini-count">${count}</span>
      </div>`;
  }

  const perpRows   = perpSorted.map(c => miniBar(c, perpCount[c],   maxPerp,   true)).join('');
  const victimRows = victimSorted.map(c => miniBar(c, victimCount[c], maxVictim, false)).join('');

  const pills = ['全部', ...CHAR_ORDER].map(c =>
    `<button type="button" class="ff-pill${c === '全部' ? ' ff-pill-active' : ''}" data-ff-filter="${esc(c)}" aria-pressed="${c === '全部' ? 'true' : 'false'}" ${act('ffSetFilter', c)}>${esc(c)}</button>`
  ).join('');

  const cards = incidents.map((inc, idx) => {
    const sRef = sessions.find(s => s.id === inc.session);
    const epLabel = sRef ? `第 ${inc.session} 集・${sRef.title}` : `第 ${inc.session} 集`;
    return `
    <div class="ff-card" data-perp="${esc(inc.perp)}" data-victim="${esc(inc.victim)}" data-idx="${idx}">
      <div class="ff-head">
        <span class="ff-who" title="兇手">
          <span class="ff-av av-${esc(inc.perp)}">${avImg(inc.perp)}</span>
          <span class="ff-name ff-perp">${xCharBtn(inc.perp, inc.perp)}</span>
        </span>
        <span class="ff-arrow" aria-label="傷到">→</span>
        <span class="ff-who" title="受害者">
          <span class="ff-av av-${esc(inc.victim)}">${avImg(inc.victim)}</span>
          <span class="ff-name ff-victim">${xCharBtn(inc.victim, inc.victim)}</span>
        </span>
        <span class="ff-method">${esc(inc.method)}</span>
      </div>
      <div class="ff-chapter">${xSessionBtn(inc.session, epLabel)}</div>
      <p class="ff-desc">${esc(inc.desc)}</p>
    </div>`;
  }).join('');

  return `
    <div class="stats-section" id="stat-ff">
      <h2 class="stats-section-title">${icon('flame')} 友軍傷害榜</h2>
      <div class="ff-ranking">
        <div class="ff-ranking-col">
          <div class="ff-ranking-label">最愛打人</div>
          <div class="ff-mini-board">${perpRows}</div>
        </div>
        <div class="ff-ranking-col">
          <div class="ff-ranking-label">最常被揍</div>
          <div class="ff-mini-board">${victimRows}</div>
        </div>
      </div>
      <div class="ff-toolbar">
        <div class="ff-pills">${pills}</div>
        <div class="ff-sort">
          <button type="button" class="ff-sort-btn ff-sort-active" data-ff-sort="desc" aria-pressed="true" ${act('ffSetSort', 'desc')}>最新</button>
          <button type="button" class="ff-sort-btn" data-ff-sort="asc" aria-pressed="false" ${act('ffSetSort', 'asc')}>最舊</button>
        </div>
      </div>
      <div class="ff-list" id="ff-list">${cards}</div>
      <button type="button" class="ff-expand-btn" id="ff-expand-btn" aria-expanded="false" ${act('ffExpand')} style="display:none">查看全部 <span id="ff-hidden-count"></span> 筆</button>
    </div>`;
}

const FF_PREVIEW = 6;

function ffSetFilter(char) {
  _ffFilter = char;
  document.querySelectorAll('.ff-pill').forEach(p => {
    const on = p.dataset.ffFilter === char;
    p.classList.toggle('ff-pill-active', on);
    p.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  _ffApply(false);
}

function ffSetSort(dir) {
  _ffSort = dir;
  document.querySelectorAll('.ff-sort-btn').forEach(b => {
    const on = b.dataset.ffSort === dir;
    b.classList.toggle('ff-sort-active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  _ffApply(false);
}

function ffExpand() {
  _ffApply(true);
  const btn = document.getElementById('ff-expand-btn');
  if (btn) { btn.style.display = 'none'; btn.setAttribute('aria-expanded', 'true'); }
}

function _ffApply(expanded) {
  const list  = document.getElementById('ff-list');
  const btn   = document.getElementById('ff-expand-btn');
  const cntEl = document.getElementById('ff-hidden-count');
  if (!list) return;

  // Sort DOM nodes by data-idx
  const cards = Array.from(list.querySelectorAll('.ff-card'));
  cards.sort((a, b) => {
    const diff = parseInt(a.dataset.idx) - parseInt(b.dataset.idx);
    return _ffSort === 'desc' ? -diff : diff;
  });
  cards.forEach(c => list.appendChild(c));

  let visible = 0, hidden = 0;
  cards.forEach(card => {
    const match = _ffFilter === '全部'
      || card.dataset.perp   === _ffFilter
      || card.dataset.victim === _ffFilter;
    if (!match) {
      card.style.display = 'none';
    } else if (!expanded && _ffFilter === '全部' && visible >= FF_PREVIEW) {
      card.style.display = 'none';
      hidden++;
    } else {
      card.style.display = '';
      visible++;
    }
  });

  if (btn) {
    if (hidden > 0) {
      if (cntEl) cntEl.textContent = hidden;
      btn.style.display = '';
    } else {
      btn.style.display = 'none';
    }
  }
}

function ffInit() {
  _ffFilter = '全部';
  _ffSort   = 'desc';
  _ffApply(false);
}

// ══════════════════════════════════════════════════════════
// 對戰勝率一覽（split bars）
// ══════════════════════════════════════════════════════════
function renderMatchupSplits(matchupData) {
  if (!matchupData.length) return '';
  const pairs = matchupData.map(m => {
    const [ca, cb] = m.chars;
    const [wa, wb] = m.wins;
    const d = m.draws || 0;
    const decisive = wa + wb;
    const pctA = decisive ? Math.round(wa / decisive * 100) : 50;
    const avA = `<div class="msp-av av-${esc(ca)}">${avImg(ca)}</div>`;
    const avB = `<div class="msp-av av-${esc(cb)}">${avImg(cb)}</div>`;
    const pctB = 100 - pctA;
    return `
      <div class="msp-row">
        <div class="msp-av-group">${avA}<span class="msp-name msp-a">${esc(ca)}</span></div>
        <div class="msp-pct msp-pct-a">${pctA}%</div>
        <div class="msp-bar-wrap"><div class="msp-fill" style="width:0" data-w="${pctA}%"></div></div>
        <div class="msp-pct msp-pct-b">${pctB}%</div>
        <div class="msp-av-group msp-bside"><span class="msp-name msp-b">${esc(cb)}</span>${avB}</div>
        <div class="msp-score">${wa}–${wb}${d > 0 ? ` (${d}平)` : ''}</div>
      </div>`;
  }).join('');
  return `
      <h2 class="stats-section-title">對戰勝率一覽</h2>
      <div class="msp-board">${pairs}</div>
      <p class="duel-note">綠色條 = 左方勝場比例；底色 = 右方勝場</p>`;
}

// ══════════════════════════════════════════════════════════
// 靠北語錄大全
// ══════════════════════════════════════════════════════════
const asArr = v => Array.isArray(v) ? v : [v];

const ROAST_PAGE_SIZE = 24;
let _praiseFilter     = new Set();
let _praisePairFilter = null;
let _praiseFiltered   = null;
let _praisePage       = 1;
let _praiseSort       = 'desc';

let _roastFilter     = new Set();
let _roastPairFilter = null;   // {from, to} or null
let _roastFiltered   = null;   // null = 全部；array = 未排序篩選結果
let _roastPage       = 1;
let _roastSort       = 'desc'; // 'desc' | 'asc' | 'hot'

function _roastAll() {
  return roastStats.quotes || roastStats.highlights || [];
}

// 配對 key 與「每種配對出現次數」表（靠北/稱讚共用）。
const _pairKey    = r => asArr(r.from).join(',') + '→' + asArr(r.to).join(',');
const _pairCounts = all => {
  const pc = {};
  all.forEach(r => { const k = _pairKey(r); pc[k] = (pc[k] || 0) + 1; });
  return pc;
};

function _sortedQuotes(quotes) {
  const q = quotes.slice();
  if (_roastSort === 'asc') return q.sort((a, b) => a.session - b.session);
  if (_roastSort === 'hot') {
    // 配對次數於資料載入後固定，快取於 roastStats 避免每次排序/翻頁重算
    const pc = (roastStats._pc ||= _pairCounts(_roastAll()));
    return q.sort((a, b) => (pc[_pairKey(b)] - pc[_pairKey(a)]) || (b.session - a.session));
  }
  return q.sort((a, b) => b.session - a.session);
}

function setRoastSort(mode) {
  _roastSort = mode;
  // 稱讚區按鈕也帶 rq-* class（共用樣式），選取一律限定在靠北區，避免兩區互相干擾
  document.querySelectorAll('#rq-section .rq-sort-btn').forEach(btn => {
    const on = btn.dataset.sort === mode;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  _roastPage = 1;
  applyRoastGrid();
}

function applyRoastGrid() {
  const quotes = _sortedQuotes(_roastFiltered ?? _roastAll());
  const total  = quotes.length;
  const totalPages = Math.max(1, Math.ceil(total / ROAST_PAGE_SIZE));
  _roastPage = Math.min(Math.max(_roastPage, 1), totalPages);

  const start = (_roastPage - 1) * ROAST_PAGE_SIZE;
  const pageQuotes = quotes.slice(start, start + ROAST_PAGE_SIZE);

  const countEl = document.getElementById('rq-count');
  if (countEl) countEl.textContent = total;

  const grid = document.getElementById('rq-grid');
  if (grid) {
    grid.innerHTML = total === 0
      ? `<div class="rq-empty">（${_roastPairFilter
          ? esc(_roastPairFilter.from) + ' → ' + esc(_roastPairFilter.to) + ' 無靠北紀錄'
          : '無符合語錄'}）</div>`
      : pageQuotes.map(q => renderQuoteCard(q, 'roast')).join('');
  }

  const pager = document.getElementById('rq-pager');
  if (!pager) return;
  if (totalPages <= 1) { pager.innerHTML = ''; return; }
  pager.innerHTML = `
    <button class="rq-pg-btn" ${act('setRoastPage', _roastPage - 1)}
            ${_roastPage <= 1 ? 'disabled' : ''}>← 上頁</button>
    <span class="rq-pg-info">第 ${_roastPage} / ${totalPages} 頁</span>
    <button class="rq-pg-btn" ${act('setRoastPage', _roastPage + 1)}
            ${_roastPage >= totalPages ? 'disabled' : ''}>下頁 →</button>`;
}

function setRoastPage(n) {
  _roastPage = n;
  applyRoastGrid();
  document.getElementById('rq-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function clearRoastFilter() {
  _roastFilter.clear();
  _roastPairFilter = null;
  _roastFiltered   = null;
  _roastPage       = 1;
  document.querySelectorAll('#rq-section .rq-filter-btn').forEach(btn => {
    btn.classList.remove('active');
    btn.setAttribute('aria-pressed', 'false');
  });
  document.querySelectorAll('.rg-arrow-group.rg-active').forEach(el => el.classList.remove('rg-active'));
  const clearBtn = document.getElementById('rq-clear-btn');
  if (clearBtn) clearBtn.classList.add('hidden');
  applyRoastGrid();
}

function filterRoastQuotes(charName) {
  _roastPairFilter = null;
  document.querySelectorAll('.rg-arrow-group.rg-active').forEach(el => el.classList.remove('rg-active'));

  if (_roastFilter.has(charName)) {
    _roastFilter.delete(charName);
  } else {
    _roastFilter.add(charName);
  }

  document.querySelectorAll('#rq-section .rq-filter-btn').forEach(btn => {
    const on = _roastFilter.has(btn.dataset.char);
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });

  const clearBtn = document.getElementById('rq-clear-btn');
  if (clearBtn) clearBtn.classList.toggle('hidden', _roastFilter.size === 0);

  const quotes = _roastAll();
  const filtered = _roastFilter.size === 0
    ? quotes
    : quotes.filter(q => {
        const all = [...asArr(q.from), ...asArr(q.to)];
        return [..._roastFilter].every(c => all.includes(c));
      });

  _roastFiltered = _roastFilter.size === 0 ? null : filtered.slice();
  _roastPage = 1;
  applyRoastGrid();
}

function filterRoastByPair(from, to) {
  const sameFrom = _roastPairFilter?.from === from;
  const sameTo   = _roastPairFilter?.to   === to;

  if (sameFrom && sameTo) {
    clearRoastFilter();
    return;
  }

  _roastFilter.clear();
  _roastPairFilter = { from, to };

  document.querySelectorAll('#rq-section .rq-filter-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelectorAll('.rg-arrow-group.rg-active').forEach(el => el.classList.remove('rg-active'));
  const activeArrow = document.querySelector(`.rg-arrow-group[data-pair="${esc(from)}→${esc(to)}"]`);
  if (activeArrow) activeArrow.classList.add('rg-active');

  const clearBtn = document.getElementById('rq-clear-btn');
  if (clearBtn) clearBtn.classList.remove('hidden');

  const filtered = _roastAll().filter(q =>
    asArr(q.from).includes(from) && asArr(q.to).includes(to)
  );
  _roastFiltered = filtered.slice();
  _roastPage = 1;
  applyRoastGrid();
  document.getElementById('rq-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ── 語錄 Modal（靠北 / 稱讚共用，差異由 QUOTE_MODAL 設定驅動）────
// pfx 對應兩套各自的 CSS 主題（rm- 深色靠北 / pm- 羊皮紙稱讚），
// 結構與行為完全相同，只在標籤、箭頭、資料來源不同。
const QUOTE_MODAL = {
  roast:  { pfx: 'rm', arrow: '→', fromLabel: '靠北方',  toLabel: '被靠對象',   getAll: () => _roastAll() },
  praise: { pfx: 'pm', arrow: '✦', fromLabel: '稱讚方', toLabel: '被稱讚對象', getAll: () => _praiseAll() },
};
const _qmCurrent      = { roast: null, praise: null };
const _qmEscHandlers  = {
  roast:  e => { if (e.key === 'Escape') closeQuoteModal('roast'); },
  praise: e => { if (e.key === 'Escape') closeQuoteModal('praise'); },
};

function _quoteModalInit(kind) {
  const { pfx } = QUOTE_MODAL[kind];
  if (document.getElementById(`${pfx}-overlay`)) return;
  const el = document.createElement('div');
  el.id = `${pfx}-overlay`;
  el.className = `${pfx}-overlay`;
  el.innerHTML = `
    <div class="${pfx}-dialog" id="${pfx}-dialog">
      <button class="${pfx}-close" ${act('closeQuoteModal', kind)} title="關閉 (Esc)" aria-label="關閉">✕</button>
      <div class="${pfx}-header" id="${pfx}-header"></div>
      <div class="${pfx}-quote" id="${pfx}-quote"></div>
      <div class="${pfx}-divider"></div>
      <div class="${pfx}-desc" id="${pfx}-desc"></div>
      <div class="qm-actions">
        <button class="qm-copy" ${act('copyQuoteImage', kind)} title="複製成圖片，方便分享">${icon('copy')} 複製圖片</button>
      </div>
    </div>`;
  el.addEventListener('click', e => { if (e.target === el) closeQuoteModal(kind); });
  document.body.appendChild(el);
}

function openQuoteModal(kind, q) {
  _quoteModalInit(kind);
  _qmCurrent[kind] = q;
  const { pfx, arrow, fromLabel, toLabel } = QUOTE_MODAL[kind];
  const overlay = document.getElementById(`${pfx}-overlay`);
  const froms = asArr(q.from), tos = asArr(q.to);
  const sRef  = sessions.find(s => s.id === q.session);

  const charBlock = (chars, label) => {
    const avatars = chars.map(c => `
      <div class="${pfx}-av av-${esc(c)}">
        ${avImg(c, 64, true)}
      </div>`).join('');
    const names = chars.map(c => xCharBtn(c, c)).join('、');
    return `
      <div class="${pfx}-char-block">
        <div class="${pfx}-char-label">${label}</div>
        <div class="${pfx}-av-group">${avatars}</div>
        <div class="${pfx}-char-names">${names}</div>
      </div>`;
  };

  const epTitle = sRef ? `第 ${q.session} 集・${sRef.title}` : `第 ${q.session} 集`;
  document.getElementById(`${pfx}-header`).innerHTML = `
    <div class="${pfx}-actors-row">
      ${charBlock(froms, fromLabel)}
      <span class="${pfx}-arrow">${arrow}</span>
      ${charBlock(tos, toLabel)}
    </div>
    <div class="${pfx}-ep-title">${xSessionBtn(q.session, epTitle)}</div>`;

  document.getElementById(`${pfx}-quote`).textContent = q.quote ? `「${q.quote}」` : '';
  document.getElementById(`${pfx}-desc`).textContent  = q.desc || '';

  overlay.classList.remove(`${pfx}-closing`);   // 關閉淡出中又重開：取消關閉
  overlay.classList.add(`${pfx}-open`);
  document.addEventListener('keydown', _qmEscHandlers[kind]);
  _modalOpened(overlay, kind === 'roast' ? '靠北語錄' : '稱讚語錄');
}

function closeQuoteModal(kind) {
  const { pfx } = QUOTE_MODAL[kind];
  const overlay = document.getElementById(`${pfx}-overlay`);
  if (!overlay) return;
  document.removeEventListener('keydown', _qmEscHandlers[kind]);
  _modalClosed(overlay);
  overlay.classList.add(`${pfx}-closing`);
  _afterClose(overlay, pfx);
}

// 彈窗淡出結束才移除 open。淡出途中若又被打開（closing 已被拿掉），就不要關。
// 避免重複掛載監聽器，並加 setTimeout 備援（reduce-motion 或無 transition 時也能確實關閉）。
function _afterClose(overlay, pfx) {
  if (overlay._closeEnd) {
    overlay.removeEventListener('transitionend', overlay._closeEnd);
    overlay._closeEnd = null;
  }
  clearTimeout(overlay._closeTimer);
  const finish = () => {
    if (overlay._closeEnd) {
      overlay.removeEventListener('transitionend', overlay._closeEnd);
      overlay._closeEnd = null;
    }
    clearTimeout(overlay._closeTimer);
    if (overlay.classList.contains(`${pfx}-closing`)) {
      overlay.classList.remove(`${pfx}-open`, `${pfx}-closing`);
    }
  };
  overlay._closeEnd = e => { if (e.target === overlay) finish(); };
  overlay.addEventListener('transitionend', overlay._closeEnd);
  overlay._closeTimer = setTimeout(finish, 450);
}

// ── 死法輪盤 Modal（角色 death_notes 隨機抽一句，真圓盤旋轉） ──
// 各角色色系由 charColor() 讀 style.css 的 --c-{slug}，與全站頭像色一致
// 角色代表色單一來源：style.css :root 的 --c-{slug}（頭像、對話框、輪盤共用）
const CHAR_SLUG = { 影心: 'shadowheart', 阿斯代倫: 'astarion', 曹: 'cao', 卡拉克: 'karlach', 貓咕咕: 'maogugu' };
const _charColorCache = {};
function charColor(c, variant = '') {
  const key = c + variant;
  if (!(key in _charColorCache)) {
    const slug = CHAR_SLUG[c];
    _charColorCache[key] = slug
      ? getComputedStyle(document.documentElement).getPropertyValue(`--c-${slug}${variant}`).trim()
      : '';
  }
  return _charColorCache[key] || '#8a7d63';
}
let _droActivePool   = [];   // 目前輪盤上的 note 陣列（依角色分組，決定弧段大小）
let _droCumulative   = 0;    // 累計旋轉角度（只增不減，避免視覺倒轉）
let _droSpinning     = false;
let _droSpinTimer    = null;
let _droSpinEnd      = null;
const _droEscHandler = e => { if (e.key === 'Escape') closeDeathRoulette(); };

// ── Canvas 分享卡統一配色與外框常數（contract.md） ──────────
const SHARE_THEME = {
  bg:     '#f5ecd8',   // --parchment
  border: '#d9c490',   // --parchment-dk
  rule:   '#e2d6b4',
  ink:    '#180e04',   // --ink
  mute:   '#674b2d',   // --ink-light
  accent: '#7a1515',   // --crimson
  font:   '"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif',
  footer: '前進柏德之門・冒險日誌　deromanx.github.io/bg3-journal',
};
function _drawShareFrame(ctx, w, h) {
  ctx.fillStyle = SHARE_THEME.bg;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = SHARE_THEME.border;
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, w - 2, h - 2);
  ctx.strokeStyle = SHARE_THEME.rule;
  ctx.lineWidth = 1;
  ctx.strokeRect(14, 14, w - 28, h - 28);
}

// death_notes 原始格式為「第N集 死因描述」，拆出集數以便對照 sessions；
// 若該角色同一集有決鬥花絮（duels.highlights），一併附上作為更詳細的情境描述
// （既有本地資料重組，不需額外呼叫 Gemini；只有部分死亡與決鬥同集，其餘沒有花絮可附）
function _droPool() {
  const chars = charStats.characters || [];
  const pool = [];
  chars.forEach(c => {
    const hlBySid = {};
    (c.duels?.highlights || []).forEach(h => { hlBySid[h.session_id] = h.text; });
    (c.death_notes || []).forEach(note => {
      const m = note.match(/^第(\d+)集\s*(.*)$/);
      const sid = m ? parseInt(m[1]) : null;
      const desc = m ? m[2] : note;
      const hl = sid !== null ? hlBySid[sid] : undefined;
      pool.push({ char: c.char, note, sid, desc, hl });
    });
  });
  return pool;
}

function droJumpToSession(sid) {
  closeDeathRoulette();
  loadSession(sid);
}

// 依目前 pool 重繪輪盤扇形（每則死法佔等角扇形，同角色連續排列形成同色弧段），
// 並在每個角色弧段中點放置頭像標記（隨輪盤一起旋轉，像真實輪盤上的刻度）
function _droBuildWheel(pool) {
  _droActivePool = pool;
  const wheel  = document.getElementById('dro-wheel');
  const marks  = document.getElementById('dro-wheel-chars');
  const btn    = document.getElementById('dro-spin-btn');
  if (!wheel) return;
  wheel.style.transition = 'none';
  wheel.style.transform  = 'rotate(0deg)';
  void wheel.offsetHeight;
  wheel.style.transition = '';
  _droCumulative = 0;
  if (marks) marks.innerHTML = '';

  if (!pool.length) {
    wheel.style.background = 'var(--gold-faint)';
    if (btn) btn.disabled = true;
    return;
  }
  if (btn) btn.disabled = false;
  const seg = 360 / pool.length;
  const stops = pool.map((note, i) => {
    const color = charColor(note.char);
    return `${color} ${(i * seg).toFixed(3)}deg ${((i + 1) * seg).toFixed(3)}deg`;
  }).join(', ');
  wheel.style.background = `conic-gradient(from 0deg, ${stops})`;

  // 找出每個角色連續弧段的中點角度，各放一個頭像標記
  // 半徑取自 .dro-wheel-wrap 的 --dro-mark-r CSS 變數，行動版縮小輪盤時自動等比縮放
  if (marks) {
    let i = 0;
    const markHtml = [];
    while (i < pool.length) {
      const char = pool[i].char;
      let j = i;
      while (j < pool.length && pool[j].char === char) j++;
      const midAngle = ((i + j) / 2) * seg;
      markHtml.push(`
        <div class="dro-wheel-mark" style="transform:rotate(${midAngle.toFixed(2)}deg) translateY(calc(-1 * var(--dro-mark-r)))">
          ${avImg(char, null)}
        </div>`);
      i = j;
    }
    marks.innerHTML = markHtml.join('');
  }
}

function _droInit() {
  if (document.getElementById('dro-overlay')) return;
  const el = document.createElement('div');
  el.id = 'dro-overlay';
  el.className = 'dro-overlay';
  el.innerHTML = `
    <div class="dro-dialog">
      <span class="dro-corner dro-corner-tl">✦</span>
      <span class="dro-corner dro-corner-tr">✦</span>
      <span class="dro-corner dro-corner-bl">✦</span>
      <span class="dro-corner dro-corner-br">✦</span>
      <button class="dro-close" ${act('closeDeathRoulette')} title="關閉 (Esc)" aria-label="關閉">✕</button>
      <div class="dro-title-row">
        <span class="dro-title-line"></span>
        <div class="dro-title">${icon('wheel')} 死 法 輪 盤</div>
        <span class="dro-title-line"></span>
      </div>
      <div class="dro-wheel-wrap">
        <div class="dro-wheel-rays"></div>
        <div class="dro-wheel-glow"></div>
        <div class="dro-wheel-pegs">${Array.from({ length: 20 }, (_, i) =>
          `<span class="dro-peg" style="transform:rotate(${i * 18}deg) translateY(calc(-1 * var(--dro-peg-r)))"></span>`).join('')}</div>
        <div class="dro-sparks" id="dro-sparks">${Array.from({ length: 14 }, (_, i) =>
          `<div class="dro-spark-arm" style="transform:rotate(${i * (360 / 14)}deg)"><span class="dro-spark" style="animation-delay:${(i % 3) * 0.03}s"></span></div>`).join('')}</div>
        <div class="dro-wheel-pointer">
          <div class="dro-pointer-blade"></div>
        </div>
        <div class="dro-wheel" id="dro-wheel">
          <div class="dro-wheel-chars" id="dro-wheel-chars"></div>
          <div class="dro-wheel-hub">${icon('skull')}</div>
        </div>
        <div class="dro-wheel-burst" id="dro-wheel-burst"></div>
      </div>
      <div class="dro-result" id="dro-result" aria-live="polite">
        <div class="dro-result-hint">轉動輪盤，看看誰又死了</div>
      </div>
      <div class="dro-actions">
        <button class="dro-btn" id="dro-spin-btn" ${act('spinDeathRoulette')}>${icon('wheel')} 轉動輪盤</button>
        <button class="dro-btn dro-btn-ghost" ${act('closeDeathRoulette')}>關閉</button>
      </div>
    </div>`;
  el.addEventListener('click', e => { if (e.target === el) closeDeathRoulette(); });
  document.body.appendChild(el);
}

function openDeathRoulette() {
  _droInit();
  document.getElementById('dro-result').innerHTML = '<div class="dro-result-hint">轉動輪盤，看看誰又死了</div>';
  _droBuildWheel(_droPool());
  const overlay = document.getElementById('dro-overlay');
  overlay.classList.remove('dro-closing');
  overlay.classList.add('dro-open');
  document.addEventListener('keydown', _droEscHandler);
  _modalOpened(overlay, '死法輪盤');
}

function closeDeathRoulette() {
  const overlay = document.getElementById('dro-overlay');
  if (!overlay) return;
  const wheel = document.getElementById('dro-wheel');
  const btn = document.getElementById('dro-spin-btn');
  if (_droSpinEnd && wheel) {
    wheel.removeEventListener('transitionend', _droSpinEnd);
    _droSpinEnd = null;
  }
  clearTimeout(_droSpinTimer);
  _droSpinTimer = null;
  _droSpinning = false;
  wheel?.classList.remove('dro-blurring');
  if (btn) btn.disabled = !_droActivePool.length;
  document.removeEventListener('keydown', _droEscHandler);
  _modalClosed(overlay);
  overlay.classList.add('dro-closing');
  _afterClose(overlay, 'dro');
}

function spinDeathRoulette() {
  if (_droSpinning || !_droActivePool.length) return;
  const pool   = _droActivePool;
  const wheel  = document.getElementById('dro-wheel');
  const btn    = document.getElementById('dro-spin-btn');
  const result = document.getElementById('dro-result');
  const wrap   = document.getElementById('dro-wheel')?.closest('.dro-wheel-wrap');
  const dialog = document.querySelector('.dro-dialog');
  const burst  = document.getElementById('dro-wheel-burst');
  const sparks = document.getElementById('dro-sparks');

  const targetIdx = Math.floor(Math.random() * pool.length);
  const seg = 360 / pool.length;
  const jitter = (Math.random() - 0.5) * seg * 0.6; // 落點在扇形內小幅偏移，避免總是正中央
  const targetAngle = ((targetIdx + 0.5) * seg + jitter + 360) % 360;
  const desiredR = (360 - targetAngle) % 360;

  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const extraSpins = reduceMotion ? 0 : 5 + Math.floor(Math.random() * 3);
  const deltaForward = ((desiredR - (_droCumulative % 360)) + 360) % 360;
  _droCumulative += extraSpins * 360 + deltaForward;

  const reveal = () => {
    if (_droSpinEnd && wheel) {
      wheel.removeEventListener('transitionend', _droSpinEnd);
      _droSpinEnd = null;
    }
    clearTimeout(_droSpinTimer);
    _droSpinTimer = null;
    if (!_droSpinning) return;
    const r = pool[targetIdx];
    const color = charColor(r.char);
    const sRef = r.sid ? sessions.find(s => s.id === r.sid) : null;
    const epLine = sRef
      ? `<button class="dro-result-ep" ${act('droJumpToSession', r.sid)} title="前往該集日誌">
           ${icon('journal')} ${esc(sRef.chapter)}・${esc(sRef.title)}${sRef.dateDisplay ? `　${esc(sRef.dateDisplay)}` : ''}
         </button>`
      : (r.sid ? `<div class="dro-result-ep-plain">${icon('journal')} ${esc(chapterOf(r.sid))}</div>` : '');
    const hlLine = r.hl ? `<div class="dro-result-hl">${icon('swords')} ${esc(r.hl)}</div>` : '';
    result.innerHTML = `
      <div class="dro-result-avatar av-${esc(r.char)}" style="border-color:${color};box-shadow:0 0 24px ${color}88, 0 0 60px ${color}44">
        ${avImg(r.char, 72)}
      </div>
      <div class="dro-result-text">
        <div class="dro-result-desc">${esc(r.char)}：${esc(r.desc)}</div>
        ${hlLine}
        ${epLine}
      </div>`;
    result.style.boxShadow = `0 0 30px ${color}33, inset 0 0 20px ${color}1a`;
    result.classList.remove('dro-result-pop'); void result.offsetWidth; result.classList.add('dro-result-pop');
    wheel.classList.remove('dro-blurring');
    _droSpinning = false;
    btn.disabled = false;

    if (!reduceMotion) {
      wrap?.classList.remove('dro-landed'); void wrap?.offsetWidth; wrap?.classList.add('dro-landed');
      if (burst) { burst.style.background = `radial-gradient(circle, ${color}99 0%, transparent 70%)`; burst.classList.remove('dro-burst-play'); void burst.offsetWidth; burst.classList.add('dro-burst-play'); }
      if (sparks) {
        sparks.style.setProperty('--spark-color', color);
        sparks.classList.remove('dro-sparks-play'); void sparks.offsetWidth; sparks.classList.add('dro-sparks-play');
      }
      dialog?.classList.remove('dro-shake'); void dialog?.offsetWidth; dialog?.classList.add('dro-shake');
    }
  };

  _droSpinning = true;
  btn.disabled = true;
  result.innerHTML = `<div class="dro-result-hint">${icon('wheel')} 轉動中…</div>`;
  wheel.classList.add('dro-blurring');

  if (reduceMotion) {
    wheel.style.transition = 'none';
    wheel.style.transform  = `rotate(${_droCumulative}deg)`;
    reveal();
    return;
  }
  wheel.style.transform = `rotate(${_droCumulative}deg)`;
  _droSpinEnd = e => {
    if (e.target !== wheel || e.propertyName !== 'transform') return;
    reveal();
  };
  wheel.addEventListener('transitionend', _droSpinEnd);
  // 保護閥：若 transitionend 因視窗切換/樣式異常未觸發，最多 6 秒強制揭曉解鎖
  _droSpinTimer = setTimeout(reveal, 6000);
}

// ── 宿敵對戰海報 Modal ────────────────────────────────────────
let _rvCurrent = null; // { charA, charB, rec, highlights }
const _rvEscHandler = e => { if (e.key === 'Escape') closeRivalryPoster(); };

function getMatchupRecord(charA, charB) {
  const m = (charStats.matchups || []).find(mm =>
    (mm.chars[0] === charA && mm.chars[1] === charB) ||
    (mm.chars[0] === charB && mm.chars[1] === charA));
  if (!m) return { w: 0, l: 0, d: 0 };
  const [ca] = m.chars;
  const [wa, wb] = m.wins;
  const d = m.draws || 0;
  return ca === charA ? { w: wa, l: wb, d } : { w: wb, l: wa, d };
}

function getRivalryHighlights(charA, charB) {
  const chars = charStats.characters || [];
  const ca = chars.find(c => c.char === charA);
  const cb = chars.find(c => c.char === charB);
  const pool = [...(ca?.duels?.highlights || []), ...(cb?.duels?.highlights || [])];
  const seen = new Set();
  const matched = [];
  for (const h of pool) {
    if (!h.text || !h.text.includes(charA) || !h.text.includes(charB)) continue;
    const key = h.session_id + '|' + h.text;
    if (seen.has(key)) continue;
    seen.add(key);
    matched.push(h);
  }
  return matched.sort((a, b) => b.session_id - a.session_id);
}

function _rvInit() {
  if (document.getElementById('rv-overlay')) return;
  const el = document.createElement('div');
  el.id = 'rv-overlay';
  el.className = 'rv-overlay';
  el.innerHTML = `
    <div class="rv-dialog">
      <button class="rv-close" ${act('closeRivalryPoster')} title="關閉 (Esc)" aria-label="關閉">✕</button>
      <div class="rv-poster" id="rv-poster"></div>
      <div class="qm-actions">
        <button class="qm-copy" ${act('copyRivalryImage')} title="複製成圖片，方便分享">${icon('copy')} 複製圖片</button>
      </div>
    </div>`;
  el.addEventListener('click', e => { if (e.target === el) closeRivalryPoster(); });
  document.body.appendChild(el);
}

function openRivalryPoster(charA, charB) {
  const chars = charStats.characters || [];
  const ca = chars.find(c => c.char === charA);
  const cb = chars.find(c => c.char === charB);
  if (!ca || !cb) return;
  _rvInit();
  const rec = getMatchupRecord(charA, charB);
  const highlights = getRivalryHighlights(charA, charB);
  _rvCurrent = { charA, charB, rec, highlights };

  const total = rec.w + rec.l + rec.d;
  const avBlock = (c, label) => `
    <div class="rv-side">
      <div class="rv-av av-${esc(c.char)}">
        ${avImg(c.char, 88, true)}
      </div>
      <div class="rv-char">${esc(c.char)}</div>
      <div class="rv-player">${esc(c.player)}</div>
      <div class="rv-score">${label}</div>
    </div>`;

  const hlHtml = highlights.length
    ? highlights.slice(0, 3).map(h => `
        <div class="rv-hl-entry">
          ${xSessionBtn(h.session_id, 'S' + h.session_id, 'rv-hl-sid')}${esc(h.text)}
        </div>`).join('')
    : `<div class="rv-hl-empty">尚無兩人正式對戰的詳細記錄</div>`;

  document.getElementById('rv-poster').innerHTML = `
    <div class="rv-title">宿 敵 對 戰</div>
    <div class="rv-matchup">
      ${avBlock(ca, rec.w)}
      <div class="rv-vs">
        <span class="rv-vs-text">VS</span>
        ${total ? `<span class="rv-vs-total">共 ${total} 場</span>` : ''}
      </div>
      ${avBlock(cb, rec.l)}
    </div>
    ${rec.d > 0 ? `<div class="rv-draw">另有 ${rec.d} 場平手</div>` : ''}
    <div class="rv-hl-list">${hlHtml}</div>`;

  const overlay = document.getElementById('rv-overlay');
  overlay.classList.remove('rv-closing');
  overlay.classList.add('rv-open');
  document.addEventListener('keydown', _rvEscHandler);
  _modalOpened(overlay, `宿敵對戰：${charA} VS ${charB}`);
}

function closeRivalryPoster() {
  const overlay = document.getElementById('rv-overlay');
  if (!overlay) return;
  document.removeEventListener('keydown', _rvEscHandler);
  _modalClosed(overlay);
  overlay.classList.add('rv-closing');
  _afterClose(overlay, 'rv');
}

async function _rvRenderBlob(data) {
  const { charA, charB, rec, highlights } = data;
  const chars = charStats.characters || [];
  const ca = chars.find(c => c.char === charA);
  const cb = chars.find(c => c.char === charB);
  const FONT = SHARE_THEME.font;
  const accent = SHARE_THEME.accent;

  const P = 46, W = 680, innerW = W - 2 * P;
  const AV = 96, AVR = AV / 2;
  const hlText = highlights.slice(0, 2)
    .map(h => `S${h.session_id}：${h.text}`).join('\n');

  const m = document.createElement('canvas').getContext('2d');
  m.font = `21px ${FONT}`;
  const hlLines = hlText ? _qmWrap(m, hlText, innerW) : [];
  const LH_HL = 32;

  let H = P + 34 /* title */ + 24 /* gap */ + (AV + 16 + 22 + 20) /* av block */ + 30 /* gap+draw */;
  H += hlLines.length ? hlLines.length * LH_HL + 20 : 0;
  H += 28 + 1 + 22 + 18; // footer

  const contentH = Math.round(H);
  const side = Math.max(W, contentH);
  const OX = (side - W) / 2, OY = (side - contentH) / 2;

  const SCALE = 2;
  const cv = document.createElement('canvas');
  cv.width = side * SCALE; cv.height = side * SCALE;
  const ctx = cv.getContext('2d');
  ctx.scale(SCALE, SCALE);
  ctx.textBaseline = 'alphabetic';
  _drawShareFrame(ctx, side, side);
  ctx.translate(OX, OY);

  let y = P;
  ctx.fillStyle = accent; ctx.font = `bold 27px ${FONT}`; ctx.textAlign = 'center';
  ctx.fillText('宿 敵 對 戰', W / 2, y + 26); y += 34 + 24;

  const avCY = y + AVR;
  const colW = (W - 2 * P) / 3;
  const drawSide = async (c, cx, score) => {
    try {
      const img = await _qmLoadImg(`data/images/avatars/${c.char}.webp`);
      ctx.save();
      ctx.beginPath(); ctx.arc(cx, avCY, AVR, 0, Math.PI * 2); ctx.clip();
      const s = Math.max(AV / img.width, AV / img.height);
      const dw = img.width * s, dh = img.height * s;
      ctx.drawImage(img, cx - dw / 2, avCY - dh / 2, dw, dh);
      ctx.restore();
    } catch (_) {
      ctx.fillStyle = '#cdbf99'; ctx.beginPath(); ctx.arc(cx, avCY, AVR, 0, Math.PI * 2); ctx.fill();
    }
    ctx.beginPath(); ctx.arc(cx, avCY, AVR, 0, Math.PI * 2);
    ctx.lineWidth = 2.5; ctx.strokeStyle = accent; ctx.stroke();
    ctx.fillStyle = SHARE_THEME.ink; ctx.font = `bold 19px ${FONT}`; ctx.textAlign = 'center';
    ctx.fillText(c.char, cx, avCY + AVR + 24);
    ctx.fillStyle = SHARE_THEME.mute; ctx.font = `14px ${FONT}`;
    ctx.fillText(c.player, cx, avCY + AVR + 42);
    ctx.fillStyle = accent; ctx.font = `bold 30px ${FONT}`;
    ctx.fillText(String(score), cx, avCY + AVR + 74);
  };
  await drawSide(ca, P + colW / 2, rec.w);
  ctx.fillStyle = SHARE_THEME.ink; ctx.font = `bold 24px ${FONT}`; ctx.textAlign = 'center';
  ctx.fillText('VS', P + colW * 1.5, avCY + 8);
  await drawSide(cb, P + colW * 2.5, rec.l);
  y += AV + 16 + 22 + 20;

  if (rec.d > 0) {
    ctx.fillStyle = SHARE_THEME.mute; ctx.font = `14px ${FONT}`; ctx.textAlign = 'center';
    ctx.fillText(`另有 ${rec.d} 場平手`, W / 2, y); y += 18;
  }
  y += 12;

  if (hlLines.length) {
    ctx.strokeStyle = SHARE_THEME.rule; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(P, y); ctx.lineTo(W - P, y); ctx.stroke(); y += 1 + 22;
    ctx.fillStyle = SHARE_THEME.ink; ctx.font = `19px ${FONT}`; ctx.textAlign = 'left';
    for (const ln of hlLines) { ctx.fillText(ln, P, y + 19); y += LH_HL; }
    y += 6;
  }

  y += 22;
  ctx.strokeStyle = SHARE_THEME.rule; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(P, y); ctx.lineTo(W - P, y); ctx.stroke(); y += 1 + 22;
  ctx.fillStyle = SHARE_THEME.mute; ctx.font = `15px ${FONT}`; ctx.textAlign = 'center';
  ctx.fillText(SHARE_THEME.footer, W / 2, y + 15);

  return await new Promise(res => cv.toBlob(res, 'image/png'));
}

async function copyRivalryImage() {
  const data = _rvCurrent;
  if (!data) return;
  const btn = document.querySelector('#rv-overlay .qm-copy');
  const origHtml = btn ? btn.innerHTML : '';
  const reset = () => { if (btn) setTimeout(() => { btn.disabled = false; btn.innerHTML = origHtml; }, 1800); };
  if (btn) { btn.disabled = true; btn.textContent = '產生中…'; }

  const blobP = _rvRenderBlob(data).then(b => {
    if (!b) throw new Error('blob 產生失敗');
    return b;
  });

  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobP })]);
      if (btn) btn.textContent = '✓ 已複製';
      reset();
      return;
    } catch (_) { /* 落到下載後備 */ }
  }

  try {
    const blob = await blobP;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `宿敵對戰-${data.charA}-vs-${data.charB}.png`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    if (btn) btn.textContent = '✓ 已下載';
  } catch (_) {
    if (btn) btn.textContent = '✗ 失敗';
  }
  reset();
}

// ── 插圖燈箱 lightbox ─────────────────────────────────────
// 事件委派：點 session 內文插圖即放大檢視。一個監聽器涵蓋所有
// 現有與未來載入的插圖，不需逐圖綁定。
// 開啟後可在同一集插圖間切換：← → 鍵、左右按鈕、觸控左右滑。
let _lbImgs = [], _lbIdx = 0, _lbStartIdx = 0, _lbTouchX = null, _lbTouchY = null;

function initLightbox() {
  const el = document.createElement('div');
  el.id = 'lb-overlay';
  el.className = 'lb-overlay';
  el.innerHTML = `
    <button type="button" class="lb-close" aria-label="關閉 (Esc)">✕</button>
    <button type="button" class="lb-nav lb-prev" aria-label="上一張 (←)">‹</button>
    <div class="lb-stage" id="lb-stage">
      <img class="lb-img" id="lb-img" alt="">
    </div>
    <button type="button" class="lb-nav lb-next" aria-label="下一張 (→)">›</button>
    <div class="lb-counter" id="lb-counter" aria-live="polite"></div>`;
  // 點背景或關閉鈕關閉；點圖片切換放大；左右按鈕只切換
  el.addEventListener('click', e => {
    const nav = e.target.closest('.lb-nav');
    if (nav) { lightboxStep(nav.classList.contains('lb-prev') ? -1 : 1); return; }
    if (e.target.id === 'lb-img') {
      e.target.classList.toggle('zoomed');
      return;
    }
    if (e.target.closest('.lb-close') || e.target === el || e.target.id === 'lb-stage') {
      closeLightbox();
    }
  });
  el.addEventListener('touchstart', e => {
    if (e.touches.length !== 1) { _lbTouchX = null; return; }
    _lbTouchX = e.touches[0].clientX; _lbTouchY = e.touches[0].clientY;
  }, { passive: true });
  el.addEventListener('touchcancel', () => { _lbTouchX = null; _lbTouchY = null; }, { passive: true });
  el.addEventListener('touchend', e => {
    if (_lbTouchX === null) return;
    if (e.touches.length > 0) { _lbTouchX = null; return; }
    const dx = e.changedTouches[0].clientX - _lbTouchX;
    const dy = e.changedTouches[0].clientY - _lbTouchY;
    _lbTouchX = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      e.preventDefault();   // 滑動切圖，不要再觸發點擊關閉
      lightboxStep(dx > 0 ? -1 : 1);
    }
  });
  document.body.appendChild(el);

  document.addEventListener('click', e => {
    const img = e.target.closest('.session-img img');
    if (img) openLightbox(img);
  });
}

function openLightbox(imgEl) {
  const overlay = document.getElementById('lb-overlay');
  if (!overlay) return;
  _lbImgs = [...document.querySelectorAll('#session-body .session-img img')];
  _lbIdx = Math.max(0, _lbImgs.indexOf(imgEl));
  _lbStartIdx = _lbIdx;
  overlay.classList.toggle('lb-single', _lbImgs.length < 2);
  _lbShow();
  overlay.classList.add('lb-open');
  document.addEventListener('keydown', _lbKey);
  _modalOpened(overlay, '插圖檢視');
}

function _lbShow() {
  const src = _lbImgs[_lbIdx];
  if (!src) return;
  const img = document.getElementById('lb-img');
  img.classList.remove('zoomed');
  img.src = src.src;
  img.alt = src.alt || '';
  document.getElementById('lb-counter').textContent =
    _lbImgs.length > 1 ? `${_lbIdx + 1} / ${_lbImgs.length}` : '';
}

function lightboxStep(delta) {
  if (_lbImgs.length < 2) return;
  _lbIdx = (_lbIdx + delta + _lbImgs.length) % _lbImgs.length;
  _lbShow();
}

function closeLightbox() {
  const overlay = document.getElementById('lb-overlay');
  if (!overlay) return;
  document.removeEventListener('keydown', _lbKey);
  document.getElementById('lb-img')?.classList.remove('zoomed');
  _modalClosed(overlay);
  // 直接移除 lb-open，靠 .lb-overlay 既有的 opacity transition 淡出
  overlay.classList.remove('lb-open');
  // 只有換過圖才捲到最後看的那張，避免原圖關閉時畫面意外跳動
  if (_lbIdx !== _lbStartIdx) _lbImgs[_lbIdx]?.scrollIntoView({ block: 'center' });
}

function _lbKey(e) {
  if (e.key === 'Escape') closeLightbox();
  else if (e.key === 'ArrowLeft')  { e.preventDefault(); lightboxStep(-1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); lightboxStep(1); }
}

// ── 靠北卡片渲染 ──────────────────────────────────────────
// 靠北 / 稱讚共用卡片。差異：箭頭、資料索引、稱讚卡額外 class、
// 靠北金句加「」而稱讚不加（沿用原本兩者的視覺差異）。
function renderQuoteCard(q, kind) {
  const { arrow } = QUOTE_MODAL[kind];
  const isPraise = kind === 'praise';
  const avatar = char => `<div class="rq-av av-${esc(char)}" data-tip="${esc(char)}">
          ${avImg(char)}
        </div>`;
  const froms = asArr(q.from);
  const tos   = asArr(q.to);
  const sRef  = sessions.find(s => s.id === q.session);
  const cardTip = sRef ? `第 ${q.session} 集《${sRef.title}》` : `S${q.session}`;
  const idx = isPraise ? q._pidx : q._idx;
  const quoteHtml = q.quote
    ? `<div class="rq-quote">${isPraise ? esc(q.quote) : `「${esc(q.quote)}」`}</div>`
    : '';
  return `
    <div class="roast-quote-card${isPraise ? ' praise-quote-card' : ''}" data-tip="${esc(cardTip)}"
         tabindex="0" role="button" aria-label="${esc(cardTip)}：${esc((q.quote || q.desc || '').slice(0, 40))}"
         ${act('openQuoteAt', kind, idx)}>
      <div class="rq-actors">
        <div class="rq-av-group">${froms.map(avatar).join('')}</div>
        <span class="rq-arrow">${arrow}</span>
        <div class="rq-av-group">${tos.map(avatar).join('')}</div>
        <span class="rq-ep">S${q.session}</span>
      </div>
      ${quoteHtml}
      <div class="rq-text">${esc(q.desc)}</div>
    </div>`;
}

function renderRoastQuotes() {
  const quotes = _roastAll();
  if (!quotes.length) return '';
  const chars = charStats.characters || [];

  const filterBtns = chars.map(c => `
    <button class="rq-filter-btn" data-char="${esc(c.char)}"
            ${act('filterRoastQuotes', c.char)}
            data-tip="${esc(c.char)}">
      <div class="rq-fav av-${esc(c.char)}">
        ${avImg(c.char)}
      </div>
      <span class="rq-fname">${esc(c.char)}</span>
    </button>`).join('');

  _roastFiltered = null;
  _roastPage     = 1;
  const firstPage  = _sortedQuotes(quotes).slice(0, ROAST_PAGE_SIZE).map(q => renderQuoteCard(q, 'roast')).join('');
  const totalPages = Math.ceil(quotes.length / ROAST_PAGE_SIZE);
  const initPager  = totalPages > 1 ? `
    <div class="rq-pager" id="rq-pager">
      <button class="rq-pg-btn" disabled>← 上頁</button>
      <span class="rq-pg-info">第 1 / ${totalPages} 頁</span>
      <button class="rq-pg-btn" ${act('setRoastPage', 2)}>下頁 →</button>
    </div>` : `<div id="rq-pager"></div>`;

  return `
    <div class="stats-section" id="rq-section">
      <h2 class="stats-section-title">${icon('scroll')} 靠北語錄大全</h2>
      <div class="rq-filter-row">
        <span class="rq-filter-label">篩選角色：</span>
        ${filterBtns}
        <button type="button" id="rq-clear-btn" class="rq-clear-btn hidden" ${act('clearRoastFilter')}>✕ 清空</button>
        <span class="rq-total" aria-live="polite">共 <strong id="rq-count">${quotes.length}</strong> 條</span>
      </div>
      <div class="rq-sort-row">
        <span class="rq-sort-label">排序：</span>
        <button type="button" class="rq-sort-btn active" data-sort="desc" aria-pressed="true" ${act('setRoastSort', 'desc')}>最新</button>
        <button type="button" class="rq-sort-btn" data-sort="asc" aria-pressed="false" ${act('setRoastSort', 'asc')}>最舊</button>
        <button type="button" class="rq-sort-btn" data-sort="hot" aria-pressed="false" ${act('setRoastSort', 'hot')}>熱門</button>
      </div>
      <div class="roast-quotes-grid" id="rq-grid">${firstPage}</div>
      ${initPager}
    </div>`;
}

// ══════════════════════════════════════════════════════════
// 角色活躍度熱力圖
// ══════════════════════════════════════════════════════════
function renderGrowthGrid(chars) {
  const activeSessions = sessions.filter(s => !s.placeholder);
  const sids = activeSessions.map(s => s.id);

  // 預計算各維度
  const roastOut = {}, roastIn = {}, combat = {}, mvpMap = {}, praiseIn = {};
  CHAR_ORDER.forEach(c => { roastOut[c] = {}; roastIn[c] = {}; combat[c] = {}; mvpMap[c] = {}; praiseIn[c] = {}; });

  const quotes = roastStats.quotes || [];
  quotes.forEach(q => {
    const sid = q.session;
    const froms = Array.isArray(q.from) ? q.from : [q.from];
    const tos   = Array.isArray(q.to)   ? q.to   : [q.to];
    froms.forEach(c => { if (roastOut[c]) roastOut[c][sid] = (roastOut[c][sid] || 0) + 1; });
    tos.forEach(c   => { if (roastIn[c])  roastIn[c][sid]  = (roastIn[c][sid]  || 0) + 1; });
  });

  (praiseStats.quotes || []).forEach(q => {
    const sid = q.session;
    const tos = Array.isArray(q.to) ? q.to : [q.to];
    tos.forEach(c => { if (praiseIn[c]) praiseIn[c][sid] = (praiseIn[c][sid] || 0) + 1; });
  });

  chars.forEach(c => {
    const cbs = c.combat_contrib_by_session || {};
    Object.entries(cbs).forEach(([sid, v]) => { if (combat[c.char]) combat[c.char][sid] = v; });
  });

  Object.entries(awards).forEach(([sid, aw]) => {
    if (!aw.mvp) return;
    const char = CHAR_ORDER.find(c => aw.mvp.includes(c));
    if (char) mvpMap[char][sid] = 1;
  });

  const METRICS = [
    { key: 'out',    label: '靠北輸出', data: roastOut,  palette: 'orange' },
    { key: 'in',     label: '靠北被轟', data: roastIn,   palette: 'red'    },
    { key: 'praise', label: '被稱讚',   data: praiseIn,  palette: 'green'  },
    { key: 'combat', label: '戰功貢獻', data: combat,    palette: 'blue'   },
    { key: 'mvp',    label: 'MVP 獲選', data: mvpMap,    palette: 'gold'   },
  ];

  // 成長圖 sparkline：使用與長條一致的 0–100% 映射（長條 i 中心在 (i+0.5)/N * 100%）
  const N = Math.max(1, sids.length);
  const nTicks = Math.min(sids.length, 6);
  const tickIdxs = [...new Set(
    Array.from({ length: nTicks }, (_, i) => Math.round(i * (sids.length - 1) / (nTicks - 1 || 1)))
  )];
  const axisHtml = tickIdxs.map(i =>
    `<span class="swim-tick" style="left:${(((i + 0.5) / N) * 100).toFixed(2)}%">S${sids[i]}</span>`).join('');

  // 每個指標一塊泳道面板：每位角色一條 SVG 長條 sparkline（viewBox 隨集數縮放，填滿寬度）
  function buildPanel(metric) {
    const maxV = Math.max(1, ...CHAR_ORDER.flatMap(ch => sids.map(sid => metric.data[ch]?.[sid] || 0)));
    const lanes = CHAR_ORDER.map(char => {
      const vals = sids.map(sid => metric.data[char]?.[sid] || 0);
      const total = vals.reduce((a, b) => a + b, 0);
      const bars = vals.map((v, i) => {
        if (!v) return '';
        const h = Math.max(6, v / maxV * 100);   // 最低 6%，讓 1 次也看得到
        return `<rect x="${(i + 0.12).toFixed(2)}" y="${(100 - h).toFixed(1)}" width="0.76" height="${h.toFixed(1)}" rx="0.3"></rect>`;
      }).join('');
      return `<div class="swim-lane">
          <div class="swim-name">
            <span class="swim-av av-${esc(char)}">${avImg(char)}</span>
            <span class="swim-nm">${xCharBtn(char, char)}</span>
            <span class="swim-badge" title="累計">${total}</span>
          </div>
          <div class="swim-track swim-track-bars"><span class="swim-baseline"></span>
            <svg class="swim-spark pal-${metric.palette}" viewBox="0 0 ${N} 100" preserveAspectRatio="none" aria-hidden="true">${bars}</svg>
          </div>
        </div>`;
    }).join('');
    return `<div class="swim">
        <div class="swim-lane swim-axis-row"><span class="swim-name"></span><div class="swim-track">${axisHtml}</div></div>
        ${lanes}
      </div>`;
  }

  const panels = METRICS.map((m, i) =>
    `<div class="gc-panel${i === 0 ? '' : ' gc-hidden'}" role="tabpanel" id="gc-panel-${m.key}" aria-labelledby="gc-tab-${m.key}" data-metric="${m.key}">${buildPanel(m)}</div>`
  ).join('');

  const tabs = METRICS.map((m, i) =>
    `<button type="button" class="gc-tab${i === 0 ? ' active' : ''}" role="tab" id="gc-tab-${m.key}" aria-selected="${i === 0 ? 'true' : 'false'}" aria-controls="gc-panel-${m.key}" data-metric="${m.key}" data-palette="${m.palette}" ${act('switchGrowthTab', m.key)}>${m.label}</button>`
  ).join('');

  return `
    <div class="stats-section">
      <div class="gc-tabs" role="tablist" aria-label="活躍度指標">${tabs}</div>
      <div class="dtl-hint" style="margin:2px 0 10px">長條越高＝該集在此項次數越多；右側數字為全季累計</div>
      ${panels}
    </div>`;
}

function switchGrowthTab(key) {
  document.querySelectorAll('.gc-tab').forEach(b => {
    const on = b.dataset.metric === key;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  document.querySelectorAll('.gc-panel').forEach(p => p.classList.toggle('gc-hidden', p.dataset.metric !== key));
}

// ══════════════════════════════════════════════════════════
// 靠北關係圖（SVG 五邊形箭頭圖）
// ══════════════════════════════════════════════════════════
function renderRoastArrowGraph(charNames, roastMap, maxCell) {
  const CX = 300, CY = 290, R = 155, NR = 30;
  const n = charNames.length;
  const nodes = charNames.map((name, i) => {
    const angle = -Math.PI / 2 + i * 2 * Math.PI / n;
    return { name, x: CX + R * Math.cos(angle), y: CY + R * Math.sin(angle), angle };
  });

  const clipPaths = nodes.map(nd =>
    `<clipPath id="rg-clip-${nd.name}"><circle cx="${nd.x.toFixed(1)}" cy="${nd.y.toFixed(1)}" r="${NR}"/></clipPath>`
  ).join('');

  const defs = `<defs>
    <marker id="rg-ah" markerUnits="userSpaceOnUse" markerWidth="12" markerHeight="10" refX="10" refY="5" orient="auto">
      <polygon points="0 0, 12 5, 0 10" fill="#b8913a"/>
    </marker>
    <marker id="rg-ah-hidden" markerUnits="userSpaceOnUse" markerWidth="12" markerHeight="10" refX="10" refY="5" orient="auto">
      <polygon points="0 0, 12 5, 0 10" fill="none"/>
    </marker>
    ${clipPaths}
  </defs>`;

  // Arrows drawn before nodes so nodes render on top.
  // Each arrow is a <g> containing a visual path + a wide transparent hit path for
  // easy clicking/tapping (especially on mobile). The <g> carries data-pair, data-tip,
  // and onclick so both paths share the same interaction surface.
  const arrows = [];
  nodes.forEach(from => {
    nodes.forEach(to => {
      if (from === to) return;
      const v = roastMap[from.name]?.[to.name] || 0;
      if (v === 0) return;
      const dx = to.x - from.x, dy = to.y - from.y;
      const len = Math.hypot(dx, dy);
      const ndx = dx / len, ndy = dy / len;
      const px = ndy, py = -ndx; // right-hand perpendicular of (from→to)
      const CURVE = 44;
      const mx = (from.x + to.x) / 2 + CURVE * px;
      const my = (from.y + to.y) / 2 + CURVE * py;
      const sx = from.x + NR * ndx, sy = from.y + NR * ndy;
      const tx = to.x - (NR + 4) * ndx, ty = to.y - (NR + 4) * ndy;
      const t = v / maxCell;
      const sw = (0.7 + 4.3 * t).toFixed(1);
      const pair = `${from.name}→${to.name}`;
      // 次數標籤放在曲線中點（二次貝茲 t=0.5）
      const lx = 0.25 * sx + 0.5 * mx + 0.25 * tx, ly = 0.25 * sy + 0.5 * my + 0.25 * ty;
      const d = `M ${sx.toFixed(1)},${sy.toFixed(1)} Q ${mx.toFixed(1)},${my.toFixed(1)} ${tx.toFixed(1)},${ty.toFixed(1)}`;
      arrows.push(`<g class="rg-arrow-group rg-clickable"
        tabindex="0" role="button"
        aria-label="${esc(from.name)} 靠北 ${esc(to.name)} ${v} 次，點擊篩選語錄"
        data-pair="${esc(pair)}"
        data-tip="${esc(from.name)} → ${esc(to.name)}：${v} 次（點擊篩選）"
        ${act('filterRoastByPair', from.name, to.name)}>
        <path class="rg-arrow"
          d="${d}"
          stroke="#c9a84c" stroke-width="${sw}"
          fill="none" marker-end="url(#rg-ah-hidden)"/>
        <path class="rg-hit"
          d="${d}"
          stroke="transparent" stroke-width="24"
          fill="none"/>
        <text class="rg-count" x="${lx.toFixed(1)}" y="${(ly + 3.5).toFixed(1)}" text-anchor="middle">${v}</text>
      </g>`);
    });
  });

  // Node circles + avatars + labels.
  // Label anchor and position are direction-aware to avoid overlapping the avatar circle.
  const LM = 11; // gap between circle edge and label
  const nodeEls = nodes.map(nd => {
    const cosA = Math.cos(nd.angle), sinA = Math.sin(nd.angle);
    let lx, ly, anchor;
    if (Math.abs(cosA) <= 0.32) {
      // Top or bottom: center horizontally, push radially outward
      lx = nd.x;
      ly = sinA < 0
        ? nd.y - NR - LM         // above circle
        : nd.y + NR + LM + 13;   // below circle (+ line height)
      anchor = 'middle';
    } else if (cosA > 0) {
      // Right side: text starts just past the right edge of the circle
      lx = nd.x + NR + LM;
      ly = nd.y + 5;
      anchor = 'start';
    } else {
      // Left side: text ends just before the left edge of the circle
      lx = nd.x - NR - LM;
      ly = nd.y + 5;
      anchor = 'end';
    }
    return `<g class="rg-node">
      <circle cx="${nd.x.toFixed(1)}" cy="${nd.y.toFixed(1)}" r="${NR + 2}" fill="rgba(18,12,6,0.88)" stroke="rgba(201,168,76,0.38)" stroke-width="1.5"/>
      <image href="data/images/avatars/${esc(nd.name)}.webp"
             x="${(nd.x - NR).toFixed(1)}" y="${(nd.y - NR).toFixed(1)}"
             width="${NR * 2}" height="${NR * 2}"
             clip-path="url(#rg-clip-${nd.name})" preserveAspectRatio="xMidYMid slice"/>
      <text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" class="rg-label" text-anchor="${anchor}">${esc(nd.name)}</text>
    </g>`;
  });

  return `<svg class="rg-svg" viewBox="40 70 520 420" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="靠北關係圖">
    ${defs}
    <g class="rg-arrows">${arrows.join('\n')}</g>
    <g class="rg-nodes">${nodeEls.join('\n')}</g>
  </svg>`;
}

// ══════════════════════════════════════════════════════════
// 靠北統計區塊
// ══════════════════════════════════════════════════════════
function renderPraiseSection() {
  if (!praiseStats.matrix?.length) return '<p class="empty-note">尚無稱讚資料</p>';
  const chars = charStats.characters || [];
  const charNames = chars.map(c => c.char);

  const received  = {};
  const initiated = {};
  charNames.forEach(n => { received[n] = 0; initiated[n] = 0; });
  praiseStats.matrix.forEach(r => {
    if (initiated[r.from] !== undefined) initiated[r.from] += r.count;
    if (received[r.to]   !== undefined) received[r.to]   += r.count;
  });

  const total = praiseStats.total || 0;
  const byReceived = charNames.slice().sort((a, b) => received[b] - received[a]);
  const maxReceived = Math.max(...byReceived.map(n => received[n]), 1);
  const byInit = charNames.slice().sort((a, b) => initiated[b] - initiated[a]);
  const maxInit = Math.max(...byInit.map(n => initiated[n]), 1);

  const receivedRows = byReceived.map((name, i) => {
    const c = chars.find(x => x.char === name);
    const pct = Math.round(received[name] / maxReceived * 100);
    const crown = i === 0 ? ' rb-crown' : '';
    const topSenders = praiseStats.matrix
      .filter(r => r.to === name).sort((a, b) => b.count - a.count).slice(0, 3)
      .map(r => `${r.from} ${r.count} 次`).join('　');
    const tip = topSenders ? `稱讚來源：${topSenders}` : `被稱讚 ${received[name]} 次`;
    return `
      <div class="rb-row${crown}" data-tip="${esc(tip)}">
        <div class="rb-avatar av-${esc(name)}">
          ${avImg(name)}
        </div>
        <div class="rb-info">
          <div class="rb-name">${xCharBtn(name, name)}<span class="rb-player">${esc(c?.player || '')}</span></div>
          <div class="rb-bar-track">
            <div class="rb-bar-fill praise-bar" style="width:0" data-w="${pct}%"></div>
          </div>
        </div>
        <div class="rb-count praise-count">${received[name]}<span class="rb-unit">次</span></div>
      </div>`;
  }).join('');

  const initiatedRows = byInit.map((name, i) => {
    const c = chars.find(x => x.char === name);
    const pct = Math.round(initiated[name] / maxInit * 100);
    const crown = i === 0 ? ' rb-crown' : '';
    const topTargets = praiseStats.matrix
      .filter(r => r.from === name).sort((a, b) => b.count - a.count).slice(0, 3)
      .map(r => `${r.to} ${r.count} 次`).join('　');
    const tip = topTargets ? `主要稱讚對象：${topTargets}` : `稱讚別人 ${initiated[name]} 次`;
    return `
      <div class="ib-row${crown}" data-tip="${esc(tip)}">
        <div class="ib-avatar av-${esc(name)}">
          ${avImg(name)}
        </div>
        <div class="ib-info">
          <div class="ib-name">${xCharBtn(name, name)}<span class="ib-player">${esc(c?.player || '')}</span></div>
          <div class="ib-bar-track"><div class="ib-bar-fill praise-bar" style="width:0" data-w="${pct}%"></div></div>
        </div>
        <div class="ib-count praise-count">${initiated[name]}<span class="rb-unit">次</span></div>
      </div>`;
  }).join('');

  return `
    <div class="stats-section">
      <h2 class="stats-section-title">互相稱讚排行</h2>
      <div class="roast-meta">全 ${sessions.filter(s => !s.placeholder).length} 集共 <strong>${_praiseAll().length}</strong> 則稱讚；按「誰誇誰」逐對計算共 <strong>${total}</strong> 次</div>
      <div class="roast-columns">
        <div class="roast-col">
          <div class="roast-col-title">${icon('star')} 被稱讚次數</div>
          <div class="rb-board">${receivedRows}</div>
        </div>
        <div class="roast-col">
          <div class="roast-col-title">${icon('chat')} 稱讚別人次數</div>
          <div class="rb-board">${initiatedRows}</div>
        </div>
      </div>
    </div>
    ${renderPraiseQuotes()}`;
}

// ══════════════════════════════════════════════════════════
// 稱讚語錄系統（與靠北平行）
// ══════════════════════════════════════════════════════════
function _praiseAll() {
  return praiseStats.quotes || [];
}

function _sortedPraiseQuotes(quotes) {
  const q = quotes.slice();
  if (_praiseSort === 'asc') return q.sort((a, b) => a.session - b.session);
  if (_praiseSort === 'hot') {
    const pc = (praiseStats._pc ||= _pairCounts(_praiseAll()));
    return q.sort((a, b) => (pc[_pairKey(b)] - pc[_pairKey(a)]) || (b.session - a.session));
  }
  return q.sort((a, b) => b.session - a.session);
}

function setPraiseSort(mode) {
  _praiseSort = mode;
  document.querySelectorAll('.pq-sort-btn').forEach(btn => {
    const on = btn.dataset.sort === mode;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  _praisePage = 1;
  applyPraiseGrid();
}

function applyPraiseGrid() {
  const quotes = _sortedPraiseQuotes(_praiseFiltered ?? _praiseAll());
  const total  = quotes.length;
  const totalPages = Math.max(1, Math.ceil(total / ROAST_PAGE_SIZE));
  _praisePage = Math.min(Math.max(_praisePage, 1), totalPages);

  const start = (_praisePage - 1) * ROAST_PAGE_SIZE;
  const pageQuotes = quotes.slice(start, start + ROAST_PAGE_SIZE);

  const countEl = document.getElementById('pq-count');
  if (countEl) countEl.textContent = total;

  const grid = document.getElementById('pq-grid');
  if (grid) {
    grid.innerHTML = total === 0
      ? `<div class="rq-empty">（無符合語錄）</div>`
      : pageQuotes.map(q => renderQuoteCard(q, 'praise')).join('');
  }

  const pager = document.getElementById('pq-pager');
  if (!pager) return;
  if (totalPages <= 1) { pager.innerHTML = ''; return; }
  pager.innerHTML = `
    <button class="rq-pg-btn" ${act('setPraisePage', _praisePage - 1)}
            ${_praisePage <= 1 ? 'disabled' : ''}>← 上頁</button>
    <span class="rq-pg-info">第 ${_praisePage} / ${totalPages} 頁</span>
    <button class="rq-pg-btn" ${act('setPraisePage', _praisePage + 1)}
            ${_praisePage >= totalPages ? 'disabled' : ''}>下頁 →</button>`;
}

function setPraisePage(n) {
  _praisePage = n;
  applyPraiseGrid();
  document.getElementById('pq-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function clearPraiseFilter() {
  _praiseFilter.clear();
  _praisePairFilter = null;
  _praiseFiltered   = null;
  _praisePage       = 1;
  document.querySelectorAll('.pq-filter-btn').forEach(btn => {
    btn.classList.remove('active');
    btn.setAttribute('aria-pressed', 'false');
  });
  const clearBtn = document.getElementById('pq-clear-btn');
  if (clearBtn) clearBtn.classList.add('hidden');
  applyPraiseGrid();
}

function filterPraiseQuotes(charName) {
  _praisePairFilter = null;
  if (_praiseFilter.has(charName)) {
    _praiseFilter.delete(charName);
  } else {
    _praiseFilter.add(charName);
  }
  document.querySelectorAll('.pq-filter-btn').forEach(btn => {
    const on = _praiseFilter.has(btn.dataset.char);
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  const clearBtn = document.getElementById('pq-clear-btn');
  if (clearBtn) clearBtn.classList.toggle('hidden', _praiseFilter.size === 0);

  const quotes = _praiseAll();
  const filtered = _praiseFilter.size === 0 ? quotes : quotes.filter(q => {
    const all = [...asArr(q.from), ...asArr(q.to)];
    return [..._praiseFilter].every(c => all.includes(c));
  });
  _praiseFiltered = _praiseFilter.size === 0 ? null : filtered.slice();
  _praisePage = 1;
  applyPraiseGrid();
}

// 稱讚 modal 的開關邏輯已與靠北合併至 openQuoteModal / closeQuoteModal（kind='praise'）。

// ── 語錄複製成圖片（純 Canvas，無外部依賴） ────────────────
// 將放大檢視的語錄卡片繪製成 PNG 並寫入剪貼簿；不支援時退回下載。
const _qmImgCache = {};
function _qmLoadImg(src) {
  if (_qmImgCache[src]) return _qmImgCache[src];
  const p = new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = (e) => { delete _qmImgCache[src]; rej(e); }; // 失敗不留快取，下次可重試
    im.src = src; // 同源，不會污染 canvas
  });
  _qmImgCache[src] = p;
  return p;
}

function _qmWrap(ctx, text, maxW) {
  const lines = [];
  let line = '';
  for (const ch of String(text || '')) {
    if (ch === '\n') { lines.push(line); line = ''; continue; }
    if (ctx.measureText(line + ch).width > maxW && line) { lines.push(line); line = ch; }
    else line += ch;
  }
  if (line) lines.push(line);
  return lines;
}

async function _qmRenderBlob(kind, q) {
  const isPraise = kind === 'praise';
  const accent   = SHARE_THEME.accent;
  const FONT     = SHARE_THEME.font;
  const froms = asArr(q.from), tos = asArr(q.to);
  const sRef  = sessions.find(s => s.id === q.session);
  const epTitle = sRef ? `第 ${q.session} 集・${sRef.title}` : `第 ${q.session} 集`;
  const heading = isPraise ? '✦ 稱讚語錄' : '📜 靠北語錄';
  const arrow   = isPraise ? '✦' : '→';
  const quote   = q.quote ? `「${q.quote}」` : '';
  const desc    = q.desc || '';

  // 版面常數（高度計算與繪製共用，避免錯位）
  const P = 46, W = 680, innerW = W - 2 * P;
  const AV = 92, AVR = AV / 2, AVGAP = 12, ARROW_GAP = 20;
  const ADV_TITLE = 40, ADV_EP = 30, GAP_EP = 24;
  const BLOCK_AV = AV + 16 + 28, GAP_AV = 26;      // 頭像 + 名字
  const LH_Q = 48, GAP_Q = 24;                     // 金句行高 / 後距
  const LH_D = 36;                                 // 描述行高
  const GAP_DIV = 26, GAP_FOOT_TOP = 28, GAP_FOOT_BTM = 22, WM_H = 18;

  const m = document.createElement('canvas').getContext('2d');
  // 預先換行以計算高度
  m.font = `bold 33px ${FONT}`;
  const quoteLines = quote ? _qmWrap(m, quote, innerW) : [];
  m.font = `21px ${FONT}`;
  const descLines = desc ? _qmWrap(m, desc, innerW) : [];

  let H = P;                          // 上邊距
  H += ADV_TITLE;                     // 標題
  H += ADV_EP + GAP_EP;              // 集數
  H += BLOCK_AV + GAP_AV;           // 頭像列 + 名字
  H += 1 + GAP_DIV;                  // 分隔線
  if (quoteLines.length) H += quoteLines.length * LH_Q + GAP_Q;
  H += descLines.length * LH_D;     // 描述
  H += GAP_FOOT_TOP + 1 + GAP_FOOT_BTM + WM_H;  // 底部分隔線 + 浮水印
  H += P;                            // 下邊距

  // 正方形畫布：邊長取「內容高度」與寬度較大者，內容置中
  const contentH = Math.round(H);
  const side = Math.max(W, contentH);
  const OX = (side - W) / 2;
  const OY = (side - contentH) / 2;

  const SCALE = 2;
  const cv = document.createElement('canvas');
  cv.width = side * SCALE; cv.height = side * SCALE;
  const ctx = cv.getContext('2d');
  ctx.scale(SCALE, SCALE);
  ctx.textBaseline = 'alphabetic';

  // 正方形背景與統一外框＋內框細線
  _drawShareFrame(ctx, side, side);

  // 內容置中於正方形畫布
  ctx.translate(OX, OY);

  let y = P;
  // 標題
  ctx.fillStyle = accent; ctx.font = `bold 27px ${FONT}`; ctx.textAlign = 'left';
  ctx.fillText(heading, P, y + 26); y += ADV_TITLE;
  // 集數
  ctx.fillStyle = SHARE_THEME.mute; ctx.font = `18px ${FONT}`;
  ctx.fillText(epTitle, P, y + 18); y += ADV_EP + GAP_EP;

  // 頭像列（from → to）
  const groupW = (chars) => {
    const aw = chars.length * AV + (chars.length - 1) * AVGAP;
    ctx.font = `19px ${FONT}`;
    const nw = ctx.measureText(chars.join('、')).width;
    return Math.max(aw, nw);
  };
  const fromW = groupW(froms), toW = groupW(tos);
  ctx.font = `32px ${FONT}`; const arrowW = ctx.measureText(arrow).width;
  const totalW = fromW + ARROW_GAP + arrowW + ARROW_GAP + toW;
  let x = (W - totalW) / 2;
  const avCY = y + AVR;

  const drawGroup = async (chars, gx, gw) => {
    const aw = chars.length * AV + (chars.length - 1) * AVGAP;
    let ax = gx + (gw - aw) / 2 + AVR;
    for (const c of chars) {
      try {
        const img = await _qmLoadImg(`data/images/avatars/${c}.webp`);
        ctx.save();
        ctx.beginPath(); ctx.arc(ax, avCY, AVR, 0, Math.PI * 2); ctx.clip();
        const s = Math.max(AV / img.width, AV / img.height);
        const dw = img.width * s, dh = img.height * s;
        ctx.drawImage(img, ax - dw / 2, avCY - dh / 2, dw, dh);
        ctx.restore();
      } catch (_) {
        ctx.fillStyle = '#cdbf99'; ctx.beginPath(); ctx.arc(ax, avCY, AVR, 0, Math.PI * 2); ctx.fill();
      }
      ctx.beginPath(); ctx.arc(ax, avCY, AVR, 0, Math.PI * 2);
      ctx.lineWidth = 2.5; ctx.strokeStyle = accent; ctx.stroke();
      ax += AV + AVGAP;
    }
    ctx.fillStyle = SHARE_THEME.ink; ctx.font = `19px ${FONT}`; ctx.textAlign = 'center';
    ctx.fillText(chars.join('、'), gx + gw / 2, avCY + AVR + 24);
  };

  await drawGroup(froms, x, fromW);
  ctx.fillStyle = accent; ctx.font = `32px ${FONT}`; ctx.textAlign = 'center';
  ctx.fillText(arrow, x + fromW + ARROW_GAP + arrowW / 2, avCY + 11);
  await drawGroup(tos, x + fromW + ARROW_GAP + arrowW + ARROW_GAP, toW);
  y += BLOCK_AV + GAP_AV;

  // 分隔線
  ctx.strokeStyle = SHARE_THEME.rule; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(P, y); ctx.lineTo(W - P, y); ctx.stroke(); y += 1 + GAP_DIV;

  // 金句
  if (quoteLines.length) {
    ctx.fillStyle = accent; ctx.font = `bold 33px ${FONT}`; ctx.textAlign = 'center';
    for (const ln of quoteLines) { ctx.fillText(ln, W / 2, y + 32); y += LH_Q; }
    y += GAP_Q;
  }
  // 描述
  ctx.fillStyle = SHARE_THEME.ink; ctx.font = `21px ${FONT}`; ctx.textAlign = 'left';
  for (const ln of descLines) { ctx.fillText(ln, P, y + 21); y += LH_D; }

  // 底部浮水印
  y += GAP_FOOT_TOP;
  ctx.strokeStyle = SHARE_THEME.rule; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(P, y); ctx.lineTo(W - P, y); ctx.stroke(); y += 1 + GAP_FOOT_BTM;
  ctx.fillStyle = SHARE_THEME.mute; ctx.font = `15px ${FONT}`; ctx.textAlign = 'center';
  ctx.fillText(SHARE_THEME.footer, W / 2, y + 15);

  return await new Promise(res => cv.toBlob(res, 'image/png'));
}

async function copyQuoteImage(kind) {
  const q = _qmCurrent[kind];
  if (!q) return;
  const { pfx } = QUOTE_MODAL[kind];
  const btn  = document.querySelector(`#${pfx}-overlay .qm-copy`);
  const origHtml = btn ? btn.innerHTML : '';
  const reset = () => { if (btn) setTimeout(() => { btn.disabled = false; btn.innerHTML = origHtml; }, 1800); };
  if (btn) { btn.disabled = true; btn.textContent = '產生中…'; }

  // 單次渲染：不 await，保住使用者手勢（Safari 需在手勢當下呼叫 clipboard.write），
  // 把 blob 的 Promise 直接交給 ClipboardItem；同一個 promise 供失敗時的下載後備重用。
  const blobP = _qmRenderBlob(kind, q).then(b => {
    if (!b) throw new Error('blob 產生失敗');
    return b;
  });

  // 首選：複製到剪貼簿
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobP })]);
      if (btn) btn.textContent = '✓ 已複製';
      reset();
      return;
    } catch (_) { /* 落到下載後備 */ }
  }

  // 後備：下載 PNG（行動瀏覽器或不支援剪貼簿圖片時）
  try {
    const blob = await blobP;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `語錄-S${q.session}.png`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    if (btn) btn.textContent = '✓ 已下載';
  } catch (_) {
    if (btn) btn.textContent = '✗ 失敗';
  }
  reset();
}

function renderPraiseQuotes() {
  const quotes = _praiseAll();
  if (!quotes.length) return '';
  const chars = charStats.characters || [];

  const filterBtns = chars.map(c => `
    <button class="pq-filter-btn rq-filter-btn" data-char="${esc(c.char)}"
            ${act('filterPraiseQuotes', c.char)}
            data-tip="${esc(c.char)}">
      <div class="rq-fav av-${esc(c.char)}">
        ${avImg(c.char)}
      </div>
      <span class="rq-fname">${esc(c.char)}</span>
    </button>`).join('');

  _praiseFiltered = null;
  _praisePage     = 1;
  const firstPage  = _sortedPraiseQuotes(quotes).slice(0, ROAST_PAGE_SIZE).map(q => renderQuoteCard(q, 'praise')).join('');
  const totalPages = Math.ceil(quotes.length / ROAST_PAGE_SIZE);
  const initPager  = totalPages > 1 ? `
    <div class="rq-pager" id="pq-pager">
      <button class="rq-pg-btn" disabled>← 上頁</button>
      <span class="rq-pg-info">第 1 / ${totalPages} 頁</span>
      <button class="rq-pg-btn" ${act('setPraisePage', 2)}>下頁 →</button>
    </div>` : `<div id="pq-pager"></div>`;

  return `
    <div class="stats-section" id="pq-section">
      <h2 class="stats-section-title">${icon('scroll')} 稱讚語錄大全</h2>
      <div class="rq-filter-row">
        <span class="rq-filter-label">篩選角色：</span>
        ${filterBtns}
        <button type="button" id="pq-clear-btn" class="rq-clear-btn hidden" ${act('clearPraiseFilter')}>✕ 清空</button>
        <span class="rq-total" aria-live="polite">共 <strong id="pq-count">${quotes.length}</strong> 條</span>
      </div>
      <div class="rq-sort-row">
        <span class="rq-sort-label">排序：</span>
        <button type="button" class="pq-sort-btn rq-sort-btn active" data-sort="desc" aria-pressed="true" ${act('setPraiseSort', 'desc')}>最新</button>
        <button type="button" class="pq-sort-btn rq-sort-btn" data-sort="asc" aria-pressed="false" ${act('setPraiseSort', 'asc')}>最舊</button>
        <button type="button" class="pq-sort-btn rq-sort-btn" data-sort="hot" aria-pressed="false" ${act('setPraiseSort', 'hot')}>熱門</button>
      </div>
      <div class="roast-quotes-grid" id="pq-grid">${firstPage}</div>
      ${initPager}
    </div>`;
}

function renderRoastSection() {
  if (!roastStats.matrix?.length) return '';
  const chars = charStats.characters || [];
  const charNames = chars.map(c => c.char);

  // 計算每人被靠北 & 主動靠北總數
  const received  = {};
  const initiated = {};
  charNames.forEach(n => { received[n] = 0; initiated[n] = 0; });
  roastStats.matrix.forEach(r => {
    if (initiated[r.from] !== undefined) initiated[r.from] += r.count;
    if (received[r.to]   !== undefined) received[r.to]   += r.count;
  });

  // 按被靠北排序
  const byReceived = charNames.slice().sort((a, b) => received[b] - received[a]);
  const maxReceived = Math.max(...byReceived.map(n => received[n]), 1);
  const maxInit     = Math.max(...charNames.map(n => initiated[n]), 1);

  // 被靠北 bar chart rows
  const receivedRows = byReceived.map((name, i) => {
    const c = chars.find(x => x.char === name);
    const pct = Math.round(received[name] / maxReceived * 100);
    const crown = i === 0 ? ' rb-crown' : '';
    const topSenders = roastStats.matrix
      .filter(r => r.to === name).sort((a, b) => b.count - a.count).slice(0, 3)
      .map(r => `${r.from} ${r.count} 次`).join('　');
    const rbTip = topSenders ? `靠北發起者：${topSenders}` : `被靠北 ${received[name]} 次`;
    return `
      <div class="rb-row${crown}" data-tip="${esc(rbTip)}">
        <div class="rb-avatar av-${esc(name)}">
          ${avImg(name)}
        </div>
        <div class="rb-info">
          <div class="rb-name">${xCharBtn(name, name)}<span class="rb-player">${esc(c?.player || '')}</span></div>
          <div class="rb-bar-track">
            <div class="rb-bar-fill" style="width:0" data-w="${pct}%"></div>
          </div>
        </div>
        <div class="rb-count">${received[name]}<span class="rb-unit">次</span></div>
      </div>`;
  }).join('');

  // 主動靠北排序 & mini badges
  const byInit = charNames.slice().sort((a, b) => initiated[b] - initiated[a]);
  const initBadges = byInit.map((name, i) => {
    const c = chars.find(x => x.char === name);
    const pct = Math.round(initiated[name] / maxInit * 100);
    const crown = i === 0 ? ' rb-crown' : '';
    const topTargets = roastStats.matrix
      .filter(r => r.from === name).sort((a, b) => b.count - a.count).slice(0, 3)
      .map(r => `${r.to} ${r.count} 次`).join('　');
    const ibTip = topTargets ? `主要靠北對象：${topTargets}` : `靠北 ${initiated[name]} 次`;
    return `
      <div class="ib-row${crown}" data-tip="${esc(ibTip)}">
        <div class="ib-avatar av-${esc(name)}">
          ${avImg(name)}
        </div>
        <div class="ib-info">
          <div class="ib-name">${xCharBtn(name, name)}<span class="ib-player">${esc(c?.player || '')}</span></div>
          <div class="ib-bar-track"><div class="ib-bar-fill" style="width:0" data-w="${pct}%"></div></div>
        </div>
        <div class="ib-count">${initiated[name]}<span class="ib-unit">次</span></div>
      </div>`;
  }).join('');

  // 靠北關係圖（SVG 箭頭）
  const roastMap = {};
  charNames.forEach(a => { roastMap[a] = {}; charNames.forEach(b => { roastMap[a][b] = 0; }); });
  roastStats.matrix.forEach(r => { if (roastMap[r.from]?.[r.to] !== undefined) roastMap[r.from][r.to] = r.count; });
  const maxCell = Math.max(...roastStats.matrix.map(r => r.count), 1);

  return `
    <div class="stats-section">
      <h2 class="stats-section-title">互相靠北排行</h2>
      <div class="roast-meta">全 ${sessions.filter(s => !s.placeholder).length} 集共 <strong>${_roastAll().length}</strong> 則靠北；按「誰罵誰」逐對計算共 <strong>${roastStats.total || 0}</strong> 次</div>

      <div class="roast-columns">
        <div class="roast-col">
          <div class="roast-col-title">${icon('skull')} 被靠北次數</div>
          <div class="rb-board">${receivedRows}</div>
        </div>
        <div class="roast-col">
          <div class="roast-col-title">${icon('chat')} 主動靠北次數</div>
          <div class="ib-board">${initBadges}</div>
        </div>
      </div>

      <div class="roast-col-title" style="margin-top:24px">${icon('flame')} 靠北關係圖（點擊箭頭篩選語錄）</div>
      <div class="rg-wrap">
        ${renderRoastArrowGraph(charNames, roastMap, maxCell)}
      </div>
    </div>

    ${renderRoastQuotes()}`;
}

// ══════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════
// 里程碑時間軸
// ══════════════════════════════════════════════════════════
function renderMilestones() {
  const inner = document.getElementById('milestones-inner');

  const typeLabel = {
    start:       '起 點',
    boss:        '首領戰',
    location:    '地 點',
    achievement: '成 就',
    death:       '陣 亡',
    item:        '物 品',
    custom:      '特殊事件',
  };

  // 類型篩選列：依數量排序，附各類筆數
  const typeCounts = {};
  milestones.forEach(m => { const t = typeLabel[m.type] ? m.type : 'custom'; typeCounts[t] = (typeCounts[t] || 0) + 1; });
  const chips = [['all', '全部', milestones.length],
    ...Object.entries(typeCounts).sort((a, b) => b[1] - a[1]).map(([t, n]) => [t, typeLabel[t].replace(/ /g, ''), n])]
    .map(([t, label, n]) => `<button type="button" class="ms-chip${t === 'all' ? ' active' : ''}" data-ms-type="${t}" aria-pressed="${t === 'all' ? 'true' : 'false'}" ${act('setMilestoneFilter', t)}>${label}<span class="ms-chip-n">${n}</span></button>`)
    .join('');

  // 依月份分段：月份變了就插一條分隔
  let lastMonth = '';
  const items = milestones.map(m => {
    const sRef = m.session_id ? sessions.find(s => s.id === m.session_id) : null;
    const msTip = sRef
      ? `第 ${m.session_id} 集《${sRef.title}》${m.date ? '\n' + m.date.replace(/-/g,'.') : ''}`
      : (m.date || '');
    const type = typeLabel[m.type] ? m.type : 'custom';
    const month = (m.date || '').slice(0, 7);
    let divider = '';
    if (month && month !== lastMonth) {
      lastMonth = month;
      const [y, mo] = month.split('-');
      divider = `<div class="ms-month" data-month="${month}">${y} 年 ${parseInt(mo)} 月</div>`;
    }
    return `${divider}
          <div class="ms-item" data-ms-type="${type}" data-month="${month}"${msTip ? ` data-tip="${esc(msTip)}"` : ''}>
            <div class="ms-dot ms-dot-${type}">${m.icon || '✦'}</div>
            <div class="ms-content">
              <div class="ms-meta">
                <span class="ms-badge ms-badge-${type}">${typeLabel[type]}</span>
                <span class="ms-date">${(m.date || '').replace(/-/g, '.')}</span>
                ${m.session_id ? `<span class="ms-ep">第 ${m.session_id} 集</span>` : ''}
              </div>
              <div class="ms-title">${esc(m.title || '')}</div>
              ${m.desc ? `<div class="ms-desc">${esc(m.desc)}</div>` : ''}
              ${m.session_id
                ? `<button class="ms-link" ${act('loadSession', m.session_id)}>前往本集 →</button>`
                : ''}
            </div>
          </div>`;
  }).join('');

  inner.innerHTML = `
    <div class="sub-header">
      <div class="sub-rule"><span class="rule-line"></span><h1 class="sub-title">里 程 碑</h1><span class="rule-line"></span></div>
    </div>
    ${milestones.length ? `<nav class="ms-filter" aria-label="里程碑類型">${chips}</nav>` : ''}
    <div class="timeline">
      ${milestones.length ? items : '<p class="empty-note">尚無里程碑。請在 data/milestones.json 新增記錄。</p>'}
    </div>`;

  _milestonesRendered = true;
  // 進場動畫：只錯開前 12 筆，且遵守 prefers-reduced-motion
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reduceMotion) {
    requestAnimationFrame(() => {
      inner.querySelectorAll('.ms-item').forEach((el, i) => {
        el.style.animationDelay = `${Math.min(i, 12) * 60}ms`;
        el.classList.add('ms-enter');
      });
    });
  }
}

// 里程碑類型篩選：隱藏不符的項目，月份分隔只在該月還有可見項目時顯示
function setMilestoneFilter(type) {
  const inner = document.getElementById('milestones-inner');
  if (!inner) return;
  inner.querySelectorAll('.ms-chip').forEach(b => {
    const on = b.dataset.msType === type;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  const visibleMonths = new Set();
  inner.querySelectorAll('.ms-item').forEach(el => {
    const show = type === 'all' || el.dataset.msType === type;
    el.classList.toggle('hidden', !show);
    el.classList.remove('ms-enter');
    if (show) visibleMonths.add(el.dataset.month);
  });
  inner.querySelectorAll('.ms-month').forEach(el => el.classList.toggle('hidden', !visibleMonths.has(el.dataset.month)));
  document.getElementById('milestones-view')?.scrollTo({ top: 0, behavior: 'smooth' });
}

// ══════════════════════════════════════════════════════════
// 角色頁面
// ══════════════════════════════════════════════════════════
let _selectedChar = null;

// ── 雷達圖 ────────────────────────────────────────────────────
const RADAR_DIMS = [
  { key: '嘴砲力', label: '嘴砲力', unit: '次', desc: '主動靠北次數' },
  { key: '貢獻度', label: '貢獻度', unit: '次', desc: '戰鬥貢獻＋MVP×2' },
  { key: '抗揍力', label: '抗揍力', unit: '',   desc: '陣亡×3＋倒地×1（越低越高）' },
  { key: '決鬥力', label: '決鬥力', unit: '%',  desc: '決鬥勝率' },
  { key: '搞事力', label: '搞事力', unit: '次', desc: '被靠北次數＋友軍傷害次數' },
];

function buildRadarScores(allChars) {
  const matrix = roastStats.matrix || [];
  const raw = {};
  allChars.forEach(c => {
    const decisive = (c.duels?.wins || 0) + (c.duels?.losses || 0);
    const initiated = matrix.filter(r => r.from === c.char).reduce((s, r) => s + r.count, 0);
    const received  = matrix.filter(r => r.to   === c.char).reduce((s, r) => s + r.count, 0);
    const ffPerp    = (ffStats.incidents || []).filter(i => i.perp === c.char).length;
    raw[c.char] = {
      嘴砲力: initiated,
      貢獻度: (c.combat_contrib || c.praised || 0) + (c.mvp_count || 0) * 2,
      抗揍力: (c.deaths || 0) * 3 + (c.downed || 0),  // 加權懲罰分（越低越好）
      決鬥力: decisive ? Math.round((c.duels.wins || 0) / decisive * 100) : 0,
      搞事力: received + ffPerp,
    };
  });
  // 各維度正規化到 0-100（決鬥力已是百分比；抗揍力反轉）
  const maxDowned = Math.max(...allChars.map(c => raw[c.char]['抗揍力']), 1);  // 加權懲罰最大值
  const norm = {};
  allChars.forEach(c => {
    norm[c.char] = {};
    RADAR_DIMS.forEach(d => {
      if (d.key === '決鬥力') {
        norm[c.char][d.key] = raw[c.char][d.key];
      } else if (d.key === '抗揍力') {
        // 倒地越少分越高
        norm[c.char][d.key] = Math.round((maxDowned - raw[c.char][d.key]) / maxDowned * 100);
      } else {
        const max = Math.max(...allChars.map(c2 => raw[c2.char][d.key]), 1);
        norm[c.char][d.key] = Math.round(raw[c.char][d.key] / max * 100);
      }
    });
  });
  return { raw, norm };
}

function renderRadarSvg(scores) {
  const cx = 148, cy = 148, r = 108;
  const n = RADAR_DIMS.length;
  const angles = RADAR_DIMS.map((_, i) => -Math.PI / 2 + i * 2 * Math.PI / n);

  const pt = (val, idx) => {
    const a = angles[idx];
    const d = r * val / 100;
    return [cx + d * Math.cos(a), cy + d * Math.sin(a)];
  };

  // 網格
  const grid = [20, 40, 60, 80, 100].map(pct => {
    const pts = angles.map((a, i) => pt(pct, i).join(',')).join(' ');
    return `<polygon points="${pts}" fill="none" stroke="rgba(80,45,15,0.12)" stroke-width="1"/>`;
  }).join('');

  // 軸線
  const axes = angles.map((a, i) => {
    const [x, y] = pt(100, i);
    return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="rgba(80,45,15,0.18)" stroke-width="1"/>`;
  }).join('');

  // 資料多邊形
  const dataPts = scores.map((v, i) => pt(v, i).join(',')).join(' ');
  const poly = `<polygon points="${dataPts}" fill="rgba(122,21,21,0.12)" stroke="rgba(122,21,21,0.75)" stroke-width="2" stroke-linejoin="round"/>`;

  // 節點
  const dots = scores.map((v, i) => {
    const [x, y] = pt(v, i);
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2" fill="var(--crimson)" opacity="0.9"/>`;
  }).join('');

  // 標籤
  const labels = RADAR_DIMS.map((d, i) => {
    const [x, y] = pt(128, i);
    const anchor = x < cx - 6 ? 'end' : x > cx + 6 ? 'start' : 'middle';
    const dy = y < cy - 6 ? '-0.3em' : y > cy + 6 ? '1em' : '0.35em';
    return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}" dy="${dy}"
      font-size="10.5" fill="rgba(60,35,10,0.75)" font-family="PingFang TC, Noto Sans TC, Microsoft JhengHei, sans-serif" font-weight="500">${d.label}</text>`;
  }).join('');

  return `<svg viewBox="0 0 296 296" width="280" height="280" style="overflow:visible" role="img" aria-label="角色特質雷達圖：${esc(RADAR_DIMS.map((d, i) => `${d.label} ${scores[i]}`).join('、'))}">
    <g class="rr-grid">${grid}${axes}</g>
    <g class="rr-data" style="transform-origin:148px 148px">${poly}${dots}</g>
    <g class="rr-labels">${labels}</g>
  </svg>`;
}

function renderRadarSection(c, allChars) {
  const { raw, norm } = buildRadarScores(allChars);
  const scores = RADAR_DIMS.map(d => norm[c.char][d.key]);
  const rawVals = raw[c.char];
  const svg = renderRadarSvg(scores);
  const statRows = RADAR_DIMS.map(d => {
    let display;
    if (d.key === '抗揍力') {
      display = `陣亡${c.deaths || 0} 倒地${c.downed || 0}`;
    } else if (d.key === '貢獻度') {
      const combat = c.combat_contrib || c.praised || 0;
      const mvp   = c.mvp_count || 0;
      display = `戰鬥 ${combat} · MVP ${mvp}`;
    } else {
      display = `${rawVals[d.key]}${d.unit}`;
    }
    return `
    <div class="radar-stat">
      <span class="radar-stat-label">${d.label}</span>
      <span class="radar-stat-val">${display}</span>
      <span class="radar-stat-desc">${d.desc}</span>
    </div>`;
  }).join('');
  return `
    <div class="cp-section">
      <h3 class="cp-section-title">${icon('web')} 角色特質</h3>
      <div class="radar-wrap">
        <div class="radar-svg-box">${svg}</div>
        <div class="radar-stats">${statRows}</div>
      </div>
    </div>`;
}

let _charSwipeX = null, _charSwipeY = null, _charSwipeDir = null, _charSwipeDx = 0, _charSwiping = false;

function initCharSwipe() {
  const view = document.getElementById('characters-view');
  if (!view || view.dataset.swipe) return;
  view.dataset.swipe = '1';

  const resetSwipe = () => {
    _charSwipeX = null;
    _charSwipeY = null;
    _charSwipeDir = null;
    _charSwipeDx = 0;
    const inner = document.getElementById('characters-inner');
    if (inner) { inner.style.transition = 'transform 0.25s ease'; inner.style.transform = 'translateX(0)'; }
  };

  view.addEventListener('touchstart', e => {
    if (_charSwiping || e.touches.length !== 1) return;
    _charSwipeX = e.touches[0].clientX;
    _charSwipeY = e.touches[0].clientY;
    _charSwipeDir = null;
    _charSwipeDx = 0;
    const inner = document.getElementById('characters-inner');
    if (inner) inner.style.transition = 'none';
  }, { passive: true });

  view.addEventListener('touchmove', e => {
    if (_charSwipeX === null || _charSwiping || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - _charSwipeX;
    const dy = e.touches[0].clientY - _charSwipeY;
    if (_charSwipeDir === null) {
      if (Math.abs(dx) > Math.abs(dy) + 5) _charSwipeDir = 'h';
      else if (Math.abs(dy) > Math.abs(dx) + 5) { _charSwipeX = null; return; }
      else return;
    }
    if (_charSwipeDir !== 'h') return;
    _charSwipeDx = dx;
    const inner = document.getElementById('characters-inner');
    if (inner) inner.style.transform = `translateX(${dx}px)`;
  }, { passive: true });

  view.addEventListener('touchcancel', resetSwipe, { passive: true });

  view.addEventListener('touchend', () => {
    if (_charSwipeX === null || _charSwiping) return;
    const dx = _charSwipeDx;
    _charSwipeX = null;
    const inner = document.getElementById('characters-inner');
    const chars = charStats.characters || [];
    const idx = chars.findIndex(c => c.char === _selectedChar);
    const canNext = dx < -50 && idx < chars.length - 1;
    const canPrev = dx >  50 && idx > 0;

    if (!canNext && !canPrev) {
      // 回彈
      if (inner) { inner.style.transition = 'transform 0.28s ease'; inner.style.transform = 'translateX(0)'; }
      return;
    }
    // 滑出（鎖定防連滑）
    _charSwiping = true;
    const slideOut = dx < 0 ? '-110%' : '110%';
    if (inner) { inner.style.transition = 'transform 0.25s ease'; inner.style.transform = `translateX(${slideOut})`; }
    setTimeout(() => {
      const newChar = canNext ? chars[idx + 1].char : chars[idx - 1].char;
      renderCharacters(newChar);
      // 新內容從反方向滑入
      const slideIn = dx < 0 ? '110%' : '-110%';
      const ni = document.getElementById('characters-inner');
      if (ni) {
        ni.style.transition = 'none';
        ni.style.transform = `translateX(${slideIn})`;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          ni.style.transition = 'transform 0.28s ease';
          ni.style.transform = 'translateX(0)';
          setTimeout(() => { _charSwiping = false; }, 290);
        }));
      } else {
        _charSwiping = false;
      }
    }, 240);
  });
}

function renderCharacters(charName, opts = {}) {
  const inner = document.getElementById('characters-inner');
  const chars = charStats.characters || [];
  if (!chars.length) { inner.innerHTML = '<p class="empty-note">無角色資料</p>'; return; }

  const wasInPortrait = !opts.skipFocus && document.activeElement?.closest?.('.cp-portrait-row');
  if (!charName) charName = _selectedChar || chars[0].char;
  const c = chars.find(x => x.char === charName) || chars[0];
  _selectedChar = c.char;
  if (currentView === 'characters') {
    history.replaceState(null, '', '#characters/' + encodeURIComponent(c.char));
  }
  initCharSwipe();

  const portraitBtns = chars.map(ch => `
    <button type="button" class="cp-portrait-btn${ch.char === c.char ? ' active' : ''}"
            data-char="${esc(ch.char)}"
            aria-pressed="${ch.char === c.char ? 'true' : 'false'}"
            ${act('renderCharacters', ch.char)}
            data-tip="${esc(ch.player)} · ${esc(ch.class)}">
      <div class="cp-pav av-${esc(ch.char)}">
        ${avImg(ch.char)}
      </div>
      <span class="cp-pname">${esc(ch.char)}</span>
    </button>`).join('');

  const decisive = (c.duels?.wins || 0) + (c.duels?.losses || 0);
  const pct = decisive ? Math.round((c.duels?.wins || 0) / decisive * 100) : 0;

  // 名言錄預設只顯示最近 8 句（集數最大的 8 句，位於陣列末端），
  // 其餘標記為 extra 由 CSS 隱藏，透過「展開看全部」按鈕切換。
  const CP_QUOTES_CAP = 8;
  const allQuotes = c.quotes || [];
  const quotesExtra = Math.max(0, allQuotes.length - CP_QUOTES_CAP);
  const quotesHtml = allQuotes.map((q, i) => `
    <div class="cp-quote-card${i < quotesExtra ? ' cp-quote-extra' : ''}">
      <blockquote class="cp-qtext">「${esc(q.text)}」</blockquote>
      <div class="cp-qsession">${xSessionBtn(q.session, 'S' + q.session)}</div>
    </div>`).join('');
  const quotesToggle = quotesExtra > 0 ? `
      <button type="button" class="cp-quotes-toggle" aria-expanded="false" ${act('toggleCharQuotes')}
              data-more="展開看全部（共 ${allQuotes.length} 句）" data-less="收合">展開看全部（共 ${allQuotes.length} 句）</button>` : '';

  const achieveHtml = (c.achievements || []).map(a => `
    <div class="cp-achieve">
      <div class="cp-a-icon">${esc(a.icon)}</div>
      <div class="cp-a-body">
        <div class="cp-a-name">${escInject(a.name, c)}</div>
        <div class="cp-a-desc">${escInject(a.desc, c)}</div>
      </div>
    </div>`).join('');

  const deathNotesHtml = (c.death_notes || []).map(n => {
    const m = String(n).match(/^(第\s*(\d+)\s*集)(.*)$/);
    if (m) return `<div class="cp-death-note">— ${xSessionBtn(+m[2], m[1])}${esc(m[3])}</div>`;
    return `<div class="cp-death-note">— ${esc(n)}</div>`;
  }).join('');

  inner.innerHTML = `
    <div class="sub-header">
      <div class="sub-rule"><span class="rule-line"></span><h1 class="sub-title">角 色 檔 案</h1><span class="rule-line"></span></div>
    </div>

    <div class="cp-portrait-row">${portraitBtns}</div>

    <div class="cp-detail">
      <div class="cp-hero">
        <div class="cp-hero-av av-${esc(c.char)}">
          ${avImg(c.char)}
        </div>
        <div class="cp-hero-info">
          <div class="cp-char-name">${esc(c.char)}</div>
          <div class="cp-class-pill">${esc(c.class)}</div>
          <div class="cp-player-name">${esc(c.player)} 飾演</div>
          <div class="cp-quick-stats">
            <span class="cp-qs-item"><span class="cp-qs-icon">${icon('skull')}</span>${c.deaths} 次陣亡</span>
            <span class="cp-qs-sep">·</span>
            <span class="cp-qs-item"><span class="cp-qs-icon">${icon('swords')}</span>${c.duels?.wins || 0}勝${c.duels?.losses || 0}敗${(c.duels?.draws || 0) > 0 ? (c.duels.draws + '平') : ''}</span>
            <span class="cp-qs-sep">·</span>
            <span class="cp-qs-item ${pct >= 50 ? 'cp-qs-win' : 'cp-qs-lose'}">${pct}%</span>
            <span class="cp-qs-sep">·</span>
            <span class="cp-qs-item"><span class="cp-qs-icon">${icon('trophy')}</span>${c.mvp_count || 0} 次 MVP</span>
          </div>
          <div class="cp-stat-links">
            <button type="button" class="xlink" ${act('openStatsQuotesForChar', c.char, 'roast')}>${icon('chat')} 看他的靠北語錄</button>
            <button type="button" class="xlink" ${act('openStatsQuotesForChar', c.char, 'praise')}>${icon('star')} 看他的稱讚語錄</button>
          </div>
        </div>
      </div>

      ${renderRadarSection(c, chars)}

      ${c.ai_intro ? `
      <div class="cp-section">
        <h3 class="cp-section-title">✦ 角色摘要</h3>
        <p class="cp-intro">${escInject(c.ai_intro, c)}</p>
      </div>` : ''}

      ${c.quotes?.length ? `
      <div class="cp-section">
        <h3 class="cp-section-title">${icon('chat')} 名言錄</h3>
        <div class="cp-quotes">${quotesHtml}</div>
        ${quotesToggle}
      </div>` : ''}

      ${c.achievements?.length ? `
      <div class="cp-section">
        <h3 class="cp-section-title">${icon('trophy')} 成就</h3>
        <div class="cp-achieves">${achieveHtml}</div>
      </div>` : ''}

      ${c.death_narrative ? `
      <div class="cp-section">
        <h3 class="cp-section-title">${icon('skull')} 死亡紀錄</h3>
        <p class="cp-narrative">${escInject(c.death_narrative, c)}</p>
        ${(c.death_notes || []).length ? `
        <div class="cp-death-notes">${deathNotesHtml}</div>` : ''}
      </div>` : ''}

      ${(c.duels?.highlights || []).length ? `
      <div class="cp-section">
        <h3 class="cp-section-title">${icon('swords')} 決鬥歷程</h3>
        <div class="cp-duel-highlights">
          ${c.duels.highlights.map(h => `<div class="cp-duel-entry">${xSessionBtn(h.session_id, 'S' + h.session_id, 'cp-duel-sid')}${esc(h.text)}</div>`).join('')}
        </div>
      </div>` : ''}
    </div>`;

  if (opts.focusBtn || wasInPortrait) {
    inner.querySelector(`.cp-portrait-btn.active`)?.focus({ preventScroll: true });
  }
}

// 名言錄「展開看全部 / 收合」切換：在 .cp-quotes 上切 expanded class，改按鈕文字與 aria-expanded。
function toggleCharQuotes(btn) {
  const box = btn.closest('.cp-section')?.querySelector('.cp-quotes');
  if (!box) return;
  const expanded = box.classList.toggle('expanded');
  btn.textContent = expanded ? btn.dataset.less : btn.dataset.more;
  btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
}

// 說話者＝最靠近冒號（最後出現）的名字：「眼看…貓咕咕還在地上笑，卡拉克友善詢問」→ 卡拉克。
// 舊版依名冊順序取第一個命中的名字，前綴敘述提到別人時頭像會配錯人（S17、S18）。
// 同位置結束時取較長的名字（全名優先於單字簡稱）。
function resolveChar(name) {
  let best = null, bestEnd = -1, bestLen = 0;
  for (const key of Object.keys(CHAR_ROSTER)) {
    const i = name.lastIndexOf(key);
    if (i < 0) continue;
    const end = i + key.length;
    if (end > bestEnd || (end === bestEnd && key.length > bestLen)) {
      best = CHAR_ROSTER[key]; bestEnd = end; bestLen = key.length;
    }
  }
  return best;
}

// ── 對話（p / li / li2 共用） ─────────────────────────────
// 解析一行對話 → { speaker, content, lead }；非對話回傳 null。
// lead：前綴不只是角色名/暱稱時保留的敘述（「卡拉克震驚：「…」」的「卡拉克震驚」），
// 舊版會把這段敘述整個丟掉；純名字、暱稱、玩家本名則不顯示（頭像已表明是誰）。
function parseQuote(text) {
  const qm = text.match(/^「([\s\S]+?)」[—\-]{1,2}(.{1,12})$/);
  if (qm) {
    const who = qm[2].trim();
    const speaker = resolveChar(who);
    if (speaker) return { speaker, content: qm[1], lead: CHAR_ROSTER[who] ? '' : who };
  }
  const qm2 = text.match(/^([^「]{1,30})：「([\s\S]+?)」$/);
  if (qm2) {
    const who = qm2[1].trim();
    const speaker = resolveChar(who);
    if (speaker) return { speaker, content: qm2[2], lead: CHAR_ROSTER[who] ? '' : who };
  }
  return null;
}

// 連續對話收成一段：同一人連續發言合併成一個氣泡（頭像只出現一次）。
// 一律靠左（使用者偏好，勿改回左右交替）
function renderDialogueRun(quotes) {
  const groups = [];
  quotes.forEach(q => {
    const last = groups[groups.length - 1];
    if (last && last.speaker === q.speaker) last.lines.push(q);
    else groups.push({ speaker: q.speaker, lines: [q] });
  });
  const multi = groups.length > 1;
  const body = groups.map(g => {
    const lines = g.lines.map(q => `
      <div class="dq-line">${q.lead ? `<span class="dq-lead">${esc(q.lead)}</span>` : ''}${renderInline('「' + q.content + '」')}</div>`).join('');
    return `<div class="quote-wrap">
    <div class="char-avatar av-${esc(g.speaker)}" aria-hidden="true" data-tip="${esc(g.speaker)}">
      ${avImg(g.speaker)}
    </div>
    <blockquote class="char-quote"><span class="sr-only">${esc(g.speaker)}：</span>${lines}
    </blockquote>
  </div>`;
  }).join('');
  return `<div class="dialogue-run${multi ? ' multi' : ''}">${body}</div>`;
}

// 單行對話偵測（保留舊介面：新增段落類型時仍可直接套用）
function tryQuoteWrap(text) {
  const q = parseQuote(text);
  return q ? renderDialogueRun([q]) : null;
}

// ── 結構化內容渲染 ────────────────────────────────────────
function renderContent(items) {
  if (!items?.length) return '<p class="body-status">尚無內容</p>';

  let firstParaDone = false;
  const imgTotal = items.filter(it => it.t === 'img').length;
  const imgLabel = currentId !== null ? `${chapterOf(currentId)}插圖` : '插圖';
  let imgNo = 0;
  // 連續的對話行（p/li/li2）先收集，遇到非對話時整段輸出；
  // 連續的非對話 li / li2 則合併成語意 <ul class="session-ul">
  const out = [];
  let run = [];
  let ulType = null;
  let ulItems = [];
  const flush = () => { if (run.length) { out.push(renderDialogueRun(run)); run = []; } };
  const flushUl = () => {
    if (!ulItems.length) return;
    out.push(`<ul class="session-ul${ulType === 'li2' ? ' session-ul-2' : ''}">${ulItems.join('')}</ul>`);
    ulType = null;
    ulItems = [];
  };
  items.forEach((item, i) => {
    const t = item.t || 'p';
    const q = ['p', 'li', 'li2'].includes(t) && item.v ? parseQuote(item.v) : null;
    if (q) { flushUl(); run.push(q); return; }
    flush();
    if (t === 'li' || t === 'li2') {
      if (ulType && ulType !== t) flushUl();
      ulType = t;
      ulItems.push(`<li class="session-${t}">${renderInline(item.v)}</li>`);
      return;
    }
    flushUl();
    out.push(renderItem(item, i));
  });
  flush();
  flushUl();
  return out.join('\n');

  function renderItem(item, i) {
    switch (item.t) {
      case 'img':
        imgNo++;
        return `<figure class="session-img zoomable">
          <img src="${esc(item.v)}" alt="${esc(`${imgLabel} ${imgNo}/${imgTotal}（點擊放大）`)}" loading="lazy" tabindex="0" role="button"${item.w ? ` width="${item.w}" height="${item.h}"` : ''}>
        </figure>`;

      case 'h1': {
        const ornament = i > 0
          ? `<div class="section-ornament" aria-hidden="true"><span>◆</span></div>`
          : '';
        return `${ornament}<h2 class="section-h1">${renderInline(item.v)}</h2>`;
      }

      case 'h2':
        return `<h3 class="section-h2">${renderInline(item.v)}</h3>`;

      case 'ai':
        return `<div class="ai-note">${renderInline(item.v)}</div>`;

      case 'li':
        return `<ul class="session-ul"><li class="session-li">${renderInline(item.v)}</li></ul>`;

      case 'li2':
        return `<ul class="session-ul session-ul-2"><li class="session-li2">${renderInline(item.v)}</li></ul>`;

      case 'p':
      default: {
        // 只有夠長的段落（≥40字）才套首字下沉，避免短句被誤觸
        if (!firstParaDone && item.v.length >= 40) {
          firstParaDone = true;
          return `<p class="first-para">${renderInline(item.v)}</p>`;
        }
        firstParaDone = true;
        return `<p>${renderInline(item.v)}</p>`;
      }
    }
  }
}

// ── 行內格式 ──────────────────────────────────────────────
function renderInline(text) {
  let s = esc(text);
  s = s.replace(/「([^」]*)」/g, '<span class="dialogue">「$1」</span>');
  // 原文貼的網址（IG、YouTube 等）轉成可點連結；esc 後只剩安全字元，網址到空白或全形標點為止
  s = s.replace(/https?:\/\/[^\s<>"'「」，。、）)]+/g,
    u => `<a class="inline-link" href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);
  return s;
}

// ── 介面圖示：引用 index.html 的 SVG sprite（單色線條、跟隨文字色）。
// 介面元素一律用這裡，彩色 emoji 只留在內容資料（成就、里程碑）與 canvas 匯出圖
const icon = name => `<svg class="ico" aria-hidden="true"><use href="#i-${name}"/></svg>`;

// ── 點擊事件委派（取代 inline onclick） ─────────────────────
// 模板用 ${act('name', ...args)} 產生 data-act / data-args 屬性，由單一監聽器依白名單派發。
// 參數以 JSON 存放、esc() 轉義，資料含引號也不會跳脫出 JS 字串（舊 inline 寫法的隱患）。
// 派發會沿祖先鏈逐一觸發，與 inline onclick 冒泡時內外層都執行的行為一致。
function act(name, ...args) {
  return `data-act="${name}"` + (args.length ? ` data-args="${esc(JSON.stringify(args))}"` : '');
}

function openQuoteAt(kind, idx) {
  openQuoteModal(kind, QUOTE_MODAL[kind].getAll()[idx]);
}

function loadLatestSession() {
  loadSession(reversedSessions().find(s => !s.placeholder)?.id);
}

const ACTIONS = {
  initApp, goHome, showView, toggleSidebar, scrollToTop, shareSession, navigateSession, loadLatestSession,
  openStoryFromSession, gotoStat, scrollToSection, stepFontSize, toggleNightMode,
  openCharacter, openStatsQuotesForChar,
  loadSession, scrollToStat, storyScrollTo, renderCharacters, switchGrowthTab,
  openQuoteAt, closeQuoteModal, copyQuoteImage,
  openDeathRoulette, closeDeathRoulette, spinDeathRoulette, droJumpToSession,
  openRivalryPoster, closeRivalryPoster, copyRivalryImage,
  setRoastPage, setRoastSort, filterRoastQuotes, filterRoastByPair, clearRoastFilter,
  setPraisePage, setPraiseSort, filterPraiseQuotes, clearPraiseFilter,
  ffSetFilter, ffSetSort, ffExpand, setMilestoneFilter,
  renderQuiz, startQuiz, quizAnswer, quizNext, shareQuiz, copyQuizImage,
};
// 需要觸發元素本身的 handler（舊寫法傳 this）
const ACTIONS_WITH_EL = { showDeathCause, toggleCharQuotes };

function initActions() {
  document.addEventListener('click', e => {
    for (let el = e.target.closest('[data-act]'); el; el = el.parentElement?.closest('[data-act]')) {
      if (el.tagName === 'A' && el.getAttribute('href')?.startsWith('#')) e.preventDefault();
      const name = el.dataset.act;
      if (ACTIONS_WITH_EL[name]) { ACTIONS_WITH_EL[name](el); continue; }
      const fn = ACTIONS[name];
      if (!fn) { console.warn('未註冊的 data-act：', name); continue; }
      let args = [];
      if (el.dataset.args) {
        try { args = JSON.parse(el.dataset.args); }
        catch (err) { console.warn('data-args 解析失敗：', name, err); continue; }
      }
      fn(...args);
    }
  });
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── 統計佔位符注入 ────────────────────────────────────────────
// AI 生成的 prose（ai_intro / death_narrative / achievements）把累計統計
// 寫成 {deaths} 等佔位符；渲染時即時由真實資料替換，數字永遠同步、不脫鉤。
// 佔位符語彙須與 verify_data.py 的 PLACEHOLDERS 保持一致。
// 衍生統計：資料載入後即為靜態，故快取於角色物件（_nums）避免每次注入都重算。
// 僅在角色/統計頁渲染時呼叫，此時 roastStats / ffStats 已載入。
function computeCharNumbers(c) {
  if (c._nums) return c._nums;
  const matrix    = roastStats.matrix || [];
  const incidents = ffStats.incidents || [];
  const d = c.duels || {};
  return (c._nums = {
    deaths:     c.deaths || 0,
    downed:     c.downed || 0,
    wins:       d.wins || 0,
    losses:     d.losses || 0,
    draws:      d.draws || 0,
    mvp:        c.mvp_count || 0,
    ff_perp:    incidents.filter(i => i.perp   === c.char).length,
    ff_victim:  incidents.filter(i => i.victim === c.char).length,
    roast_from: matrix.filter(r => r.from === c.char).reduce((s, r) => s + r.count, 0),
    roast_to:   matrix.filter(r => r.to   === c.char).reduce((s, r) => s + r.count, 0),
  });
}

// 先注入數字、再 HTML 跳脫（佔位符替換為整數，安全）
function injectStats(text, c) {
  if (!text) return text;
  const nums = computeCharNumbers(c);
  return text.replace(/\{(\w+)\}/g, (m, key) => (key in nums ? nums[key] : m));
}

function escInject(text, c) {
  return esc(injectStats(text, c));
}

// ══════════════════════════════════════════════════════════
// 故事分頁
// ══════════════════════════════════════════════════════════
let _storyScrollObserver = null;

// 與日誌列表一致：最新篇章排最上
const storyChaptersNewestFirst = () =>
  (storyData.chapters || []).slice().sort((a, b) => b.session_id - a.session_id);

function renderStoryNav() {
  const list = document.getElementById('story-chapter-list');
  if (!list) return;
  const chapters = storyChaptersNewestFirst();

  list.innerHTML = chapters.map(ch => {
    return `<li class="session-item" id="story-nav-${ch.session_id}" tabindex="0" role="button"
        ${act('storyScrollTo', ch.session_id)}>
      <div class="item-chapter">${esc(chapterOf(ch.session_id))}</div>
      <div class="item-title">${esc(ch.title || '')}</div>
    </li>`;
  }).join('');

  // 重建 scroll-spy
  if (_storyScrollObserver) _storyScrollObserver.disconnect();
  const sv = document.getElementById('story-view');
  _storyScrollObserver = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        const sid = entry.target.dataset.sid;
        list.querySelectorAll('.session-item').forEach(el => el.classList.remove('active'));
        const nav = document.getElementById('story-nav-' + sid);
        if (nav) {
          nav.classList.add('active');
          nav.scrollIntoView({ block: 'nearest' });
        }
        if (currentView === 'story') history.replaceState(null, '', '#story-' + sid);
      }
    });
  }, { root: sv, rootMargin: '-5% 0px -50% 0px', threshold: 0 });

  chapters.forEach(ch => {
    const el = document.getElementById('story-ch-' + ch.session_id);
    if (el) {
      el.dataset.sid = ch.session_id;
      _storyScrollObserver.observe(el);
    }
  });
}

// 從日誌頁或網址 #story-N 直接開到故事某章
function openStoryChapter(sid) {
  showView('story', { skipHash: true, skipRestoreScroll: true });
  // showView 先註冊的 renderStory 會先跑完，這裡再捲動
  loadData('storyData').then(() => requestAnimationFrame(() => storyScrollTo(sid, { push: false })));
}

function openStoryFromSession() {
  if (currentId !== null) openStoryChapter(currentId);
}

// 日誌頁：本集有小說版才顯示「小說版」（故事目錄很小，延遲載入不影響首屏）
function updateStoryLink(id) {
  const btn = document.getElementById('story-link-btn');
  if (!btn) return;
  btn.classList.add('hidden');
  loadData('storyData').then(() => {
    const has = (storyData.chapters || []).some(ch => ch.session_id === id);
    if (currentId === id) btn.classList.toggle('hidden', !has);
  });
}

function storyScrollTo(sid, opts = {}) {
  const hash = '#story-' + sid;
  if (location.hash !== hash) {
    if (opts.push === false) history.replaceState(null, '', hash);
    else history.pushState(null, '', hash);
  }
  const t = document.getElementById('story-ch-' + sid);
  const sv = document.getElementById('story-view');
  if (t && sv) {
    // 僅預載目標章與前後各 2 章（避免一次發 38 支請求），載完再校正落點
    const list = storyChaptersNewestFirst();
    const pos = list.findIndex(ch => ch.session_id === sid);
    const near = pos >= 0 ? list.slice(Math.max(0, pos - 2), Math.min(list.length, pos + 3)) : [];
    const scrollToTarget = () => {
      const top = t.getBoundingClientRect().top - sv.getBoundingClientRect().top + sv.scrollTop - 24;
      sv.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    };
    scrollToTarget();
    Promise.all(near.map(ch => loadStoryChapter(ch.session_id).catch(() => {}))).then(() => {
      const top = t.getBoundingClientRect().top - sv.getBoundingClientRect().top + sv.scrollTop - 24;
      sv.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
    });
  }
  closeSidebarIfMobile();
}

// ── 故事逐章延遲載入 ──────────────────────────────────────
const _storyText = {};
const _storyPromises = {};
let _storyLoadObserver = null;

function storyParas(text) {
  return (text || '').split(/\n+/).filter(p => p.trim())
    .map(p => `<p class="story-para">${esc(p.trim())}</p>`).join('');
}

function loadStoryChapter(sid) {
  const fill = text => {
    const body = document.querySelector(`#story-ch-${sid} .story-body`);
    if (body && body.classList.contains('story-pending')) {
      body.classList.remove('story-pending');
      body.style.minHeight = '';
      body.innerHTML = storyParas(text);
    }
  };
  if (sid in _storyText) { fill(_storyText[sid]); return Promise.resolve(); }
  _storyPromises[sid] ||= fetch(dataUrl(`data/story/${sid}.json`))
    .then(r => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then(d => { _storyText[sid] = d.text || ''; })
    .catch(err => {
      delete _storyPromises[sid];   // 失敗後允許重試（下次捲到或點目錄時）
      throw err;
    });
  return _storyPromises[sid].then(() => fill(_storyText[sid]));
}

// 未載入章節的佔位高度：以字數估算（680px 欄寬 ≈ 40 字/行，行高 34px，含段距）
function storyPlaceholderHeight(chars) {
  return Math.round(Math.ceil((chars || 0) / 40) * 34 * 1.15);
}

function observeStoryChapters(chapters) {
  if (_storyLoadObserver) _storyLoadObserver.disconnect();
  _storyLoadObserver = new IntersectionObserver((entries, obs) => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      const sid = +entry.target.dataset.sid;
      loadStoryChapter(sid).then(() => obs.unobserve(entry.target)).catch(() => {});
    });
  }, { root: document.getElementById('story-view'), rootMargin: '0px 0px 1500px 0px' });
  chapters.forEach(ch => {
    const el = document.getElementById('story-ch-' + ch.session_id);
    if (el && !(ch.session_id in _storyText)) {
      el.dataset.sid = ch.session_id;
      _storyLoadObserver.observe(el);
    }
  });
}

function renderStory() {
  const inner = document.getElementById('story-inner');
  if (!inner) return;

  const chapters = storyChaptersNewestFirst();

  if (!chapters.length) {
    inner.innerHTML = `
      <div class="sub-header">
        <div class="sub-rule"><span class="rule-line"></span><h1 class="sub-title">瓦羅的故事集</h1><span class="rule-line"></span></div>
      </div>
      <div class="story-empty">故事尚未準備好，請稍後再回來查看。</div>`;
    return;
  }

  inner.innerHTML = `
    <div class="sub-header">
      <div class="sub-rule"><span class="rule-line"></span><h1 class="sub-title">瓦羅的故事集</h1><span class="rule-line"></span></div>
      <div class="header-actions" style="justify-content:center;margin-top:8px">${renderReadSettingsHtml()}</div>
    </div>
    <div class="story-chapters">
      ${chapters.map((ch, i) => {
        const loaded = ch.session_id in _storyText;
        const body = loaded
          ? `<div class="story-body">${storyParas(_storyText[ch.session_id])}</div>`
          : `<div class="story-body story-pending" style="min-height:${storyPlaceholderHeight(ch.chars)}px"></div>`;
        return `
          ${i > 0 ? '<div class="story-sep">✦ ✦ ✦</div>' : ''}
          <div class="story-chapter" id="story-ch-${ch.session_id}">
            <div class="story-chapter-meta">
              <div class="story-chapter-eyebrow">${esc(chapterOf(ch.session_id))}</div>
              <button type="button" class="story-journal-link" ${act('loadSession', ch.session_id)}>${icon('journal')} 原始日誌</button>
            </div>
            <h2 class="story-chapter-title">${esc(ch.title || '')}</h2>
            ${body}
          </div>`;
      }).join('')}
    </div>`;
  _storyRendered = true;
  applyReadSettings();
  observeStoryChapters(chapters);
}

// ══════════════════════════════════════════════════════════
// 週測（Kahoot 式問答）
// 題庫 data/quiz/bank.json 由 gen_quiz.py 產生。「每次更新日誌開新的一輪」（使用者 2026-10-15 改）：
// 每題帶 round＝加入題庫時的最新集數，題庫裡最大的 round 就是本輪；題組依「輪＋題目 id」決定性挑選，
// 所有人同一輪拿到同一份題目。成績只存在玩家自己的瀏覽器（第一次完整作答才算），分享靠群組貼文。
// ══════════════════════════════════════════════════════════
let quizBank = [];
const QUIZ_LEN = 10;
const QUIZ_FROM_LATEST = 4;          // 每輪約 4 題出自最新一集，其餘出自舊集數
// 以劇情與玩家互動為主；不出「誰說的」「哪一章」這類純考記憶的題（使用者 2026-10-14 要求）
const QUIZ_KIND_CAP = { plot: 7, ff: 2, death: 1 };
const QUIZ_KIND_LABEL = { plot: '劇情', ff: '友傷', death: '死因' };
const QUIZ_SHAPES = ['triangle', 'diamond', 'circle', 'square'];
const QUIZ_FIRST_SID = 35;           // 第 1 輪＝S35（原 2026-W42 那份題組）
// 第 1 輪沿用週測時期的 key：排序種子、成績存檔與 q/2026-W42.html 分享頁都不變
const QUIZ_LEGACY_KEY = { 35: '2026-W42' };
let _quiz = null;          // 進行中的一場作答
let _quizTimer = null;

// 輪：{ key, sid, no, label }；no 依集數編（S36＝第 2 輪），一次更新多集時編號會跳號
function quizRoundOf(sid) {
  const no = sid - QUIZ_FIRST_SID + 1;
  return { sid, no, key: QUIZ_LEGACY_KEY[sid] || `S${sid}`, label: `第 ${no} 輪・S${sid}` };
}
function quizRound(bank = quizBank) {
  if (!bank.length) return null;
  return quizRoundOf(Math.max(...bank.map(q => q.round ?? QUIZ_FIRST_SID)));
}

// FNV-1a：同一輪、同一題永遠得到同一個排序值（挑題用，改了會讓已開放的輪次題組變動）
function quizHash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
// murmur3 fmix32：把雜湊打散均勻，排出題順序用
function quizMix(h) {
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return h >>> 0;
}

// 不重複出題（使用者 2026-10-15 要求）：從第 1 輪起逐輪重算題組，出過的題目排到最後，
// 沒出過的用完才重複，重複時先挑最久以前出過的。題組完全由題庫決定，不需後端。
// 注意：刪改「過去輪出過的題目」會連帶改變之後各輪（含本輪）的題組，題目修正盡量和新集一起上。
let _quizPickCache = null;

function _pickOneRound(bank, rnd, lastUsed) {
  const pool = bank.filter(q => (q.round ?? QUIZ_FIRST_SID) <= rnd.sid);
  if (!pool.length) return [];
  const latest = Math.max(...pool.map(q => q.sid));
  const rank = q => quizHash(rnd.key + q.id);
  const used = q => lastUsed.has(q.id);
  // 沒出過的在前（依本輪排序值），出過的在後（越久以前出過越前面）
  const sorted = pool.slice().sort((a, b) =>
    (used(a) - used(b)) || ((lastUsed.get(a.id) ?? 0) - (lastUsed.get(b.id) ?? 0)) || (rank(a) - rank(b)));
  const fresh = sorted.filter(q => !used(q));
  const picked = new Set(), count = {};
  const take = (cands, n, capped = true) => {
    for (const q of cands) {
      if (n <= 0) break;
      if (picked.has(q) || (capped && (count[q.kind] || 0) >= (QUIZ_KIND_CAP[q.kind] || 1))) continue;
      picked.add(q); count[q.kind] = (count[q.kind] || 0) + 1; n--;
    }
  };
  // 最新一集只挑沒出過的；最新集題目用完時，名額讓給舊集數沒出過的題
  take(fresh.filter(q => q.sid === latest && q.kind === 'plot'), QUIZ_FROM_LATEST - 1);
  take(fresh.filter(q => q.sid === latest), QUIZ_FROM_LATEST - picked.size);
  take(fresh.filter(q => q.sid !== latest), QUIZ_LEN - picked.size);
  take(fresh, QUIZ_LEN - picked.size, false);              // 某題型（死因／友傷）用完：先用其他沒出過的題補，不重複
  take(sorted.filter(q => q.sid !== latest), QUIZ_LEN - picked.size);
  take(sorted, QUIZ_LEN - picked.size, false);             // 整個題庫都出過才重複，題庫太小時也放寬題型上限
  // 出題順序另用打散過的雜湊排：FNV 的高位元混合不足，直接用 rank 排會讓同一集的題擠在一起
  // （第 1 輪 S35 四題全落在最後，使用者 2026-10-15 回報）
  const order = q => quizMix(quizHash(rnd.key + ':order:' + q.id));
  return [...picked].sort((a, b) => order(a) - order(b));
}

function pickRoundQuiz(bank, rnd) {
  if (!rnd) return [];
  if (_quizPickCache?.bank === bank && _quizPickCache.key === rnd.key) return _quizPickCache.qs;
  const rounds = [...new Set(bank.map(q => q.round ?? QUIZ_FIRST_SID))].filter(r => r <= rnd.sid).sort((a, b) => a - b);
  const lastUsed = new Map();                                // 題目 id → 最後出現的輪序號
  let qs = [];
  rounds.forEach((r, n) => {
    qs = _pickOneRound(bank, quizRoundOf(r), lastUsed);
    if (r !== rnd.sid) qs.forEach(q => lastUsed.set(q.id, n + 1));
  });
  _quizPickCache = { key: rnd.key, bank, qs };
  return qs;
}

// 計分（Kahoot 規則）：答對 500–1000 分，越快越高；連對第 2 題起每題 +100，上限 +500
const quizTimeLimit = q => (q.q.length + q.options.join('').length > 70 ? 30 : 20);
const quizPoints = (elapsed, limit) => Math.round(1000 * (1 - Math.min(elapsed / limit, 1) / 2));
const quizStreakBonus = streak => Math.min(Math.max(streak - 1, 0) * 100, 500);

// quiz2：2026-10-15 W42 題組改用完整題庫重發，先前測試期的成績作廢（使用者要求）
const QUIZ_KEY = rndKey => `bg3:quiz2:${rndKey}`;
function quizSaved(rndKey) {
  try { return JSON.parse(localStorage.getItem(QUIZ_KEY(rndKey)) || 'null'); } catch { return null; }
}
function quizSave(rndKey, rec) {
  try { localStorage.setItem(QUIZ_KEY(rndKey), JSON.stringify(rec)); } catch { /* 無痕模式等：不存也能玩 */ }
}

function quizStopTimer() {
  if (_quizTimer) { clearInterval(_quizTimer); _quizTimer = null; }
}

// 稱號門檻：全對且秒答約 13,500 分（含連對加成 3,500）
function quizRank(score) {
  if (score >= 11500) return '傳奇吟遊詩人';
  if (score >= 9500) return '博學的法師';
  if (score >= 7500) return '可靠的冒險者';
  if (score >= 5000) return '常常斷片的戰士';
  if (score >= 2500) return '剛進酒館的新手';
  return '被心靈吞噬者吃掉腦子';
}

function renderQuiz() {
  quizStopTimer();
  const inner = document.getElementById('quiz-inner');
  if (!inner) return;
  const wk = quizRound();
  const qs = pickRoundQuiz(quizBank, wk);
  _quiz = null;
  const head = `
    <div class="sub-header">
      <div class="sub-rule"><span class="rule-line"></span><h1 class="sub-title">柏德之門週測</h1><span class="rule-line"></span></div>
      <div class="qz-week">${wk ? wk.label : ''}</div>
    </div>`;
  if (!qs.length) {
    inner.innerHTML = head + '<div class="empty-note">題目還沒準備好，下次更新日誌再來。</div>';
    return;
  }
  const saved = quizSaved(wk.key);
  const chapters = [...new Set(qs.map(q => q.sid))].sort((a, b) => b - a);
  inner.innerHTML = head + `
    <div class="qz-card qz-intro">
      ${saved ? `
        <div class="qz-intro-label">本輪成績</div>
        <div class="qz-big">${saved.score.toLocaleString()}<span>分</span></div>
        <div class="qz-grid-line" aria-label="答對 ${saved.correct} 題">${saved.grid.map(c => `<i class="${c ? 'ok' : 'ng'}"></i>`).join('')}</div>
        <div class="qz-sub">答對 ${saved.correct} / ${saved.grid.length} 題・${esc(quizRank(saved.score))}</div>
        <div class="qz-actions">
          <button class="qz-btn" ${act('copyQuizImage')} id="qz-copy">${icon('copy')} 複製圖片</button>
          <button class="qz-btn qz-btn-ghost" ${act('shareQuiz')} id="qz-share">${icon('link')} 分享文字</button>
          <button class="qz-btn qz-btn-ghost" ${act('startQuiz', true)}>再玩一次（練習，不計分）</button>
        </div>` : `
        <div class="qz-intro-label">本輪 ${qs.length} 題</div>
        <ul class="qz-rules">
          <li>每題四選一，限時 20 秒（題目長的 30 秒）</li>
          <li>答對 500–1000 分，越快越高；連續答對另有加成</li>
          <li>第一次作答才算成績，結束後可以分享到群組</li>
        </ul>
        <div class="qz-sub">題目出自 ${chapters.slice(0, 6).map(chapterOf).join('、')}${chapters.length > 6 ? ' 等' : ''}</div>
        <div class="qz-actions"><button class="qz-btn" ${act('startQuiz', false)}>開始作答</button></div>`}
      <div class="qz-foot">每次更新日誌後開放新一輪題目</div>
    </div>`;
}

const QUIZ_COUNTDOWN_MS = 700;   // 開場 3、2、1 每拍長度
const quizReduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function startQuiz(practice) {
  const wk = quizRound();
  // locked：倒數 3、2、1 期間題目還沒出現，數字鍵不能作答（renderQuizQuestion 才解鎖）
  const z = _quiz = { wk, qs: pickRoundQuiz(quizBank, wk), i: 0, answers: [], score: 0, streak: 0,
                      practice: !!practice || !!quizSaved(wk.key), locked: true };
  if (quizReduceMotion()) { renderQuizQuestion(); return; }
  const inner = document.getElementById('quiz-inner');
  inner.innerHTML = '<div class="qz-countdown" aria-live="assertive"><span>3</span></div>';
  const el = inner.querySelector('.qz-countdown span');
  let n = 3;
  _quizTimer = setInterval(() => {
    if (_quiz !== z) { quizStopTimer(); return; }
    if (--n > 0) {
      el.textContent = n;
      el.style.animation = 'none'; void el.offsetHeight; el.style.animation = '';   // 重播放大動畫
    } else {
      renderQuizQuestion();   // 內部會先停掉倒數計時器
    }
  }, QUIZ_COUNTDOWN_MS);
}

// 數字滾動（分數累加、結算）；減少動態時直接顯示終值
function quizCountUp(el, from, to, ms, fmt = v => v.toLocaleString()) {
  if (!el) return;
  if (quizReduceMotion() || from === to) { el.textContent = fmt(to); return; }
  const t0 = performance.now();
  const step = now => {
    const p = Math.min((now - t0) / ms, 1);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = fmt(Math.round(from + (to - from) * eased));
    if (p < 1 && document.contains(el)) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function renderQuizQuestion() {
  quizStopTimer();
  const z = _quiz, q = z.qs[z.i];
  const limit = quizTimeLimit(q);
  const inner = document.getElementById('quiz-inner');
  const isChar = q.options.every(o => CHARS_SET.has(o));
  inner.innerHTML = `
    <div class="qz-play">
      <div class="qz-top">
        <span class="qz-progress">${z.i + 1} / ${z.qs.length}</span>
        <span class="qz-kind">${esc(QUIZ_KIND_LABEL[q.kind] || '')}</span>
        <span class="qz-score"><b id="qz-score-n">${z.score.toLocaleString()}</b> 分${z.practice ? '・練習' : ''}</span>
      </div>
      <div class="qz-timer" id="qz-timer" role="progressbar" aria-label="剩餘時間" aria-valuemin="0" aria-valuemax="${limit}" aria-valuenow="${limit}"><div class="qz-timer-bar" id="qz-bar"></div><span id="qz-sec">${limit}</span></div>
      <h2 class="qz-q">${esc(q.q)}</h2>
      <div class="qz-opts${isChar ? ' qz-opts-char' : ''}">
        ${q.options.map((o, n) => `
          <button class="qz-opt qz-c${n}" data-n="${n}" ${act('quizAnswer', n)}>
            <span class="qz-shape">${icon(QUIZ_SHAPES[n])}</span>
            ${isChar ? `<span class="qz-av">${avImg(o, 40)}</span>` : ''}
            <span class="qz-opt-text">${esc(o)}</span>
            <kbd>${n + 1}</kbd>
          </button>`).join('')}
      </div>
      <div class="qz-reveal" id="qz-reveal" aria-live="polite"></div>
    </div>`;
  document.getElementById('quiz-view').scrollTop = 0;
  z.t0 = performance.now();
  z.locked = false;
  const bar = document.getElementById('qz-bar'), sec = document.getElementById('qz-sec'), timerEl = document.getElementById('qz-timer');
  _quizTimer = setInterval(() => {
    const el = (performance.now() - z.t0) / 1000;
    const left = Math.max(limit - el, 0);
    bar.style.transform = `scaleX(${left / limit})`;
    const leftCeil = Math.ceil(left);
    sec.textContent = leftCeil;
    timerEl?.setAttribute('aria-valuenow', String(leftCeil));
    bar.classList.toggle('low', left <= 5);
    if (left <= 0) quizAnswer(-1);
  }, 100);
}

function quizAnswer(n) {
  const z = _quiz;
  if (!z || z.locked) return;
  z.locked = true;
  quizStopTimer();
  const q = z.qs[z.i];
  const elapsed = (performance.now() - z.t0) / 1000;
  const ok = n === q.answer;
  let pts = 0, bonus = 0;
  if (ok) {
    z.streak++;
    pts = quizPoints(elapsed, quizTimeLimit(q));
    bonus = quizStreakBonus(z.streak);
  } else {
    z.streak = 0;
  }
  const before = z.score;
  z.score += pts + bonus;
  z.answers.push({ id: q.id, pick: n, ok, pts: pts + bonus });

  document.querySelectorAll('.qz-opt').forEach(b => {
    const k = +b.dataset.n;
    b.disabled = true;
    b.classList.add(k === q.answer ? 'is-right' : k === n ? 'is-wrong' : 'is-dim');
  });
  const last = z.i === z.qs.length - 1;
  const msg = ok ? `答對！<span class="qz-gain">+${pts}</span>${bonus ? `<small>連對 ${z.streak} 題 +${bonus}</small>` : ''}`
                 : n < 0 ? '時間到' : '答錯了';
  document.getElementById('qz-reveal').innerHTML = `
    <div class="qz-verdict ${ok ? 'ok' : 'ng'}">${msg}</div>
    ${q.source ? `<div class="qz-source"><span>${esc(chapterOf(q.sid))}</span>${esc(q.source)}</div>` : ''}
    <button class="qz-btn" id="qz-next" ${act('quizNext')}>${last ? '看成績' : '下一題'}</button>`;
  quizCountUp(document.getElementById('qz-score-n'), before, z.score, 600);
  document.getElementById('qz-next').focus({ preventScroll: true });
}

function quizNext() {
  const z = _quiz;
  if (!z) return;
  if (++z.i < z.qs.length) { renderQuizQuestion(); return; }
  const rec = { score: z.score, correct: z.answers.filter(a => a.ok).length,
                grid: z.answers.map(a => a.ok), at: Date.now() };
  if (!z.practice) quizSave(z.wk.key, rec);
  z.lastRec = { ...rec, practice: z.practice };   // 結算頁分享用（練習成績也能分享，會標示練習）
  renderQuizResult(rec);
}

function renderQuizResult(rec) {
  const z = _quiz;
  const inner = document.getElementById('quiz-inner');
  inner.innerHTML = `
    <div class="sub-header">
      <div class="sub-rule"><span class="rule-line"></span><h1 class="sub-title">柏德之門週測</h1><span class="rule-line"></span></div>
      <div class="qz-week">${z.wk.label}</div>
    </div>
    <div class="qz-card qz-intro">
      <div class="qz-intro-label">${z.practice ? '練習成績（不計入本輪成績）' : '本輪成績'}</div>
      <div class="qz-big"><b id="qz-final">0</b><span>分</span></div>
      <div class="qz-grid-line qz-grid-anim">${rec.grid.map((c, i) => `<i class="${c ? 'ok' : 'ng'}" style="--i:${i}"></i>`).join('')}</div>
      <div class="qz-sub qz-rank-reveal">答對 ${rec.correct} / ${rec.grid.length} 題・${esc(quizRank(rec.score))}</div>
      <div class="qz-actions">
        <button class="qz-btn" id="qz-copy" ${act('copyQuizImage')}>${icon('copy')} 複製圖片</button>
        <button class="qz-btn qz-btn-ghost" id="qz-share" ${act('shareQuiz')}>${icon('link')} 分享文字</button>
        <button class="qz-btn qz-btn-ghost" ${act('renderQuiz')}>回到週測首頁</button>
      </div>
    </div>
    <div class="qz-review">
      <div class="qz-review-title">逐題檢討</div>
      ${z.qs.map((q, i) => {
        const a = z.answers[i];
        return `
        <div class="qz-rv ${a.ok ? 'ok' : 'ng'}">
          <div class="qz-rv-q"><span class="qz-rv-n">${i + 1}</span>${esc(q.q)}</div>
          <div class="qz-rv-a">正解：<b>${esc(q.options[q.answer])}</b>${a.ok ? '' : `・你選：${a.pick < 0 ? '（時間到）' : esc(q.options[a.pick])}`}</div>
          ${q.source ? `<div class="qz-rv-src">「${esc(q.source)}」</div>` : ''}
          <button class="story-journal-link" ${act('loadSession', q.sid)}>${icon('journal')} ${esc(chapterOf(q.sid))}</button>
        </div>`;
      }).join('')}
    </div>`;
  document.getElementById('quiz-view').scrollTop = 0;
  quizCountUp(document.getElementById('qz-final'), 0, rec.score, 1200);
}

// 每輪專屬分享頁（gen_share_pages.py 產生 q/{key}.html），LINE 預覽卡才會顯示第幾輪
const quizShareUrl = wk => `${location.origin}${location.pathname.replace(/[^/]*$/, '')}q/${wk.key}.html`;

function quizShareText(wk, rec) {
  const url = quizShareUrl(wk);
  return `柏德之門週測 ${wk.label}${rec.practice ? '（練習）' : ''}\n${rec.grid.map(c => (c ? '🟩' : '🟥')).join('')}\n` +
         `${rec.score.toLocaleString()} 分（答對 ${rec.correct}/${rec.grid.length}）${quizRank(rec.score)}\n${url}`;
}

// ── 成績圖卡（方形 PNG，沿用語錄卡的 canvas 工具）────────────
// 結算頁分享剛玩完的那一場（含練習）；週測首頁分享本輪正式成績
function quizCurrentRecord() {
  if (_quiz?.lastRec && document.getElementById('qz-final')) return _quiz.lastRec;
  return quizSaved(quizRound()?.key);
}

async function _qzRenderBlob(wk, rec) {
  const FONT = SHARE_THEME.font;
  const crimson = SHARE_THEME.accent, ink = SHARE_THEME.ink, mute = SHARE_THEME.mute, rule = SHARE_THEME.rule;
  const W = 680, SCALE = 2;
  const cv = document.createElement('canvas');
  cv.width = W * SCALE; cv.height = W * SCALE;
  const ctx = cv.getContext('2d');
  ctx.scale(SCALE, SCALE);
  _drawShareFrame(ctx, W, W);
  ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';

  ctx.fillStyle = crimson; ctx.font = `bold 30px ${FONT}`;
  ctx.fillText('柏 德 之 門 週 測', W / 2, 88);
  ctx.fillStyle = mute; ctx.font = `17px ${FONT}`;
  ctx.fillText(`${wk.label}${rec.practice ? '　練習' : ''}`, W / 2, 120);

  ctx.fillStyle = crimson; ctx.font = `bold 108px ${FONT}`;
  const num = rec.score.toLocaleString();
  const numW = ctx.measureText(num).width;
  ctx.font = `bold 28px ${FONT}`;
  const unitW = ctx.measureText(' 分').width;
  const x0 = W / 2 - (numW + unitW) / 2;
  ctx.textAlign = 'left';
  ctx.font = `bold 108px ${FONT}`; ctx.fillText(num, x0, 262);
  ctx.fillStyle = ink; ctx.font = `bold 28px ${FONT}`; ctx.fillText(' 分', x0 + numW, 262);
  ctx.textAlign = 'center';

  ctx.fillStyle = ink; ctx.font = `bold 26px ${FONT}`;
  ctx.fillText(quizRank(rec.score), W / 2, 318);

  // 對錯格子
  const SQ = 40, GAP = 10, n = rec.grid.length;
  let gx = W / 2 - (n * SQ + (n - 1) * GAP) / 2;
  rec.grid.forEach(ok => {
    ctx.fillStyle = ok ? '#3d6b35' : '#8a2a2a';
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(gx, 352, SQ, SQ, 4) : ctx.rect(gx, 352, SQ, SQ);
    ctx.fill();
    gx += SQ + GAP;
  });
  ctx.fillStyle = mute; ctx.font = `18px ${FONT}`;
  ctx.fillText(`答對 ${rec.correct} / ${n} 題`, W / 2, 428);

  // 隊伍頭像列（裝飾）
  const AV = 56, AGAP = 18;
  let ax = W / 2 - (CHAR_ORDER.length * AV + (CHAR_ORDER.length - 1) * AGAP) / 2 + AV / 2;
  for (const c of CHAR_ORDER) {
    const cy = 500;
    try {
      const img = await _qmLoadImg(`data/images/avatars/${c}.webp`);
      ctx.save();
      ctx.beginPath(); ctx.arc(ax, cy, AV / 2, 0, Math.PI * 2); ctx.clip();
      const k = Math.max(AV / img.width, AV / img.height);
      ctx.drawImage(img, ax - img.width * k / 2, cy - img.height * k / 2, img.width * k, img.height * k);
      ctx.restore();
    } catch (_) {
      ctx.fillStyle = '#cdbf99'; ctx.beginPath(); ctx.arc(ax, cy, AV / 2, 0, Math.PI * 2); ctx.fill();
    }
    ctx.beginPath(); ctx.arc(ax, cy, AV / 2, 0, Math.PI * 2);
    ctx.lineWidth = 2; ctx.strokeStyle = charColor(c) || '#a6492f'; ctx.stroke();
    ax += AV + AGAP;
  }

  ctx.strokeStyle = rule; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(56, 572); ctx.lineTo(W - 56, 572); ctx.stroke();
  ctx.fillStyle = mute; ctx.font = `16px ${FONT}`;
  ctx.fillText(SHARE_THEME.footer, W / 2, 610);

  return await new Promise(res => cv.toBlob(res, 'image/png'));
}

// 分享成績：圖卡＋文字一起送出。
// 手機：系統分享選單帶圖片與文字（選 LINE 會一起貼上）。
// 桌機：剪貼簿一次只能貼出一種內容，改為「複製文字＋下載圖片」。
// 都不支援（舊瀏覽器）：至少分享／複製文字。
// 一鍵複製成績圖卡到剪貼簿（同靠北金句的複製圖片）：不 await 渲染、直接把 Promise 交給 ClipboardItem，
// 保住使用者手勢（Safari 要求）；不支援剪貼簿圖片的瀏覽器改為下載 PNG。網址印在圖卡頁尾。
async function copyQuizImage() {
  const wk = quizRound(), rec = quizCurrentRecord();
  if (!rec) return;
  const btn = document.getElementById('qz-copy');
  const label = `${icon('copy')} 複製圖片`;
  const done = t => { if (!btn) return; btn.textContent = t; setTimeout(() => { btn.disabled = false; btn.innerHTML = label; }, 2200); };
  if (btn) { btn.disabled = true; btn.textContent = '產生中…'; }
  const blobP = _qzRenderBlob(wk, rec).then(b => { if (!b) throw new Error('圖卡產生失敗'); return b; });
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobP })]);
      done('✓ 已複製，直接貼上');
      return;
    } catch (_) { /* 落到下載後備 */ }
  }
  try {
    const url = URL.createObjectURL(await blobP);
    const a = document.createElement('a');
    a.href = url; a.download = `柏德之門週測-第${wk.no}輪${rec.practice ? '-練習' : ''}.png`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    done('✓ 已下載圖片');
  } catch (_) { done('✗ 失敗'); }
}

// 分享文字（含該輪分享頁連結）：手機開系統分享選單並附圖卡，桌機複製文字
async function shareQuiz() {
  const wk = quizRound(), rec = quizCurrentRecord();
  if (!rec) return;
  const text = quizShareText(wk, rec);
  const btn = document.getElementById('qz-share');
  const label = `${icon('link')} 分享文字`;
  const flash = t => { if (!btn) return; btn.textContent = t; setTimeout(() => { btn.disabled = false; btn.innerHTML = label; }, 2200); };
  if (matchMedia('(pointer: coarse)').matches && navigator.share) {
    if (btn) { btn.disabled = true; btn.textContent = '產生中…'; }
    let blob = null;
    try { blob = await _qzRenderBlob(wk, rec); } catch (_) { /* 圖卡失敗仍分享文字 */ }
    const file = blob && new File([blob], `柏德之門週測-第${wk.no}輪.png`, { type: 'image/png' });
    const data = file && navigator.canShare?.({ files: [file] }) ? { files: [file], text } : { text };
    try { await navigator.share(data); flash('✓ 已開啟分享'); }
    catch (e) {
      if (e?.name !== 'AbortError') flash('分享失敗，請再試一次');
      else if (btn) { btn.disabled = false; btn.innerHTML = label; }   // 使用者自己關掉分享選單
    }
    return;
  }
  try { await navigator.clipboard.writeText(text); flash('✓ 已複製文字'); }
  catch (_) { prompt('複製以下成績：', text); }
}

// 作答中：數字鍵 1–4 選答案，揭曉後 Enter 下一題
function initQuizKeys() {
  document.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (currentView !== 'quiz' || !_quiz || isModalOpen()) return;
    if (!_quiz.locked && /^[1-4]$/.test(e.key) && +e.key <= _quiz.qs[_quiz.i].options.length) {
      e.preventDefault(); quizAnswer(+e.key - 1);
      return;
    }
    if (e.key === 'Enter' && _quiz.locked && document.getElementById('qz-next')) {
      e.preventDefault();
      quizNext();
    }
  });
}
