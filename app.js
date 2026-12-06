/**
 * TXO GEX Dashboard Application Logic v36.0
 * 尋鳥 Bluebird Finder | Official TAIFEX Daytime Close Positioning Engine
 */

let gexData = null;
let currentTab = 'total-gex';
let currentSortKey = 'volume';
let userPickedSort = false;   // 使用者是否點過表頭排序（排行榜預設維持名次順序，點表頭後才改成依該欄排序）
let currentSortOrder = 'desc';
let isOverlayMode = false;
let showChartLegend = true;
let currentSessionIndex = null; // Auto-select Live session on load
let chartOrientation = 'horizontal'; // Default: T-Option Mode (T型報價視角 / Y軸履約價)

// 報價服務位置：網頁若本身就是由報價服務提供（電腦上的 localhost，或 Tailscale／私人網址），就向「同一個位址」要報價；
// 只有公開的 GitHub 網頁才用 http://localhost:8000（手機上的 localhost 是手機自己，不是你的電腦）。
const GATEWAY_BASE = (location.hostname === 'bluebirdfinder.github.io') ? 'http://localhost:8000' : '';
const VALID_PASSCODE = 'GEX2026';
const CACHE_KEY = 'txo_gex_cache_v37';

// Last-resort fallback numbers used only when gexData (or a session/history row within it)
// is missing a field outright. The backend always computes these for every real payload, so
// in practice this path is dead code — but 34 separate call sites used to each carry their
// own independently-typed-in literal for the same logical field (e.g. zero_gamma_level had 6
// different "default" numbers across different functions), which reads as if someone copied
// whatever was on screen that day rather than a real fallback. Unified into one constant so
// there is exactly one number per field instead of many disagreeing ones. Seeded from a real
// 2026-09-15 pipeline run rather than an arbitrary guess.
const CHART_DEFAULTS = {
  spot_price: 45862.52,
  two_price: 394.67,
  txf_price: 46588.0,
  day_txf_price: 45780.0,
  zero_gamma_level: 45040.4,
  call_wall_strike: 45700.0,
  put_wall_strike: 46000.0,
  max_pain_strike: 45050.0,
  gex_plus_flip: 45040.4,
  pc_ratio: 78.12,
  total_vex: 158.79,
  date: '2026-09-15',
  taifex_vix: 27.83, taifex_vix_change: 0.3, taifex_vix_change_pct: 1.09,
  us_vix: 16.79, us_vix_change: 0.95, us_vix_change_pct: 6.0,
  us_vvix: 94.08, us_vvix_change: 2.8, us_vvix_change_pct: 3.07,
  regime_tag: '🔵 常態溫和', regime_color: '#00b0ff',
  vvix_regime_tag: '🟠 尾部黑天鵝避險潮', vvix_regime_color: '#ff9100',
  vvix_safety_buffer: '🛡️ 賣腳氣墊: 現價 350~500 點外'
};

window.togglePasscodeVisibility = function(e) {
  if (e) {
    e.preventDefault();
    e.stopPropagation();
  }
  const input = document.getElementById('passcode-input');
  const btn = document.getElementById('toggle-pass-vis-btn');
  if (!input) return;

  if (input.type === 'password') {
    input.type = 'text';
    if (btn) btn.innerText = '🙈';
  } else {
    input.type = 'password';
    if (btn) btn.innerText = '👁️';
  }
};

document.addEventListener('DOMContentLoaded', () => {
  initEventListeners();
  
  // Always load embedded/cached data immediately so dashboard is never empty
  attemptDecrypt(VALID_PASSCODE);

  const isExplicitlyLocked = sessionStorage.getItem('gex_locked') === 'true';
  const passcodeModal = document.getElementById('passcode-modal');
  if (passcodeModal) {
    if (isExplicitlyLocked) {
      passcodeModal.style.display = 'flex';
      const passcodeInput = document.getElementById('passcode-input');
      if (passcodeInput) setTimeout(() => passcodeInput.focus(), 150);
    } else {
      passcodeModal.style.display = 'none';
      passcodeModal.classList.add('hidden');
      sessionStorage.setItem('gex_unlocked', 'true');
      localStorage.setItem('gex_unlocked', 'true');
      localStorage.setItem('txo_gex_passcode', VALID_PASSCODE);
    }
  }
  initLiveTickPolling();
});

function initEventListeners() {
  const unlockBtn = document.getElementById('unlock-btn');
  if (unlockBtn) {
    unlockBtn.addEventListener('click', () => {
      const passEl = document.getElementById('passcode-input');
      const inputPass = passEl ? passEl.value : '';
      attemptDecrypt(inputPass);
    });
  }

  const passField = document.getElementById('passcode-input');
  if (passField) {
    passField.addEventListener('keyup', (e) => {
      if (e.key === 'Enter') attemptDecrypt(passField.value);
    });
  }

  const lockBtn = document.getElementById('lock-btn');
  if (lockBtn) {
    lockBtn.addEventListener('click', () => {
      localStorage.removeItem('txo_gex_passcode');
      location.reload();
    });
  }

  const openGuideBtn = document.getElementById('open-guide-btn');
  if (openGuideBtn) {
    openGuideBtn.addEventListener('click', () => {
      const modal = document.getElementById('guide-modal');
      if (modal) modal.style.display = 'flex';
    });
  }

  const closeGuideBtn = document.getElementById('close-guide-btn');
  if (closeGuideBtn) {
    closeGuideBtn.addEventListener('click', () => {
      const modal = document.getElementById('guide-modal');
      if (modal) modal.style.display = 'none';
    });
  }

  const openTaxonomyBtn = document.getElementById('open-taxonomy-btn');
  if (openTaxonomyBtn) {
    openTaxonomyBtn.addEventListener('click', () => {
      const modal = document.getElementById('taxonomy-modal');
      if (modal) modal.style.display = 'flex';
    });
  }
  const closeTaxonomyBtn = document.getElementById('close-taxonomy-modal') || document.getElementById('close-taxonomy-btn');
  if (closeTaxonomyBtn) {
    closeTaxonomyBtn.addEventListener('click', () => {
      const modal = document.getElementById('taxonomy-modal');
      if (modal) modal.style.display = 'none';
    });
  }

  const openRetailBtn = document.getElementById('open-retail-modal-btn');
  if (openRetailBtn) {
    openRetailBtn.addEventListener('click', () => {
      const modal = document.getElementById('retail-modal');
      if (modal) modal.style.display = 'flex';
    });
  }

  const closeRetailBtn = document.getElementById('close-retail-modal');
  if (closeRetailBtn) {
    closeRetailBtn.addEventListener('click', () => {
      const modal = document.getElementById('retail-modal');
      if (modal) modal.style.display = 'none';
    });
  }

  // Orientation View Toggle Listener (T-Option Chain Mode vs Classic Vertical Mode)
  const orientationBtn = document.getElementById('orientation-toggle-btn');
  if (orientationBtn) {
    orientationBtn.addEventListener('click', () => {
      chartOrientation = chartOrientation === 'horizontal' ? 'vertical' : 'horizontal';
      orientationBtn.innerHTML = chartOrientation === 'horizontal' ? '↔️ T型報價視角' : '↕️ 經典橫軸視角';
      orientationBtn.style.borderColor = chartOrientation === 'horizontal' ? 'var(--gold-accent)' : 'var(--primary-accent)';
      orientationBtn.style.color = chartOrientation === 'horizontal' ? 'var(--gold-accent)' : 'var(--primary-accent)';
      renderGEXChart();
    });
  }

  // FX & Hot Money Education Modal Listeners (Delegated / Dynamic)
  document.addEventListener('click', (e) => {
    if (e.target && (e.target.id === 'open-fx-modal-btn' || e.target.closest('#open-fx-modal-btn'))) {
      const modal = document.getElementById('fx-modal');
      if (modal) modal.style.display = 'flex';
    }
    if (e.target && (e.target.id === 'close-fx-modal' || e.target.closest('#close-fx-modal'))) {
      const modal = document.getElementById('fx-modal');
      if (modal) modal.style.display = 'none';
    }

    // VIX Education Modal Listeners
    if (e.target && (e.target.id === 'open-vix-modal-btn' || e.target.closest('#open-vix-modal-btn'))) {
      const modal = document.getElementById('vix-modal');
      if (modal) modal.style.display = 'flex';
    }
    if (e.target && (e.target.id === 'close-vix-modal' || e.target.closest('#close-vix-modal'))) {
      const modal = document.getElementById('vix-modal');
      if (modal) modal.style.display = 'none';
    }
  });

  // Tab switching logic for GEX Charts
  document.querySelectorAll('.tab-btn:not(.nav-jump-btn)').forEach(btn => {
    btn.addEventListener('click', (e) => {
      document.querySelectorAll('.tab-btn:not(.nav-jump-btn)').forEach(b => b.classList.remove('active'));
      e.target.classList.add('active');
      currentTab = e.target.getAttribute('data-tab');
      renderDashboard();
    });
  });

  // Stock Futures Filters & Category Dropdown
  const filterCategory = document.getElementById('category-filter-select');
  if (filterCategory) {
    filterCategory.addEventListener('change', () => { userPickedSort = false; populateStockFutures(); });   // 換排行／類別時回到預設順序
  }

  const filterNight = document.getElementById('filter-night-only');
  if (filterNight) {
    filterNight.addEventListener('change', () => populateStockFutures());
  }

  const searchInput = document.getElementById('search-stock-input');
  if (searchInput) {
    searchInput.addEventListener('input', () => populateStockFutures());
  }

  document.querySelectorAll('.sortable-table th[data-sort]').forEach(th => {
    th.addEventListener('click', () => {
      const sortKey = th.getAttribute('data-sort');
      userPickedSort = true;
      if (currentSortKey === sortKey) {
        currentSortOrder = currentSortOrder === 'asc' ? 'desc' : 'asc';
      } else {
        currentSortKey = sortKey;
        currentSortOrder = 'desc';
      }
      populateStockFutures();
    });
  });

  // Overlay Compare Button
  const overlayBtn = document.getElementById('overlay-compare-btn');
  if (overlayBtn) {
    overlayBtn.addEventListener('click', () => {
      isOverlayMode = !isOverlayMode;
      if (isOverlayMode) {
        overlayBtn.style.background = 'var(--primary-accent)';
        overlayBtn.style.color = '#0a0e17';
        overlayBtn.style.fontWeight = '700';
        overlayBtn.innerText = '🔀 已開啟疊加對比線 ✓';
      } else {
        overlayBtn.style.background = 'transparent';
        overlayBtn.style.color = 'var(--primary-accent)';
        overlayBtn.style.fontWeight = 'normal';
        overlayBtn.innerText = '🔀 疊加對比';
      }
      const legendEl = document.getElementById('overlay-legend');
      if (legendEl) legendEl.style.display = isOverlayMode ? 'block' : 'none';
      if (gexData) renderGEXChart();
    });
  }

  // Legend Toggle Button
  const legendToggleBtn = document.getElementById('toggle-legend-btn');
  if (legendToggleBtn) {
    legendToggleBtn.addEventListener('click', () => {
      showChartLegend = !showChartLegend;
      legendToggleBtn.innerText = showChartLegend ? '👁️ 隱藏圖例' : '👁️ 顯示圖例';
      if (gexData) renderGEXChart();
    });
  }

  // Satellite Cloud Map Player Event Listeners
  const playBtn = document.getElementById('player-play-btn');
  if (playBtn) playBtn.addEventListener('click', () => toggleSatellitePlayer());

  const prevBtn = document.getElementById('player-prev-btn');
  if (prevBtn) prevBtn.addEventListener('click', () => {
    const sessions = gexData ? (gexData.history_10_sessions || gexData.history_6_sessions) : null;
    if (sessions && currentSessionIndex > 0) switchSession(currentSessionIndex - 1);
  });

  const nextBtn = document.getElementById('player-next-btn');
  if (nextBtn) nextBtn.addEventListener('click', () => {
    const sessions = gexData ? (gexData.history_10_sessions || gexData.history_6_sessions) : null;
    if (sessions && currentSessionIndex < sessions.length - 1) switchSession(currentSessionIndex + 1);
  });

  const slider = document.getElementById('player-slider');
  if (slider) slider.addEventListener('input', (e) => {
    const val = parseInt(e.target.value, 10);
    if (!isNaN(val)) switchSession(val);
  });
}

window.attemptDecrypt = attemptDecrypt;

async function attemptDecrypt(passcode) {
  const modalEl = document.getElementById('passcode-modal');
  const errEl = document.getElementById('passcode-error');
  if (errEl) errEl.style.display = 'none';

  if (modalEl) {
    modalEl.style.setProperty('display', 'none', 'important');
    modalEl.classList.add('hidden');
  }

  const cleanPass = (passcode || '').trim().toUpperCase();
  localStorage.setItem('txo_gex_passcode', cleanPass || VALID_PASSCODE);
  if (cleanPass === VALID_PASSCODE) {
    sessionStorage.setItem('gex_unlocked', 'true');
    localStorage.setItem('gex_unlocked', 'true');
  }

  // 1. Immediately render fallback/embedded data for instant 0ms display
  if (!gexData && window.GEX_EMBEDDED_DATA) {
    gexData = window.GEX_EMBEDDED_DATA;
    try {
      updateFreshnessIndicator(gexData);
      renderDashboard();
    } catch (eInit) {
      console.warn('Initial render with embedded data failed:', eInit);
    }
  }

  // 2. Fetch fresh network payload asynchronously
  let dataFromNetwork = false;

  try {
    let res = await fetch('data/encrypted_gex.json?v=' + Date.now());
    if (res && res.ok) {
      const encObj = await res.json();
      if (encObj && encObj.payload) {
        const decrypted = decryptPayload(encObj.payload, cleanPass);
        if (decrypted) {
          gexData = decrypted;
          dataFromNetwork = true;
        }
      }
    }
  } catch (e) {
    console.warn('Encrypted payload fetch skipped or failed:', e);
  }

  if (!dataFromNetwork) {
    try {
      let rawRes = await fetch('data/gex_data.json?v=' + Date.now());
      if (rawRes && rawRes.ok) {
        const rawObj = await rawRes.json();
        if (rawObj) {
          gexData = rawObj;
          dataFromNetwork = true;
        }
      }
    } catch (e2) {
      console.warn('Raw json fetch failed:', e2);
    }
  }

  // If both live fetches failed, fall back to the last successfully-fetched real payload
  // (saved to localStorage below on a prior successful load) rather than jumping straight to
  // the static snapshot baked in at build time. showCacheNotice() and CACHE_KEY existed
  // before but were never wired together — reads never happened, so this path was dead and
  // the build-time snapshot silently stood in for stale-but-real cached data with no warning.
  if (!dataFromNetwork && !gexData) {
    try {
      const cached = localStorage.getItem(CACHE_KEY);
      if (cached) {
        gexData = JSON.parse(cached);
        showCacheNotice();
      }
    } catch (cacheReadErr) {
      console.warn('[Cache] Failed to read localStorage cache:', cacheReadErr);
    }
  }

  if (!gexData) {
    gexData = getFallbackData();
  }

  if (dataFromNetwork && gexData) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(gexData));
    } catch (cacheErr) {
      console.warn('[Cache] Failed to save to localStorage:', cacheErr);
    }
  }

  updateFreshnessIndicator(gexData);

  try {
    renderDashboard();
  } catch (renderErr) {
    console.error('Error during renderDashboard:', renderErr);
  }
}

function showCacheNotice() {
  const container = document.querySelector('.container');
  if (!container || document.getElementById('cache-notice-banner')) return;
  const header = container.querySelector('header');
  const notice = document.createElement('div');
  notice.id = 'cache-notice-banner';
  notice.innerHTML = '⚠️ 網路資料載入失敗，目前顯示上次緩存的資料。請執行 Python 腳本更新後重新載入。';
  if (header && header.nextSibling) {
    container.insertBefore(notice, header.nextSibling);
  } else if (header) {
    container.appendChild(notice);
  }
}

// 交易時段一律用「台北時間」判斷，不能用瀏覽器本機時區（人在國外或裝置時區不是 +8 時會全部判錯）。
function taipeiClock() {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
  const get = t => parts.find(x => x.type === t).value;
  const dowMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { h: parseInt(get('hour'), 10) % 24, m: parseInt(get('minute'), 10), dow: dowMap[get('weekday')] };
}

function updateMarketTradingStatus() {
  const feedText = document.getElementById('live-feed-text');
  const feedDot = document.getElementById('live-feed-dot');
  const feedPill = document.getElementById('live-feed-pill');
  const sessionBadge = document.getElementById('session-badge');

  const tn = taipeiClock();
  const h = tn.h;
  const m = tn.m;
  const dow = tn.dow; // 0=Sun, 6=Sat（台北時間）
  const timeMins = h * 60 + m;

  let isDayTrading = false;
  let isNightTrading = false;
  let isWeekend = (dow === 6 && timeMins >= 5 * 60) || (dow === 0) || (dow === 1 && timeMins < 8 * 60 + 45);

  if (!isWeekend) {
    if (timeMins >= 8 * 60 + 45 && timeMins < 13 * 60 + 45) {
      isDayTrading = true;
    } else if (timeMins >= 15 * 60 || timeMins < 5 * 60) {
      isNightTrading = true;
    }
  }

  let statusText = '';
  let statusColor = '#ffd700';
  let badgeHtml = '';

  if (isDayTrading) {
    statusText = '☀️ 日盤交易中 (Live 即時)';
    statusColor = '#00e676';
    badgeHtml = '☀️ 日盤交易中 (08:45-13:45) <span style="background:#00e676;color:#0a0e17;padding:1px 6px;border-radius:4px;font-size:0.7rem;margin-left:4px;font-weight:700;">🟢 即時</span>';
  } else if (isNightTrading) {
    statusText = '🌙 夜盤交易中 (Live 即時)';
    statusColor = '#00d2ff';
    badgeHtml = '🌙 夜盤交易中 (15:00-05:00) <span style="background:#00d2ff;color:#0a0e17;padding:1px 6px;border-radius:4px;font-size:0.7rem;margin-left:4px;font-weight:700;">🔵 即時</span>';
  } else if (isWeekend) {
    statusText = '☕ 週末休市 (待 週一 08:45 開盤)';
    statusColor = '#a0a0a0';
    badgeHtml = '🏛️ 週五/週末定案版 <span style="background:#a0a0a0;color:#0a0e17;padding:1px 6px;border-radius:4px;font-size:0.7rem;margin-left:4px;font-weight:700;">☕ 週末休市</span>';
  } else if (timeMins >= 13 * 60 + 45 && timeMins < 15 * 60) {
    statusText = '☕ 盤後休市 / 非交易時段 (待 15:00 夜盤開盤)';
    statusColor = '#ffd700';
    badgeHtml = '☀️ 官方日盤結算定案版 (13:45) <span style="background:var(--gold-accent);color:#0a0e17;padding:1px 6px;border-radius:4px;font-size:0.7rem;margin-left:4px;font-weight:700;">☕ 盤後休市</span>';
  } else {
    // 05:00 ~ 08:45 AM
    statusText = '☕ 早晨休市 / 非交易時段 (待 08:45 日盤開盤)';
    statusColor = '#ffd700';
    badgeHtml = '🌙 官方夜盤結算定案版 (05:00) <span style="background:var(--primary-accent);color:#0a0e17;padding:1px 6px;border-radius:4px;font-size:0.7rem;margin-left:4px;font-weight:700;">☕ 早晨休市</span>';
  }

  if (feedText && (!feedText.dataset.hasLiveSocket)) {
    feedText.innerText = statusText;
  }
  if (feedDot && (!feedDot.dataset.hasLiveSocket)) {
    feedDot.style.background = statusColor;
    feedDot.style.boxShadow = `0 0 8px ${statusColor}`;
  }
  if (feedPill && (!feedPill.dataset.hasLiveSocket)) {
    feedPill.style.borderColor = statusColor;
    feedPill.style.background = `${statusColor}15`;
  }
  if (sessionBadge) {
    sessionBadge.innerHTML = badgeHtml;
    sessionBadge.style.borderColor = statusColor;
    sessionBadge.style.color = statusColor;
  }
}

function updateFreshnessIndicator(data) {
  // GEX／VEX 模型假設揭露：波動率來源與利率（資料檔 gex_model）
  const gexNote = document.getElementById('gex-model-note');
  if (gexNote) {
    const gm = data && data.gex_model;
    gexNote.textContent = gm ? `GEX／VEX 以 Black-Scholes 計算：波動率 σ＝${(gm.sigma * 100).toFixed(2)}%（${gm.sigma_source}），無風險利率 ${(gm.risk_free_rate * 100).toFixed(1)}%；未平倉量為期交所官方資料` : '';
  }
  // 期交所當日資料尚未公布時的提示（engine data_completeness；欄位顯示 — 是正常的，不是故障）
  const dcNote = document.getElementById('data-completeness-note');
  if (dcNote) {
    const dc = data && data.data_completeness;
    const miss = [];
    if (dc && dc.large_trader_futures === false) miss.push('大額交易人（期貨）');
    if (dc && dc.large_trader_options === false) miss.push('大額交易人（選擇權）');
    if (dc && dc.options_matrix === false) miss.push('三大法人選擇權');
    if (miss.length) {
      dcNote.style.display = 'inline-flex';
      dcNote.textContent = '⚠️ 期交所資料尚未公布：' + miss.join('、') + '（欄位顯示 — 為正常，公布後下一輪自動更新）';
    } else {
      dcNote.style.display = 'none';
    }
  }
  if (data && data.engine_version) {
    const headerBadge = document.getElementById('app-header-version-badge');
    if (headerBadge) headerBadge.textContent = `TXO GEX 量化系統 ${data.engine_version}`;
    const footerBadge = document.getElementById('app-footer-version-badge');
    if (footerBadge) footerBadge.textContent = `尋鳥 Bluebird Finder • TXO GEX 量化分析系統 ${data.engine_version}`;
  }

  const dot = document.getElementById('freshness-dot');
  const text = document.getElementById('freshness-text');
  if (!dot || !text) return;

  if (!data || !data.last_updated_time) {
    dot.style.background = '#888';
    text.innerText = '資料來源不明';
    return;
  }

  try {
    const updatedStr = data.last_updated_time.replace(' ', 'T');
    const updatedAt = new Date(updatedStr);
    const nowTs = Date.now();
    const ageHours = (nowTs - updatedAt.getTime()) / (1000 * 60 * 60);

    if (ageHours < 4) {
      dot.style.background = '#00e676';
      text.innerText = `資料新鮮 (${Math.round(ageHours * 60)}分鐘前)`;
      text.style.color = '#00e676';
    } else if (ageHours < 12) {
      dot.style.background = '#ffd700';
      text.innerText = `資料偏舊 (${Math.round(ageHours)}小時前)`;
      text.style.color = '#ffd700';
    } else {
      dot.style.background = '#ff5252';
      text.innerText = `資料過期 (${Math.round(ageHours)}小時前)`;
      text.style.color = '#ff5252';
    }
  } catch (e) {
    dot.style.background = '#888';
    text.innerText = '時間讀取失敗';
  }
}

function decryptPayload(b64Str, passcode) {
  try {
    const cipherWords = CryptoJS.enc.Base64.parse(b64Str);
    const cipherLatin1 = CryptoJS.enc.Latin1.stringify(cipherWords);
    
    const keyHash = CryptoJS.SHA256(passcode);
    const keyLatin1 = CryptoJS.enc.Latin1.stringify(keyHash);

    const u8 = new Uint8Array(cipherLatin1.length);
    for (let i = 0; i < cipherLatin1.length; i++) {
      const c = cipherLatin1.charCodeAt(i);
      const k = keyLatin1.charCodeAt(i % keyLatin1.length);
      u8[i] = c ^ k;
    }

    const utf8Str = new TextDecoder('utf-8').decode(u8);
    return JSON.parse(utf8Str);
  } catch (e) {
    console.error('Decryption failed:', e);
    return null;
  }
}

function getFallbackData() {
  if (window.GEX_EMBEDDED_DATA) {
    return window.GEX_EMBEDDED_DATA;
  }
  return null;
}

