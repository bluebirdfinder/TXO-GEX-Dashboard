# -*- coding: utf-8 -*-
"""
TXO-GEX-Dashboard v50.9 — Multi-Source Live Price Gateway Server
Handles real-time streaming for TXF (台指期), TAIEX (加權指數), and OTC (櫃買指數).

Providers:
  Priority 1: Fubon Neo API SDK (Authenticated via .env credentials)
  Priority 2: Official TAIFEX / TWSE MIS API
"""

import os
import sys
import json
import time
import threading
import urllib.request
import ssl
import datetime
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

# Ensure project root is in sys.path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import re
from scripts.api_guard import Breaker, notify as api_notify
from scripts.mis_session import mis_market_type, mis_quote_is_stale, session_is_open, parse_mis_ticks

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass

PORT = int(os.environ.get('TXO_GATEWAY_PORT', '8000'))
SSL_CTX = ssl.create_default_context()
# Certificate chain + hostname verification ON; only Python 3.13's strict X.509 flag is relaxed (TWSE/TPEx certs lack a Subject Key Identifier).
SSL_CTX.verify_flags &= ~ssl.VERIFY_X509_STRICT

class LivePriceState:
    def __init__(self):
        # No stand-in prices: an index appears here only after a real quote arrived (AGENTS.md redline #6).
        self.indices = {}
        # Macro quotes (Yahoo, fetched server-side so the browser needs no CORS proxy): {"dxy": 101.03, "us10y": 5.18, "cl": 92.2, "vix": ...}
        self.macro = {}
        self.macro_ts = 0.0
        self.active_provider = "NONE"  # set by update_index() from the source that actually delivered a quote
        self.last_update = time.time()

    def update_index(self, key, price, change=0.0, pct=0.0, provider="FUBON", extra=None):
        # A fresh Fubon quote must not be overwritten every 3 s by the public-source fallback (the on-screen price used to flip
        # between the two sources, and the source label with it). The fallback only fills in when Fubon has been silent for 10 s.
        cur = self.indices.get(key)
        if str(provider).upper() != "FUBON" and cur and str(cur.get("provider")).upper() == "FUBON" and (time.time() - cur.get("ts", 0)) < 10:
            return
        if price > 0:
            self.indices[key] = {
                "price": float(price),
                "change": float(change),
                "pct": float(pct),
                "provider": provider,
                "ts": time.time()
            }
            if extra:   # 本盤別開高低等（有才放，沒有就不出現這些欄位）
                self.indices[key].update({k: v for k, v in extra.items() if v is not None})
            self.active_provider = "FUBON" if str(provider).upper() == "FUBON" else "OFFICIAL"
            self.last_update = time.time()

state = LivePriceState()

MACRO_TICKERS = {"dxy": "DX-Y.NYB", "us10y": "%5ETNX", "cl": "CL=F", "gc": "GC=F", "vix": "%5EVIX", "vvix": "%5EVVIX"}


# ---- 休市不查（2026-12-08 使用者指定）：休市、收盤、假日不排程查詢也不訂閱；每個休市段只補抓一次收盤值；連續失敗就暫停並通知 ----
CATCHUP_DELAY_SEC = 120     # 收盤後等 2 分鐘讓收盤價定案，再補抓那一次
CATCHUP_TRIES = 3           # 補抓最多試幾次（使用者指定 3～5 次）
CATCHUP_RETRY_SEC = 60


def tw_quote_window(now_ts=None):
    """期交所交易時段（含假日表），台北時間。"""
    from scripts.fubon_api_provider import FubonAPIProvider
    return FubonAPIProvider._in_taifex_trading_window(time.time() if now_ts is None else now_ts)


def global_weekend(now_ts=None):
    """台北時間週六 06:00 到週一 06:00：美股、期貨、匯市都休市。"""
    t = time.time() if now_ts is None else now_ts
    d = datetime.datetime.fromtimestamp(t, tz=datetime.timezone(datetime.timedelta(hours=8)))
    return (d.weekday() == 5 and d.hour >= 6) or d.weekday() == 6 or (d.weekday() == 0 and d.hour < 6)