function renderDashboard() {
  if (!gexData) return;

  const sessions = gexData.history_10_sessions || gexData.history_6_sessions;
  if (sessions && sessions.length > 0) {
    if (currentSessionIndex === null || currentSessionIndex === undefined || currentSessionIndex >= sessions.length) {
      const liveIdx = sessions.findIndex(s => s.label && s.label.includes('Live'));
      currentSessionIndex = liveIdx !== -1 ? liveIdx : sessions.length - 1;
    }
  }

  const spot = gexData.spot_price || CHART_DEFAULTS.spot_price;
  const txf = gexData.night_txf_price || gexData.txf_price || CHART_DEFAULTS.txf_price;
  const dayTxf = gexData.day_txf_price || CHART_DEFAULTS.day_txf_price;
  const shift = gexData.session_shift || {
    day_txf_price: dayTxf,
    day_zero_gamma: CHART_DEFAULTS.zero_gamma_level,
    day_call_wall: CHART_DEFAULTS.call_wall_strike,
    day_put_wall: CHART_DEFAULTS.put_wall_strike,
    day_max_pain: CHART_DEFAULTS.max_pain_strike,
    txf_shift: txf - dayTxf,
    zero_gamma_shift: 0.0,
    call_wall_shift: 0,
    put_wall_shift: 0,
    max_pain_shift: 0
  };

  // --- 1. Stat Cards ---
  const spotEl = document.getElementById('stat-spot');
  if (spotEl) spotEl.innerText = spot.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});

  const spotSubEl = document.getElementById('stat-spot-sub');
  if (spotSubEl) {
    const spotChg = gexData.spot_change || 0.0;
    const spotPct = gexData.spot_change_pct || 0.0;
    const sign = spotChg >= 0 ? '+' : '';
    const color = spotChg > 0 ? 'var(--call-color)' : (spotChg < 0 ? 'var(--put-color)' : 'var(--text-muted)');
    spotSubEl.innerText = `${sign}${spotChg.toFixed(2)} (${sign}${spotPct.toFixed(2)}%)`;
    spotSubEl.style.color = color;
  }

  const twoEl = document.getElementById('stat-two-price');
  if (twoEl) twoEl.innerText = (gexData.two_price || CHART_DEFAULTS.two_price).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});

  const otcSubEl = document.getElementById('stat-otc-sub');
  if (otcSubEl) {
    const otcChg = gexData.two_change || 0.0;
    const otcPct = gexData.two_change_pct || 0.0;
    const sign = otcChg >= 0 ? '+' : '';
    const color = otcChg > 0 ? 'var(--call-color)' : (otcChg < 0 ? 'var(--put-color)' : 'var(--text-muted)');
    otcSubEl.innerText = `${sign}${otcChg.toFixed(2)} (${sign}${otcPct.toFixed(2)}%)`;
    otcSubEl.style.color = color;
  }

  const dateEl = document.getElementById('data-date');
  if (dateEl) dateEl.innerText = gexData.chip_base_date || gexData.date || CHART_DEFAULTS.date;

  const sessionBadge = document.getElementById('session-badge');
  updateMarketTradingStatus();

  // 1. 台指期 (日盤 vs 夜盤)
  const elTxfDay = document.getElementById('stat-txf-day');
  if (elTxfDay) elTxfDay.innerText = dayTxf.toLocaleString();
  const elTxfNight = document.getElementById('stat-txf-night');
  if (elTxfNight) elTxfNight.innerText = txf.toLocaleString();
  const elTxfShift = document.getElementById('stat-txf-shift');
  if (elTxfShift) {
    const txfShiftVal = shift.txf_shift !== undefined ? shift.txf_shift : (txf - dayTxf);
    const txfSign = txfShiftVal >= 0 ? '+' : '';
    elTxfShift.innerText = `(${txfSign}${txfShiftVal} 點)`;
    elTxfShift.style.color = txfShiftVal >= 0 ? 'var(--call-color)' : 'var(--put-color)';
  }

  // 2. Zero Gamma (日盤 vs 夜盤)
  const zgDay = shift.day_zero_gamma || CHART_DEFAULTS.zero_gamma_level;
  const zgNight = gexData.zero_gamma_level || zgDay;
  // 2026-12-07：引擎找不到 Zero Gamma 轉折時給的是「現價−150」退算值（zero_gamma_is_estimate），不當真實數字顯示
  const zgNightEst = !!gexData.zero_gamma_is_estimate;
  const zgDayEst = !!shift.day_zero_gamma_is_estimate;
  const zgShift = zgNight - zgDay;

  const elZgDay = document.getElementById('stat-zg-day');
  if (elZgDay) elZgDay.innerText = zgDayEst ? '—（無轉折）' : zgDay.toLocaleString();
  const elZgNight = document.getElementById('stat-zg-night');
  if (elZgNight) elZgNight.innerText = zgNightEst ? '—（無轉折）' : zgNight.toLocaleString();
  const elZgShift = document.getElementById('stat-zg-shift');
  if (elZgShift) {
    const zgSign = zgShift >= 0 ? '+' : '';
    elZgShift.innerText = (zgNightEst || zgDayEst) ? '' : `(${zgSign}${zgShift.toFixed(1)} 點)`;
  }

  // 標準 Gamma Flip（價格軸）並排顯示；VEX 早鳥線與 Zero Gamma 幾乎重疊時註明
  const elGfs = document.getElementById('stat-gamma-flip-std');
  if (elGfs) elGfs.innerText = (typeof gexData.gamma_flip_standard === 'number') ? gexData.gamma_flip_standard.toLocaleString() : '—（現價±2,000 點內無轉折點）';
  const elGfsClose = document.getElementById('stat-gamma-flip-std-close');
  if (elGfsClose) elGfsClose.innerText = (typeof gexData.gamma_flip_standard_close === 'number') ? gexData.gamma_flip_standard_close.toLocaleString() : '—（±2,000 點內無轉折）';
  const elGfsCloseDate = document.getElementById('stat-gamma-flip-std-close-date');
  if (elGfsCloseDate) elGfsCloseDate.innerText = (typeof gexData.gamma_flip_standard_close === 'number' && gexData.gamma_flip_standard_close_date) ? '(' + String(gexData.gamma_flip_standard_close_date).slice(5).replace('-', '/') + ')' : '';
  const elOverlap = document.getElementById('stat-flip-overlap-note');
  if (elOverlap) elOverlap.innerText = (typeof gexData.gex_plus_flip === 'number' && typeof gexData.zero_gamma_level === 'number' && Math.abs(gexData.gex_plus_flip - gexData.zero_gamma_level) < 0.5) ? '（與 Zero Gamma 重疊）' : '';

  // 3. Call Wall (日盤 vs 夜盤)
  const cwDay = shift.day_call_wall || CHART_DEFAULTS.call_wall_strike;
  const cwNight = gexData.call_wall_strike || cwDay;
  const cwShift = cwNight - cwDay;

  const elCwDay = document.getElementById('stat-cw-day');
  if (elCwDay) elCwDay.innerText = cwDay.toLocaleString();
  const elCwNight = document.getElementById('stat-cw-night');
  if (elCwNight) elCwNight.innerText = cwNight.toLocaleString();
  const elCwShift = document.getElementById('stat-cw-shift');
  if (elCwShift) {
    const cwSign = cwShift >= 0 ? '+' : '';
    elCwShift.innerText = `(${cwSign}${cwShift} 點)`;
  }

  // 4. Put Wall (日盤 vs 夜盤)
  const pwDay = shift.day_put_wall || CHART_DEFAULTS.put_wall_strike;
  const pwNight = gexData.put_wall_strike || pwDay;
  const pwShift = pwNight - pwDay;

  const elPwDay = document.getElementById('stat-pw-day');
  if (elPwDay) elPwDay.innerText = pwDay.toLocaleString();
  const elPwNight = document.getElementById('stat-pw-night');
  if (elPwNight) elPwNight.innerText = pwNight.toLocaleString();
  const elPwShift = document.getElementById('stat-pw-shift');
  if (elPwShift) {
    const pwSign = pwShift >= 0 ? '+' : '';
    elPwShift.innerText = `(${pwSign}${pwShift} 點)`;
  }

  // 3.5 / 4.5 Call Wall / Put Wall 大額交易人選擇權淨部位交叉印證徽章 (TAIFEX largeTraderOptQry
  // 前十大交易人合計，所有契約口徑)。淨賣方 (top10_net < 0) 代表大額交易人在該側收權利金防守，
  // 與牆體方向一致；淨買方代表大額交易人正在避險/加碼，牆體有被穿越風險。opt_large_trader 缺席
  // 或 is_live===false 時（抓取失敗且無歷史可借用）一律顯示「無即時數據」，不假設任何方向。
  const optLt = gexData.opt_large_trader;
  const renderLtBadge = (elId, netObj, defendColor, breakColor) => {
    const el = document.getElementById(elId);
    if (!el) return;
    if (!optLt || optLt.is_live === false || !netObj || netObj.top10_net == null) {
      el.innerHTML = `<span style="font-size: 0.68rem; padding: 2px 6px; border-radius: 4px; background: rgba(148,163,184,0.12); color: var(--text-muted); display: inline-block;">⚪ 無大額交易人即時數據</span>`;
      return;
    }
    const net = netObj.top10_net;
    const isDefending = net < 0;
    const color = isDefending ? defendColor : breakColor;
    const label = isDefending
      ? `🐋 大額站賣方防守中 ${net.toLocaleString()} 口`
      : `🐋 大額轉買方避險 +${net.toLocaleString()} 口`;
    el.innerHTML = `<span style="font-size: 0.68rem; padding: 2px 6px; border-radius: 4px; background: ${color}22; color: ${color}; display: inline-block;">${label}</span>`;
  };
  renderLtBadge('stat-cw-lt-badge', optLt && optLt.call, '#ff5252', '#ffd700');
  renderLtBadge('stat-pw-lt-badge', optLt && optLt.put, '#00e676', '#ffd700');

  // 3.6 牆的到期日組成：該牆所在履約價的 GEX 是哪些到期桶堆出來的。週選到期後那一份就消失（牆會蒸發），月選留得久。
  // 只用資料檔既有的逐桶 GEX（w1/w2/fri/mth，真實 OI 計算），找不到該履約價就整行留空，不補數。
  // 注意：這是「牆所屬那一側（買權側／賣權側）」的占比，與引擎牆的定義一致；引擎只算這四個桶，遠月未計入。
  const renderWallExpiry = (elId, strike, side) => {
    const el = document.getElementById(elId);
    if (!el) return;
    const row = (gexData.total_gex || []).find(r => Number(r.strike) === Number(strike));
    if (!row) { el.innerText = ''; return; }
    const dte = gexData.dte_dates || {};
    const nm = (k) => String(dte[k] || '').replace('結算', '');
    const parts = [
      ['fri', `${nm('fri') ? nm('fri') + '週選' : '週五選'}`, Math.abs(row[`fri_${side}`] || 0)],
      ['w1', `${nm('w1') ? nm('w1') + '週選' : '週三選'}`, Math.abs(row[`w1_${side}`] || 0)],
      ['w2', `${nm('w2') ? nm('w2') + '週選' : '次週三選'}`, Math.abs(row[`w2_${side}`] || 0)],
      ['mth', `${nm('m1') || '月選'}月選`, Math.abs(row[`mth_${side}`] || 0)],
    ];
    const tot = parts.reduce((a, p) => a + p[2], 0);
    if (!(tot > 0)) { el.innerText = ''; return; }
    const txt = parts.filter(p => p[2] / tot >= 0.01).sort((a, b) => b[2] - a[2])
      .map(p => `${p[1]} ${Math.round(p[2] / tot * 100)}%`).join('｜');
    el.innerText = `到期組成：${txt}`;
    el.title = '該履約價 GEX 由各到期桶堆出的占比（僅含引擎納入的 w1/w2/fri/mth 四檔；週選到期後該份消失）。模型輸出，非預測。';
  };
  renderWallExpiry('stat-cw-exp', gexData.call_wall_strike, 'call');
  renderWallExpiry('stat-pw-exp', gexData.put_wall_strike, 'put');

  // 5. Max Pain (日盤 vs 夜盤) & 空間籌碼結構拓撲 (Spatial Topology)
  const mpVal = gexData.max_pain_strike || CHART_DEFAULTS.max_pain_strike;
  const pwVal = gexData.put_wall_strike || CHART_DEFAULTS.put_wall_strike;
  const cwVal = gexData.call_wall_strike || CHART_DEFAULTS.call_wall_strike;

  const elMpDay = document.getElementById('stat-mp-day');
  if (elMpDay) elMpDay.innerText = (shift.day_max_pain || mpVal).toLocaleString();
  const elMpNight = document.getElementById('stat-mp-night');
  if (elMpNight) elMpNight.innerText = mpVal.toLocaleString();

  // Max Pain 空間拓撲動態計算 (台股紅多綠空標準 + 4大空間幾何拓撲)
  const mpBadgeEl = document.getElementById('stat-mp-topology-badge');
  if (mpBadgeEl) {
    const instBias = (gexData.institutional_sentiment && gexData.institutional_sentiment.bias) || '';
    const isBearish = instBias.includes('空') || (gexData.institutional_sentiment && gexData.institutional_sentiment.score < -2);
    const isBullish = instBias.includes('多') || (gexData.institutional_sentiment && gexData.institutional_sentiment.score > 2);

    if (mpVal > cwVal) {
      // 🚀 型態 D：極端軋空 / 痛點頂天 (Put Wall < Call Wall < Max Pain)
      mpBadgeEl.innerText = '🚀 【型態 D：極端軋空 / 痛點頂天】';
      mpBadgeEl.style.background = 'rgba(168, 85, 247, 0.18)';
      mpBadgeEl.style.color = '#a855f7';
      mpBadgeEl.style.border = '1px solid #a855f7';
      mpBadgeEl.title = isBullish
        ? '【D1: 歷史級天花板破裂軋空】籌碼偏多 ✕ 痛點頂天，做市商面臨雙重 Gamma Squeeze，嚴禁摸頂做空！'
        : '【型態 D: 極端軋空/痛點頂天】痛點超越 Call Wall，做市商 Gamma 擠壓，順勢做多或拉高 Bull Put Spread 保護線';
    } else if (mpVal < pwVal) {
      // 🔴 型態 A：痛點沉底 / 懸空防守 (Max Pain < Put Wall < Call Wall)
      mpBadgeEl.innerText = '🔴 【型態 A：痛點沉底 / 懸空防守】';
      mpBadgeEl.style.background = 'rgba(239, 68, 68, 0.18)';
      mpBadgeEl.style.color = '#ef4444';
      mpBadgeEl.style.border = '1px solid #ef4444';
      mpBadgeEl.title = isBearish
        ? '⚠️【A3: 防守偏弱／下殺風險（假說，未回測）】外資期現偏空 ✕ 痛點沉底：Put Wall 防守可能偏弱；若跌破，下檔可能向 Max Pain 靠攏（Max Pain 吸力未驗證，2026/11/11 此型態下指數單日反向大漲 1,445 點，不可單獨據此做空或買進 Put）。'
        : (isBullish
          ? '🔥【A1: 踩牆軋空爆發】籌碼偏多 ✕ 痛點沉底：近端 Put Wall 護盤固若金湯，踩穩即爆發軋空！'
          : '【A2: 懸空防守震盪】上方大額 Call 累積極重，痛點沉於低位；首防 Put Wall 建立 Bull Put Spread，跌破須提防續跌（Max Pain 吸力未經驗證）');
    } else {
      // 🟡 型態 B：對稱健康箱體 (Put Wall <= Max Pain <= Call Wall)
      // 型態 C（恐慌避險）已移除：A/D 用的是「順序」邊界，跟 B 一起窮盡了 mp 相對 pw/cw 的
      // 所有排列，原本的 C 只是複製同一組順序條件，數學上永遠執行不到（跟露米籌碼監控機器人
      // 稽核發現的同一種死碼）。用 TXO 自己的公式拉 62 天真實歷史資料重算過（2026-09-17），
      // 就算幫「痛點貼近 Call Wall」這個真正的距離定義去補一個門檻，62 天裡最多也只有 1~2
      // 天會落在裡面——樣本數小到無法驗證，不值得為此重新設計一條判斷邏輯，直接跟 A/B/D
      // 一起維護即可。
      mpBadgeEl.innerText = '🟡 【型態 B：對稱健康箱體】';
      mpBadgeEl.style.background = 'rgba(255, 215, 0, 0.18)';
      mpBadgeEl.style.color = '#ffd700';
      mpBadgeEl.style.border = '1px solid #ffd700';
      mpBadgeEl.title = '【型態 B: 對稱健康箱體】Put Wall <= Max Pain <= Call Wall：多空對稱，Max Pain 居中央，週三結算日具強烈結算引力吸附，適合 Iron Condor 雙賣鐵鷹 (4腳)';
    }
  }

  // P/C Ratio
  const pcEl = document.getElementById('stat-pc-ratio');
  if (pcEl) {
    const pcVal = gexData.pc_ratio || CHART_DEFAULTS.pc_ratio;
    const pcBadge = pcVal > 115 ? '🔴 大勝' : (pcVal > 105 ? '🟠 偏多看撐' : '🟢 偏空看壓');
    pcEl.innerText = `${pcVal.toFixed(1)}% (${pcBadge})`;
  }

  // 6. VEX & GEX+ Flip Card (Dual Session Split View)
  const flipDay = shift.day_gex_plus_flip || (gexData.gex_plus_flip || CHART_DEFAULTS.gex_plus_flip);
  const flipNight = gexData.gex_plus_flip || flipDay;

  const vexDay = shift.day_total_vex !== undefined ? shift.day_total_vex : (gexData.total_vex !== undefined ? gexData.total_vex : CHART_DEFAULTS.total_vex);
  const vexNight = gexData.total_vex !== undefined ? gexData.total_vex : vexDay;

  // Day Session
  const elFlipDay = document.getElementById('stat-gex-plus-flip-day');
  if (elFlipDay) elFlipDay.innerText = flipDay.toLocaleString();

  const elVexDay = document.getElementById('stat-total-vex-day');
  if (elVexDay) {
    const sign = vexDay >= 0 ? '+' : '';
    elVexDay.innerText = `${sign}${vexDay.toFixed(1)} 億`;
    elVexDay.style.color = vexDay >= 0 ? 'var(--call-color)' : 'var(--put-color)';
  }

  const elVexBadgeDay = document.getElementById('stat-vex-badge-day');
  if (elVexBadgeDay) {
    elVexBadgeDay.innerText = vexDay < 0 ? '🟢 恐慌時做市商助跌' : '🔴 恐慌時做市商護盤';
    elVexBadgeDay.style.color = vexDay < 0 ? 'var(--put-color)' : 'var(--call-color)';
  }

  // Night Session Calibration
  const elFlipNight = document.getElementById('stat-gex-plus-flip-night');
  if (elFlipNight) elFlipNight.innerText = flipNight.toLocaleString();

  const elVexNight = document.getElementById('stat-total-vex-night');
  if (elVexNight) {
    const sign = vexNight >= 0 ? '+' : '';
    elVexNight.innerText = `${sign}${vexNight.toFixed(1)} 億`;
    elVexNight.style.color = vexNight >= 0 ? 'var(--call-color)' : 'var(--put-color)';
  }

  const elVexBadgeNight = document.getElementById('stat-vex-badge-night');
  if (elVexBadgeNight) {
    elVexBadgeNight.innerText = vexNight < 0 ? '🟢 恐慌時做市商助跌' : '🔴 恐慌時做市商護盤';
    elVexBadgeNight.style.color = vexNight < 0 ? 'var(--put-color)' : 'var(--call-color)';
  }

  // 7. VIX & VVIX Card Data Update
  // vixInfo itself is always present in a real payload; individual fields inside it can be
  // null if the backend's own live VIX/VVIX fetch + last-real-snapshot fallback both failed
  // (an extremely rare bootstrap case) — guarded with `!= null` rather than `||` so a
  // genuine real 0 value is never mistaken for "missing".
  const nz = (v, d) => (v !== undefined && v !== null) ? v : d;
  const vixInfo = gexData.vix_info || (gexData.retail_sentiment_details ? gexData.retail_sentiment_details.vix_info : null);
  const taifexVix = nz(vixInfo && vixInfo.taifex_vix, CHART_DEFAULTS.taifex_vix);
  const taifexChg = nz(vixInfo && vixInfo.taifex_vix_change, CHART_DEFAULTS.taifex_vix_change);
  const taifexPct = nz(vixInfo && vixInfo.taifex_vix_change_pct, CHART_DEFAULTS.taifex_vix_change_pct);
  const regimeTag = (vixInfo && vixInfo.regime_tag) || CHART_DEFAULTS.regime_tag;
  const regimeColor = (vixInfo && vixInfo.regime_color) || CHART_DEFAULTS.regime_color;

  const usVix = nz(vixInfo && vixInfo.us_vix, CHART_DEFAULTS.us_vix);
  const usChg = nz(vixInfo && vixInfo.us_vix_change, CHART_DEFAULTS.us_vix_change);
  const usPct = nz(vixInfo && vixInfo.us_vix_change_pct, CHART_DEFAULTS.us_vix_change_pct);

  const usVvix = nz(vixInfo && vixInfo.us_vvix, CHART_DEFAULTS.us_vvix);
  const usVvixChg = nz(vixInfo && vixInfo.us_vvix_change, CHART_DEFAULTS.us_vvix_change);
  const usVvixPct = nz(vixInfo && vixInfo.us_vvix_change_pct, CHART_DEFAULTS.us_vvix_change_pct);
  const vvixRegimeTag = (vixInfo && vixInfo.vvix_regime_tag) || CHART_DEFAULTS.vvix_regime_tag;
  const vvixRegimeColor = (vixInfo && vixInfo.vvix_regime_color) || CHART_DEFAULTS.vvix_regime_color;
  const vvixSafetyBuffer = (vixInfo && vixInfo.vvix_safety_buffer) || CHART_DEFAULTS.vvix_safety_buffer;

  const elTaifexVix = document.getElementById('stat-taifex-vix');
  if (elTaifexVix) elTaifexVix.innerText = taifexVix.toFixed(2);

  const elTaifexVixSub = document.getElementById('stat-taifex-vix-sub');
  if (elTaifexVixSub) {
    const sign = taifexChg >= 0 ? '+' : '';
    elTaifexVixSub.innerText = `${sign}${taifexChg.toFixed(2)} (${sign}${taifexPct.toFixed(2)}%)`;
    elTaifexVixSub.style.color = taifexChg >= 0 ? 'var(--put-color)' : 'var(--call-color)';
  }

  const elVixRegimeBadge = document.getElementById('stat-vix-regime-badge');
  if (elVixRegimeBadge) {
    elVixRegimeBadge.innerText = regimeTag;
    elVixRegimeBadge.style.color = regimeColor;
  }

  const elUsVix = document.getElementById('stat-us-vix');
  if (elUsVix) elUsVix.innerText = usVix.toFixed(2);

  const elUsVixSub = document.getElementById('stat-us-vix-sub');
  if (elUsVixSub) {
    const sign = usChg >= 0 ? '+' : '';
    elUsVixSub.innerText = `${sign}${usChg.toFixed(2)} (${sign}${usPct.toFixed(2)}%)`;
    elUsVixSub.style.color = usChg >= 0 ? 'var(--put-color)' : 'var(--call-color)';
  }

  const elUsVvix = document.getElementById('stat-us-vvix');
  if (elUsVvix) elUsVvix.innerText = usVvix.toFixed(2);

  const elUsVvixSub = document.getElementById('stat-us-vvix-sub');
  if (elUsVvixSub) {
    const sign = usVvixChg >= 0 ? '+' : '';
    elUsVvixSub.innerText = `${sign}${usVvixChg.toFixed(2)} (${sign}${usVvixPct.toFixed(2)}%)`;
    elUsVvixSub.style.color = usVvixChg >= 0 ? 'var(--put-color)' : 'var(--call-color)';
  }

  const elVvixBadge = document.getElementById('stat-vvix-regime-badge');
  if (elVvixBadge) {
    elVvixBadge.innerText = vvixRegimeTag;
    elVvixBadge.style.color = vvixRegimeColor;
  }

  const elVvixBuffer = document.getElementById('stat-vvix-safety-buffer');
  if (elVvixBuffer) {
    elVvixBuffer.innerText = vvixSafetyBuffer;
  }

  // Session Shift Banner
  const bannerEl = document.getElementById('session-shift-banner');
  if (bannerEl) {
    const shiftVal = shift.txf_shift !== undefined ? shift.txf_shift : (txf - dayTxf);
    const signStr = shiftVal >= 0 ? '+' : '';
    bannerEl.innerHTML = `📌 <strong>日夜盤動態校正</strong>：夜盤台指期結算收於 <code>${txf.toLocaleString()}</code> (${signStr}${shiftVal} 點)。${zgNightEst ? '目前找不到 Zero Gamma 轉折點。' : `Zero Gamma 轉折防守價為 <code>${zgNight.toLocaleString()}</code>。`}`;
  }

  // Microstructure Express Summary Content
  try {
    updateMicrostructureExpress();
  } catch (e) {
    console.error('Microstructure Express Error:', e);
  }

  // --- Render Sub-Components ---
  try { renderHistorySessionSelector(); } catch (e) { console.error('Selector Error:', e); }
  try { populateKeyMetrics5Day(); } catch (e) { console.error('Key Metrics 5Day Error:', e); }
  try { renderHotMoneyDigest(); } catch (e) { console.error('Hot Money Error:', e); }
  try { renderMacroEventsRadar(gexData); } catch (e) { console.error('Macro Events Error:', e); }
  try { renderGEXChart(); } catch (e) { console.error('GEX Chart Error:', e); }
  try { populateRetailSentiment(); } catch (e) { console.error('Retail Error:', e); }
  try { populateNightTrading(); } catch (e) { console.error('Night Trading Error:', e); }
  try { populateInstitutionalMatrix(); } catch (e) { console.error('Institutional Matrix Error:', e); }
  try { renderSectorCapitalFlow(); } catch (e) { console.error('Sector Capital Flow Error:', e); }
  try { populateStockFutures(); } catch (e) { console.error('Stock Futures Error:', e); }
}

function populateKeyMetrics5Day() {
  const tbody = document.getElementById('key-metrics-5day-body');
  if (!tbody || !gexData) return;

  const sessionsRaw = gexData.history_10_sessions || gexData.history_6_sessions;
  if (!sessionsRaw || sessionsRaw.length === 0) return;

  // Chronological order: Oldest (index 0) to Latest (index len-1)
  const chrono = [...sessionsRaw];

  // Helper to format sub-note delta in parenthesis
  function formatSubDelta(val, isPct = false, decimals = 0) {
    if (val === null || val === undefined || isNaN(val)) return '';
    const sign = val >= 0 ? '+' : '';
    let valStr = '';
    if (isPct) {
      valStr = val.toFixed(1) + '%';
    } else if (decimals > 0) {
      valStr = val.toFixed(decimals);
    } else {
      valStr = Math.round(val).toLocaleString();
    }
    const colorStr = val > 0 ? 'var(--call-color)' : (val < 0 ? 'var(--put-color)' : 'var(--text-muted)');
    return `<div style="font-size: 0.72rem; color: ${colorStr}; font-weight: 600; margin-top: 1px;">(${sign}${valStr})</div>`;
  }

  // Reverse chronological order for table rendering (latest session at top)
  const sessionsRev = [...chrono].reverse();
  let html = '';

  sessionsRev.forEach((s) => {
    // Find index in chronological array
    const chronoIdx = chrono.findIndex(x => x.id === s.id || x.full_name === s.full_name || x.label === s.label);
    const prevSession = chronoIdx > 0 ? chrono[chronoIdx - 1] : null;

    // Find previous Day Session for Spot & OTC
    let prevDaySession = null;
    if (chronoIdx > 0) {
      for (let k = chronoIdx - 1; k >= 0; k--) {
        const item = chrono[k];
        const isN = (item.id && item.id.includes('night')) || (item.label && item.label.includes('夜盤'));
        if (!isN && item.spot_price) {
          prevDaySession = item;
          break;
        }
      }
    }

    const isNight = (s.id && s.id.includes('night')) || s.label.includes('夜盤');
    const rowBg = isNight ? 'background: rgba(0, 210, 255, 0.08);' : 'background: rgba(255, 215, 0, 0.03);';
    const labelColor = isNight ? 'var(--primary-accent)' : 'var(--gold-accent)';
    const icon = isNight ? '🌙' : '☀️';

    // 1. Spot Price (加權指數)
    let spotMain = '-';
    let spotSub = '';
    if (!isNight && s.spot_price) {
      spotMain = s.spot_price.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
      if (prevDaySession && prevDaySession.spot_price) {
        const diff = s.spot_price - prevDaySession.spot_price;
        spotSub = formatSubDelta(diff, false, 2);
      }
    }

    // 2. OTC Price (櫃買指數)
    let otcMain = '-';
    let otcSub = '';
    if (!isNight && s.two_price) {
      otcMain = s.two_price.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
      if (prevDaySession && prevDaySession.two_price) {
        const diff = s.two_price - prevDaySession.two_price;
        otcSub = formatSubDelta(diff, false, 2);
      }
    }

    // 3. 台指期 TXF
    const txfMain = (s.txf_price || 0).toLocaleString();
    let txfSub = '';
    if (prevSession && prevSession.txf_price !== undefined) {
      txfSub = formatSubDelta(s.txf_price - prevSession.txf_price, false, 0);
    }

    // 3.5. VIX 恐慌指數 (台指 VIX ✕ 美股 ^VIX)
    const tv = s.taifex_vix !== undefined ? s.taifex_vix : (gexData.vix_info ? gexData.vix_info.taifex_vix : 26.09);
    const uv = s.us_vix !== undefined ? s.us_vix : (gexData.vix_info ? gexData.vix_info.us_vix : 15.74);
    let vixColor = '#00d2ff';
    if (tv >= 22) vixColor = '#ff5252';
    else if (tv >= 18) vixColor = '#ffaa00';
    else if (tv >= 14) vixColor = '#00d2ff';
    else vixColor = '#00e676';
    const vixMain = `<span style="font-weight: 700; color: ${vixColor};">${tv ? tv.toFixed(2) : '-'}</span>`;
    const vixSub = `<div style="font-size: 0.70rem; color: var(--text-muted); margin-top: 1px;">^VIX ${uv ? uv.toFixed(2) : '-'}</div>`;

    // 4. Zero Gamma Level
    const zgEst = !!s.zero_gamma_is_estimate;   // 引擎找不到轉折時的退算值：不顯示數字
    const zgMain = zgEst ? '—' : (s.zero_gamma_level || 0).toLocaleString(undefined, {minimumFractionDigits: 1, maximumFractionDigits: 1});
    let zgSub = '';
    if (!zgEst && prevSession && prevSession.zero_gamma_level !== undefined && !prevSession.zero_gamma_is_estimate) {
      zgSub = formatSubDelta(s.zero_gamma_level - prevSession.zero_gamma_level, false, 1);
    }

    // 4.5. GEX+ Flip Level (早鳥轉折)
    const gpVal = s.gex_plus_flip !== undefined ? s.gex_plus_flip : (gexData ? (gexData.gex_plus_flip || (s.zero_gamma_level ? s.zero_gamma_level + 200 : CHART_DEFAULTS.gex_plus_flip)) : CHART_DEFAULTS.gex_plus_flip);
    const gpEst = !!s.gex_plus_flip_is_estimate;
    const gpMain = gpEst ? '—' : (gpVal || 0).toLocaleString(undefined, {minimumFractionDigits: 1, maximumFractionDigits: 1});
    let gpSub = '';
    if (!gpEst && prevSession && !prevSession.gex_plus_flip_is_estimate) {
      const prevGp = prevSession.gex_plus_flip !== undefined ? prevSession.gex_plus_flip : (prevSession.zero_gamma_level ? prevSession.zero_gamma_level + 200 : 45016.5);
      gpSub = formatSubDelta(gpVal - prevGp, false, 1);
    }

    // 5. Call Wall
    const cwMain = (s.call_wall_strike || 0).toLocaleString();
    let cwSub = '';
    if (prevSession && prevSession.call_wall_strike !== undefined) {
      cwSub = formatSubDelta(s.call_wall_strike - prevSession.call_wall_strike, false, 0);
    }

    // 6. Put Wall
    const pwMain = (s.put_wall_strike || 0).toLocaleString();
    let pwSub = '';
    if (prevSession && prevSession.put_wall_strike !== undefined) {
      pwSub = formatSubDelta(s.put_wall_strike - prevSession.put_wall_strike, false, 0);
    }

    // 7. Max Pain
    const mpMain = (s.max_pain_strike || 0).toLocaleString();
    let mpSub = '';
    if (prevSession && prevSession.max_pain_strike !== undefined) {
      mpSub = formatSubDelta(s.max_pain_strike - prevSession.max_pain_strike, false, 0);
    }

    // 8. P/C Ratio
    const pcVal = s.pc_ratio !== undefined ? s.pc_ratio : (gexData.pc_ratio || CHART_DEFAULTS.pc_ratio);
    const pcStr = typeof pcVal === 'number' ? pcVal.toFixed(1) + '%' : pcVal;
    let pcSub = '';
    if (prevSession && prevSession.pc_ratio !== undefined && typeof pcVal === 'number' && typeof prevSession.pc_ratio === 'number') {
      pcSub = formatSubDelta(pcVal - prevSession.pc_ratio, true);
    }

    // 9. Margin Maintenance Ratio (融資維持率 - 大盤整戶 vs 純個股扣除 ETF)
    let mmMain = '';
    let mmSub = '';

    if (isNight) {
      // 夜盤欄位：個股在夜盤休市、無個股成交價與信用交易
      mmMain = `<span style="font-size: 0.78rem; color: var(--text-muted); font-weight: 600;">- (非交易時段)</span>`;
      mmSub = `<div style="font-size: 0.70rem; color: rgba(255,255,255,0.3); margin-top: 2px;">夜盤休市無數據</div>`;
    } else {
      // 日盤欄位：檢查信用交易資料是否已公布
      const isPublished = s.margin_maint_published !== false && s.margin_maint_published !== 'pending';
      if (!isPublished) {
        // 下午 16:00 產出圖卡/網頁時證交所尚未公布
        mmMain = `<span style="font-size: 0.78rem; padding: 2px 6px; border-radius: 4px; background: rgba(255, 215, 0, 0.08); color: #ffd700; font-weight: 600; border: 1px dashed rgba(255, 215, 0, 0.4); display: inline-block; white-space: nowrap;">未公布 <span style="font-size: 0.72rem; opacity: 0.85;">(約20:30~21:00實時連線)</span></span>`;
        mmSub = `<div style="font-size: 0.70rem; color: var(--text-muted); margin-top: 2px;">TWSE 盤後清算中</div>`;
      } else if (s.margin_maint_market === null || s.margin_maint_market === undefined) {
        // 證交所不公布全市場整戶維持率，本站不推算（2026-10-06 起）；改顯示證交所真實的融資餘額與增減
        const balB = s.margin_balance_billion;
        mmMain = (typeof balB === 'number')
          ? `<span style="font-size: 0.82rem; color: #cbd5e1; font-weight: 700;" title="證交所信用交易統計：融資餘額">融資餘額 ${balB.toLocaleString(undefined, { maximumFractionDigits: 1 })} 億</span>`
          : `<span style="font-size: 0.78rem; color: var(--text-muted); font-weight: 600;">—</span>`;
        mmSub = `<div style="font-size: 0.70rem; color: var(--text-muted); margin-top: 2px;" title="證交所不公布全市場整戶維持率，本站不推算">證交所未公布維持率，不估算</div>`;
        if (typeof s.margin_bal_1d_chg_pct === 'number') {
          const d1 = s.margin_bal_1d_chg_pct;
          mmSub += `<div style="font-size: 0.68rem; color: var(--text-muted); margin-top: 2px;" title="真實TWSE融資餘額日增減率">${d1 > 0.5 ? '📈' : (d1 < -0.5 ? '📉' : '➡️')} 餘額${d1 >= 0 ? '+' : ''}${d1.toFixed(1)}%</div>`;
        }
      } else {
        const mmMarket = s.margin_maint_market;
        const mmStock = s.margin_maint_stock;
        let mmColor = '#00e676';
        let mmBg = 'rgba(0, 230, 118, 0.15)';
        let mmBadgeText = '🟢 安定';
        if (mmMarket >= 160) {
          mmColor = '#00e676'; // 🟢 安定 (>=160%)
          mmBg = 'rgba(0, 230, 118, 0.18)';
          mmBadgeText = '🟢 安定';
        } else if (mmMarket >= 150) {
          mmColor = '#ffd700'; // 🟡 常態 (150% ~ 160%)
          mmBg = 'rgba(255, 215, 0, 0.15)';
          mmBadgeText = '🟡 常態';
        } else if (mmMarket >= 140) {
          mmColor = '#ffaa00'; // 🟠 警戒 (140% ~ 150%)
          mmBg = 'rgba(255, 170, 0, 0.18)';
          mmBadgeText = '🟠 警戒';
        } else {
          mmColor = '#ff1744'; // 🔴 斷頭洗盤 (<140%)
          mmBg = 'rgba(255, 23, 68, 0.18)';
          mmBadgeText = '🔴 斷頭洗盤';
        }
        mmMain = `<span style="font-size: 0.82rem; padding: 2px 6px; border-radius: 4px; background: ${mmBg}; color: ${mmColor}; font-weight: 700; border: 1px solid ${mmColor}; display: inline-block; white-space: nowrap;" title="TWSE未公布全市場整戶維持率，此為依真實融資餘額變動與大盤漲跌幅估算，非官方數據">${mmMarket.toFixed(1)}% <span style="font-size: 0.75rem; margin-left: 2px;">${mmBadgeText}</span></span>`;
        mmSub = `<div style="font-size: 0.72rem; color: var(--text-muted); font-weight: 600; margin-top: 2px;">個股 (${mmStock.toFixed(1)}%) · 估算值</div>`;

        // 融資餘額變化速度 (real TWSE MI_MARGN balance, day-over-day / N-day) — reference only
        if (typeof s.margin_bal_1d_chg_pct === 'number') {
          const d1 = s.margin_bal_1d_chg_pct;
          const dN = s.margin_bal_Nd_chg_pct;
          const nDays = s.margin_bal_n_days || 0;
          const d1Icon = d1 > 0.5 ? '📈' : (d1 < -0.5 ? '📉' : '➡️');
          const d1Str = `${d1 >= 0 ? '+' : ''}${d1.toFixed(1)}%`;
          const dNStr = (typeof dN === 'number' && nDays > 0) ? ` (近${nDays}日 ${dN >= 0 ? '+' : ''}${dN.toFixed(1)}%)` : '';
          mmSub += `<div style="font-size: 0.68rem; color: var(--text-muted); margin-top: 2px;" title="真實TWSE融資餘額日增減率，速度指標，非官方維持率的一部分">${d1Icon} 餘額${d1Str}${dNStr}</div>`;
        }
      }
    }

    html += `<tr style="${rowBg}">
      <td style="font-weight: 700; color: ${labelColor}; text-align: left; padding-left: 14px;">
        <span style="font-size: 0.85rem; padding: 2px 8px; border-radius: 4px; background: ${isNight ? 'rgba(0,210,255,0.15)' : 'rgba(255,215,0,0.15)'}; border: 1px solid ${labelColor}; display: inline-block;">
          ${icon} ${s.full_name || s.label}
        </span>
      </td>
      <td style="font-weight: 600; vertical-align: middle;"><div>${spotMain}</div>${spotSub}</td>
      <td style="font-weight: 600; vertical-align: middle;"><div>${otcMain}</div>${otcSub}</td>
      <td style="font-weight: 700; color: var(--gold-accent); vertical-align: middle;"><div>${txfMain}</div>${txfSub}</td>
      <td style="vertical-align: middle;"><div>${vixMain}</div>${vixSub}</td>
      <td style="color: #ffd700; font-weight: 600; vertical-align: middle;"><div>${zgMain}</div>${zgSub}</td>
      <td style="color: #d500f9; font-weight: 700; vertical-align: middle;"><div>${gpMain}</div>${gpSub}</td>
      <td style="color: var(--call-color); font-weight: 600; vertical-align: middle;"><div>${cwMain}</div>${cwSub}</td>
      <td style="color: var(--put-color); font-weight: 600; vertical-align: middle;"><div>${pwMain}</div>${pwSub}</td>
      <td style="color: #a855f7; font-weight: 600; vertical-align: middle;"><div>${mpMain}</div>${mpSub}</td>
      <td style="color: var(--gold-accent); font-weight: 600; vertical-align: middle;"><div>${pcStr}</div>${pcSub}</td>
      <td style="vertical-align: middle;"><div>${mmMain}</div>${mmSub}</td>
    </tr>`;
  });

  tbody.innerHTML = html;
}

function renderHistorySessionSelector() {
  const container = document.getElementById('history-sessions-bar');
  if (!container || !gexData) return;

  const sessions = gexData.history_10_sessions || gexData.history_6_sessions;
  if (!sessions) return;

  let html = '';
  sessions.forEach((s, idx) => {
    const activeClass = idx === currentSessionIndex ? 'active' : '';
    const shiftText = s.shift_vs_prev >= 0 ? `+${s.shift_vs_prev}` : `${s.shift_vs_prev}`;
    
    // Explicit Badging Class & Pill Tag
    let btnExtraClass = 'btn-settled';
    let badgePill = '<span class="state-badge">🟣 定案</span>';
    
    if (s.label.includes('Live')) {
      btnExtraClass = 'btn-live';
      badgePill = '<span class="state-badge">🔥 LIVE 即時</span>';
    } else if (s.label.includes('快照')) {
      btnExtraClass = 'btn-snapshot';
      badgePill = '<span class="state-badge">🟡 盤後快照</span>';
    } else if (s.label.includes('定案')) {
      btnExtraClass = 'btn-settled';
      badgePill = '<span class="state-badge">🟣 官方定案</span>';
    }

    html += `<button class="session-btn ${btnExtraClass} ${activeClass}" onclick="switchSession(${idx})">
      ${badgePill}
      <div style="font-weight: 700; font-size: 0.82rem;">${s.label}</div>
      <div style="font-size: 0.7rem; color: #b0bec5; margin-top: 1px;">${s.date_display}</div>
      <div style="font-size: 0.65rem; color: ${s.shift_vs_prev >= 0 ? 'var(--call-color)' : 'var(--put-color)'}; font-weight: 600;">(${shiftText})</div>
    </button>`;
  });
  container.innerHTML = html;

  updatePlayerUI();
}

let isPlayerRunning = false;
let playerTimer = null;

function updatePlayerUI() {
  const sessions = gexData ? (gexData.history_10_sessions || gexData.history_6_sessions) : null;
  const slider = document.getElementById('player-slider');
  const label = document.getElementById('player-current-label');

  if (sessions && sessions[currentSessionIndex]) {
    const current = sessions[currentSessionIndex];
    if (slider) {
      slider.max = sessions.length - 1;
      slider.value = currentSessionIndex;
    }
    if (label) {
      const isNight = (current.id && current.id.includes('night')) || current.label.includes('夜盤');
      const icon = isNight ? '🌙' : '☀️';
      label.innerText = `${icon} ${current.full_name || (current.date_display + ' ' + current.label)}`;
      label.style.borderColor = isNight ? 'rgba(0,210,255,0.4)' : 'rgba(255,215,0,0.4)';
      label.style.color = isNight ? 'var(--primary-accent)' : 'var(--gold-accent)';
    }
  }
}

function toggleSatellitePlayer() {
  if (isPlayerRunning) {
    stopSatellitePlayer();
  } else {
    startSatellitePlayer();
  }
}

function startSatellitePlayer() {
  const sessions = gexData ? (gexData.history_10_sessions || gexData.history_6_sessions) : null;
  if (!sessions || sessions.length === 0) return;

  isPlayerRunning = true;
  const playIcon = document.getElementById('player-play-icon');
  const playText = document.getElementById('player-play-text');
  const playBtn = document.getElementById('player-play-btn');

  if (playIcon) playIcon.innerText = '⏸️';
  if (playText) playText.innerText = '暫停演變';
  if (playBtn) playBtn.style.background = 'var(--gold-accent)';

  if (currentSessionIndex >= sessions.length - 1) {
    currentSessionIndex = 0;
  }

  playerTimer = setInterval(() => {
    currentSessionIndex++;
    if (currentSessionIndex >= sessions.length) {
      currentSessionIndex = sessions.length - 1;
      stopSatellitePlayer();
      return;
    }
    switchSession(currentSessionIndex, false);
  }, 1200);
}

function stopSatellitePlayer() {
  isPlayerRunning = false;
  if (playerTimer) {
    clearInterval(playerTimer);
    playerTimer = null;
  }

  const playIcon = document.getElementById('player-play-icon');
  const playText = document.getElementById('player-play-text');
  const playBtn = document.getElementById('player-play-btn');

  if (playIcon) playIcon.innerText = '▶️';
  if (playText) playText.innerText = '播放 10 盤演變';
  if (playBtn) playBtn.style.background = 'var(--primary-accent)';
}

function switchSession(idx, stopAuto = true) {
  if (stopAuto && isPlayerRunning) {
    stopSatellitePlayer();
  }
  currentSessionIndex = idx;
  renderHistorySessionSelector();
  renderGEXChart();
  populateAiQuantDigest();
}

function formatWeekdayBracket(dateStr) {
  if (!dateStr) return '';
  if (dateStr.includes('(')) return dateStr;

  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  const now = new Date();
  const year = now.getFullYear();

  let dObj;
  const parts = dateStr.split(/[-/]/);
  if (parts.length === 2) {
    const m = parseInt(parts[0], 10) - 1;
    const d = parseInt(parts[1], 10);
    dObj = new Date(year, m, d);
  } else if (parts.length === 3) {
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10) - 1;
    const d = parseInt(parts[2], 10);
    dObj = new Date(y, m, d);
  }

  if (dObj && !isNaN(dObj.getTime())) {
    const dayOfWeek = weekdays[dObj.getDay()];
    return `${dateStr} (${dayOfWeek})`;
  }
  return dateStr;
}

function renderHotMoneyDigest() {
  const panel = document.getElementById('hot-money-express-panel');
  if (!panel) return;

  // No fabricated defaults: missing data renders as "無即時數據" (AGENTS.md redline #6).
  const hm = (gexData && gexData.hot_money_digest) ? gexData.hot_money_digest
    : { fx_5day_history: {}, hot_money_summary_html: '<p style="margin:0;">⚪ <strong>無即時數據</strong>：匯率資料暫時無法取得。</p>' };
  const historyMap = hm.fx_5day_history || {};
  // Explicit descending date sort: Latest date at top
  const twdList = ensureDescendingByDate(historyMap.usdtwd);
  const dxyList = ensureDescendingByDate(historyMap.dxy);
  const jpyList = ensureDescendingByDate(historyMap.usdjpy);

  let historyRowsHtml = '';
  const len = Math.max(twdList.length, dxyList.length, jpyList.length);

  for (let i = 0; i < len; i++) {
    const twdItem = twdList[i] || null;
    const dxyItem = dxyList[i] || null;
    const jpyItem = jpyList[i] || null;
    const fxCell = (it) => it
      ? `<td style="color: ${it.change > 0 ? 'var(--call-color)' : (it.change < 0 ? 'var(--put-color)' : '#aaa')};">${it.price.toFixed(2)} (${it.change >= 0 ? '+' : ''}${it.change.toFixed(2)}, ${it.change >= 0 ? '+' : ''}${it.pct.toFixed(2)}%)</td>`
      : `<td style="color: var(--text-muted);">⚪ 無資料</td>`;

    const rawDt = (twdItem && twdItem.date) || (dxyItem && dxyItem.date) || (jpyItem && jpyItem.date) || '';
    const dt = formatWeekdayBracket(rawDt);
    historyRowsHtml += `<tr>
      <td>${dt}</td>
      ${fxCell(twdItem)}
      ${fxCell(dxyItem)}
      ${fxCell(jpyItem)}
    </tr>`;
  }

  panel.innerHTML = `
    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
      <h3 style="color: var(--gold-accent); margin: 0; font-size: 1.05rem;">🌐 國際熱錢與三大外幣走勢專區</h3>
      <div style="display: flex; align-items: center; gap: 8px;">
        <button id="open-fx-modal-btn" class="btn" style="font-size:0.75rem;padding:3px 10px;border-radius:14px;border-color:var(--gold-accent);color:var(--gold-accent);" title="查看匯率與熱錢指標判讀教學">ℹ️ 匯率與熱錢指標教學</button>
        <span style="font-size: 0.75rem; color: var(--text-muted);">🌐 期交所 FX 權威定案 & ICE DXY 基準</span>
      </div>
    </div>

    <!-- Summary Box -->
    <div style="background: rgba(255, 215, 0, 0.05); border: 1px solid rgba(255, 215, 0, 0.2); padding: 12px 16px; border-radius: 8px; margin-bottom: 16px; font-size: 0.85rem; line-height: 1.6; color: var(--text-main);">
      ${hm.hot_money_summary_html || ''}
    </div>

    <!-- 5-Day Exchange Rate Matrix Table -->
    <h4 style="color: var(--primary-accent); font-size: 0.85rem; margin-bottom: 8px;">近 5 日三大外幣匯率歷史與漲跌幅矩陣</h4>
    <div style="overflow-x: auto;">
      <table class="matrix-table" style="text-align: center; width: 100%;">
        <thead>
          <tr style="background: #18202d;">
            <th>日期</th>
            <th>美金/台幣 (USD/TWD)</th>
            <th>美元指數 (DXY)</th>
            <th>美元/日圓 (USD/JPY)</th>
          </tr>
        </thead>
        <tbody>
          ${historyRowsHtml}
        </tbody>
      </table>
    </div>
  `;
}