class SessionGate:
    """開盤中一律放行。休市段只做一次性補抓：成功就停；失敗每隔 60 秒再試，最多 CATCHUP_TRIES 次，仍失敗就報錯通知。
    呼叫端每次放行後要用 result(成功與否) 回報。"""

    def __init__(self, is_open, name):
        self.is_open, self.name = is_open, name
        self.closed_since, self.done, self.seen_open, self.tries, self.last_try = None, False, False, 0, 0.0

    def __call__(self):
        now = time.time()
        if self.is_open(now):
            self.closed_since, self.done, self.seen_open, self.tries = None, False, True, 0
            return True
        if self.closed_since is None:   # 啟動就在休市段 → 馬上補；開盤轉休市 → 等收盤價定案
            self.closed_since = now if self.seen_open else now - CATCHUP_DELAY_SEC
        if self.done or now - self.closed_since < CATCHUP_DELAY_SEC or now - self.last_try < CATCHUP_RETRY_SEC:
            return False
        self.last_try = now
        self.tries += 1
        return True

    def result(self, success):
        if self.closed_since is None or self.done:
            return
        if success:
            self.done = True
        elif self.tries >= CATCHUP_TRIES:
            self.done = True
            api_notify(f"{self.name} 休市補抓連續失敗 {self.tries} 次，已停止到下次開盤，請查原因")


def macro_polling_worker(interval=30):
    """Real DXY / US10Y / CL / GC / VIX / VVIX from Yahoo every `interval` seconds (Fubon Neo has TAIFEX products only). If a
    fetch fails the key is simply absent and the room keeps showing the cloud-built snapshot (fallback)."""
    gate = SessionGate(lambda t: not global_weekend(t), "Yahoo 國際行情")
    brk = Breaker("Yahoo 國際行情", max_fail=10)
    while True:
        if not brk.allow() or not gate():
            time.sleep(interval)
            continue
        got = {}
        for key, tk in MACRO_TICKERS.items():
            try:
                req = urllib.request.Request(f"https://query1.finance.yahoo.com/v8/finance/chart/{tk}?interval=1d&range=1d",
                                             headers={"User-Agent": "Mozilla/5.0"})
                with urllib.request.urlopen(req, context=SSL_CTX, timeout=8) as r:
                    meta = json.loads(r.read().decode("utf-8"))["chart"]["result"][0]["meta"]
                price = meta.get("regularMarketPrice")
                if isinstance(price, (int, float)) and price > 0:
                    got[key] = float(price)
            except Exception as e:  # noqa: BLE001
                print(f"[Macro] {key} fetch failed: {e}")
        brk.ok() if got else brk.fail()
        gate.result(bool(got))
        if got:
            state.macro = {**state.macro, **got}
            state.macro_ts = time.time()
        time.sleep(interval)


def _tw_open_days():
    import re
    try:
        path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "tw_holidays.json")
        hol = set(re.findall(r"20\d\d-\d\d-\d\d", open(path, encoding="utf-8-sig").read()))
    except Exception:
        hol = set()
    return lambda d: d.weekday() < 5 and d.isoformat() not in hol


def watchdog_worker():
    """Keeps the Fubon connection healthy without a manual restart:
    - a fresh login shortly before each session (08:30 and 14:55) and once at start-up of the night session;
    - if a session is open (day 08:45-13:45, night 15:00-05:00 of a trading day) and no quote arrived for 120 s,
      log in again (at most once per 5 minutes)."""
    import datetime
    is_td = _tw_open_days()
    last_relogin, done_today = 0.0, set()
    while True:
        time.sleep(20)
        try:
            from scripts.fubon_api_provider import fubon_provider
            if not fubon_provider.is_active:
                continue
            now = datetime.datetime.now()
            hm = now.hour * 60 + now.minute
            today, yday = now.date(), now.date() - datetime.timedelta(days=1)
            day_open = is_td(today) and (8 * 60 + 45) <= hm <= (13 * 60 + 45)
            night_open = (now.hour >= 15 and is_td(today)) or (now.hour < 5 and is_td(yday))
            for tag, at in (("pre-day", 8 * 60 + 43), ("pre-night", 14 * 60 + 58)):
                key = (today, tag)
                if hm >= at and hm < at + 5 and key not in done_today and is_td(today):
                    done_today.add(key)
                    print(f"[Watchdog] scheduled {tag} re-login")
                    fubon_provider.relogin(); last_relogin = time.time()
            stale = time.time() - state.last_update
            if (day_open or night_open) and stale > 120 and time.time() - last_relogin > 300:
                print(f"[Watchdog] no quote for {int(stale)}s during an open session -> re-login")
                fubon_provider.relogin(); last_relogin = time.time()
        except Exception as e:  # noqa: BLE001
            print(f"[Watchdog] error: {e}")


def fubon_worker():
    """ Priority 1: Fubon Neo API Worker Thread """
    try:
        from scripts.fubon_api_provider import fubon_provider, load_local_env
        load_local_env()
        if fubon_provider.is_active:
            print("[Gateway] Fubon Neo API Worker Connected & Active!")
            state.active_provider = "FUBON"
            gate = SessionGate(tw_quote_window, "富邦現價")
            brk = Breaker("富邦現價查詢", max_fail=30, pause_sec=300)   # 每秒一次，30 次≈半分鐘
            while True:
                if not brk.allow() or not gate():
                    time.sleep(1.0)
                    continue
                quotes = fubon_provider.get_live_quotes()
                gate.result(bool(quotes and quotes.get('txf_price')))
                if quotes and quotes.get('txf_price'):
                    brk.ok()
                elif tw_quote_window():
                    brk.fail("開盤中拿不到台指期報價")
                # Publish only what Fubon really returned. (This used to fall back to 47207.0 / +252 / +0.54 — a stale
                # made-up quote presented as a live Fubon tick whenever the quote call came back empty.)
                if quotes and quotes.get('txf_price'):
                    state.update_index('txf', quotes['txf_price'], quotes.get('change') or 0.0, quotes.get('pct') or 0.0, provider="FUBON",
                                       extra={'open': quotes.get('open'), 'high': quotes.get('high'), 'low': quotes.get('low')})
                for key, src in (('taiex', 'spot'), ('otc', 'otc')):
                    if quotes and quotes.get(src + '_price') and quotes.get(src + '_change') is not None:
                        state.update_index(key, quotes[src + '_price'], quotes[src + '_change'], quotes[src + '_pct'], provider="FUBON")
                time.sleep(1.0)
    except Exception as e:
        print(f"[Gateway] Fubon Worker notice: {e}")

def fubon_books_worker():
    """
    Priority 1: Fubon Books (五檔委託簿) WebSocket Worker Thread.
    Waits for the REST-based fubon_worker() above to bring the SDK active, then subscribes once to every
    Fubon alias the room's CVD pane can show (TXF1!/MXF1!/TMF1! — see CVD_SYMBOL_ALIAS; MTX and TMF share
    TMF1!). Was TXF-only until 2026-09-30, which silently starved MXF/MTX/TMF's tick-rule side detection
    (get_cvd_series() falls back to "same side as the previous trade" without a books snapshot — degraded,
    not wrong, but not what the room's four-symbol CVD claims). Actual message handling happens on the
    SDK's own background thread (see FubonAPIProvider._handle_books_message); this loop just keeps the
    process alive and re-subscribes if the provider flips to active later than us.
    """
    try:
        from scripts.fubon_api_provider import fubon_provider, load_local_env
        load_local_env()
        subscribed = False
        while True:
            if not tw_quote_window():
                time.sleep(5.0)
                continue   # 休市不訂閱
            if fubon_provider.is_active and not subscribed:
                symbols = sorted(set(fubon_provider.CVD_SYMBOL_ALIAS.values()))
                ok = fubon_provider.start_books_stream(symbols)
                if ok:
                    print(f"[Gateway] Fubon Books Worker subscribed to {symbols} (五檔).")
                    subscribed = True
            elif subscribed:
                fubon_provider.sync_session_subscriptions()  # 日盤/夜盤切換時改用對應的訂閱模式（夜盤需 afterHours）
            time.sleep(5.0)
    except Exception as e:
        print(f"[Gateway] Fubon Books Worker notice: {e}")

def fubon_trades_worker():
    """
    Priority 1: Fubon Trades (逐筆成交) WebSocket Worker Thread.
    Same pattern as fubon_books_worker() — subscribes to every CVD-eligible alias once the SDK is
    active (was TXF-only, see fubon_books_worker()'s docstring), then the SDK's own background
    thread handles incoming messages.
    """
    try:
        from scripts.fubon_api_provider import fubon_provider, load_local_env
        load_local_env()
        subscribed = False
        while True:
            if not tw_quote_window():
                time.sleep(5.0)
                continue   # 休市不訂閱
            if fubon_provider.is_active and not subscribed:
                symbols = sorted(set(fubon_provider.CVD_SYMBOL_ALIAS.values()))
                ok = fubon_provider.start_trades_stream(symbols)
                if ok:
                    print(f"[Gateway] Fubon Trades Worker subscribed to {symbols} (逐筆成交).")
                    subscribed = True
            elif subscribed:
                fubon_provider.sync_session_subscriptions()  # 日盤/夜盤切換時改用對應的訂閱模式（夜盤需 afterHours）
            time.sleep(5.0)
    except Exception as e:
        print(f"[Gateway] Fubon Trades Worker notice: {e}")