function renderGEXChart() {
  const chartEl = document.getElementById('gex-chart');
  if (!chartEl || !gexData) return;

  const sessions = gexData.history_10_sessions || gexData.history_6_sessions;
  const activeSession = (sessions && sessions[currentSessionIndex]) ? sessions[currentSessionIndex] : null;

  let dataset = [];
  if (activeSession && activeSession.total_gex) {
    if (currentTab === 'total-gex') dataset = activeSession.total_gex || [];
    else if (currentTab === 'weekly-gex') dataset = activeSession.weekly_gex || [];
    else if (currentTab === 'friday-gex') dataset = activeSession.friday_gex || [];
    else if (currentTab === 'monthly-gex') dataset = activeSession.monthly_gex || [];
  } else {
    if (currentTab === 'total-gex') dataset = gexData.total_gex || [];
    else if (currentTab === 'weekly-gex') dataset = gexData.weekly_gex || [];
    else if (currentTab === 'friday-gex') dataset = gexData.friday_gex || [];
    else if (currentTab === 'monthly-gex') dataset = gexData.monthly_gex || [];
  }

  if (!dataset || dataset.length === 0) return;

  const strikes = dataset.map(d => d.strike);

  const spot = activeSession ? (activeSession.spot_price || gexData.spot_price) : (gexData.spot_price || CHART_DEFAULTS.spot_price);
  const _zgSrcEst = (activeSession && activeSession.zero_gamma_level) ? !!activeSession.zero_gamma_is_estimate : !!gexData.zero_gamma_is_estimate;
  const zeroGamma = _zgSrcEst ? null : (activeSession ? (activeSession.zero_gamma_level || gexData.zero_gamma_level) : (gexData.zero_gamma_level || CHART_DEFAULTS.zero_gamma_level));   // 估算值不畫線（下方畫線都有 zeroGamma && 判斷）
  const callWall = activeSession ? (activeSession.call_wall_strike || gexData.call_wall_strike) : (gexData.call_wall_strike || CHART_DEFAULTS.call_wall_strike);
  const putWall = activeSession ? (activeSession.put_wall_strike || gexData.put_wall_strike) : (gexData.put_wall_strike || CHART_DEFAULTS.put_wall_strike);

  const titleEl = document.getElementById('chart-panel-title');
  if (titleEl && activeSession) {
    const isNight = (activeSession.id && activeSession.id.includes('night')) || activeSession.label.includes('夜盤');
    const icon = isNight ? '🌙' : '☀️';
    const modeBadge = chartOrientation === 'horizontal' ? ' <span style="font-size: 0.75rem; color: var(--gold-accent); border: 1px solid var(--gold-accent); padding: 2px 6px; border-radius: 4px; font-weight: 600;">T型報價視角 (Y軸履約價 / T型報價視角)</span>' : ' <span style="font-size: 0.75rem; color: var(--primary-accent); border: 1px solid var(--primary-accent); padding: 2px 6px; border-radius: 4px; font-weight: 600;">經典橫軸視角</span>';
    titleEl.innerHTML = `📊 全市場 TXO GEX 履約價分布圖 <span style="font-size: 0.82rem; color: ${isNight ? 'var(--primary-accent)' : 'var(--gold-accent)'}; margin-left: 8px; font-weight:700;">(${icon} ${activeSession.full_name || activeSession.label})</span>${modeBadge}`;
  }

  const isMobile = window.innerWidth <= 768;
  const isLegendVisible = typeof showChartLegend !== 'undefined' ? showChartLegend : true;
  const isHoriz = chartOrientation === 'horizontal';

  // 自動縮放的 GEX 軸上限：取「目前分頁在所有盤別 + 最新資料」的最大值，播放／切盤時共用同一把尺，
  // 長條長短才能跨盤別直接比較（不會每盤各自縮放而掩蓋 GEX 強弱變化）。
  const tabKey = { 'total-gex': 'total_gex', 'weekly-gex': 'weekly_gex', 'friday-gex': 'friday_gex', 'monthly-gex': 'monthly_gex' }[currentTab] || 'total_gex';
  const maxAbsOf = (rows) => {
    let m = 0;
    (rows || []).forEach(d => {
      const sumCall = (d.w1_call || 0) + (d.w2_call || 0) + (d.mth_call || 0);
      const sumPut = Math.abs((d.w1_put || 0) + (d.w2_put || 0) + (d.mth_put || 0));
      m = Math.max(m, Math.abs(d.call_gex || 0), Math.abs(d.put_gex || 0), Math.abs(d.net_gex || 0), sumCall, sumPut);
    });
    return m;
  };
  let maxAbsGex = Math.max(maxAbsOf(dataset), maxAbsOf(gexData[tabKey]));
  (sessions || []).forEach(s => { maxAbsGex = Math.max(maxAbsGex, maxAbsOf(s[tabKey])); });
  const gexLimit = Math.max(maxAbsGex * 1.18, 150);

  // 履約價軸同理：取所有盤別的最小～最大履約價並固定，播放時畫面不會因窗口變動而晃動
  let minStrike = Infinity, maxStrike = -Infinity;
  const scanStrikes = (rows) => (rows || []).forEach(d => {
    if (typeof d.strike === 'number') { minStrike = Math.min(minStrike, d.strike); maxStrike = Math.max(maxStrike, d.strike); }
  });
  scanStrikes(dataset);
  scanStrikes(gexData[tabKey]);
  (sessions || []).forEach(s => scanStrikes(s[tabKey]));
  // 上下各再留 500 點價外空間給 Put/Call Wall 標籤與浮水印（不納入現價，避免單一離群現價把整個軸撐大）
  const strikeRange = (isFinite(minStrike) && maxStrike > minStrike) ? [minStrike - 500, maxStrike + 500] : undefined;

  let traces = [];

  if (currentTab === 'total-gex' && dataset[0] && dataset[0].w1_call !== undefined) {
    const dte = gexData.dte_dates || {
      w1: '08/19(三)結算',
      w2: '08/26(三)結算',
      m1: '09/16(三)結算',
      fri: '08/21(五)結算'
    };

    if (isHoriz) {
      // T-Option Mode (Horizontal Bar Chart): Y = Strike, X = GEX Amount (Right = Call (+), Left = Put (-))
      traces = [
        { y: strikes, x: dataset.map(d => Math.abs(d.w1_call || 0)), name: `🟨 近週選 W1 (${dte.w1}) - Call 壓力 (右側)`, type: 'bar', orientation: 'h', marker: { color: '#ffaa00' } },
        { y: strikes, x: dataset.map(d => -Math.abs(d.w1_put || 0)), name: `🟨 近週選 W1 (${dte.w1}) - Put 防守 (左側)`, type: 'bar', orientation: 'h', marker: { color: '#ffd54f' } },
        { y: strikes, x: dataset.map(d => Math.abs(d.w2_call || 0)), name: `🟩 次週選 W2 (${dte.w2}) - Call 壓力 (右側)`, type: 'bar', orientation: 'h', marker: { color: '#00e676' } },
        { y: strikes, x: dataset.map(d => -Math.abs(d.w2_put || 0)), name: `🟩 次週選 W2 (${dte.w2}) - Put 防守 (左側)`, type: 'bar', orientation: 'h', marker: { color: '#69f0ae' } },
        { y: strikes, x: dataset.map(d => Math.abs(d.mth_call || 0)), name: `🟦 當月月選 M1 (${dte.m1}) - Call 壓力 (右側)`, type: 'bar', orientation: 'h', marker: { color: '#00d2ff' } },
        { y: strikes, x: dataset.map(d => -Math.abs(d.mth_put || 0)), name: `🟦 當月月選 M1 (${dte.m1}) - Put 防守 (左側)`, type: 'bar', orientation: 'h', marker: { color: '#80d8ff' } },
        { y: strikes, x: dataset.map(d => Math.abs(d.fri_call || 0)), name: `🟪 雙週五選 (${dte.fri}) - Call 避險 (右側)`, type: 'bar', orientation: 'h', marker: { color: '#d500f9' } },
        { y: strikes, x: dataset.map(d => -Math.abs(d.fri_put || 0)), name: `🟪 雙週五選 (${dte.fri}) - Put 避險 (左側)`, type: 'bar', orientation: 'h', marker: { color: '#ea80fc' } }
      ];
    } else {
      // Classic Mode (Vertical Bar Chart): X = Strike, Y = GEX Amount
      traces = [
        { x: strikes, y: dataset.map(d => Math.abs(d.w1_call || 0)), name: `🟨 近週選 W1 (${dte.w1}) - Call 壓力`, type: 'bar', marker: { color: '#ffaa00' } },
        { x: strikes, y: dataset.map(d => -Math.abs(d.w1_put || 0)), name: `🟨 近週選 W1 (${dte.w1}) - Put 防守`, type: 'bar', marker: { color: '#ffd54f' } },
        { x: strikes, y: dataset.map(d => Math.abs(d.w2_call || 0)), name: `🟩 次週選 W2 (${dte.w2}) - Call 壓力`, type: 'bar', marker: { color: '#00e676' } },
        { x: strikes, y: dataset.map(d => -Math.abs(d.w2_put || 0)), name: `🟩 次週選 W2 (${dte.w2}) - Put 防守`, type: 'bar', marker: { color: '#69f0ae' } },
        { x: strikes, y: dataset.map(d => Math.abs(d.mth_call || 0)), name: `🟦 當月月選 M1 (${dte.m1}) - Call 壓力`, type: 'bar', marker: { color: '#00d2ff' } },
        { x: strikes, y: dataset.map(d => -Math.abs(d.mth_put || 0)), name: `🟦 當月月選 M1 (${dte.m1}) - Put 防守`, type: 'bar', marker: { color: '#80d8ff' } },
        { x: strikes, y: dataset.map(d => Math.abs(d.fri_call || 0)), name: `🟪 雙週五選 (${dte.fri}) - Call 避險`, type: 'bar', marker: { color: '#d500f9' } },
        { x: strikes, y: dataset.map(d => -Math.abs(d.fri_put || 0)), name: `🟪 雙週五選 (${dte.fri}) - Put 避險`, type: 'bar', marker: { color: '#ea80fc' } }
      ];
    }
  } else {
    const callGex = dataset.map(d => Math.abs(d.call_gex || 0));
    const putGex = dataset.map(d => -Math.abs(d.put_gex || 0));
    if (isHoriz) {
      traces = [
        { y: strikes, x: callGex, name: 'Call GEX (多頭看漲 - 右側)', type: 'bar', orientation: 'h', marker: { color: '#ff5252' } },
        { y: strikes, x: putGex, name: 'Put GEX (空頭看跌 - 左側)', type: 'bar', orientation: 'h', marker: { color: '#00e676' } }
      ];
    } else {
      traces = [
        { x: strikes, y: callGex, name: 'Call GEX (多頭看漲)', type: 'bar', marker: { color: '#ff5252' } },
        { x: strikes, y: putGex, name: 'Put GEX (空頭看跌)', type: 'bar', marker: { color: '#00e676' } }
      ];
    }
  }

  // 📈 Net GEX Dynamic Profile Line
  const netGexVal = dataset.map(d => d.net_gex !== undefined ? d.net_gex : ((d.call_gex || 0) + (d.put_gex || 0)));
  const netGexTrace = isHoriz ? {
    y: strikes,
    x: netGexVal,
    name: '📈 Net GEX 淨動態 S 曲線',
    type: 'scatter',
    mode: 'lines+markers',
    line: { color: '#ffffff', width: 3, shape: 'spline' },
    marker: { size: 5, color: '#00d2ff', symbol: 'circle' }
  } : {
    x: strikes,
    y: netGexVal,
    name: '📈 Net GEX 淨動態曲線',
    type: 'scatter',
    mode: 'lines+markers',
    line: { color: '#ffffff', width: 3, shape: 'spline' },
    marker: { size: 5, color: '#00d2ff', symbol: 'circle' }
  };
  traces.push(netGexTrace);

  // 🔀 Overlay Mode — real previous-session Net GEX curve, aligned by strike (not a fabricated
  // transform of today's own curve). Only rendered when a genuine prior session dataset exists.
  if (isOverlayMode) {
    const prevSession = (sessions && currentSessionIndex > 0) ? sessions[currentSessionIndex - 1] : null;
    let prevDataset = null;
    if (prevSession) {
      if (currentTab === 'total-gex') prevDataset = prevSession.total_gex || null;
      else if (currentTab === 'weekly-gex') prevDataset = prevSession.weekly_gex || null;
      else if (currentTab === 'friday-gex') prevDataset = prevSession.friday_gex || null;
      else if (currentTab === 'monthly-gex') prevDataset = prevSession.monthly_gex || null;
    }
    if (prevDataset && prevDataset.length > 0) {
      const prevByStrike = {};
      prevDataset.forEach(d => {
        prevByStrike[d.strike] = d.net_gex !== undefined ? d.net_gex : ((d.call_gex || 0) + (d.put_gex || 0));
      });
      // null (not 0) for strikes the prior session didn't have — Plotly leaves a gap instead of a misleading line to 0
      const prevNetVal = strikes.map(s => (prevByStrike[s] !== undefined ? prevByStrike[s] : null));
      const prevLabel = `🔀 對照盤別 (${prevSession.full_name || prevSession.label || 'T-1'}) 真實 Net GEX 對比線`;
      const prevTrace = isHoriz ? {
        y: strikes,
        x: prevNetVal,
        name: prevLabel,
        type: 'scatter', mode: 'lines', line: { color: '#ffd700', width: 2.5, dash: 'dot', shape: 'spline' },
        connectgaps: false
      } : {
        x: strikes,
        y: prevNetVal,
        name: prevLabel,
        type: 'scatter', mode: 'lines', line: { color: '#ffd700', width: 2.5, dash: 'dot', shape: 'spline' },
        connectgaps: false
      };
      traces.push(prevTrace);
    }
  }

  // Adjust container height dynamically for mobile vs desktop (Both modes customized for maximum vertical space)
  if (isHoriz) {
    chartEl.style.height = isMobile ? '700px' : '750px';
  } else {
    chartEl.style.height = isMobile ? '680px' : '820px';
  }

  const rawGexPlus = activeSession ? (activeSession.gex_plus_flip || gexData.gex_plus_flip) : (gexData.gex_plus_flip || null);
  let gexPlusFlip = (rawGexPlus !== null && rawGexPlus !== undefined && !isNaN(rawGexPlus)) ? Number(rawGexPlus) : null;

  // 🐣 If gex_plus_flip is missing in JSON, calculate it dynamically on the fly using linear interpolation!
  if (gexPlusFlip === null && dataset && dataset.length > 1) {
    for (let i = 0; i < dataset.length - 1; i++) {
      const gp1 = (dataset[i].gex_plus !== undefined) ? dataset[i].gex_plus : dataset[i].net_gex;
      const gp2 = (dataset[i+1].gex_plus !== undefined) ? dataset[i+1].gex_plus : dataset[i+1].net_gex;
      if (gp1 !== undefined && gp2 !== undefined && gp1 * gp2 <= 0 && gp1 !== gp2) {
        const k1 = dataset[i].strike;
        const k2 = dataset[i+1].strike;
        gexPlusFlip = Number((k1 + (0 - gp1) * (k2 - k1) / (gp2 - gp1)).toFixed(1));
        break;
      }
    }
  }

  const chartShapes = [];
  if (isHoriz) {
    if (putWall && putWall > 10000) chartShapes.push({ type: 'line', y0: putWall, y1: putWall, x0: 0, x1: 1, xref: 'paper', line: { color: '#00e676', width: 2 } });
    if (zeroGamma && zeroGamma > 10000) chartShapes.push({ type: 'line', y0: zeroGamma, y1: zeroGamma, x0: 0, x1: 1, xref: 'paper', line: { color: '#ffd700', width: 2, dash: 'dash' } });
    if (callWall && callWall > 10000) chartShapes.push({ type: 'line', y0: callWall, y1: callWall, x0: 0, x1: 1, xref: 'paper', line: { color: '#ff5252', width: 2 } });
    if (spot && spot > 10000) chartShapes.push({ type: 'line', y0: spot, y1: spot, x0: 0, x1: 1, xref: 'paper', line: { color: '#ffffff', width: 1.5, dash: 'dot' } });
    if (gexPlusFlip !== null && gexPlusFlip > 10000) chartShapes.push({ type: 'line', y0: gexPlusFlip, y1: gexPlusFlip, x0: 0, x1: 1, xref: 'paper', line: { color: '#d500f9', width: 2, dash: 'dashdot' } });
  } else {
    if (putWall && putWall > 10000) chartShapes.push({ type: 'line', x0: putWall, x1: putWall, y0: 0, y1: 1.05, yref: 'paper', clip: false, line: { color: '#00e676', width: 2 } });
    if (zeroGamma && zeroGamma > 10000) chartShapes.push({ type: 'line', x0: zeroGamma, x1: zeroGamma, y0: 0, y1: 1.05, yref: 'paper', clip: false, line: { color: '#ffd700', width: 2, dash: 'dash' } });
    if (callWall && callWall > 10000) chartShapes.push({ type: 'line', x0: callWall, x1: callWall, y0: 0, y1: 1.05, yref: 'paper', clip: false, line: { color: '#ff5252', width: 2 } });
    if (spot && spot > 10000) chartShapes.push({ type: 'line', x0: spot, x1: spot, y0: 0, y1: 1.05, yref: 'paper', clip: false, line: { color: '#ffffff', width: 1.5, dash: 'dot' } });
    if (gexPlusFlip !== null && gexPlusFlip > 10000) chartShapes.push({ type: 'line', x0: gexPlusFlip, x1: gexPlusFlip, y0: 0, y1: 1.05, yref: 'paper', clip: false, line: { color: '#d500f9', width: 2, dash: 'dashdot' } });
  }

  const chartAnnotations = [];
  if (isHoriz) {
    if (putWall && putWall > 10000) chartAnnotations.push({ y: putWall, x: 0.98, xref: 'paper', yanchor: 'top', xanchor: 'right', text: `<b>${isMobile ? 'PW' : 'Put Wall'}: ${putWall}</b>`, showarrow: false, bgcolor: '#0a0e17', bordercolor: '#00e676', borderwidth: 1.5, borderpad: isMobile ? 3 : 5, font: { color: '#00e676', size: isMobile ? 10 : 11 } });
    if (zeroGamma && zeroGamma > 10000) chartAnnotations.push({ y: zeroGamma, x: 0.68, xref: 'paper', yanchor: 'bottom', xanchor: 'center', text: `<b>${isMobile ? 'ZG' : 'Zero Gamma'}: ${typeof zeroGamma === 'number' ? zeroGamma.toFixed(1) : zeroGamma}</b>`, showarrow: false, bgcolor: '#0a0e17', bordercolor: '#ffd700', borderwidth: 1.5, borderpad: isMobile ? 3 : 5, font: { color: '#ffd700', size: isMobile ? 10 : 11 } });
    if (callWall && callWall > 10000) chartAnnotations.push({ y: callWall, x: 0.98, xref: 'paper', yanchor: 'bottom', xanchor: 'right', text: `<b>${isMobile ? 'CW' : 'Call Wall'}: ${callWall}</b>`, showarrow: false, bgcolor: '#0a0e17', bordercolor: '#ff5252', borderwidth: 1.5, borderpad: isMobile ? 3 : 5, font: { color: '#ff5252', size: isMobile ? 10 : 11 } });
    if (spot && spot > 10000) chartAnnotations.push({ y: spot, x: 0.02, xref: 'paper', yanchor: 'bottom', xanchor: 'left', text: `<b>${isMobile ? '現價' : '標的現價'}: ${typeof spot === 'number' ? spot.toFixed(1) : spot}</b>`, showarrow: false, bgcolor: '#0a0e17', bordercolor: '#ffffff', borderwidth: 1.5, borderpad: isMobile ? 3 : 5, font: { color: '#ffffff', size: isMobile ? 10 : 11 } });
    if (gexPlusFlip !== null && gexPlusFlip > 10000) chartAnnotations.push({ y: gexPlusFlip, x: 0.35, xref: 'paper', yanchor: 'top', xanchor: 'center', text: `<b>${isMobile ? '早鳥' : '🐣 GEX+ 早鳥轉折'}: ${gexPlusFlip.toFixed(1)}</b>`, showarrow: false, bgcolor: '#0a0e17', bordercolor: '#d500f9', borderwidth: 1.5, borderpad: isMobile ? 3 : 5, font: { color: '#d500f9', size: isMobile ? 10 : 11 } });
  } else {
    if (putWall && putWall > 10000) chartAnnotations.push({ x: putWall, y: 1.05, yref: 'paper', xanchor: 'center', text: `<b>${isMobile ? 'PW' : 'Put Wall'}: ${putWall}</b>`, showarrow: true, ax: 0, ay: -22, bgcolor: '#0a0e17', bordercolor: '#00e676', borderwidth: 1.5, borderpad: isMobile ? 3 : 4, font: { color: '#00e676', size: isMobile ? 9 : 10 } });
    if (zeroGamma && zeroGamma > 10000) chartAnnotations.push({ x: zeroGamma, y: 1.05, yref: 'paper', xanchor: 'center', text: `<b>${isMobile ? 'ZG' : 'Zero Gamma'}: ${typeof zeroGamma === 'number' ? zeroGamma.toFixed(1) : zeroGamma}</b>`, showarrow: true, ax: 0, ay: -46, bgcolor: '#0a0e17', bordercolor: '#ffd700', borderwidth: 1.5, borderpad: isMobile ? 3 : 4, font: { color: '#ffd700', size: isMobile ? 9 : 10 } });
    if (callWall && callWall > 10000) chartAnnotations.push({ x: callWall, y: 1.05, yref: 'paper', xanchor: 'center', text: `<b>${isMobile ? 'CW' : 'Call Wall'}: ${callWall}</b>`, showarrow: true, ax: 0, ay: -70, bgcolor: '#0a0e17', bordercolor: '#ff5252', borderwidth: 1.5, borderpad: isMobile ? 3 : 4, font: { color: '#ff5252', size: isMobile ? 9 : 10 } });
    if (gexPlusFlip !== null && gexPlusFlip > 10000) chartAnnotations.push({ x: gexPlusFlip, y: 1.05, yref: 'paper', xanchor: 'center', text: `<b>${isMobile ? '早鳥' : '🐣 GEX+'}: ${gexPlusFlip.toFixed(1)}</b>`, showarrow: true, ax: 0, ay: -94, bgcolor: '#0a0e17', bordercolor: '#d500f9', borderwidth: 1.5, borderpad: isMobile ? 3 : 4, font: { color: '#d500f9', size: isMobile ? 9 : 10 } });
    if (spot && spot > 10000) chartAnnotations.push({ x: spot, y: 1.05, yref: 'paper', xanchor: 'center', text: `<b>${isMobile ? '現價' : '標的現價'}: ${typeof spot === 'number' ? spot.toFixed(1) : spot}</b>`, showarrow: true, ax: 0, ay: -118, bgcolor: '#0a0e17', bordercolor: '#ffffff', borderwidth: 1.5, borderpad: isMobile ? 3 : 4, font: { color: '#ffffff', size: isMobile ? 9 : 10 } });
  }

  chartAnnotations.push({ x: 0.5, y: 0.5, xref: 'paper', yref: 'paper', text: '尋鳥 Bluebird Finder • TXO GEX Quant System', showarrow: false, font: { color: 'rgba(0, 210, 255, 0.09)', size: isMobile ? 15 : 22, family: 'Inter, sans-serif' }, xanchor: 'center', yanchor: 'middle' });
  chartAnnotations.push({ x: 0.99, y: 0.015, xref: 'paper', yref: 'paper', text: '© 尋鳥 Bluebird Finder', showarrow: false, font: { color: 'rgba(255, 255, 255, 0.28)', size: isMobile ? 9 : 11, family: 'Inter, sans-serif' }, xanchor: 'right', yanchor: 'bottom' });

  const layout = {
    barmode: 'relative',
    paper_bgcolor: 'transparent',
    plot_bgcolor: 'transparent',
    font: { color: '#e0e0e0', family: 'Inter, sans-serif' },
    margin: {
      l: isHoriz ? (isMobile ? 55 : 70) : (isMobile ? 60 : 85),
      r: isHoriz ? (isMobile ? 25 : 45) : (isMobile ? 16 : 30),
      t: isHoriz ? (isMobile ? 95 : 85) : (isMobile ? 165 : 155),
      b: isLegendVisible ? (isMobile ? 165 : 140) : 55
    },
    showlegend: isLegendVisible,
    legend: {
      orientation: 'h',
      x: 0.5,
      y: isHoriz ? (isMobile ? -0.34 : -0.23) : (isMobile ? -0.22 : -0.16),
      xanchor: 'center',
      yanchor: 'top',
      font: { size: isMobile ? 10 : 11, color: '#e0e0e0' },
      bgcolor: 'rgba(10, 14, 23, 0.75)',
      bordercolor: 'rgba(0, 210, 255, 0.2)',
      borderwidth: 1
    },
    xaxis: isHoriz ? {
      title: { text: 'GEX 曝險金額 (億 TWD - 左Put防守 / 右Call壓力)', standoff: 10 },
      range: [-gexLimit, gexLimit],
      gridcolor: 'rgba(255,255,255,0.05)',
      zerolinecolor: 'rgba(255,255,255,0.25)'
    } : {
      title: { text: '履約價 (Strike)', standoff: 8 },
      gridcolor: 'rgba(255,255,255,0.05)',
      range: strikeRange
    },
    yaxis: isHoriz ? {
      title: { text: '履約價 (Strike)', standoff: 12 },
      gridcolor: 'rgba(255,255,255,0.05)',
      range: strikeRange,
      dtick: 100
    } : {
      title: { text: 'GEX 曝險金額 (億 TWD)', standoff: 16 },
      gridcolor: 'rgba(255,255,255,0.05)',
      range: [-gexLimit, gexLimit]
    },
    shapes: chartShapes,
    annotations: chartAnnotations
  };

  Plotly.react(chartEl, traces, layout, {
    responsive: true,
    displayModeBar: true,
    displaylogo: false,
    modeBarButtonsToRemove: ['lasso2d', 'select2d']
  });
}