# ---- 本盤別已過去的 1 分 K（期交所 MIS getChartData1M，官方即時資料；不造、不補）----
# 2026-10-20：富邦分 K 排程一天只抓兩次（05:30、14:00），盤中主圖缺本盤別已過去的部分。前端載入時向這裡要，合併進 K 線快取。
_SB_FRONT = {}   # (商品, 'M'|'F') -> (取得時間, MIS 代號)；近月代號 10 分鐘更新一次
_SB_CACHE = {}   # (商品, 'M'|'F') -> (取得時間, 結果)；3 秒內重複請求直接回快取，不多打期交所
_SB_SYMBOLS = ('TXF', 'MXF')   # MIS 有的：台指期、小型台指；微台（TMF）MIS 清單沒有


def _mis_post_json(path, payload, timeout=6):
    req = urllib.request.Request("https://mis.taifex.com.tw/futures/api/" + path, data=json.dumps(payload).encode('utf-8'),
                                 headers={'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'})
    with urllib.request.urlopen(req, context=SSL_CTX, timeout=timeout) as resp:
        return json.loads(resp.read().decode('utf-8'))


def get_session_bars(symbol, now=None):
    """回傳 dict：{symbol, session('N'夜盤/'D'日盤/'closed'), bars:[1 分 K...]}；出錯回 {error}。"""
    sym = str(symbol or 'TXF').upper()
    if sym not in _SB_SYMBOLS:
        return {"error": "unsupported symbol", "supported": list(_SB_SYMBOLS)}
    now = now or datetime.datetime.now()
    if not session_is_open(now) or not tw_quote_window(now.timestamp()):
        return {"symbol": sym, "session": "closed", "bars": []}
    mt = mis_market_type(now)
    suffix = 'M' if mt == '1' else 'F'
    key = (sym, suffix)
    hit = _SB_CACHE.get(key)
    if hit and time.time() - hit[0] < 3:
        return hit[1]
    try:
        fid = _SB_FRONT.get(key)
        if not fid or time.time() - fid[0] > 600:
            ql = _mis_post_json('getQuoteList', {'MarketType': mt, 'SymbolType': 'F'}).get('RtData', {}).get('QuoteList', [])
            ids = [q.get('SymbolID', '') for q in ql if re.match(r'^' + sym + r'[A-Z]\d-' + suffix + r'$', q.get('SymbolID', ''))]
            if not ids:
                return {"error": "no front-month contract in MIS list"}
            fid = (time.time(), ids[0])   # 期交所清單由近月排起
            _SB_FRONT[key] = fid
        d = _mis_post_json('getChartData1M', {'SymbolID': fid[1]}).get('RtData', {})
        bars = parse_mis_ticks(d.get('Ticks'), now)
        res = {"symbol": sym, "mis_symbol": fid[1], "session": "N" if mt == '1' else "D", "bars": bars,
               "source": "TAIFEX MIS getChartData1M", "ts": time.time()}
        _SB_CACHE[key] = (time.time(), res)
        return res
    except Exception as e:
        return {"error": f"MIS unavailable: {type(e).__name__}"}


def fubon_fresh(*keys, max_age=10):
    """這些報價 10 秒內是否由富邦供應。是的話就不用打交易所 MIS。"""
    return all((state.indices.get(k) or {}).get("provider") == "FUBON" and time.time() - state.indices[k]["ts"] < max_age for k in keys)


def mis_polling_worker():
    """ 備援：期交所／證交所 MIS。只有富邦沒在供應該報價時才查（2026-12-08 使用者指定）。"""
    from scripts.fubon_api_provider import FubonAPIProvider
    gate = SessionGate(tw_quote_window, "期交所 MIS")
    brk = Breaker("期交所 MIS", max_fail=20, pause_sec=300)
    spot_gate = SessionGate(FubonAPIProvider._stock_market_open, "證交所 MIS")   # 現貨用股市時段，夜盤不查
    spot_brk = Breaker("證交所 MIS", max_fail=20, pause_sec=300)
    while True:
        want = brk.allow() and gate()
        if want and fubon_fresh("txf"):
            gate.result(True)
        elif want:
            try:
                # Poll TAIFEX MIS for TXF
                # 場次判斷與富邦共用同一套規則（含週末＝週五夜盤），原本只看鐘點，週六上午會查到週五日盤收盤。2026-10-17
                now_dt = datetime.datetime.now()
                market_type = mis_market_type(now_dt)
                url = "https://mis.taifex.com.tw/futures/api/getQuoteList"
                payload = json.dumps({'MarketType': market_type, 'SymbolType': 'F'}).encode('utf-8')
                headers = {
                    'Content-Type': 'application/json',
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
                }
                req = urllib.request.Request(url, data=payload, headers=headers)
                with urllib.request.urlopen(req, context=SSL_CTX, timeout=5) as resp:
                    res = json.loads(resp.read().decode('utf-8'))
                    brk.ok()
                    gate.result(True)
                    q_list = res.get('RtData', {}).get('QuoteList', [])
                    # Futures contracts only (day '-F', night '-M'), nearest month first as TAIFEX lists them. The old filter
                    # startswith('TX') also matched 'TXF-S' (臺指現貨, the SPOT index), which comes first in the day list, so the
                    # spot index was published as the TXF futures price (and its previous close as the reference).
                    tx_items = [q for q in q_list
                                if q.get('SymbolID', '').startswith('TXF') and q.get('SymbolID', '').endswith(('-F', '-M')) and q.get('CLastPrice')]
                    if tx_items:
                        main_tx = tx_items[0]
                        last_p = float(main_tx.get('CLastPrice', 0))
                        ref_p = float(main_tx.get('CRefPrice', last_p) or last_p)
                        # 開盤中報價時間太舊（例如抓到昨天收盤）就不發布；休市時發的是最近一個場次的收盤價。
                        if last_p > 0 and not mis_quote_is_stale(now_dt, main_tx.get('CTime')):
                            chg = round(last_p - ref_p, 2)
                            pct = round((chg / ref_p * 100), 2) if ref_p > 0 else 0.0
                            state.update_index('txf', last_p, chg, pct, provider="TAIFEX_MIS")
            except Exception as e:
                brk.fail(type(e).__name__)
                gate.result(False)

        # TAIEX & OTC from the official TWSE MIS (z = last trade, y = previous close).
        # The old source (Yahoo ^TWII `previousClose`) returned the close of TWO days ago (47,632 instead of the official
        # 47,940.13), so the TAIEX change was overstated by ~300 points (+721 / +1.51% shown, +413 / +0.86% real). 2026-10-01.
        want = spot_brk.allow() and spot_gate()
        if want and fubon_fresh("taiex", "otc"):
            spot_gate.result(True)
        elif want:
            try:
                url_t = "https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=tse_t00.tw%7Cotc_o00.tw&json=1&delay=0"
                req_t = urllib.request.Request(url_t, headers={'User-Agent': 'Mozilla/5.0', 'Referer': 'https://mis.twse.com.tw/stock/index.jsp'})
                with urllib.request.urlopen(req_t, context=SSL_CTX, timeout=5) as resp:
                    res = json.loads(resp.read().decode('utf-8'))
                spot_brk.ok()
                spot_gate.result(True)
                for it in res.get('msgArray', []):
                    key = {'t00': 'taiex', 'o00': 'otc'}.get(it.get('c'))
                    try:
                        last_p = float(it.get('z'))
                        ref_p = float(it.get('y'))
                    except (TypeError, ValueError):
                        continue   # z is '-' before the first trade of the day: no quote, nothing invented
                    if key and last_p > 0 and ref_p > 0:
                        chg = round(last_p - ref_p, 2)
                        state.update_index(key, last_p, chg, round(chg / ref_p * 100, 2), provider="TWSE_MIS")
            except Exception as e:
                spot_brk.fail(type(e).__name__)
                spot_gate.result(False)

        time.sleep(3.0)

_LOOPBACK_HOSTS = ('localhost', '127.0.0.1', '[::1]', '')