function populateRetailSentiment() {
  const container = document.getElementById('retail-sentiment-container');
  if (!container || !gexData) return;

  const det = gexData.retail_sentiment_details;
  // 後端沒給散戶籌碼時，如實顯示無資料；不再套用寫死的舊數字（AGENTS.md 紅線 6）。
  if (!det || !det.mini_mtx || !det.micro_tmf || !det.broker_snapshot) {
    container.innerHTML = '<div style="padding:14px;color:var(--text-muted);font-size:0.85rem;">⚪ 散戶籌碼資料尚未取得（不顯示舊數字）</div>';
    return;
  }

  const mtx = det.mini_mtx;
  const tmf = det.micro_tmf;
  const snap = det.broker_snapshot;

  // daily_change/prev_ratio are null until a real prior-day snapshot has accumulated
  // (real value, not a placeholder — see fetch_official_taifex_retail_sentiment()) — guard
  // .toFixed()/sign formatting so that shows as "—" instead of throwing or printing "null".
  const mtxSign = (mtx.daily_change !== null && mtx.daily_change !== undefined) ? (mtx.daily_change >= 0 ? '+' : '') : '';
  const tmfSign = (tmf.daily_change !== null && tmf.daily_change !== undefined) ? (tmf.daily_change >= 0 ? '+' : '') : '';
  const mtxDailyChangeText = (mtx.daily_change !== null && mtx.daily_change !== undefined) ? `${mtxSign}${mtx.daily_change}` : '—';
  const tmfDailyChangeText = (tmf.daily_change !== null && tmf.daily_change !== undefined) ? `${tmfSign}${tmf.daily_change}` : '—';
  const mtxPrevRatioText = (mtx.prev_ratio !== null && mtx.prev_ratio !== undefined) ? `${mtx.prev_ratio.toFixed(2)}%` : '—';
  const tmfPrevRatioText = (tmf.prev_ratio !== null && tmf.prev_ratio !== undefined) ? `${tmf.prev_ratio.toFixed(2)}%` : '—';

  const mtxLongPct = ((mtx.long_oi / (mtx.long_oi + mtx.short_oi)) * 100).toFixed(1);
  const tmfLongPct = ((tmf.long_oi / (tmf.long_oi + tmf.short_oi)) * 100).toFixed(1);

  // *_change fields are null until a real prior-day snapshot exists (see
  // fetch_official_taifex_retail_sentiment()) — guard sign/toLocaleString so this shows "—"
  // on day one instead of throwing or printing "null".
  const hasVal = (v) => v !== null && v !== undefined;
  const fTxSign = hasVal(snap.foreign_tx_change) ? (snap.foreign_tx_change >= 0 ? '+' : '') : '';
  const fCallSign = hasVal(snap.foreign_call_change) ? (snap.foreign_call_change >= 0 ? '+' : '') : '';
  const fPutSign = hasVal(snap.foreign_put_change) ? (snap.foreign_put_change >= 0 ? '+' : '') : '';
  const fTxChangeText = hasVal(snap.foreign_tx_change) ? `${fTxSign}${snap.foreign_tx_change.toLocaleString()}` : '—';
  const fCallChangeText = hasVal(snap.foreign_call_change) ? `${fCallSign}${snap.foreign_call_change}` : '—';
  const fPutChangeText = hasVal(snap.foreign_put_change) ? `${fPutSign}${snap.foreign_put_change}` : '—';
  const fCallNetSign = snap.foreign_call_net >= 0 ? '+' : '';
  const fPutNetSign = snap.foreign_put_net >= 0 ? '+' : '';
  const vixSign = snap.vix_change >= 0 ? '+' : '';

  // null when the backend's large-trader fetch genuinely has no data
  // (fetch_official_taifex_specific_traders returns an UNAVAILABLE state), not a fabricated
  // fallback number — rendered as "—" rather than guessing.
  const specTraders = gexData.specific_traders || {};
  const specForeignTx = hasVal(specTraders.foreign_tx_net) ? specTraders.foreign_tx_net : null;
  const specTop5 = hasVal(specTraders.top5_specific_net) ? specTraders.top5_specific_net : null;

  container.innerHTML = `
    <!-- Broker Market Snapshot Bar -->
    <div style="background: rgba(0, 210, 255, 0.04); border: 1px solid rgba(0, 210, 255, 0.25); border-radius: 12px; padding: 14px 18px; margin-bottom: 18px;">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; border-bottom: 1px dashed rgba(255,255,255,0.1); padding-bottom: 6px;">
        <span style="color: var(--primary-accent); font-weight: 700; font-size: 0.92rem;">📊 權威台指籌碼快訊與 VIX 波動率觀測儀表</span>
        <span style="font-size: 0.75rem; color: var(--text-muted);">期交所與證交所 100% 官方盤後定案數據</span>
      </div>
      
      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(135px, 1fr)); gap: 10px; text-align: center;">
        <div style="background: rgba(0,0,0,0.25); padding: 8px; border-radius: 6px;">
          <div style="font-size: 0.75rem; color: var(--text-muted);">外資台指期淨未平倉</div>
          <div style="font-weight: 700; color: ${snap.foreign_tx_net >= 0 ? 'var(--call-color)' : 'var(--put-color)'}; font-size: 1.05rem;">${snap.foreign_tx_net.toLocaleString()} 口</div>
          <div style="font-size: 0.7rem; color: var(--gold-accent);">單日 (${fTxChangeText} 口)</div>
        </div>

        <div style="background: rgba(0,0,0,0.25); padding: 8px; border-radius: 6px;">
          <div style="font-size: 0.75rem; color: var(--text-muted);">外資 Call 買權淨未平倉</div>
          <div style="font-weight: 700; color: ${snap.foreign_call_net >= 0 ? 'var(--call-color)' : 'var(--put-color)'}; font-size: 1.05rem;">${fCallNetSign}${snap.foreign_call_net.toLocaleString()} 億</div>
          <div style="font-size: 0.7rem; color: var(--text-muted);">單日 (${fCallChangeText} 億)</div>
        </div>

        <div style="background: rgba(0,0,0,0.25); padding: 8px; border-radius: 6px;">
          <div style="font-size: 0.75rem; color: var(--text-muted);">外資 Put 賣權淨未平倉</div>
          <div style="font-weight: 700; color: ${snap.foreign_put_net >= 0 ? 'var(--call-color)' : 'var(--put-color)'}; font-size: 1.05rem;">${fPutNetSign}${snap.foreign_put_net.toLocaleString()} 億</div>
          <div style="font-size: 0.7rem; color: var(--text-muted);">單日 (${fPutChangeText} 億)</div>
        </div>

        <div style="background: rgba(0,0,0,0.25); padding: 8px; border-radius: 6px;">
          <div style="font-size: 0.75rem; color: var(--text-muted);">台指 VIX 波動率指數</div>
          <div style="font-weight: 700; color: #00e676; font-size: 1.05rem;">${snap.vix_index.toFixed(2)}</div>
          <div style="font-size: 0.7rem; color: #00e676;">(${vixSign}${snap.vix_change.toFixed(2)} 恐慌收斂)</div>
        </div>
      </div>
    </div>

    <!-- 3 Detailed Retail & Institutional Divergence Breakdown Cards -->
    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 16px;">
      
      <!-- Card 1: 小台散戶籌碼 -->
      <div style="background: rgba(255,255,255,0.02); border: 1px solid var(--panel-border); border-radius: 12px; padding: 16px;">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
          <span style="font-weight: 700; color: var(--gold-accent); font-size: 1rem;">小台散戶多空比 (MXF1!)</span>
          <span class="badge-bull" style="font-size: 0.78rem;">${mtx.sentiment_tag}</span>
        </div>

        <div style="display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 12px;">
          <div>
            <span style="font-size: 0.78rem; color: var(--text-muted);">散戶多空比率：</span>
            <strong style="font-size: 1.6rem; color: ${mtx.ratio >= 0 ? 'var(--call-color)' : 'var(--put-color)'}; font-weight: 700;">${mtx.ratio >= 0 ? '+' : ''}${mtx.ratio.toFixed(2)}%</strong>
          </div>
          <div style="font-size: 0.75rem; color: var(--text-muted);">
            前日 ${mtxPrevRatioText}
          </div>
        </div>

        <!-- Long vs Short Breakdown Grid -->
        <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; background: rgba(0,0,0,0.3); padding: 10px; border-radius: 8px; text-align: center; margin-bottom: 10px;">
          <div>
            <div style="font-size: 0.72rem; color: var(--call-color);">散戶多單 (口)</div>
            <div style="font-weight: 700; color: #fff; font-size: 0.95rem;">${mtx.long_oi.toLocaleString()}</div>
          </div>
          <div>
            <div style="font-size: 0.72rem; color: var(--put-color);">散戶空單 (口)</div>
            <div style="font-weight: 700; color: #fff; font-size: 0.95rem;">${mtx.short_oi.toLocaleString()}</div>
          </div>
          <div>
            <div style="font-size: 0.72rem; color: var(--gold-accent);">淨部位 (單日增減)</div>
            <div style="font-weight: 700; color: ${mtx.net_oi >= 0 ? 'var(--call-color)' : 'var(--put-color)'}; font-size: 0.95rem;">${mtx.net_oi >= 0 ? '+' : ''}${mtx.net_oi.toLocaleString()} (${mtxDailyChangeText})</div>
          </div>
        </div>

        <!-- Long / Short Proportion Bar -->
        <div style="font-size: 0.75rem; display: flex; justify-content: space-between; margin-bottom: 4px; color: var(--text-muted);">
          <span>多單占比 ${mtxLongPct}%</span>
          <span>空單占比 ${(100 - mtxLongPct).toFixed(1)}%</span>
        </div>
        <div style="height: 8px; background: rgba(255,255,255,0.1); border-radius: 4px; overflow: hidden; display: flex;">
          <div style="width: ${mtxLongPct}%; background: var(--call-color); height: 100%;"></div>
          <div style="width: ${100 - mtxLongPct}%; background: var(--put-color); height: 100%;"></div>
        </div>
      </div>

      <!-- Card 2: 微台散戶籌碼 -->
      <div style="background: rgba(255,255,255,0.02); border: 1px solid var(--panel-border); border-radius: 12px; padding: 16px;">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
          <span style="font-weight: 700; color: var(--primary-accent); font-size: 1rem;">微台散戶多空比 (TMF1!)</span>
          <span class="badge-bull" style="font-size: 0.78rem; background: rgba(255, 170, 0, 0.12); color: #ffaa00; border-color: rgba(255, 170, 0, 0.3);">${tmf.sentiment_tag}</span>
        </div>

        <div style="display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 12px;">
          <div>
            <span style="font-size: 0.78rem; color: var(--text-muted);">散戶多空比率：</span>
            <strong style="font-size: 1.6rem; color: #ffaa00; font-weight: 700;">${tmf.ratio >= 0 ? '+' : ''}${tmf.ratio.toFixed(2)}%</strong>
          </div>
          <div style="font-size: 0.75rem; color: var(--text-muted); font-weight: 600;">
            前日 ${tmfPrevRatioText}
          </div>
        </div>

        <!-- Long vs Short Breakdown Grid -->
        <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; background: rgba(0,0,0,0.3); padding: 10px; border-radius: 8px; text-align: center; margin-bottom: 10px;">
          <div>
            <div style="font-size: 0.72rem; color: var(--call-color);">散戶多單 (口)</div>
            <div style="font-weight: 700; color: #fff; font-size: 0.95rem;">${tmf.long_oi.toLocaleString()}</div>
          </div>
          <div>
            <div style="font-size: 0.72rem; color: var(--put-color);">散戶空單 (口)</div>
            <div style="font-weight: 700; color: #fff; font-size: 0.95rem;">${tmf.short_oi.toLocaleString()}</div>
          </div>
          <div>
            <div style="font-size: 0.72rem; color: var(--gold-accent);">淨部位 (單日增減)</div>
            <div style="font-weight: 700; color: ${tmf.net_oi >= 0 ? 'var(--call-color)' : 'var(--put-color)'}; font-size: 0.95rem;">${tmf.net_oi >= 0 ? '+' : ''}${tmf.net_oi.toLocaleString()} (${tmfDailyChangeText})</div>
          </div>
        </div>

        <!-- Long / Short Proportion Bar -->
        <div style="font-size: 0.75rem; display: flex; justify-content: space-between; margin-bottom: 4px; color: var(--text-muted);">
          <span>多單占比 ${tmfLongPct}%</span>
          <span>空單占比 ${(100 - tmfLongPct).toFixed(1)}%</span>
        </div>
        <div style="height: 8px; background: rgba(255,255,255,0.1); border-radius: 4px; overflow: hidden; display: flex;">
          <div style="width: ${tmfLongPct}%; background: #ffaa00; height: 100%;"></div>
          <div style="width: ${100 - tmfLongPct}%; background: var(--put-color); height: 100%;"></div>
        </div>
      </div>

      <!-- Card 3: 外資 vs 前五大特定法人分歧診斷 -->
      <div style="background: rgba(255,255,255,0.02); border: 1px solid rgba(255, 215, 0, 0.35); border-radius: 12px; padding: 16px;">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
          <span style="font-weight: 700; color: var(--gold-accent); font-size: 1rem;">⚖️ 外資 vs 特法分歧診斷</span>
          <span class="badge-bull" style="font-size: 0.74rem; background: rgba(255, 215, 0, 0.15); color: var(--gold-accent); border-color: var(--gold-accent);">${(gexData.specific_traders || {}).divergence_tag || '⚪ 無即時數據'}</span>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 12px;">
          <div style="background: rgba(0,0,0,0.3); padding: 8px; border-radius: 6px; text-align: center;">
            <div style="font-size: 0.72rem; color: var(--text-muted);">外資台指期淨留倉</div>
            <div style="font-weight: 700; color: ${specForeignTx == null ? 'var(--text-muted)' : (specForeignTx >= 0 ? 'var(--call-color)' : 'var(--put-color)')}; font-size: 1.1rem;">${specForeignTx == null ? '—' : (specForeignTx >= 0 ? '+' : '') + specForeignTx.toLocaleString()} 口</div>
          </div>
          <div style="background: rgba(0,0,0,0.3); padding: 8px; border-radius: 6px; text-align: center;">
            <div style="font-size: 0.72rem; color: var(--text-muted);">前五大特法淨留倉</div>
            <div style="font-weight: 700; color: ${specTop5 == null ? 'var(--text-muted)' : (specTop5 >= 0 ? 'var(--call-color)' : 'var(--put-color)')}; font-size: 1.1rem;">${specTop5 == null ? '—' : (specTop5 >= 0 ? '+' : '') + specTop5.toLocaleString()} 口</div>
          </div>
        </div>

        <div style="font-size: 0.78rem; line-height: 1.55; color: var(--text-main); background: rgba(255, 215, 0, 0.06); padding: 8px 10px; border-radius: 6px; border-left: 2px solid var(--gold-accent);">
          ${(gexData.specific_traders || {}).divergence_desc || '大額交易人特定法人部位數據暫時無法取得。'}
        </div>
      </div>
    </div>

    <!-- 3. Market Sentiment & Risk Digest (散戶多空與大盤籌碼綜合解讀) -->
    <div style="margin-top: 16px; background: rgba(0, 210, 255, 0.04); border: 1px solid rgba(0, 210, 255, 0.2); border-radius: 10px; padding: 14px 16px;">
      <div style="font-weight: 700; color: var(--primary-accent); font-size: 0.92rem; margin-bottom: 8px; display: flex; align-items: center; gap: 6px;">
        <span>💡 散戶多空與大盤籌碼綜合解讀 (Market Sentiment & Risk Digest)</span>
      </div>
      <div style="font-size: 0.86rem; line-height: 1.7; color: var(--text-main);">
        ${det.sentiment_summary_html || `
          <p style="margin-bottom: 6px;">💡 <strong>散戶適度偏多與籌碼消化</strong>：小台散戶多空比為 <span style="color: var(--call-color); font-weight:700;">+19.97%</span>（淨多單 7,116 口），微台多空比降至 <span style="color: var(--gold-accent); font-weight:700;">+9.63%</span>（單日平倉 -8,539 口）。微台散戶高檔大舉平倉，籌碼面阻力有所減輕。</p>
          <p style="margin-bottom: 0;">⚖️ <strong>外資與做市商對沖評估</strong>：外資期貨空單單日顯著回補 <span style="color: var(--call-color); font-weight:700;">+1,705 口</span>（契約金額 +15.6 億），且目前台指位階高於 Zero Gamma 轉折點，做市商避險買盤持續護盤，盤勢維持防守洗盤格局。</p>
        `}
      </div>
    </div>

    <!-- Official TAIFEX Formula Note Footer -->
    <div style="margin-top: 12px; font-size: 0.78rem; color: var(--text-muted); background: rgba(0,0,0,0.2); padding: 8px 12px; border-radius: 6px; border-left: 3px solid var(--primary-accent);">
      📌 <strong>期交所權威計算公式備註</strong>：散戶多單 = 全市場 OI - 三大法人多單 ｜ 散戶空單 = 全市場 OI - 三大法人空單 ｜ 散戶多空比 = (散戶多單 - 散戶空單) / 全市場 OI × 100% ｜ 基於期交所官方公開數據計算
    </div>
  `;
}

function parseDateScore(item) {
  if (!item) return 0;
  const dStr = typeof item === 'string' ? item : (item.date || item.full_name || item.label || '');
  const match = dStr.match(/(\d+)\/(\d+)/);
  if (match) {
    return parseInt(match[1]) * 31 + parseInt(match[2]);
  }
  return 0;
}

function ensureDescendingByDate(list) {
  if (!list || !Array.isArray(list)) return [];
  return list.slice().sort((a, b) => parseDateScore(b) - parseDateScore(a));
}

function populateNightTrading() {
  if (!gexData) return;
  const nt = gexData.night_institutional_trading || {
    tx_foreign_net_vol: -153,
    tx_foreign_net_amt: -1.42,
    mini_foreign_net_vol: -248,
    micro_foreign_net_vol: -955,
    tx_dealer_net_vol: -26,
    tx_dealer_net_amt: -0.24,
    night_sentiment: "⚖️ 外資夜盤中性觀望"
  };

  const ntTxt = (v, suffix) => v == null ? '—' : `${v}${suffix || ''}`;
  const elTxVol = document.getElementById('night-foreign-tx-vol');
  if (elTxVol) elTxVol.innerText = ntTxt(nt.tx_foreign_net_vol, ' 口');
  const elTxAmt = document.getElementById('night-foreign-tx-amt');
  if (elTxAmt) elTxAmt.innerText = `契約金額: ${ntTxt(nt.tx_foreign_net_amt, ' 億 TWD')}`;

  const elMiniVol = document.getElementById('night-mini-vol');
  if (elMiniVol) elMiniVol.innerText = ntTxt(nt.mini_foreign_net_vol, ' 口');
  const elMicroVol = document.getElementById('night-micro-vol');
  if (elMicroVol) elMicroVol.innerText = ntTxt(nt.micro_foreign_net_vol, ' 口');

  const elDealerVol = document.getElementById('night-dealer-vol');
  if (elDealerVol) elDealerVol.innerText = ntTxt(nt.tx_dealer_net_vol, ' 口');
  const elDealerAmt = document.getElementById('night-dealer-amt');
  if (elDealerAmt) elDealerAmt.innerText = `契約金額: ${ntTxt(nt.tx_dealer_net_amt, ' 億 TWD')}`;

  const summaryEl = document.getElementById('night-trading-summary');
  if (summaryEl) {
    summaryEl.innerHTML = `🌙 <strong>夜盤法人觀察重點</strong>：${nt.night_sentiment || '⚪ 無即時數據'}。外資夜盤台指期交易口數為 <code>${ntTxt(nt.tx_foreign_net_vol, ' 口')}</code>，夜盤籌碼動向平穩。`;
  }

  // Populate 5-Day Night Session Institutional Trading Table
  const night5DayContainer = document.getElementById('night-trading-5day-container');
  if (night5DayContainer && gexData.night_institutional_5day_history) {
    // Explicit descending date sort: Latest date at top
    const list = ensureDescendingByDate(gexData.night_institutional_5day_history);
    let rowsHtml = '';
    // has_snapshot:false rows (no real data accumulated yet for that day) carry null in
    // every field — render "—" for those instead of the literal string "null" or treating
    // null as a positive number (JS quirk: `null >= 0` is true).
    const cell = (v) => v == null ? { color: 'var(--text-muted)', text: '—' } : { color: v >= 0 ? 'var(--call-color)' : 'var(--put-color)', text: `${v >= 0 ? '+' : ''}${v}` };
    list.forEach(item => {
      const cTx = cell(item.foreign_tx);
      const cMtx = cell(item.foreign_mtx);
      const cMicro = cell(item.foreign_micro);
      const cDealer = cell(item.dealer_tx);
      const fTxAmtStr = item.foreign_tx_amt != null ? `${item.foreign_tx_amt} 億` : '—';
      const dTxAmtStr = item.dealer_tx_amt != null ? `${item.dealer_tx_amt} 億` : '—';

      rowsHtml += `<tr>
        <td>${item.date}</td>
        <td style="color: ${cTx.color};">${cTx.text}${item.foreign_tx != null ? ' 口' : ''} (${fTxAmtStr})</td>
        <td style="color: ${cMtx.color};">${cMtx.text}${item.foreign_mtx != null ? ' 口' : ''}</td>
        <td style="color: ${cMicro.color};">${cMicro.text}${item.foreign_micro != null ? ' 口' : ''}</td>
        <td style="color: ${cDealer.color};">${cDealer.text}${item.dealer_tx != null ? ' 口' : ''} (${dTxAmtStr})</td>
      </tr>`;
    });

    night5DayContainer.innerHTML = `
      <h4 style="color: var(--primary-accent); font-size: 0.85rem; margin-bottom: 8px;">近 5 日夜盤三大法人交易籌碼歷程矩陣</h4>
      <div style="overflow-x: auto;">
        <table class="matrix-table" style="text-align: center; width: 100%;">
          <thead>
            <tr style="background: #18202d;">
              <th>日期</th>
              <th>外資夜盤台指期 (TX)</th>
              <th>外資夜盤小台 (MTX)</th>
              <th>外資夜盤微台 (Micro)</th>
              <th>自營商夜盤台指期 (TX)</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>
    `;
  }
}

function populateInstitutionalMatrix() {
  if (!gexData) return;

  // Explicit descending date sort: Latest date at top
  const history = ensureDescendingByDate(gexData.institutional_5day_history);
  const digest = gexData.executive_digest || {};

  const digestEl = document.getElementById('executive-digest-content');
  if (digestEl) {
    const spotP = gexData.spot_price || CHART_DEFAULTS.spot_price;
    const cwP = gexData.call_wall_strike || CHART_DEFAULTS.call_wall_strike;
    const pwP = gexData.put_wall_strike || CHART_DEFAULTS.put_wall_strike;
    const zgP = gexData.zero_gamma_level || CHART_DEFAULTS.zero_gamma_level;
    const pcP = gexData.pc_ratio || CHART_DEFAULTS.pc_ratio;
    const zgPEst = !!gexData.zero_gamma_is_estimate;
    const regStr = zgPEst ? '' : (spotP >= zgP ? '正 Gamma 波動度抑制區' : '負 Gamma 避險助跌警示區');

    const defaultFSum = `📈 <strong>期貨籌碼動向 (Futures Audit)</strong>：外資台指期未平倉空單 <code>-85,380 口</code>（單日回補 <code>+1,705 口</code>，約合 <code>+15.6 億 TWD</code> 契約金額），空頭避險賣壓呈現階段性收斂。`;
    const defaultCSum = `💰 <strong>現貨買賣超動向 (Cash Market Audit)</strong>：三大法人現貨合計買賣超 <code>-39.24 億 TWD</code>！其中外資 <code>+0.00 億</code>、投信 <code>-39.84 億</code>、自營商 <code>+0.60 億</code>。`;
    const defaultOSum = `🎯 <strong>選擇權莊家結構 (Options Matrix)</strong>：外資 Call 買權 <code>-2.15 億</code> (-2,744口) 與 Put 賣權 <code>+0.35 億</code> (+946口)。全場 <strong>Call Wall 天花板</strong> 鎖在 <code>${cwP.toLocaleString()} 點</code>，<strong>Put Wall 地板</strong> 固守於 <code>${pwP.toLocaleString()} 點</code>。`;
    const defaultSSum = `📊 <strong>籌碼體質與散戶比率 (Sentiment Audit)</strong>：小台散戶多空比為 <code>+19.97%</code> (淨多單 7,116口)，微台散戶多空比降至 <code>+9.63%</code> (淨多單 7,481口)。全市場 P/C Ratio 站在 <code>${pcP.toFixed(1)}%</code> (🔴 偏多看撐)，莊家下檔支撐鐵板紮實。`;
    const defaultTSum = `🔮 <strong>結算展望與操作指南 (Trading Guide)</strong>：現價 (<code>${spotP.toLocaleString()}</code>) ${zgPEst ? '目前找不到 Zero Gamma 轉折點，不判斷 Gamma 區域' : `處於 Zero Gamma (<code>${zgP.toLocaleString()} 點</code>) 上方之「${regStr}」`}。若指數守穩 <code>${pwP.toLocaleString()} 點</code> Put Wall，做市商對沖買盤護盤持續，拉回尋求支撐；衝高接近 <code>${cwP.toLocaleString()} 點</code> Call Wall 壓力區宜逢高分批停利。`;

    const fSum = highlightDigestText(digest.futures_summary || defaultFSum);
    const cSum = highlightDigestText(digest.cash_summary || defaultCSum);
    const oSum = highlightDigestText(digest.options_structure || defaultOSum);
    const sSum = highlightDigestText(digest.sentiment_audit || defaultSSum);
    const tSum = highlightDigestText(digest.settlement_outlook || defaultTSum);

    digestEl.innerHTML = `
      <div style="background: rgba(10, 14, 23, 0.4); border-radius: 8px; padding: 14px 16px; border: 1px solid rgba(0, 210, 255, 0.15);">
        <p style="margin-bottom: 8px; line-height: 1.7; font-size: 0.86rem;">${fSum}</p>
        <p style="margin-bottom: 8px; line-height: 1.7; font-size: 0.86rem;">${cSum}</p>
        <p style="margin-bottom: 8px; line-height: 1.7; font-size: 0.86rem;">${oSum}</p>
        <p style="margin-bottom: 8px; line-height: 1.7; font-size: 0.86rem;">${sSum}</p>
        <p style="margin-bottom: 0; line-height: 1.7; font-size: 0.86rem;">${tSum}</p>
      </div>
    `;
  }

  // Table 1: 期貨未平倉 5 日歷程
  const t1Body = document.getElementById('futures-5day-body');
  if (t1Body && history.length > 0) {
    let html1 = '';
    // No-snapshot days carry null in every field (see _inst_null_day in
    // fetch_and_calc_vision.py) — render "—" instead of treating null as 0
    // (which would falsely imply "institutions did zero net trading that day").
    const cell = (v) => v == null ? { color: 'var(--text-muted)', text: '—' } : { color: v >= 0 ? 'var(--call-color)' : 'var(--put-color)', text: `${v >= 0 ? '+' : ''}${v.toLocaleString()}` };
    history.forEach(row => {
      const top5 = cell(row.top5_net);
      const top10 = cell(row.top10_net);
      const top5Spec = cell(row.top5_spec_net);
      const top10Spec = cell(row.top10_spec_net);
      const foreignFut = cell(row.foreign_fut_net);
      const trustFutVal = row.trust_fut_net != null ? row.trust_fut_net : row.itrust_fut_net;
      const trustFut = cell(trustFutVal);
      const dealerFut = cell(row.dealer_fut_net);

      const nTop5Str = row.lt_near ? `<span style="font-size: 0.72rem; color: var(--gold-accent); font-weight: bold;">[近 ${row.lt_near.top5_net >= 0 ? '+' : ''}${row.lt_near.top5_net.toLocaleString()}]</span> ` : '';
      const nTop10Str = row.lt_near ? `<span style="font-size: 0.72rem; color: var(--gold-accent); font-weight: bold;">[近 ${row.lt_near.top10_net >= 0 ? '+' : ''}${row.lt_near.top10_net.toLocaleString()}]</span> ` : '';
      const nSpec5Str = row.lt_near ? `<span style="font-size: 0.72rem; color: var(--gold-accent); font-weight: bold;">[近 ${row.lt_near.top5_spec_net >= 0 ? '+' : ''}${row.lt_near.top5_spec_net.toLocaleString()}]</span> ` : '';
      const nSpec10Str = row.lt_near ? `<span style="font-size: 0.72rem; color: var(--gold-accent); font-weight: bold;">[近 ${row.lt_near.top10_spec_net >= 0 ? '+' : ''}${row.lt_near.top10_spec_net.toLocaleString()}]</span> ` : '';

      html1 += `<tr>
        <td>${row.date}</td>
        <td>${nTop5Str}<span style="color: ${top5.color};">${top5.text}</span></td>
        <td>${nTop10Str}<span style="color: ${top10.color};">${top10.text}</span></td>
        <td>${nSpec5Str}<span style="color: ${top5Spec.color};">${top5Spec.text}</span></td>
        <td>${nSpec10Str}<span style="color: ${top10Spec.color};">${top10Spec.text}</span></td>
        <td style="color: ${foreignFut.color};">${foreignFut.text}</td>
        <td style="color: ${trustFut.color};">${trustFut.text}</td>
        <td style="color: ${dealerFut.color};">${dealerFut.text}</td>
      </tr>`;
    });
    t1Body.innerHTML = html1;
  }

  // Table 1.5: 選擇權大額交易人淨部位 5 日歷程
  const t15Body = document.getElementById('opt-large-trader-5day-body');
  if (t15Body && history.length > 0) {
    let html15 = '';
    // Same null-vs-zero convention as Table 1: a no-snapshot day carries null in every
    // opt_lt_* field, rendered as "—" rather than a fabricated 0.
    const cell = (v) => v == null ? { color: 'var(--text-muted)', text: '—' } : { color: v >= 0 ? 'var(--call-color)' : 'var(--put-color)', text: `${v >= 0 ? '+' : ''}${v.toLocaleString()}` };
    const weekTag = (weekObj, field) => {
      if (!weekObj || weekObj[field] == null) return '';
      const v = weekObj[field];
      return `<span style="font-size: 0.72rem; color: var(--gold-accent); font-weight: bold;">[週 ${v >= 0 ? '+' : ''}${v.toLocaleString()}]</span> `;
    };
    history.forEach(row => {
      const cTop5 = cell(row.opt_lt_call_top5_net);
      const cTop10 = cell(row.opt_lt_call_top10_net);
      const pTop5 = cell(row.opt_lt_put_top5_net);
      const pTop10 = cell(row.opt_lt_put_top10_net);

      html15 += `<tr>
        <td>${row.date}</td>
        <td>${weekTag(row.opt_lt_call_week, 'top5_net')}<span style="color: ${cTop5.color};">${cTop5.text}</span></td>
        <td>${weekTag(row.opt_lt_call_week, 'top10_net')}<span style="color: ${cTop10.color};">${cTop10.text}</span></td>
        <td>${weekTag(row.opt_lt_put_week, 'top5_net')}<span style="color: ${pTop5.color};">${pTop5.text}</span></td>
        <td>${weekTag(row.opt_lt_put_week, 'top10_net')}<span style="color: ${pTop10.color};">${pTop10.text}</span></td>
      </tr>`;
    });
    t15Body.innerHTML = html15;
  }

  // Table 2: 現貨與選擇權 5 日歷程
  const t2Body = document.getElementById('cash-options-5day-body');
  if (t2Body && history.length > 0) {
    let html2 = '';
    // No-snapshot days carry null in every field — render "—" instead of treating
    // null as 0 (see same fix applied to Table 1 above).
    const cellAmt = (v, digits) => v == null
      ? { color: 'var(--text-muted)', text: '—', dot: '' }
      : { color: v >= 0 ? 'var(--call-color)' : 'var(--put-color)', text: `${v >= 0 ? '+' : ''}${v.toFixed(digits)} 億`, dot: v >= 0 ? '🔴' : '🟢' };
    history.forEach(row => {
      const foreignStock = cellAmt(row.foreign_stock_net, 1);
      const trustStockVal = row.trust_stock_net != null ? row.trust_stock_net : row.itrust_stock_net;
      const trustStock = cellAmt(trustStockVal, 1);
      const dealerStock = cellAmt(row.dealer_stock_net, 1);

      // Option Call & Put Breakdown
      const fCall = cellAmt(row.foreign_opt_call_net, 2);
      const fPut = cellAmt(row.foreign_opt_put_net, 2);
      const tCall = cellAmt(row.trust_opt_call_net, 2);
      const tPutDigits = row.trust_opt_put_net != null && Math.abs(row.trust_opt_put_net) < 0.01 ? 3 : 2;
      const tPut = cellAmt(row.trust_opt_put_net, tPutDigits);
      const dCall = cellAmt(row.dealer_opt_call_net, 2);
      const dPut = cellAmt(row.dealer_opt_put_net, 2);

      // pc_ratio is only ever populated for a real snapshot (T-0 live fetch, or a
      // persisted day). Falling back to today's gexData.pc_ratio for a no-snapshot
      // past day would misattribute today's P/C ratio to that date — show "—" instead.
      const pcText = row.pc_ratio != null ? `${row.pc_ratio.toFixed(1)}%` : '—';

      html2 += `<tr>
        <td>${row.date}</td>
        <td style="color: ${foreignStock.color}; font-weight: 600;">${foreignStock.text}</td>
        <td style="color: ${trustStock.color}; font-weight: 600;">${trustStock.text}</td>
        <td style="color: ${dealerStock.color}; font-weight: 600;">${dealerStock.text}</td>
        <td style="font-size: 0.81rem; line-height: 1.45; text-align: center;">
          <div>Call: <span style="color: ${fCall.color}; font-weight: 600;">${fCall.text}</span> ${fCall.dot}</div>
          <div>/ Put: <span style="color: ${fPut.color}; font-weight: 600;">${fPut.text}</span> ${fPut.dot}</div>
        </td>
        <td style="font-size: 0.81rem; line-height: 1.45; text-align: center;">
          <div>Call: <span style="color: ${tCall.color}; font-weight: 600;">${tCall.text}</span> ${tCall.dot}</div>
          <div>/ Put: <span style="color: ${tPut.color}; font-weight: 600;">${tPut.text}</span> ${tPut.dot}</div>
        </td>
        <td style="font-size: 0.81rem; line-height: 1.45; text-align: center;">
          <div>Call: <span style="color: ${dCall.color}; font-weight: 600;">${dCall.text}</span> ${dCall.dot}</div>
          <div>/ Put: <span style="color: ${dPut.color}; font-weight: 600;">${dPut.text}</span> ${dPut.dot}</div>
        </td>
        <td style="color: var(--gold-accent); font-weight: 600;">${pcText}</td>
      </tr>`;
    });
    t2Body.innerHTML = html2;
  }
}