def host_request_allowed(host_header, ts_login=None, allowed_hosts=None, allowed_logins=None):
    """Who may talk to this gateway (default: only requests addressed to the loopback name/IP — unchanged behaviour).

    TXO_ALLOWED_HOSTS  comma list of extra hostnames, e.g. "mypc.tail1234.ts.net" or ".ts.net" (leading dot = suffix match).
    TXO_ALLOWED_TS_LOGINS  comma list of Tailscale logins (emails). When set, a request to a NON-loopback host must carry a
                       `Tailscale-User-Login` header (added by `tailscale serve`) that is in the list.
    The gateway itself still only listens on 127.0.0.1; a reverse proxy running on this PC (tailscale serve / cloudflared)
    is what makes it reachable, so nothing here opens a port to the network."""
    host = (host_header or '').split(':')[0].lower()
    if host in _LOOPBACK_HOSTS:
        return True
    if allowed_hosts is None:
        allowed_hosts = [h.strip().lower() for h in os.environ.get('TXO_ALLOWED_HOSTS', '').split(',') if h.strip()]
    if allowed_logins is None:
        allowed_logins = [h.strip().lower() for h in os.environ.get('TXO_ALLOWED_TS_LOGINS', '').split(',') if h.strip()]
    if not any((host == h) or (h.startswith('.') and host.endswith(h)) for h in allowed_hosts):
        return False
    if allowed_logins:
        return (ts_login or '').strip().lower() in allowed_logins
    return True


class PriceGatewayHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        # Suppress standard HTTP request logging to clean stdout/stderr
        pass

    _ALLOWED_ORIGINS = ("https://bluebirdfinder.github.io",)

    def _origin_allowed(self, origin):
        import urllib.parse
        if origin in self._ALLOWED_ORIGINS:
            return True
        try:
            u = urllib.parse.urlparse(origin)
            return u.scheme in ("http", "https") and u.hostname in ("localhost", "127.0.0.1")
        except Exception:
            return False

    def _send_cors(self):
        # Was 'Access-Control-Allow-Origin: *' (any website could read this server from the user's browser).
        origin = self.headers.get('Origin', '')
        if origin and self._origin_allowed(origin):
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')

    def _host_ok(self):
        # DNS-rebinding guard: only answer requests addressed to the loopback name/IP — plus, only if the owner configured them,
        # private hostnames (TXO_ALLOWED_HOSTS) and, optionally, a required Tailscale login (TXO_ALLOWED_TS_LOGINS).
        return host_request_allowed(self.headers.get('Host'), self.headers.get('Tailscale-User-Login'))

    def do_OPTIONS(self):
        self.send_response(200)
        self._send_cors()
        self.end_headers()

    def do_GET(self):
        try:
            import urllib.parse, mimetypes
            parsed = urllib.parse.urlparse(self.path)
            if not self._host_ok():
                self.send_response(403); self.end_headers(); return
            
            # API Endpoint for Live Indices (TXF, TAIEX, OTC)
            if parsed.path.startswith('/api/live_tick') or parsed.path.startswith('/api/live_price'):
                res_data = {
                    "active_provider": state.active_provider,
                    "provider_name": "🟢 富邦 API 極速專線" if state.active_provider == "FUBON" else ("🌐 官方行情備援" if state.active_provider == "OFFICIAL" else "⚪ 無即時數據"),
                    "indices": state.indices,
                    "age_sec": round(time.time() - state.last_update, 1),  # seconds since the last real quote (front end can flag stale data)
                    "ts": time.time()
                }
                for _k in ("txf", "taiex", "otc"):
                    if _k in state.indices:  # only real quotes; the front end skips missing ones
                        res_data[_k] = state.indices[_k]
                if state.macro:
                    res_data["macro"] = {**state.macro, "ts": state.macro_ts}
                body = json.dumps(res_data, ensure_ascii=False).encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(body)))
                self._send_cors()
                self.end_headers()
                self.wfile.write(body)
                self.wfile.flush()
                return

            # 本盤別已過去的 1 分 K（期交所 MIS）— ?symbol=TXF|MXF；休市回 session=closed 與空陣列
            if parsed.path.startswith('/api/session_bars'):
                qs = urllib.parse.parse_qs(parsed.query)
                res_data = get_session_bars((qs.get('symbol', ['TXF'])[0]))
                body = json.dumps(res_data, ensure_ascii=False).encode('utf-8')
                self.send_response(200 if 'error' not in res_data else 502)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(body)))
                self._send_cors()
                self.end_headers()
                self.wfile.write(body)
                self.wfile.flush()
                return

            # 個股／ETF 即時報價（富邦）— ?symbol=2330；富邦沒回就 404，前端改顯示資料日期
            if parsed.path.startswith('/api/stock_quote'):
                from scripts.fubon_api_provider import fubon_provider
                qs = urllib.parse.parse_qs(parsed.query)
                sq = fubon_provider.get_stock_quote((qs.get('symbol', [''])[0]))
                body = json.dumps(sq if sq else {"error": "no quote"}, ensure_ascii=False).encode('utf-8')
                self.send_response(200 if sq else 404)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(body)))
                self._send_cors()
                self.end_headers()
                self.wfile.write(body)
                self.wfile.flush()
                return

            # API Endpoint for Books (五檔委託簿) — ?symbol=TXFA4, defaults to current TXF front-month
            if parsed.path.startswith('/api/books'):
                from scripts.fubon_api_provider import fubon_provider
                qs = urllib.parse.parse_qs(parsed.query)
                symbol = (qs.get('symbol', [None])[0]) or fubon_provider.txf_symbol
                book = fubon_provider.get_book(symbol)
                res_data = {
                    "symbol": symbol,
                    "book": book,
                    "subscribed": symbol in fubon_provider._books_subscribed,
                    "ts": time.time()
                }
                body = json.dumps(res_data, ensure_ascii=False).encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(body)))
                self._send_cors()
                self.end_headers()
                self.wfile.write(body)
                self.wfile.flush()
                return

            # 大戶散戶動能歷史（重開機不歸零；只含服務真正收到的資料）— ?symbol=TXF&days=5&tf=30（tf＝合成幾分鐘 K，1～240）
            if parsed.path.startswith('/api/momentum_history'):
                from scripts.fubon_api_provider import fubon_provider
                qs = urllib.parse.parse_qs(parsed.query)
                symbol = (qs.get('symbol', [None])[0]) or fubon_provider.txf_symbol
                try:
                    days = max(1, min(14, int((qs.get('days', ['5'])[0]))))
                except ValueError:
                    days = 5
                try:
                    tf = max(1, min(240, int(qs.get('tf', ['30'])[0])))
                except ValueError:
                    tf = 30
                res_data = {"symbol": symbol, "tf_minutes": tf, "bars": fubon_provider.get_momentum_history(symbol, days, tf), "ts": time.time()}
                body = json.dumps(res_data, ensure_ascii=False).encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(body)))
                self._send_cors()
                self.end_headers()
                self.wfile.write(body)
                self.wfile.flush()
                return

            # API Endpoint for 大戶散戶動能 30-min momentum bar — ?symbol=TXFA4
            if parsed.path.startswith('/api/momentum'):
                from scripts.fubon_api_provider import fubon_provider
                qs = urllib.parse.parse_qs(parsed.query)
                symbol = (qs.get('symbol', [None])[0]) or fubon_provider.txf_symbol
                # Same UI-code vs Fubon-alias mismatch as /api/cvd (found 2026-09-30): the room sends TXF/MXF/MTX/TMF but books/trades
                # are cached and subscribed under TXF1!/MXF1!/TMF1!, so this endpoint always returned bar=null and *_subscribed=false.
                alias = fubon_provider.CVD_SYMBOL_ALIAS.get(symbol, symbol)
                bar = fubon_provider.get_momentum_bar_30m(alias)
                res_data = {
                    "symbol": symbol,
                    "bar": bar,
                    "feed_age_sec": (None if fubon_provider.feed_age_sec() is None else round(fubon_provider.feed_age_sec(), 1)),
                    "books_subscribed": alias in fubon_provider._books_subscribed,
                    "trades_subscribed": alias in fubon_provider._trades_subscribed,
                    "ts": time.time()
                }
                body = json.dumps(res_data, ensure_ascii=False).encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(body)))
                self._send_cors()
                self.end_headers()
                self.wfile.write(body)
                self.wfile.flush()
                return

            # API Endpoint for real tick-rule CVD (Cumulative Volume Delta) — ?symbol=TXF (room UI code) or a raw Fubon alias
            if parsed.path.startswith('/api/cvd'):
                from scripts.fubon_api_provider import fubon_provider
                qs = urllib.parse.parse_qs(parsed.query)
                symbol = (qs.get('symbol', [None])[0]) or 'TXF'
                # Found 2026-09-30 testing: the room sends its UI code (TXF/MXF/MTX/TMF) but trades are tracked
                # under the Fubon alias (TXF1! etc) — comparing the UI code against _trades_subscribed (which
                # only ever holds aliases) was always False, so the CVD pane permanently showed "not connected"
                # even when it was. Map to the alias before touching either.
                alias = fubon_provider.CVD_SYMBOL_ALIAS.get(symbol, symbol)
                series = fubon_provider.get_cvd_series(alias)
                res_data = {
                    "symbol": symbol,
                    "series": series,
                    "trades_subscribed": alias in fubon_provider._trades_subscribed,
                    "ts": time.time()
                }
                body = json.dumps(res_data, ensure_ascii=False).encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(body)))
                self._send_cors()
                self.end_headers()
                self.wfile.write(body)
                self.wfile.flush()
                return

            # Serve static Dashboard files
            rel_path = parsed.path.lstrip('/')
            if not rel_path or rel_path == '':
                rel_path = 'index.html'
            
            project_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
            file_path = os.path.normpath(os.path.join(project_root, urllib.parse.unquote(rel_path)))

            # Static files: ONLY public dashboard assets. The project root also holds .env (Fubon API key + certificate
            # password), scripts, logs and .git — none of that may ever be served (this used to serve everything:
            # GET /.env returned the secrets, and ../ walked out of the folder).
            real_root, real_file = os.path.realpath(project_root), os.path.realpath(file_path)
            rel_parts = os.path.relpath(real_file, real_root).replace(os.sep, '/').split('/')
            ext_ok = os.path.splitext(real_file)[1].lower() in (
                '.html', '.js', '.css', '.json', '.png', '.jpg', '.jpeg', '.svg', '.ico', '.webp', '.woff', '.woff2', '.map')
            bad_name = any(k in os.path.basename(real_file).lower() for k in ('env', 'secret', 'cert', 'password', 'credential', 'token'))
            blocked_dir = rel_parts[0] in ('scripts', 'logs', 'docs', 'memory', '__pycache__', 'node_modules') or any(seg.startswith('.') for seg in rel_parts)
            inside = os.path.commonpath([real_root, real_file]) == real_root
            if not (inside and ext_ok and not bad_name and not blocked_dir):
                self.send_response(404); self.end_headers(); return

            if os.path.isfile(file_path):
                ctype, _ = mimetypes.guess_type(file_path)
                if not ctype:
                    ctype = 'application/octet-stream'
                try:
                    with open(file_path, 'rb') as f:
                        content = f.read()
                    self.send_response(200)
                    self.send_header('Content-Type', ctype)
                    self.send_header('Content-Length', str(len(content)))
                    self._send_cors()
                    self.end_headers()
                    self.wfile.write(content)
                    self.wfile.flush()
                    return
                except Exception as ex_file:
                    print(f"[Gateway] File serve error: {ex_file}")

            self.send_response(404)
            self.end_headers()
        except Exception as e:
            print(f"[Gateway] Handler error: {e}")
            try:
                self.send_response(500)
                self.end_headers()
            except Exception:
                pass