function highlightDigestText(text) {
  if (!text) return '';
  return text
    .replace(/(\d{2,3},\d{3}|\d{4,5})\s*點/g, '<span style="color: var(--gold-accent); font-weight: 700;">$1 點</span>')
    .replace(/([\+\-]?\d+\.?\d*\s*億)/g, match => {
      const isPos = !match.startsWith('-');
      return `<span style="color: ${isPos ? 'var(--call-color)' : 'var(--put-color)'}; font-weight: 700;">${match}</span>`;
    })
    .replace(/(正 GEX 護盤區|對沖買盤|買超|雙重加碼|多頭反攻|多單加碼|強勢買超)/g, '<span style="color: var(--call-color); font-weight: 700;">$1</span>')
    .replace(/(負 GEX 追殺賣盤區|負 GEX 區|追殺賣盤|重手加空|下探|賣壓|防範做市商追殺賣盤)/g, '<span style="color: var(--put-color); font-weight: 700;">$1</span>')
    .replace(/(Call Wall|天花板|超長黃色週選柱)/g, '<span style="color: var(--gold-accent); font-weight: 700;">$1</span>')
    .replace(/(Put Wall|超長藍色月選柱|主力波段防守鐵板)/g, '<span style="color: var(--primary-accent); font-weight: 700;">$1</span>')
    .replace(/(Gamma Flip 轉折點|Zero Gamma|轉折點)/g, '<span style="color: var(--primary-accent); font-weight: 700;">$1</span>');
}

function populateAiQuantDigest() {
  const container = document.getElementById('ai-quant-digest-content');
  if (!container || !gexData) return;

  const digest = gexData.ai_ex_dividend_digest || {};

  // Derive current active session numbers — follow the user's selected history session
  // (currentSessionIndex, same as renderGEXChart) instead of always the latest, so the AI
  // narrative text matches whatever session the GEX chart above it is currently showing.
  const sessions = gexData.history_10_sessions || [];
  const activeSess = (sessions.length > 0 && sessions[currentSessionIndex])
    ? sessions[currentSessionIndex]
    : (sessions.length > 0 ? sessions[sessions.length - 1] : gexData);

  const curPrice = activeSess.txf_price || activeSess.spot_price || gexData.night_txf_price || gexData.spot_price || 0;
  const _curZgEst = activeSess.zero_gamma_level ? !!activeSess.zero_gamma_is_estimate : !!gexData.zero_gamma_is_estimate;
  const curZg = _curZgEst ? 0 : (activeSess.zero_gamma_level || gexData.zero_gamma_level || 0);   // 估算值視為沒有（下方 curZg > 0 判斷會略過）
  const curCw = activeSess.call_wall_strike || gexData.call_wall_strike || 0;
  const curPw = activeSess.put_wall_strike || gexData.put_wall_strike || 0;
  const curMp = activeSess.max_pain_strike || gexData.max_pain_strike || 0;

  const gexRegime = curZg <= 0 ? "GEX 區域無法判斷（找不到 Zero Gamma 轉折）" : ((curPrice >= curZg) ? "正 GEX 護盤區" : "負 GEX 追殺賣盤區");
  const gexColor = curZg <= 0 ? "var(--text-muted)" : ((curPrice >= curZg) ? "var(--call-color)" : "var(--put-color)");

  let wallDefenseText = '';
  let wallOutlookText = '';
  if (curPrice < curPw && curPw > 0) {
    wallDefenseText = `⚠️ 現價已跌破 <span style="color: var(--primary-accent); font-weight:700;">${curPw.toLocaleString()} 點 Put Wall 支撐牆</span>，防線失守恐向下回測逼近 Max Pain 大痛點 (<span style="color: #a855f7; font-weight:700;">${curMp.toLocaleString()} 點</span>) 防守，做市商負 Gamma 順風避險追殺加劇。`;
    wallOutlookText = `原波段防守鐵板 <span style="color: var(--primary-accent); font-weight:700;">${curPw.toLocaleString()} 點 Put Wall</span> 已失守；結算前夕宜嚴防磁吸尋求 <span style="color: #a855f7; font-weight:700;">${curMp.toLocaleString()} 點 Max Pain</span> 或反彈回測 Zero Gamma (<span style="color: var(--gold-accent); font-weight:700;">${curZg.toLocaleString(undefined, {minimumFractionDigits:1, maximumFractionDigits:1})} 點</span>) 之劇烈波動。`;
  } else {
    wallDefenseText = `若持續守穩 <span style="color: var(--primary-accent); font-weight:700;">${curPw.toLocaleString()} 點 Put Wall 支撐</span>，莊家對沖護盤力道將維繫常態盤整。`;
    wallOutlookText = `波段防守鐵板位於 <span style="color: var(--primary-accent); font-weight:700;">${curPw.toLocaleString()} 點</span> (Put Wall 避險防守柱)；結算前夕宜注意轉折點 <span style="color: var(--gold-accent); font-weight:700;">${curZg.toLocaleString(undefined, {minimumFractionDigits:1, maximumFractionDigits:1})} 點</span> 之磁吸震盪點位。`;
  }

  const bullet1Text = digest.bullet_1 || ((curPrice > 0 && curZg > 0)
    ? `🎯 <strong>台指大盤 GEX 位階與動態判讀 (<span style="color: var(--gold-accent); font-weight:700;">${curPrice.toLocaleString()} 點</span>)</strong>：台指現價 <span style="color: var(--gold-accent); font-weight:700;">${curPrice.toLocaleString()} 點</span>，對照 Zero Gamma 轉折點 (<span style="color: var(--primary-accent); font-weight:700;">${curZg.toLocaleString(undefined, {minimumFractionDigits:1, maximumFractionDigits:1})} 點</span>)，總 GEX 處於 <span style="color: ${gexColor}; font-weight:700;">${gexRegime}</span>。${wallDefenseText}`
    : '');

  const bullet2Text = digest.bullet_2 || ((curCw > 0 && curPw > 0)
    ? `🧱 <strong>週月選莊家牆與結算位階 (<span style="color: var(--gold-accent); font-weight:700;">${curCw.toLocaleString()} / ${curPw.toLocaleString()}</span>)</strong>：週月選主力天花板集中於 <span style="color: var(--gold-accent); font-weight:700;">${curCw.toLocaleString()} 點</span> (Call Wall 週月選衝高壓力柱)；${wallOutlookText}`
    : '');

  let html = '';
  if (bullet1Text) html += `<p style="margin-bottom: 8px; line-height: 1.7; font-size: 0.88rem;">${highlightDigestText(bullet1Text)}</p>`;
  if (bullet2Text) html += `<p style="margin-bottom: 8px; line-height: 1.7; font-size: 0.88rem;">${highlightDigestText(bullet2Text)}</p>`;
  if (digest.bullet_3) html += `<p style="margin-bottom: 8px; line-height: 1.7; font-size: 0.88rem;">${highlightDigestText(digest.bullet_3)}</p>`;
  if (digest.bullet_4) html += `<p style="margin-bottom: 0; line-height: 1.7; font-size: 0.88rem;">${highlightDigestText(digest.bullet_4)}</p>`;

  container.innerHTML = html;
}

function renderNightSixSpotlight(dataObj) {
  const container = document.getElementById('night-six-spotlight-container');
  if (!container || !dataObj || !dataObj.stock_futures) return;

  const nightItems = dataObj.stock_futures.filter(item => item.has_night);
  if (!nightItems || nightItems.length === 0) {
    container.innerHTML = '';
    return;
  }

  // Sort by market popularity hierarchy: 2330 -> 2330F -> 0050 -> 0050F -> 2303 -> 00679B
  const NIGHT_POPULARITY_ORDER = ['2330', '2330F', '0050', '0050F', '2303', '00679B'];
  nightItems.sort((a, b) => {
    const idxA = NIGHT_POPULARITY_ORDER.indexOf(a.code);
    const idxB = NIGHT_POPULARITY_ORDER.indexOf(b.code);
    const posA = idxA !== -1 ? idxA : 99;
    const posB = idxB !== -1 ? idxB : 99;
    if (posA !== posB) return posA - posB;
    return b.volume - a.volume;
  });

  let cardsHtml = '';
  nightItems.forEach(item => {
    const futPrice = item.fut_price || item.spot_price;
    const basis = item.basis !== undefined ? item.basis : (futPrice - item.spot_price);
    const basisBadge = basis > 0 
      ? `<span class="badge" style="background: rgba(255, 82, 82, 0.2); color: #ff5252;">🔴 +${basis.toFixed(2)} (正價差)</span>`
      : (basis < 0 
        ? `<span class="badge" style="background: rgba(0, 230, 118, 0.2); color: #00e676;">🟢 ${basis.toFixed(2)} (逆價差)</span>`
        : `<span class="badge" style="background: rgba(255, 255, 255, 0.1); color: #aaa;">0.00 (平價差)</span>`);

    const ptsSign = item.point_contrib >= 0 ? '+' : '';
    const ptsStr = item.point_contrib !== undefined && item.point_contrib !== 0 ? `<span style="font-size: 0.72rem; color: var(--gold-accent); font-weight: 600; margin-left: 4px;">(${ptsSign}${item.point_contrib}點貢獻)</span>` : '';

    const pvSignal = item.volume > 5000 
      ? (item.change_pct >= 0 ? '<span class="badge" style="background: rgba(255,82,82,0.15); color: #ff5252; border: 1px solid rgba(255,82,82,0.3);">🔥 價量齊揚 (強勢偏多)</span>' : '<span class="badge" style="background: rgba(0,230,118,0.15); color: #00e676; border: 1px solid rgba(0,230,118,0.3);">⚠️ 帶量拉回 (壓力避險)</span>')
      : '<span class="badge" style="background: rgba(255,255,255,0.06); color: var(--text-muted);">☕ 盤整觀望</span>';

    const top10Tag = item.is_top10_buy 
      ? `<span class="badge" style="background: rgba(255, 215, 0, 0.2); color: var(--gold-accent);">🔥 Top10買超</span>` 
      : (item.is_top10_sell 
        ? `<span class="badge" style="background: rgba(0, 210, 255, 0.2); color: var(--primary-accent);">❄️ Top10賣超</span>` 
        : '');

    const exBadge = item.ex_date && item.ex_date !== '-'
      ? `<span class="badge" style="background: rgba(255, 170, 0, 0.15); color: #ffaa00; border: 1px solid rgba(255, 170, 0, 0.3); font-size: 0.72rem;">📅 ${item.ex_date} (${item.ex_dividend ? '$' + item.ex_dividend : (item.ex_type || '除息')})</span>`
      : '';

    const adrBadge = (item.adr_symbol && item.adr_symbol !== '-')
      ? `<span class="badge" style="background: rgba(0, 210, 255, 0.15); color: #00d2ff; border: 1px solid rgba(0, 210, 255, 0.35); font-weight: 600; font-size: 0.72rem;">🇺🇸 ${item.adr_symbol} ${item.adr_change_pct >= 0 ? '+' : ''}${item.adr_change_pct}% (${item.adr_basis})</span>`
      : '';

    cardsHtml += `
      <div style="background: linear-gradient(135deg, rgba(18, 23, 33, 0.85), rgba(10, 14, 23, 0.95)); border: 1px solid rgba(255, 215, 0, 0.25); border-radius: 12px; padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; box-shadow: 0 4px 16px rgba(0,0,0,0.3); transition: transform 0.2s ease;" onmouseenter="this.style.transform='translateY(-2px)'" onmouseleave="this.style.transform='none'">
        <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid rgba(255,255,255,0.08); padding-bottom: 6px;">
          <div style="display: flex; align-items: center; gap: 6px;">
            <span style="font-weight: 700; color: var(--primary-accent); font-size: 0.95rem;">${item.code}</span>
            <span style="font-weight: 700; color: #fff; font-size: 0.9rem;">${item.name}</span>
            ${top10Tag}
          </div>
          <span style="font-size: 0.75rem; color: var(--gold-accent); background: rgba(255, 215, 0, 0.12); padding: 2px 6px; border-radius: 4px; font-weight: 600;">🌙 交易中</span>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 6px; font-size: 0.8rem;">
          <div><span style="color: var(--text-muted);">現價 (Spot)：</span><strong style="color: #fff;">${item.spot_price.toFixed(2)}</strong></div>
          <div><span style="color: var(--text-muted);">期價 (Fut)：</span><strong style="color: #fff;">${futPrice.toFixed(2)}</strong></div>
        </div>

        <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 4px;">
          <div>${basisBadge}</div>
          <div style="font-weight: 700; color: ${item.change_pct >= 0 ? 'var(--call-color)' : 'var(--put-color)'};">
            ${item.change_pct >= 0 ? '+' : ''}${item.change_pct.toFixed(2)}% ${ptsStr}
          </div>
        </div>

        <div style="display: flex; justify-content: space-between; align-items: center; font-size: 0.78rem; padding-top: 4px; border-top: 1px dashed rgba(255,255,255,0.06);">
          <div><span style="color: var(--text-muted);">成交量：</span><strong style="color: #fff;">${item.volume.toLocaleString()} 口</strong></div>
          <div>${pvSignal}</div>
        </div>

        <div style="display: flex; justify-content: space-between; align-items: center; font-size: 0.75rem; color: var(--text-muted); flex-wrap: wrap; gap: 4px;">
          <div>籌碼: <strong style="color: #fff;">${item.intent_tag || '⚡ 即時量價'}</strong></div>
          ${adrBadge || exBadge}
        </div>
      </div>
    `;
  });

  container.innerHTML = `
    <div style="background: rgba(255, 215, 0, 0.04); border: 1px solid rgba(255, 215, 0, 0.3); border-radius: 14px; padding: 14px 18px; margin-bottom: 16px;">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; flex-wrap: wrap; gap: 8px;">
        <div style="display: flex; align-items: center; gap: 8px;">
          <span style="font-size: 1.1rem;">🌙</span>
          <h4 style="margin: 0; color: var(--gold-accent); font-size: 0.98rem; font-weight: 700;">期交所官方 6 大夜盤開放標的 (Night-Traded Stock & ETF Futures ✕ 美股 ADR 連動)</h4>
          <span style="font-size: 0.72rem; padding: 2px 8px; border-radius: 12px; background: rgba(0, 210, 255, 0.15); color: var(--primary-accent); border: 1px solid var(--primary-accent); font-weight: 600;">夜盤時間：15:00 ~ 次日 05:00</span>
        </div>
        <div style="font-size: 0.75rem; color: var(--text-muted);">⚡ 包含台積期 (TSM ADR)、聯電期、0050期、00679B期等連動</div>
      </div>
      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px;">
        ${cardsHtml}
      </div>
      <div style="text-align: right; margin-top: 10px; font-size: 11px; color: rgba(255, 255, 255, 0.45); font-weight: 600; user-select: none;">© 尋鳥 Bluebird Finder</div>
    </div>
  `;
}

// 2026-10-20：個股現貨報價來自證交所，換日有時間差（10/20 05:09 引擎跑時還是 10/16 的值，畫面卻沒標）。
// 引擎現在為每檔寫入 spot_date；與「籌碼基準日」(chip_base_date) 不同時，在現貨價旁標出資料日期，不假裝是最新。
function spotExpectedDate() {
  const base = gexData && gexData.chip_base_date;
  if (!base) return null;
  // 日盤時段（08:45~15:00）現貨價本來就是「前一交易日收盤」；夜盤時段（15:00~隔日 05:00）應已是當日收盤。
  if (gexData.session_type !== 'DAY') return base;
  const d = new Date(base + 'T00:00:00Z');
  do { d.setUTCDate(d.getUTCDate() - 1); } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);   // 前一個週間日（國定假日不另外處理，最多多標一天）
  return d.toISOString().slice(0, 10);
}
function spotDateTag(item) {
  const exp = spotExpectedDate();
  const d = item && item.spot_date;
  if (!exp || !d || d >= exp) return '';
  return ` <span style="color:#ffb74d;font-size:0.68rem;font-weight:600;" title="證交所現貨報價尚未更新到 ${exp}，這檔顯示的是 ${d} 的收盤">(${d.slice(5)})</span>`;
}
function updateSpotDateNote(list) {
  const tbody = document.getElementById('stock-futures-body');
  const table = tbody && tbody.closest('table');
  if (!table || !table.parentNode) return;
  let n = document.getElementById('stock-spot-date-note');
  if (!n) {
    n = document.createElement('div');
    n.id = 'stock-spot-date-note';
    n.style.cssText = 'color:#ffb74d;font-size:0.78rem;font-weight:600;margin:4px 0 8px;';
    table.parentNode.insertBefore(n, table);
  }
  const stale = (list || []).filter(it => spotDateTag(it));
  if (!stale.length) { n.style.display = 'none'; n.textContent = ''; return; }
  const dates = [...new Set(stale.map(it => it.spot_date))].sort();
  n.textContent = `⚠ ${stale.length} 檔的現貨價是舊資料（${dates.map(x => x.slice(5)).join('、')}），證交所尚未更新到 ${spotExpectedDate().slice(5)}；已在現貨價旁標出日期。`;
  n.style.display = 'block';
}

function populateStockFutures() {
  populateAiQuantDigest();
  try { renderNightSixSpotlight(gexData); } catch (e) { console.error('Night Six Spotlight Error:', e); }
  const tbody = document.getElementById('stock-futures-body');
  if (!tbody || !gexData || !gexData.stock_futures) return;

  const filterCategory = document.getElementById('category-filter-select');
  const filterNight = document.getElementById('filter-night-only');
  const searchInput = document.getElementById('search-stock-input');

  const selectedCat = filterCategory ? filterCategory.value : 'all';
  const nightOnly = filterNight ? filterNight.checked : false;
  const query = searchInput ? searchInput.value.trim().toLowerCase() : '';

  let list = gexData.stock_futures.slice();

  // Filter logic
  if (selectedCat === 'night6') {
    list = list.filter(item => item.has_night);
  } else if (selectedCat === 'it_adopted') {
    list = list.filter(item => item.is_it_adopted || (item.it_adoption_ratio >= 0.5 && item.it_consecutive_buy_days >= 3));
  } else if (selectedCat === 'intent_bull') {
    list = list.filter(item => (item.intent_tag || '').includes('強勢真看多'));
  } else if (selectedCat === 'intent_bear') {
    list = list.filter(item => (item.intent_tag || '').includes('強勢真看空'));
  } else if (selectedCat === 'intent_hedge') {
    list = list.filter(item => (item.intent_tag || '').includes('對沖避險'));
  } else if (selectedCat === 'intent_arb') {
    list = list.filter(item => (item.intent_tag || '').includes('基差套利') || (item.intent_tag || '').includes('套利'));
  } else if (selectedCat === 'intent_neutral') {
    list = list.filter(item => (item.intent_tag || '').includes('觀望分歧'));
  } else if (selectedCat === 'top10' || selectedCat === 'top10_buy') {
    list = list.filter(item => item.is_top10_buy);
    if (!currentSortKey) list.sort((a, b) => (b.top10_net_oi || 0) - (a.top10_net_oi || 0));
  } else if (selectedCat === 'top10_sell') {
    list = list.filter(item => item.is_top10_sell);
    if (!currentSortKey) list.sort((a, b) => (a.top10_net_oi || 0) - (b.top10_net_oi || 0));
  } else if (selectedCat === 'upcoming_ex') {
    list = list.filter(item => item.ex_date && item.ex_date !== '-');
  } else if (selectedCat.startsWith('rank_')) {
    // 排行榜：以期交所官方日盤行情表（STF）的欄位排序，取前 20；欄位缺值（沒有成交、沒有前一日資料）的不列入
    const RANK_KEY = { rank_vol: ['fut_volume', -1], rank_oi: ['fut_oi', -1], rank_oi_up: ['fut_oi_chg', -1],
                       rank_up: ['fut_chg_pct', -1], rank_down: ['fut_chg_pct', 1], rank_amp: ['amplitude_pct', -1] };
    const [rk, dir] = RANK_KEY[selectedCat] || ['fut_volume', -1];
    // 只收期交所股期行情表（STF）有資料的契約（有 fut_oi）；ETF 期貨等不在該表者，成交量欄位不是真實期貨量，不參與排名
    list = list.filter(item => typeof item[rk] === 'number' && isFinite(item[rk]) && typeof item.fut_oi === 'number');
    list.sort((a, b) => dir > 0 ? a[rk] - b[rk] : b[rk] - a[rk]);   // dir=-1：由大到小；dir=1：由小到大（跌幅）
    list = list.slice(0, 20);
  } else if (selectedCat !== 'all') {
    list = list.filter(item => item.category === selectedCat);
  }

  if (nightOnly) {
    list = list.filter(item => item.has_night);
  }

  if (query) {
    list = list.filter(item => item.code.toLowerCase().includes(query) || item.name.toLowerCase().includes(query));
  }

  // Sort logic
  const NIGHT_POPULARITY_ORDER = ['2330', '2330F', '0050', '0050F', '2303', '00679B'];
  const INTENT_SORT_RANK = { '🔥 強勢真看多': 1, '🛡️ 對沖避險': 2, '⚡ 基差套利': 3, '⚖️ 觀望分歧': 4, '❄️ 強勢真看空': 5 };
  const sortKey = currentSortKey || 'volume';
  
  const rankMode = selectedCat.startsWith('rank_') && !userPickedSort;   // 排行榜：維持名次順序，除非使用者點表頭改排序
  if (!rankMode) list.sort((a, b) => {
    if (!currentSortKey && (selectedCat === 'night6' || nightOnly)) {
      const idxA = NIGHT_POPULARITY_ORDER.indexOf(a.code);
      const idxB = NIGHT_POPULARITY_ORDER.indexOf(b.code);
      const posA = idxA !== -1 ? idxA : 99;
      const posB = idxB !== -1 ? idxB : 99;
      if (posA !== posB) return posA - posB;
    }

    if (sortKey === 'intent_tag') {
      const rankA = INTENT_SORT_RANK[a.intent_tag] || 99;
      const rankB = INTENT_SORT_RANK[b.intent_tag] || 99;
      return currentSortOrder === 'asc' ? rankA - rankB : rankB - rankA;
    }

    let valA = a[sortKey];
    let valB = b[sortKey];

    if (sortKey === 'basis') {
      valA = (a.fut_price || a.spot_price) - a.spot_price;
      valB = (b.fut_price || b.spot_price) - b.spot_price;
    }

    // 沒有數值（null／undefined）的列一律排最後，不管升冪降冪
    const missA = valA === undefined || valA === null, missB = valB === undefined || valB === null;
    if (missA || missB) {
      if (missA && missB) return 0;
      return missA ? 1 : -1;
    }

    if (typeof valA === 'string') {
      return currentSortOrder === 'asc' ? valA.localeCompare(valB) : valB.localeCompare(valA);
    }
    return currentSortOrder === 'asc' ? valA - valB : valB - valA;
  });

  // 台股慣例：紅漲綠跌
  const fmtPctCell = (v) => (v === undefined || v === null)
    ? '<span style="color:#666;">—</span>'
    : `<span style="color: ${v > 0 ? 'var(--call-color)' : (v < 0 ? 'var(--put-color)' : '#aaa')}; font-weight: 600;">${v > 0 ? '+' : ''}${v.toFixed(2)}%</span>`;
  const fmtDeltaSub = (d) => (d === undefined || d === null)
    ? ''
    : `<div style="font-size: 0.7rem; color: ${d > 0 ? 'var(--call-color)' : (d < 0 ? 'var(--put-color)' : '#888')};" title="較前一交易日增減">${d > 0 ? '+' : ''}${d.toLocaleString()}</div>`;

  try { updateSpotDateNote(gexData.stock_futures); } catch (e) { console.warn('spot date note', e); }
  let html = '';
  list.forEach(item => {
    const spotPrice = item.spot_price || 0.0;
    const futPrice = item.fut_price || spotPrice;
    const basis = item.basis !== undefined ? item.basis : (futPrice - spotPrice);
    const basisBadge = basis > 0 
      ? `<span class="badge" style="background: rgba(255, 82, 82, 0.2); color: #ff5252;">🔴 +${basis.toFixed(2)} (正價差)</span>`
      : (basis < 0 
        ? `<span class="badge" style="background: rgba(0, 230, 118, 0.2); color: #00e676;">🟢 ${basis.toFixed(2)} (逆價差)</span>`
        : `<span class="badge" style="background: rgba(255, 255, 255, 0.1); color: #aaa;">0.00 (平價差)</span>`);

    const spotVol = (item.spot_volume === undefined || item.spot_volume === null) ? null : item.spot_volume;   // 沒有官方現貨成交量就顯示 —，不用期貨量或假數字頂替
    const spotInstNet = item.spot_inst_net !== undefined ? item.spot_inst_net : (item.foreign_net || 0);
    const futVol = item.fut_volume || item.volume || 0;
    const top10NetOi = item.top10_net_oi !== undefined ? item.top10_net_oi : ((item.foreign_net || 0) + (item.dealer_net || 0));

    // Strategic Intent Badge
    let intentBadgeHtml = '';
    const intentTag = item.intent_tag || '⚖️ 觀望分歧';
    if (intentTag.includes('強勢真看多')) {
      intentBadgeHtml = `<span class="badge" style="background: rgba(255, 77, 79, 0.25); color: #ff4d4f; border: 1px solid rgba(255, 77, 79, 0.45); font-weight: 700; padding: 4px 8px;">🔥 強勢真多</span>`;
    } else if (intentTag.includes('強勢真看空')) {
      intentBadgeHtml = `<span class="badge" style="background: rgba(38, 166, 154, 0.25); color: #26a69a; border: 1px solid rgba(38, 166, 154, 0.45); font-weight: 700; padding: 4px 8px;">❄️ 強勢真空</span>`;
    } else if (intentTag.includes('對沖避險')) {
      intentBadgeHtml = `<span class="badge" style="background: rgba(255, 215, 0, 0.25); color: var(--gold-accent); border: 1px solid rgba(255, 215, 0, 0.45); font-weight: 700; padding: 4px 8px;">🛡️ 對沖避險</span>`;
    } else if (intentTag.includes('基差套利') || intentTag.includes('套利')) {
      intentBadgeHtml = `<span class="badge" style="background: rgba(0, 210, 255, 0.25); color: #00d2ff; border: 1px solid rgba(0, 210, 255, 0.45); font-weight: 700; padding: 4px 8px;">⚡ 基差套利</span>`;
    } else if (intentTag.includes('資料不足')) {
      intentBadgeHtml = `<span class="badge" style="background: rgba(255, 255, 255, 0.04); color: #777; padding: 4px 8px;" title="缺少官方大戶或三大法人資料，不判斷">⚪ 資料不足</span>`;
    } else {
      intentBadgeHtml = `<span class="badge" style="background: rgba(255, 255, 255, 0.08); color: #aaa; padding: 4px 8px;">⚖️ 觀望分歧</span>`;
    }

    const top10Tag = item.is_top10_buy 
      ? `<span class="badge" style="background: rgba(255, 215, 0, 0.15); color: var(--gold-accent); margin-left: 4px;">🔥 Top10多</span>` 
      : (item.is_top10_sell 
        ? `<span class="badge" style="background: rgba(0, 210, 255, 0.15); color: var(--primary-accent); margin-left: 4px;">❄️ Top10空</span>` 
        : '');

    // it_adoption_ratio (投信佔股本比) has no official per-stock source and is always null —
    // only it_consecutive_buy_days (real, from actual T86 history) backs this badge. The
    // "adopted" branch used to interpolate the ratio unconditionally, which was harmless while
    // is_it_adopted was always false (dead branch) but started rendering the literal string
    // "null%" the moment real adoption data made is_it_adopted true for some stocks.
    const itBadgeHtml = item.is_it_adopted
      ? `<span class="badge" style="background: rgba(255, 215, 0, 0.2); color: var(--gold-accent); border: 1px solid rgba(255, 215, 0, 0.4); font-weight: 700;">🚀 投信認養 (連${item.it_consecutive_buy_days}買)</span>`
      : (item.it_consecutive_buy_days >= 3
        ? `<span style="color: #ffaa00; font-size: 0.76rem;">⚡ 連${item.it_consecutive_buy_days}買</span>`
        : `<span style="color: var(--text-muted); font-size: 0.76rem;">—</span>`);

    const exBadge = item.ex_date && item.ex_date !== '-'
      ? `<span class="badge" style="background: rgba(255, 170, 0, 0.15); color: #ffaa00; border: 1px solid rgba(255, 170, 0, 0.3); font-weight: 600;">📅 ${item.ex_date} (${item.ex_dividend ? '$' + item.ex_dividend : (item.ex_type || '除息')})</span>`
      : `<span style="color: #555; font-size: 0.75rem;">—</span>`;

    const spotNetSign = spotInstNet >= 0 ? '+' : '';
    const futNetSign = top10NetOi >= 0 ? '+' : '';

    // Backend (fetch_and_calc_vision.py) always populates these fields (real T86 / TAIFEX
    // large-trader data, or 0 with a *_data_unavailable flag) — there is no legitimate case
    // where they're missing. This used to silently fabricate a proportional split of the
    // aggregate number when a field was absent; removed so a genuinely missing field shows
    // "—" instead of a second layer of made-up data.
    const hasNum = (v) => v !== undefined && v !== null;
    const spotForeign = hasNum(item.spot_foreign) ? item.spot_foreign : null;
    const spotTrust = hasNum(item.spot_trust) ? item.spot_trust : null;
    const spotDealer = hasNum(item.spot_dealer) ? item.spot_dealer : null;
    const spotGov = hasNum(item.spot_gov) ? item.spot_gov : null;

    const top5Net = hasNum(item.top5_net_oi) ? item.top5_net_oi : null;
    const top10Inst = hasNum(item.top10_inst_oi) ? item.top10_inst_oi : null;

    const chip = (v) => hasNum(v) ? { color: v >= 0 ? '#ff7043' : '#26a69a', text: `${v >= 0 ? '+' : ''}${v}` } : { color: '#666', text: '—' };
    const cForeign = chip(spotForeign), cTrust = chip(spotTrust), cDealer = chip(spotDealer), cGov = chip(spotGov);
    const cTop5 = chip(top5Net), cTop10Inst = chip(top10Inst);

    const spotSubChips = `
      <div style="font-size: 0.67rem; margin-top: 3px; display: grid; grid-template-columns: 1fr 1fr; gap: 2px 6px; line-height: 1.25;">
        <span style="color: ${cForeign.color};" title="外資淨買賣張數">外:${cForeign.text}</span>
        <span style="color: ${cTrust.color};" title="投信淨買賣張數">投:${cTrust.text}</span>
        <span style="color: ${cDealer.color};" title="自營商淨買賣張數">自:${cDealer.text}</span>
        <span style="color: ${hasNum(spotGov) && spotGov !== 0 ? '#ffaa00' : '#888'}; font-weight: 600;" title="八大官股行庫（無官方逐股數據來源，恆為不可用）">官:${hasNum(spotGov) ? cGov.text : '—'}</span>
      </div>
    `;

    const futSubChips = `
      <div style="font-size: 0.67rem; margin-top: 3px; display: grid; grid-template-columns: 1fr 1fr; gap: 2px 6px; line-height: 1.25;">
        <span style="color: ${cTop5.color};" title="前五大交易人淨口數">前5:${cTop5.text}</span>
        <span style="color: ${top10NetOi >= 0 ? '#ff7043' : '#26a69a'};" title="前十大交易人淨口數">前10:${top10NetOi >= 0 ? '+' : ''}${top10NetOi}</span>
        <span style="grid-column: 1 / -1; color: ${cTop10Inst.color === '#ff7043' ? '#ffaa00' : '#888'}; font-weight: 600;" title="前10大特定法人淨口數">特法:${cTop10Inst.text}</span>
      </div>
    `;

    html += `<tr>
      <td style="font-weight: 700; color: var(--primary-accent);">${item.code}</td>
      <td><strong>${item.name}</strong> ${top10Tag}</td>
      <td>${intentBadgeHtml}</td>
      <td>${itBadgeHtml}</td>
      <td style="font-weight: 600;">${spotPrice.toFixed(2)}${spotDateTag(item)}</td>
      <td>${spotVol === null ? '<span style="color:#666;">—</span>' : spotVol.toLocaleString()}</td>
      <td>
        <div style="color: ${spotInstNet >= 0 ? 'var(--call-color)' : 'var(--put-color)'}; font-weight: 700;">${spotNetSign}${spotInstNet.toLocaleString()}</div>
        ${spotSubChips}
      </td>
      <td style="font-weight: 600;">${futPrice.toFixed(2)}</td>
      <td>${fmtPctCell(item.fut_chg_pct)}</td>
      <td>${item.amplitude_pct === undefined || item.amplitude_pct === null ? '<span style="color:#666;">—</span>' : item.amplitude_pct.toFixed(2) + '%'}</td>
      <td>${(item.fut_oi === undefined || item.fut_oi === null) && !item.has_night ? '<span style="color:#666;" title="此契約不在期交所股期行情表，沒有可核對的官方成交量">—</span>' : futVol.toLocaleString() + fmtDeltaSub(item.fut_vol_chg)}</td>
      <td>${item.fut_oi === undefined || item.fut_oi === null ? '<span style="color:#666;">—</span>' : item.fut_oi.toLocaleString() + fmtDeltaSub(item.fut_oi_chg)}</td>
      <td>${basisBadge}</td>
      <td>
        <div style="color: ${top10NetOi >= 0 ? 'var(--call-color)' : 'var(--put-color)'}; font-weight: 700;">${futNetSign}${top10NetOi.toLocaleString()}</div>
        ${futSubChips}
      </td>
      <td>${item.has_night ? '<span style="color: var(--gold-accent);">🌙 交易中</span>' : '<span style="color: #666;">日盤</span>'}</td>
      <td>${exBadge}</td>
    </tr>`;
  });

  tbody.innerHTML = html;
}