def run_server():
    # Loopback only: this process serves market data and the dashboard files to a browser on THIS machine. Binding 0.0.0.0
    # (what it used to do) exposed it to the whole LAN. Set TXO_GATEWAY_HOST to override on purpose.
    server = ThreadingHTTPServer((os.environ.get('TXO_GATEWAY_HOST', '127.0.0.1'), PORT), PriceGatewayHandler)
    print(f"=== 🦅 尋鳥戰情室 — 實時行情 Server 啟動於 http://localhost:{PORT} ===")
    
    # Start worker threads
    threading.Thread(target=macro_polling_worker, daemon=True).start()
    threading.Thread(target=watchdog_worker, daemon=True).start()
    t_fubon = threading.Thread(target=fubon_worker, daemon=True)
    t_fubon.start()
    
    t_mis = threading.Thread(target=mis_polling_worker, daemon=True)
    t_mis.start()

    from scripts.fubon_api_provider import fubon_provider as _fp_hist
    _fp_hist.start_momentum_recorder()
    t_books = threading.Thread(target=fubon_books_worker, daemon=True)
    t_books.start()

    t_trades = threading.Thread(target=fubon_trades_worker, daemon=True)
    t_trades.start()

    server.serve_forever()

if __name__ == "__main__":
    run_server()