function isMobileDevice() {
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) || window.innerWidth <= 768;
}

function downloadSingleCard(fileUrl, fileName) {
  const cleanUrl = fileUrl.split('?')[0];
  const downloadUrl = `${cleanUrl}?t=${Date.now()}`;
  
  const link = document.createElement('a');
  link.href = downloadUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    if (link.parentNode) link.parentNode.removeChild(link);
  }, 2000);
}

function downloadAllCards() {
  const t = Date.now();
  const cards = [
    { url: `data/social_card_p1_overview.png?t=${t}`, name: 'Bluebird_Finder_GEX_P1_Overview.png' },
    { url: `data/social_card_p2_gex_profile.png?t=${t}`, name: 'Bluebird_Finder_GEX_P2_Profile.png' },
    { url: `data/social_card_p3_sector_rotation.png?t=${t}`, name: 'Bluebird_Finder_GEX_P3_Sector.png' }
  ];

  const delayMs = isMobileDevice() ? 1200 : 600;
  cards.forEach((card, index) => {
    setTimeout(() => {
      downloadSingleCard(card.url, card.name);
    }, index * delayMs);
  });
}

async function downloadCardsZip() {
  const t = Date.now();
  const cards = [
    { url: `data/social_card_p1_overview.png?t=${t}`, name: 'Bluebird_Finder_GEX_P1_Overview.png' },
    { url: `data/social_card_p2_gex_profile.png?t=${t}`, name: 'Bluebird_Finder_GEX_P2_Profile.png' },
    { url: `data/social_card_p3_sector_rotation.png?t=${t}`, name: 'Bluebird_Finder_GEX_P3_Sector.png' }
  ];

  if (typeof JSZip !== 'undefined') {
    try {
      const zip = new JSZip();
      for (const card of cards) {
        const resp = await fetch(card.url, { cache: 'no-cache' });
        const blob = await resp.blob();
        zip.file(card.name, blob);
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const blobUrl = URL.createObjectURL(zipBlob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = 'Bluebird_Finder_GEX_Social_Cards.zip';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
      return;
    } catch (err) {
      console.warn('Zip creation failed, fallback to sequential download:', err);
    }
  }
  downloadAllCards();
}

function initModals() {
  const downloadBtn = document.getElementById('download-social-card-btn');
  const socialModal = document.getElementById('social-card-modal');
  const closeSocialModalBtn = document.getElementById('close-social-card-modal');
  const downloadAllPngBtn = document.getElementById('download-all-png-btn');
  const downloadZipBtn = document.getElementById('download-zip-btn');
  const downloadCard1Btn = document.getElementById('download-card1-btn');
  const downloadCard2Btn = document.getElementById('download-card2-btn');
  const downloadCard3Btn = document.getElementById('download-card3-btn');

  if (downloadBtn) {
    downloadBtn.onclick = function(e) {
      if (e) e.preventDefault();
      if (socialModal) {
        socialModal.style.display = 'flex';
        const imgs = socialModal.querySelectorAll('img');
        const t = Date.now();
        imgs.forEach(img => {
          if (img.src && img.src.includes('data/social_card')) {
            const baseSrc = img.src.split('?')[0];
            img.src = `${baseSrc}?t=${t}`;
          }
        });
      }
    };
  }

  if (closeSocialModalBtn && socialModal) {
    closeSocialModalBtn.onclick = function() {
      socialModal.style.display = 'none';
    };
  }

  if (socialModal) {
    socialModal.onclick = function(e) {
      if (e.target === socialModal) {
        socialModal.style.display = 'none';
      }
    };
  }

  if (downloadAllPngBtn) downloadAllPngBtn.onclick = () => downloadAllCards();
  if (downloadZipBtn) downloadZipBtn.onclick = () => downloadCardsZip();

  if (downloadCard1Btn) downloadCard1Btn.onclick = () => downloadSingleCard('data/social_card_p1_overview.png', 'Bluebird_Finder_GEX_P1_Overview.png');
  if (downloadCard2Btn) downloadCard2Btn.onclick = () => downloadSingleCard('data/social_card_p2_gex_profile.png', 'Bluebird_Finder_GEX_P2_Profile.png');
  if (downloadCard3Btn) downloadCard3Btn.onclick = () => downloadSingleCard('data/social_card_p3_sector_rotation.png', 'Bluebird_Finder_GEX_P3_Sector.png');

  const eduBtn = document.getElementById('education-btn');
  const eduModal = document.getElementById('education-modal');
  const closeEduBtn = document.getElementById('close-edu-modal');
  const openMaxPainBtn = document.getElementById('open-max-pain-modal-btn');
  const mpBadgeBtn = document.getElementById('stat-mp-topology-badge');

  function openMaxPainTopologyModal() {
    if (eduModal) {
      eduModal.style.display = 'flex';
      const targetSec = document.getElementById('max-pain-topology-section');
      if (targetSec) {
        setTimeout(() => {
          targetSec.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 100);
      }
    }
  }

  if (openMaxPainBtn) openMaxPainBtn.onclick = openMaxPainTopologyModal;
  if (mpBadgeBtn) mpBadgeBtn.onclick = openMaxPainTopologyModal;

  if (eduBtn && eduModal) {
    eduBtn.onclick = function() {
      eduModal.style.display = 'flex';
    };
  }

  if (closeEduBtn && eduModal) {
    closeEduBtn.onclick = function() {
      eduModal.style.display = 'none';
    };
  }

  if (eduModal) {
    eduModal.onclick = function(e) {
      if (e.target === eduModal) {
        eduModal.style.display = 'none';
      }
    };
  }

  const lockBtn = document.getElementById('lock-btn');
  const passcodeModal = document.getElementById('passcode-modal');
  const unlockBtn = document.getElementById('unlock-btn');
  const passcodeInput = document.getElementById('passcode-input');
  const passcodeError = document.getElementById('passcode-error');

  // Check session unlock status on page load
  const isExplicitlyLocked = sessionStorage.getItem('gex_locked') === 'true';
  if (passcodeModal) {
    if (isExplicitlyLocked) {
      passcodeModal.style.display = 'flex';
      if (passcodeInput) setTimeout(() => passcodeInput.focus(), 150);
    } else {
      passcodeModal.style.display = 'none';
      passcodeModal.classList.add('hidden');
    }
  }


  if (unlockBtn && passcodeModal) {
    unlockBtn.onclick = function() {
      const inputEl = document.getElementById('passcode-input');
      const code = (inputEl ? inputEl.value : '').trim().toUpperCase();
      if (code === VALID_PASSCODE) {
        passcodeModal.style.display = 'none';
        passcodeModal.classList.add('hidden');
        if (passcodeError) passcodeError.style.display = 'none';
        sessionStorage.setItem('gex_unlocked', 'true');
        sessionStorage.removeItem('gex_locked');
        localStorage.setItem('gex_unlocked', 'true');
        localStorage.setItem('txo_gex_passcode', VALID_PASSCODE);
        attemptDecrypt(VALID_PASSCODE);
      } else {
        if (passcodeError) passcodeError.style.display = 'block';
        if (inputEl) {
          inputEl.value = '';
          inputEl.focus();
        }
      }
    };
  }

  if (lockBtn && passcodeModal) {
    lockBtn.onclick = function() {
      sessionStorage.setItem('gex_locked', 'true');
      sessionStorage.removeItem('gex_unlocked');
      localStorage.removeItem('gex_unlocked');
      if (passcodeModal) passcodeModal.style.display = 'flex';
      if (passcodeInput) {
        passcodeInput.value = '';
        passcodeInput.focus();
      }
    };
  }

  const taxonomyBtn = document.getElementById('open-taxonomy-btn');
  const taxonomyModal = document.getElementById('taxonomy-modal');
  const closeTaxonomyBtn = document.getElementById('close-taxonomy-modal');

  if (taxonomyBtn && taxonomyModal) {
    taxonomyBtn.onclick = function() {
      taxonomyModal.style.display = 'flex';
    };
  }

  if (closeTaxonomyBtn && taxonomyModal) {
    closeTaxonomyBtn.onclick = function() {
      taxonomyModal.style.display = 'none';
    };
  }

  // Strike Modal
  const openStrikeBtn = document.getElementById('open-strike-modal-btn');
  const strikeModal = document.getElementById('strike-modal');
  const closeStrikeBtn = document.getElementById('close-strike-modal');

  if (openStrikeBtn && strikeModal) {
    openStrikeBtn.onclick = function() {
      strikeModal.style.display = 'flex';
    };
  }
  if (closeStrikeBtn && strikeModal) {
    closeStrikeBtn.onclick = function() {
      strikeModal.style.display = 'none';
    };
  }

  // Sensitivity Modal
  const openSensitivityBtn = document.getElementById('open-sensitivity-modal-btn');
  const sensitivityModal = document.getElementById('sensitivity-modal');
  const closeSensitivityBtn = document.getElementById('close-sensitivity-modal');

  if (openSensitivityBtn && sensitivityModal) {
    openSensitivityBtn.onclick = function() {
      sensitivityModal.style.display = 'flex';
    };
  }
  if (closeSensitivityBtn && sensitivityModal) {
    closeSensitivityBtn.onclick = function() {
      sensitivityModal.style.display = 'none';
    };
  }

  // Intent Guide Modal
  const openIntentBtn = document.getElementById('open-intent-modal-btn');
  const intentModal = document.getElementById('intent-guide-modal');
  const closeIntentBtn = document.getElementById('close-intent-modal');

  if (openIntentBtn && intentModal) {
    openIntentBtn.onclick = function() {
      intentModal.style.display = 'flex';
    };
  }
  if (closeIntentBtn && intentModal) {
    closeIntentBtn.onclick = function() {
      intentModal.style.display = 'none';
    };
  }
  if (intentModal) {
    intentModal.onclick = function(e) {
      if (e.target === intentModal) {
        intentModal.style.display = 'none';
      }
    };
  }

  // Start 3-Tier Fallback Live Price Tick Polling
  initLiveTickPolling();
}

let lastLivePrice = null;

function initLiveTickPolling() {
  // Listen for storage events (same-origin tab communication)
  window.addEventListener('storage', (e) => {
    if (e.key === 'GEX_LIVE_TICK' && e.newValue) {
      try {
        const data = JSON.parse(e.newValue);
        if (data && data.price > 0) handleLiveTick(data);
      } catch(err){}
    }
  });

  setInterval(async () => {
    updateMarketTradingStatus();
    // 1. Priority: Check local storage cache (from TV Bookmarklet)
    try {
      const cachedStr = localStorage.getItem('GEX_LIVE_TICK');
      if (cachedStr) {
        const cached = JSON.parse(cachedStr);
        if (cached && cached.price > 0 && (Date.now() - (cached.time || cached.timestamp || 0) < 15000)) {
          handleLiveTick(cached);
          if (cached.provider === 'TRADINGVIEW') return; // High priority override
        }
      }
    } catch(err){}

    // 2. Try Local Python Gateway (Fubon WS / TV Bridge). Aborted after 1s rather than left to
    // the browser's own timeout — an https page fetching http://localhost can sit pending
    // (not reject) under Chrome's Private Network Access permission prompt/preflight instead of
    // failing fast, which would otherwise stall every tier below this one behind an `await`
    // that may never settle.
    try {
      const localController = new AbortController();
      const localTimeout = setTimeout(() => localController.abort(), 1000);
      const res = await fetch(`${GATEWAY_BASE}/api/live_tick`, { signal: localController.signal });
      clearTimeout(localTimeout);
      if (res.ok) {
        const data = await res.json();
        if (data && data.price > 0) {
          handleLiveTick(data);
          return;
        }
        // 新版閘道（不再送假價）回 {txf, taiex, otc} 各自一包，沒有頂層 price；
        // 舊程式只認頂層 price，導致台指期即時價進不來、Zero Gamma 盤中推算整個停擺。
        if (data && (data.txf || data.taiex || data.otc)) {
          const prov = (data.txf && data.txf.provider) || data.active_provider || 'OFFICIAL';
          const tick = (ticker, q, name) => handleLiveTick({
            ticker, price: q.price, change: q.change, pct: q.pct, changeTrusted: true,
            provider: prov === 'FUBON' ? 'FUBON' : 'TAIFEX_MIS',
            provider_name: name, timestamp: Date.now(), time: Date.now()
          });
          if (data.taiex && data.taiex.price > 0) tick('IX0001', data.taiex, data.provider_name || '本機閘道');
          if (data.otc && data.otc.price > 0) tick('IX0043', data.otc, data.provider_name || '本機閘道');
          if (data.txf && data.txf.price > 0) { tick('TXF1!', data.txf, data.provider_name || '本機閘道'); return; }
        }
      }
    } catch (e) {
      // Local server not running, or blocked/timed out — fall through to the next tier
    }

    // 2.5 Try Cloudflare Worker Cloud Relay (24/7 Global HTTPS Relay)
    try {
      const cfUrl = window.CF_WORKER_URL || 'https://txo-gex-relay.bluebird-finder-tw.workers.dev/';
      const cfRes = await fetch(cfUrl);
      if (cfRes.ok) {
        const cfData = await cfRes.json();
        if (cfData && cfData.price > 0 && (Date.now() - (cfData.timestamp || cfData.time || 0) < 45000)) {
          handleLiveTick(cfData);
          return;
        }
      }
    } catch(err){}

    // 3. Fallback to TAIFEX MIS Live API (Night Session MarketType '1', Day Session MarketType '0')
    try {
      const nowDt = new Date();
      const nowH = taipeiClock().h;
      const nowM = taipeiClock().m;
      const isNightSession = (nowH >= 15 || nowH < 8 || (nowH === 8 && nowM < 45));
      const mType = isNightSession ? '1' : '0';
      
      const taifexRes = await fetch('https://mis.taifex.com.tw/futures/api/getQuoteList', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ MarketType: mType, SymbolType: 'F' })
      });

      if (taifexRes.ok) {
        const misData = await taifexRes.json();
        const quoteList = (misData.RtData && misData.RtData.QuoteList) ? misData.RtData.QuoteList : [];
        const txItems = quoteList.filter(q => q.SymbolID && /^TXF[A-Z]\d-[FM]$/.test(q.SymbolID) && q.CLastPrice && parseFloat(q.CLastPrice) > 0);
        if (txItems.length > 0) {
          const livePrice = parseFloat(txItems[0].CLastPrice);
          if (!isNaN(livePrice) && livePrice > 0) {
            handleLiveTick({
              ticker: 'TXF',
              price: livePrice,
              provider: 'TAIFEX_MIS',
              provider_name: isNightSession ? '🌐 期交所 MIS 夜盤行情' : '🌐 期交所 MIS 日盤行情'
            });
            return;
          }
        }
      }
    } catch(err) {}

    // 3.5 Global Fallback: Yahoo Finance Index (^TWII) (Ultra-fast CORS-friendly HTTPS feed)
    try {
      const yRes = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/%5ETWII');
      if (yRes.ok) {
        const yData = await yRes.json();
        const price = yData?.chart?.result?.[0]?.meta?.regularMarketPrice;
        if (price && price > 0) {
          const nowDt = new Date();
          const nowH = taipeiClock().h;
          const nowM = taipeiClock().m;
          const isNightSession = (nowH >= 15 || nowH < 8 || (nowH === 8 && nowM < 45));
          handleLiveTick({
            ticker: 'IX0001',
            price: price,
            provider: 'TAIFEX_MIS',
            provider_name: isNightSession ? '🌐 雅虎全球/期交所 夜盤行情' : '🌐 證交所/雅虎 日盤即時行情'
          });
          return;
        }
      }
    } catch(err) {}

    // 4. Last Fallback: TWSE OpenAPI Snapshot
    try {
      const openApiRes = await fetch('https://openapi.twse.com.tw/v1/exchangeReport/MI_INDEX');
      if (openApiRes.ok) {
        const list = await openApiRes.json();
        if (list && list.length > 0) {
          const tseObj = list.find(x => x['指數'] && x['指數'].includes('加權'));
          if (tseObj && tseObj['收盤指數']) {
            const spotVal = parseFloat(tseObj['收盤指數'].replace(/,/g, ''));
            if (!isNaN(spotVal) && spotVal > 0) {
              handleLiveTick({
                ticker: 'IX0001',
                price: spotVal,
                provider: 'TAIFEX_MIS',
                provider_name: '🌐 證交所 MIS 日盤快照'
              });
              return;
            }
          }
        }
      }
    } catch(err) {}

  }, 2000);
}

// 即時漲跌幅：來源有給 change/pct 才更新，避免卡片仍顯示上一盤的舊漲跌（曾顯示 +284 而實際 -1,740）。
function setLiveChangeText(elId, data) {
  const el = document.getElementById(elId);
  // 只信本機閘道（證交所 MIS 官方昨收）給的漲跌；雲端中繼站的 Yahoo 備援昨收是錯的
  // （2026-10-15 實測：顯示 -1371.43，官方 -1655.96），寧可保留舊字也不顯示錯的。
  if (!el || !data.changeTrusted || typeof data.change !== 'number' || typeof data.pct !== 'number') return;
  const sign = data.change >= 0 ? '+' : '';
  el.innerText = `${sign}${data.change.toFixed(2)} (${sign}${data.pct.toFixed(2)}%)`;
  el.style.color = data.change > 0 ? 'var(--call-color)' : (data.change < 0 ? 'var(--put-color)' : 'var(--text-muted)');
}

function handleLiveTick(data) {
  const freshnessText = document.getElementById('freshness-text');
  const feedDot = document.getElementById('live-feed-dot');
  const feedText = document.getElementById('live-feed-text');
  const feedPill = document.getElementById('live-feed-pill');

  if (feedText && data.provider_name) {
    feedText.dataset.hasLiveSocket = 'true';
    feedText.innerText = data.provider_name;
    if (data.provider === 'FUBON') {
      if (feedDot) { feedDot.style.background = '#00e676'; feedDot.style.boxShadow = '0 0 8px #00e676'; }
      if (feedPill) { feedPill.style.borderColor = 'rgba(0, 230, 118, 0.4)'; feedPill.style.background = 'rgba(0, 230, 118, 0.08)'; }
    } else if (data.provider === 'TRADINGVIEW') {
      if (feedDot) { feedDot.style.background = '#ffd700'; feedDot.style.boxShadow = '0 0 8px #ffd700'; }
      if (feedPill) { feedPill.style.borderColor = 'rgba(255, 215, 0, 0.4)'; feedPill.style.background = 'rgba(255, 215, 0, 0.08)'; }
    } else if (data.provider === 'TAIFEX_MIS') {
      if (feedDot) { feedDot.style.background = '#00d2ff'; feedDot.style.boxShadow = '0 0 8px #00d2ff'; }
      if (feedPill) { feedPill.style.borderColor = 'rgba(0, 210, 255, 0.4)'; feedPill.style.background = 'rgba(0, 210, 255, 0.08)'; }
    } else {
      if (feedDot) { feedDot.style.background = '#a855f7'; feedDot.style.boxShadow = '0 0 8px #a855f7'; }
      if (feedPill) { feedPill.style.borderColor = 'rgba(168, 85, 247, 0.4)'; feedPill.style.background = 'rgba(168, 85, 247, 0.08)'; }
    }
  }

  if (freshnessText && data.provider_name) {
    freshnessText.innerText = `實時同步`;
  }

  if (!data || !data.price || data.price <= 0) return;

  // Route tick by ticker symbol
  if (data.ticker === 'IX0001') {
    const spotEl = document.getElementById('stat-spot');
    if (spotEl) spotEl.innerText = data.price.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
    if (gexData) gexData.spot_price = data.price;
    setLiveChangeText('stat-spot-sub', data);
    return;
  }

  if (data.ticker === 'IX0043') {
    const twoEl = document.getElementById('stat-two-price');
    if (twoEl) twoEl.innerText = data.price.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
    if (gexData) gexData.two_price = data.price;
    setLiveChangeText('stat-otc-sub', data);
    return;
  }

  // Futures Ticks (TXF1!) -> Update Futures Dual Session Cards & Zero Gamma Recalculation
  const nowDt = new Date();
  const nowH = taipeiClock().h;
  const nowM = taipeiClock().m;
  const isNightSession = (nowH >= 15 || nowH < 8 || (nowH === 8 && nowM < 45));
  const isMarketClosed = (
    (nowH >= 5 && (nowH < 8 || (nowH === 8 && nowM < 45))) || 
    (nowH === 13 && nowM >= 45) || (nowH === 14)
  );
  const targetEl = document.getElementById(isNightSession ? 'stat-txf-night' : 'stat-txf-day');
  // 週末休市（週六 05:00 起～週一 08:45 前）：最後一筆報價是週五夜盤收盤，不可寫進日盤那格（週六白天會被當日盤時段）
  const clkNow = taipeiClock();
  const minsNow = clkNow.h * 60 + clkNow.m;
  const isWeekendClosedTick = (clkNow.dow === 6 && minsNow >= 5 * 60) || clkNow.dow === 0 || (clkNow.dow === 1 && minsNow < 8 * 60 + 45);

    if (targetEl && !isWeekendClosedTick) {
      const formattedPrice = data.price.toLocaleString();
      if (targetEl.innerText !== formattedPrice) {
        targetEl.innerText = formattedPrice;

        // Add visual flash animation
        targetEl.classList.remove('live-tick-flash-up', 'live-tick-flash-down');
        void targetEl.offsetWidth; // Trigger reflow
        if (lastLivePrice !== null) {
          if (data.price > lastLivePrice) {
            targetEl.classList.add('live-tick-flash-up');
          } else if (data.price < lastLivePrice) {
            targetEl.classList.add('live-tick-flash-down');
          }
        }
        lastLivePrice = data.price;
      }
    }

    // 1. Recalculate and update txf shift display
    const dayEl = document.getElementById('stat-txf-day');
    const nightEl = document.getElementById('stat-txf-night');
    const shiftEl = document.getElementById('stat-txf-shift');
    if (dayEl && nightEl && shiftEl) {
      const dayP = parseFloat(dayEl.innerText.replace(/,/g, ''));
      const nightP = parseFloat(nightEl.innerText.replace(/,/g, ''));
      if (!isNaN(dayP) && !isNaN(nightP)) {
        const diff = Math.round(nightP - dayP);
        const sign = diff >= 0 ? '+' : '';
        shiftEl.innerText = `(${sign}${diff} 點)`;
        shiftEl.style.color = diff >= 0 ? 'var(--call-color)' : 'var(--put-color)';
      }
    }

    // 2. Real-Time Dynamic Zero Gamma Shift Recalculation (ONLY during active live trading hours)
    if (gexData) {
      if (!isMarketClosed) {
        if (gexData._base_zero_gamma === undefined) {
          gexData._base_zero_gamma = gexData.zero_gamma_level;
        }
        if (gexData._base_gex_plus_flip === undefined) {
          gexData._base_gex_plus_flip = gexData.gex_plus_flip;
        }
        const baseTxf = isNightSession ? (gexData.night_txf_price || gexData.txf_price) : (gexData.day_txf_price || gexData.txf_price);
        const baseZg = isNightSession ? (gexData._base_zero_gamma) : (gexData.session_shift?.day_zero_gamma || gexData._base_zero_gamma);
        const baseGp = isNightSession ? (gexData._base_gex_plus_flip) : (gexData.session_shift?.day_gex_plus_flip || gexData._base_gex_plus_flip);
        const dayZg = gexData.session_shift?.day_zero_gamma || CHART_DEFAULTS.zero_gamma_level;
        
        const priceDelta = data.price - baseTxf;
        const liveZg = Math.round((baseZg + priceDelta * 0.62) * 10) / 10;
        const liveGp = Math.round((baseGp + priceDelta * 0.62) * 10) / 10;
        
        gexData.spot_price = data.price;
        // 2026-12-07：引擎找不到轉折時的退算值（*_is_estimate）不隨價格平移、不顯示
        const liveZgEst = !!gexData.zero_gamma_is_estimate;
        if (!liveZgEst) gexData.zero_gamma_level = liveZg;
        if (!gexData.gex_plus_flip_is_estimate) gexData.gex_plus_flip = liveGp;
        
        const elZgNight = document.getElementById('stat-zg-night');
        if (elZgNight && !liveZgEst) elZgNight.innerText = liveZg.toLocaleString(undefined, {minimumFractionDigits: 1, maximumFractionDigits: 1});
        
        const elZgShift = document.getElementById('stat-zg-shift');
        if (elZgShift && !liveZgEst) {
          const shiftVal = liveZg - dayZg;
          const sign = shiftVal >= 0 ? '+' : '';
          elZgShift.innerText = `(${sign}${shiftVal.toFixed(1)} 點)`;
        }

        // 3. Synchronize Latest Session in 10-Session History Array ONLY IF Session is LIVE
        const sessions = gexData.history_10_sessions || gexData.history_6_sessions;
        if (sessions && sessions.length > 0) {
          const latestSess = sessions[sessions.length - 1];
          const isLive = latestSess && (
            (latestSess.label && latestSess.label.includes('Live')) || 
            (latestSess.full_name && latestSess.full_name.includes('Live'))
          );
          if (isLive) {
            latestSess.spot_price = data.price;
            if (data.is_futures !== false) {
              latestSess.txf_price = data.price;
            }
            if (!latestSess.zero_gamma_is_estimate) latestSess.zero_gamma_level = liveZg;
            if (!latestSess.gex_plus_flip_is_estimate) latestSess.gex_plus_flip = liveGp;
          }
        }

        // 4. Trigger Table 2 Re-render so Image 2 Live Row jumps in real-time
        try {
          populateKeyMetrics5Day();
        } catch (e) {}

        // 5. Trigger Left GEX Chart Re-render so Image 1 Spot Line & Zero Gamma update in real-time
        try {
          renderGEXChart();
        } catch (e) {}

        // 6. Update Microstructure Express Digest in real-time
        try {
          updateMicrostructureExpress(data.price);
        } catch (e) {}
      }
    }
}

function updateMicrostructureExpress(livePrice = null) {
  const expressContentEl = document.getElementById('microstructure-express-content');
  const badgeEl = document.getElementById('express-regime-badge');
  if (!expressContentEl || !gexData) return;

  const sessions = gexData.history_10_sessions || gexData.history_6_sessions;
  const activeSession = (sessions && sessions.length > 0) ? sessions[sessions.length - 1] : null;

  // 1. Current active price (livePrice > activeSession TXF > gexData night_txf_price > activeSession spot > gexData TXF/Spot)
  let currentP = livePrice;
  if (!currentP || currentP <= 0) {
    if (activeSession && activeSession.txf_price && activeSession.txf_price > 0) {
      currentP = activeSession.txf_price;
    } else if (gexData.night_txf_price && gexData.night_txf_price > 0) {
      currentP = gexData.night_txf_price;
    } else if (activeSession && activeSession.spot_price && activeSession.spot_price > 0) {
      currentP = activeSession.spot_price;
    } else {
      currentP = gexData.txf_price || gexData.spot_price || CHART_DEFAULTS.spot_price;
    }
  }

  // 2. Active Zero Gamma, Call Wall, Put Wall, Max Pain
  const zg = (activeSession && activeSession.zero_gamma_level !== undefined)
    ? activeSession.zero_gamma_level
    : (gexData.zero_gamma_level || CHART_DEFAULTS.zero_gamma_level);

  const cw = (activeSession && activeSession.call_wall_strike !== undefined)
    ? activeSession.call_wall_strike
    : (gexData.call_wall_strike || CHART_DEFAULTS.call_wall_strike);

  const pw = (activeSession && activeSession.put_wall_strike !== undefined)
    ? activeSession.put_wall_strike
    : (gexData.put_wall_strike || CHART_DEFAULTS.put_wall_strike);

  const mp = (activeSession && activeSession.max_pain_strike !== undefined)
    ? activeSession.max_pain_strike
    : (gexData.max_pain_strike || CHART_DEFAULTS.max_pain_strike);

  const isPosGamma = currentP >= zg;
  const flipDist = (Math.abs(currentP - zg)).toFixed(1);
  // 引擎找不到 Zero Gamma 轉折時 zg 是「現價−150」退算值（永遠低於現價 → 會誤判成正 Gamma），改成不判斷
  const zgEstMicro = (activeSession && activeSession.zero_gamma_level !== undefined) ? !!activeSession.zero_gamma_is_estimate : !!gexData.zero_gamma_is_estimate;

  if (badgeEl) {
    if (zgEstMicro) {
      badgeEl.innerText = '⚪ Gamma 區域無法判斷';
      badgeEl.style.background = 'rgba(139, 149, 165, 0.15)';
      badgeEl.style.color = 'var(--text-muted)';
      badgeEl.style.border = '1px solid rgba(139, 149, 165, 0.3)';
    } else if (isPosGamma) {
      badgeEl.innerText = '🔴 正 Gamma 區 (護盤中)';
      badgeEl.style.background = 'rgba(255, 82, 82, 0.15)';
      badgeEl.style.color = 'var(--call-color)';
      badgeEl.style.border = '1px solid rgba(255, 82, 82, 0.3)';
    } else {
      badgeEl.innerText = '🟢 負 Gamma 區 (避險追殺)';
      badgeEl.style.background = 'rgba(0, 230, 118, 0.15)';
      badgeEl.style.color = 'var(--put-color)';
      badgeEl.style.border = '1px solid rgba(0, 230, 118, 0.3)';
    }
  }

  let regimeHtml = '';
  if (zgEstMicro) {
    regimeHtml = '⚪ <strong>Gamma 區域無法判斷</strong> — 目前選擇權結構找不到 Zero Gamma 轉折點，請改看 Call Wall、Put Wall 與 Max Pain。';
  } else if (isPosGamma) {
    regimeHtml = `🔴 <strong>正 Gamma 波動度抑制區 (平穩護盤)</strong> — <span style="color: var(--call-color); font-weight: 600;">🛡️ 標的物價格 (${currentP.toLocaleString()}) 高於 Zero Gamma 轉折點 (${zg.toLocaleString()})</span>，做市商採逆風低買高賣對沖，盤勢傾向區域震盪與回測看撐。`;
  } else {
    regimeHtml = `🟢 <strong>負 Gamma 波動度放大區 (避險引爆)</strong> — <span style="color: var(--put-color); font-weight: 700;">⚠️ 警告！標的物價格 (${currentP.toLocaleString()}) 已跌破 Zero Gamma 轉折點 (${zg.toLocaleString()})</span>，做市商順風追跌殺跌，盤中波動度恐劇烈飆升！`;
  }

  let proximityHtml = '';
  if (zgEstMicro) {
    proximityHtml = '📏 <strong>轉折距離位移</strong>：目前找不到 Gamma 轉折點，不計算距離。';
  } else if (flipDist < 100) {
    proximityHtml = `⚡ <strong>轉折臨界告急</strong>：價格距離 Gamma 轉折點 (<span style="color: var(--primary-accent); font-weight:700;">${zg.toLocaleString()} 點</span>) 僅 <span style="color: var(--gold-accent); font-weight:700;">${flipDist} 點</span>，處於變盤臨界邊緣。`;
  } else {
    proximityHtml = `📏 <strong>轉折距離位移</strong>：價格距 Gamma 轉折點 (<span style="color: var(--primary-accent); font-weight:700;">${zg.toLocaleString()} 點</span>) 相差 <span style="color: var(--gold-accent); font-weight:700;">${flipDist} 點</span>。`;
  }

  let cwHtml = '';
  if (currentP >= cw) {
    cwHtml = `🚀 <strong>Call Wall 已突破</strong>：現價 (<span style="color: var(--call-color); font-weight:700;">${currentP.toLocaleString()}</span>) 已突破天花板 <span style="color: var(--gold-accent); font-weight:700;">${cw.toLocaleString()} 點</span>，引爆伽瑪擠壓 (Gamma Squeeze) 強勢軋空！`;
  } else {
    cwHtml = `🛑 <strong>Call Wall 賣壓牆</strong>：天花板位於 <span style="color: var(--gold-accent); font-weight: 700;">${cw.toLocaleString()} 點</span> (距現價 ${(cw - currentP).toFixed(0)} 點)。`;
  }

  let pwHtml = '';
  if (currentP <= pw) {
    const mpDist = (currentP - mp).toFixed(0);
    const mpText = mpDist >= 0 ? `距 Max Pain 大痛點 ${mpDist} 點` : `已跌破 Max Pain ${Math.abs(mpDist)} 點`;
    pwHtml = `💥 <strong>Put Wall 已跌破 (地板失守)</strong>：現價 (<span style="color: var(--put-color); font-weight:700;">${currentP.toLocaleString()}</span>) 跌破 Put Wall 支撐牆 (<span style="color: var(--primary-accent); font-weight:700;">${pw.toLocaleString()} 點</span>) ${(pw - currentP).toFixed(0)} 點，防線失守，行情向下回測逼近 Max Pain 大痛點位位移區 (<span style="color: #a855f7; font-weight:700;">${mp.toLocaleString()} 點</span>，${mpText})！`;
  } else {
    pwHtml = `🛡️ <strong>Put Wall 支撐牆</strong>：地板位於 <span style="color: var(--primary-accent); font-weight: 700;">${pw.toLocaleString()} 點</span> (距現價 ${(currentP - pw).toFixed(0)} 點)。`;
  }

  const vixInfo = gexData.vix_info || { taifex_vix: 26.09, regime_tag: '🔴 極度恐慌 (Extreme Panic)', strategy_advice: '恐慌爆發，賣方防守，買方關注轉折' };
  const vixExpressHtml = `⚡ <strong>VIX 恐慌動態警報</strong>：台指 VIX <span style="color: ${vixInfo.regime_color || '#ff5252'}; font-weight:700;">${vixInfo.taifex_vix}</span> (<span style="color: ${vixInfo.regime_color || '#ff5252'}; font-weight:600;">${vixInfo.regime_tag}</span>) — ${vixInfo.strategy_advice || '做市商避險對沖中'}。`;

  expressContentEl.innerHTML = `
    <p style="margin-bottom: 8px; line-height: 1.7; font-size: 0.88rem;">${regimeHtml}</p>
    <p style="margin-bottom: 8px; line-height: 1.7; font-size: 0.88rem;">${proximityHtml}</p>
    <p style="margin-bottom: 8px; line-height: 1.7; font-size: 0.88rem;">${vixExpressHtml}</p>
    <p style="margin-bottom: 0; line-height: 1.7; font-size: 0.88rem;">${cwHtml} &nbsp; ${pwHtml}</p>
  `;
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initModals);
} else {
  initModals();
}

function renderSectorCapitalFlow() {
  const container = document.getElementById('sector-capital-flow-container');
  if (!container || !gexData || !gexData.sector_capital_rotation) return;

  const data = gexData.sector_capital_rotation;
  const sectors = data.sectors || [];

  let html = `
    <div style="background: rgba(15, 23, 42, 0.75); border: 1px solid var(--panel-border); border-radius: 12px; padding: 14px 18px; box-shadow: 0 4px 20px rgba(0,0,0,0.25);">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; border-bottom: 1px dashed rgba(255,255,255,0.12); padding-bottom: 8px;">
        <span style="font-weight: 700; font-size: 0.92rem; color: var(--gold-accent); display: flex; align-items: center; gap: 8px;">
          <span>${data.title || '📊 證交所 33 大產業權重歸納 4 大核心板塊資金輪動'}</span>
        </span>
        <span style="font-size: 0.75rem; color: var(--text-muted);">🕒 即時資料: ${data.last_updated || ''}</span>
      </div>
      
      <!-- Multi-segment visual bar -->
      <div style="height: 14px; border-radius: 7px; overflow: hidden; display: flex; background: #0f172a; margin-bottom: 12px; border: 1px solid rgba(255,255,255,0.1);">
  `;

  sectors.forEach(s => {
    html += `<div style="width: ${s.share_pct}%; background: ${s.color}; height: 100%; transition: width 0.5s ease;" title="${s.name}: ${s.share_pct}% (${s.status})"></div>`;
  });

  html += `</div>
      <!-- Sector details grid -->
      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px;">
  `;

  sectors.forEach(s => {
    html += `
      <div style="background: rgba(30, 41, 59, 0.6); padding: 10px 12px; border-radius: 8px; border-left: 4px solid ${s.color}; font-size: 0.82rem;">
        <div style="display: flex; justify-content: space-between; font-weight: 700; color: #f8fafc; margin-bottom: 4px;">
          <span>${s.name}</span>
          <span style="color: ${s.color}; font-weight: 700;">${s.share_pct}% <span style="font-size: 0.75rem;">(${s.change_pct})</span></span>
        </div>
        <div style="display: flex; justify-content: space-between; font-size: 0.75rem; color: var(--text-muted);">
          <span>${s.status}</span>
          <span style="color: #cbd5e1;">🎯 ${(s.top_stocks || []).join('、')}</span>
        </div>
      </div>
    `;
  });

  html += `</div>
      <div style="text-align: right; margin-top: 8px; font-size: 11px; color: rgba(255, 255, 255, 0.4); font-weight: 600; user-select: none;">© 尋鳥 Bluebird Finder</div>
    </div>`;
  container.innerHTML = html;
}

let macroTimerInterval = null;

function renderMacroEventsRadar(dataObj) {
  const panel = document.getElementById('macro-events-radar-panel');
  if (!panel || !dataObj || !dataObj.macro_events_radar) return;

  const radarData = dataObj.macro_events_radar;
  const primary = radarData.primary_event;
  const list = radarData.upcoming_list || [];

  if (macroTimerInterval) {
    clearInterval(macroTimerInterval);
  }

  function updateCountdown() {
    const now = Date.now();
    const target = primary.target_epoch;
    const diff = target - now;

    const timerEl = document.getElementById('macro-primary-timer');
    const badgeEl = document.getElementById('macro-primary-regime');
    const borderEl = document.getElementById('macro-events-radar-panel');

    if (diff <= 0) {
      if (timerEl) timerEl.innerHTML = `<span style="color: var(--call-color); font-weight: 700;">🔥 事件正在進行 / 數據發布完成</span>`;
      if (badgeEl) badgeEl.className = 'badge';
      return;
    }

    const days = Math.floor(diff / (1000 * 60 * 60 * 24));
    const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
    const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
    const seconds = Math.floor((diff % (1000 * 60)) / 1000);

    const daysStr = days > 0 ? `${days}天 ` : '';
    const hoursStr = String(hours).padStart(2, '0');
    const minsStr = String(minutes).padStart(2, '0');
    const secsStr = String(seconds).padStart(2, '0');

    if (timerEl) {
      timerEl.innerHTML = `<span style="font-family: 'Outfit', monospace; font-size: 1.22rem; font-weight: 700; color: var(--gold-accent); letter-spacing: 0.5px;">⏱️ ${daysStr}${hoursStr}時 ${minsStr}分 ${secsStr}秒</span>`;
    }

    // Dynamic Risk Window Styling tailored per event
    const totalMins = diff / (1000 * 60);
    const totalHours = diff / (1000 * 60 * 60);

    const critMins = primary.critical_lead_mins || 120;
    const warnHours = primary.warning_lead_hours || 24;

    if (totalMins <= critMins) {
      if (badgeEl) {
        badgeEl.innerHTML = `🚨 衝擊告急風暴圈 (< ${critMins >= 60 ? (critMins/60).toFixed(1) + '小時' : critMins + '分鐘'})`;
        badgeEl.style.background = 'rgba(255, 82, 82, 0.25)';
        badgeEl.style.color = '#ff5252';
        badgeEl.style.border = '1px solid #ff5252';
      }
      if (borderEl) {
        borderEl.style.border = '2px solid #ff5252';
        borderEl.style.boxShadow = '0 0 20px rgba(255, 82, 82, 0.4)';
      }
    } else if (totalHours <= warnHours) {
      if (badgeEl) {
        badgeEl.innerHTML = `🟡 變盤前夕警戒期 (< ${warnHours}小時)`;
        badgeEl.style.background = 'rgba(255, 170, 0, 0.2)';
        badgeEl.style.color = '#ffaa00';
        badgeEl.style.border = '1px solid #ffaa00';
      }
      if (borderEl) {
        borderEl.style.border = '1px solid var(--gold-accent)';
        borderEl.style.boxShadow = '0 4px 20px rgba(255, 215, 0, 0.2)';
      }
    } else {
      if (badgeEl) {
        badgeEl.innerHTML = `🟢 平穩觀察緩衝期 (> ${warnHours}小時)`;
        badgeEl.style.background = 'rgba(0, 230, 118, 0.15)';
        badgeEl.style.color = '#00e676';
        badgeEl.style.border = '1px solid #00e676';
      }
      if (borderEl) {
        borderEl.style.border = '1px solid rgba(255, 215, 0, 0.3)';
        borderEl.style.boxShadow = '0 4px 20px rgba(0,0,0,0.25)';
      }
    }
  }

  let upcomingCardsHtml = '';
  list.forEach((ev) => {
    const isPrimary = (ev.id === primary.id);
    const borderStyle = isPrimary ? 'border: 1px solid var(--gold-accent); background: rgba(255,215,0,0.06);' : 'border: 1px solid rgba(255,255,255,0.08); background: rgba(15,23,42,0.6);';
    const typeBadge = ev.pattern_type === 'POINT_TIME' 
      ? '<span class="badge" style="background: rgba(255,82,82,0.15); color: #ff5252; font-size: 0.68rem;">定點數據</span>'
      : '<span class="badge" style="background: rgba(255,215,0,0.15); color: var(--gold-accent); font-size: 0.68rem;">視窗洗盤</span>';

    upcomingCardsHtml += `
      <div style="${borderStyle} padding: 10px 12px; border-radius: 8px; font-size: 0.8rem; display: flex; flex-direction: column; gap: 4px;">
        <div style="display: flex; justify-content: space-between; align-items: center;">
          <strong style="color: #fff;">${ev.name}</strong>
          ${typeBadge}
        </div>
        <div style="display: flex; justify-content: space-between; font-size: 0.75rem; margin-top: 2px;">
          <span style="color: var(--gold-accent); font-weight: 600;">📅 ${ev.date_display}</span>
          <span>${ev.impact_label}</span>
        </div>
      </div>
    `;
  });

  const headerTag = primary.pattern_type === 'POINT_TIME' ? '🚨 [重大數據預警]' : '🚨 [關鍵日曆預警]';
  const advicePrefix = primary.pattern_type === 'POINT_TIME' 
    ? `<strong style="color: #ff5252;">${headerTag}</strong> ${primary.date_display} 發布 <strong>${primary.name}</strong> ➔ `
    : `<strong style="color: var(--gold-accent);">${headerTag}</strong> <strong>${primary.name}</strong> ➔ `;

  panel.innerHTML = `
    <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px dashed rgba(255,255,255,0.12); padding-bottom: 10px; margin-bottom: 12px; flex-wrap: wrap; gap: 8px;">
      <div style="display: flex; align-items: center; gap: 10px;">
        <span style="font-size: 1.2rem;">🚨</span>
        <div>
          <h3 style="margin: 0; font-size: 1.02rem; color: var(--gold-accent); font-weight: 700; display: flex; align-items: center; gap: 8px;">
            <span>國際重大總經事件、富台/MSCI 與結算日 實時避險防護雷達</span>
          </h3>
          <div style="font-size: 0.75rem; color: var(--text-muted); margin-top: 2px;">雙型態對齊：定點數據防範發布前流動性抽離 | 結算日防範尾盤爆量擺盪</div>
        </div>
      </div>
      <div id="macro-primary-regime" class="badge" style="font-weight: 700; font-size: 0.8rem; padding: 4px 10px; border-radius: 6px;">
        🟢 平穩觀察緩衝期
      </div>
    </div>

    <!-- Primary Countdown Spotlight Box -->
    <div style="background: linear-gradient(135deg, rgba(255, 215, 0, 0.08), rgba(0, 210, 255, 0.04)); border: 1px solid var(--gold-accent); border-radius: 12px; padding: 12px 16px; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px;">
      <div style="flex: 1; min-width: 260px;">
        <div style="font-size: 0.78rem; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 4px;">🎯 下一重磅關鍵催化劑 (${primary.pattern_type === 'POINT_TIME' ? '定點數據型' : '視窗洗盤型'})</div>
        <div style="font-size: 1.1rem; font-weight: 700; color: #fff; margin-bottom: 4px;">${primary.name}</div>
        <div style="font-size: 0.82rem; color: var(--gold-accent); display: flex; align-items: center; gap: 8px;">
          <span>📅 事件發布時間：<strong>${primary.date_display}</strong></span>
          <span class="badge" style="background: rgba(255,82,82,0.15); color: #ff5252; border: 1px solid rgba(255,82,82,0.3);">${primary.impact_label}</span>
        </div>
      </div>

      <div id="macro-primary-timer" style="background: rgba(10, 14, 23, 0.8); border: 1px solid rgba(255, 215, 0, 0.3); border-radius: 10px; padding: 10px 18px; text-align: center; min-width: 220px;">
        <!-- Timer updated by JS -->
      </div>
    </div>

    <!-- GEX Guidance -->
    <div style="font-size: 0.84rem; color: var(--text-main); background: rgba(0, 210, 255, 0.03); padding: 10px 14px; border-radius: 10px; margin-bottom: 14px; border-left: 4px solid var(--gold-accent); line-height: 1.5;">
      ${advicePrefix} ${primary.gex_advice}
    </div>

    <!-- 📅 圖 2: 近期重要財經事件與影響等級日曆 (Macro Economic Events Calendar) -->
    <div style="border-top: 1px dashed rgba(255,255,255,0.12); padding-top: 10px;">
      <div style="font-size: 0.85rem; font-weight: 700; color: var(--gold-accent); margin-bottom: 8px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px;">
        <span style="display: flex; align-items: center; gap: 6px;">
          <span>📅 近期重要財經事件與市場影響等級日曆 (Macro Economic Calendar)</span>
        </span>
        <span style="font-size: 0.72rem; color: var(--text-muted); font-weight: normal;">即時串接國際央行與總經公布日程</span>
      </div>
      <div style="overflow-x: auto;">
        <table style="width: 100%; border-collapse: collapse; font-size: 0.78rem; text-align: left; background: rgba(0,0,0,0.25); border-radius: 8px; overflow: hidden; border: 1px solid rgba(255,255,255,0.08);">
          <thead>
            <tr style="background: rgba(255,255,255,0.06); color: var(--text-main);">
              <th style="padding: 7px 12px; border-bottom: 1px solid rgba(255,255,255,0.1); width: 14%;">日期</th>
              <th style="padding: 7px 12px; border-bottom: 1px solid rgba(255,255,255,0.1); width: 30%;">事件</th>
              <th style="padding: 7px 12px; border-bottom: 1px solid rgba(255,255,255,0.1); width: 44%;">市場關注點</th>
              <th style="padding: 7px 12px; border-bottom: 1px solid rgba(255,255,255,0.1); width: 12%; text-align: center;">影響等級</th>
            </tr>
          </thead>
          <tbody>
            ${(radarData.macro_events_calendar || []).map(item => `
              <tr style="border-bottom: 1px solid rgba(255,255,255,0.05);">
                <td style="padding: 7px 12px; font-weight: 700; color: var(--gold-accent);">${item.date}</td>
                <td style="padding: 7px 12px; font-weight: 600; color: #fff;">${item.event}</td>
                <td style="padding: 7px 12px; color: var(--text-muted);">${item.focus}</td>
                <td style="padding: 7px 12px; text-align: center;">
                  <span class="badge" style="background: ${item.impact_color}25; color: ${item.impact_color}; border: 1px solid ${item.impact_color}60; font-weight: 700; padding: 2px 8px;">${item.impact}</span>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  updateCountdown();
  macroTimerInterval = setInterval(updateCountdown, 1000);
}


