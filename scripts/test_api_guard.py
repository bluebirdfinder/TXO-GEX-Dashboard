"""休市不查／一次性補抓／連續失敗暫停通知 的測試（虛擬時鐘，不連網路）。用法：python scripts/test_api_guard.py"""
import datetime
import os
import sys
import types

os.environ["API_ALERT_SILENT"] = "1"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.modules["fubon_neo"] = None   # 不載入真的 SDK
import scripts.live_price_server as srv  # noqa: E402
import scripts.fubon_api_provider as fp  # noqa: E402
from scripts.api_guard import Breaker  # noqa: E402

TW = datetime.timezone(datetime.timedelta(hours=8))
ok = True


def check(name, cond):
    global ok
    print(("PASS " if cond else "FAIL ") + name)
    ok = ok and bool(cond)


class Stop(Exception):
    pass


def run_day(day, worker, quote_ok=True):
    start = datetime.datetime(2026, 12, day, 0, 0, tzinfo=TW).timestamp()
    clock, calls = [start], []

    def sleep(s):
        clock[0] += s
        if clock[0] >= start + 86400:
            raise Stop

    srv.time = types.SimpleNamespace(time=lambda: clock[0], sleep=sleep)
    real_time, fp.time.time = fp.time.time, lambda: clock[0]

    def quotes():
        calls.append(datetime.datetime.fromtimestamp(clock[0], TW))
        return {"txf_price": 1.0} if quote_ok else {}

    p = fp.fubon_provider
    p.is_active, p.get_live_quotes = True, quotes
    try:
        worker()
    except Stop:
        pass
    finally:
        fp.time.time = real_time
    return calls


def closed_calls(calls):
    return [c for c in calls if not fp.FubonAPIProvider._in_taifex_trading_window(c.timestamp())]


sunday = run_day(13, srv.fubon_worker)
check(f"週日只補抓一次（實得 {len(sunday)}）", len(sunday) == 1)
tue = run_day(8, srv.fubon_worker)
check(f"交易日休市段只有 2 次補抓（實得 {len(closed_calls(tue))}）", len(closed_calls(tue)) == 2)
check("交易日開盤中照常每秒查", len(tue) > 60000)
hours = sorted({(c.hour, c.minute) for c in closed_calls(tue)})
check(f"補抓時間在收盤後約 2 分鐘 {hours}", hours == [(5, 2), (13, 47)])
msgs0 = []
srv.api_notify = msgs0.append
bad_sunday = run_day(13, srv.fubon_worker, quote_ok=False)
check(f"休市補抓一直失敗只試 3 次並通知一次（實得 {len(bad_sunday)} 次、通知 {len(msgs0)}）", len(bad_sunday) == 3 and len(msgs0) == 1)
dead = run_day(8, srv.fubon_worker, quote_ok=False)
check(f"一直失敗時整天遠少於正常量（實得 {len(dead)}）", len(dead) < 2000)

# Breaker
t, msgs = [0.0], []
b = Breaker("x", max_fail=3, pause_sec=100, notify_fn=msgs.append, clock=lambda: t[0])
for _ in range(3):
    b.fail()
check("第 3 次失敗後暫停並通知一次", not b.allow() and len(msgs) == 1)
t[0] = 101
check("暫停時間到放行試探", b.allow())
b.fail()
check("試探失敗再暫停、不重複通知", not b.allow() and len(msgs) == 1)
t[0] = 300
b.ok()
check("恢復時通知", b.allow() and len(msgs) == 2)


# 個股報價：收盤後只抓一次
def ts(d, h, m):
    return datetime.datetime(2026, 12, d, h, m, tzinfo=TW).timestamp()


C = fp.FubonAPIProvider
check("股市時段判斷", C._stock_market_open(ts(8, 10, 0)) and not C._stock_market_open(ts(8, 14, 0))
      and not C._stock_market_open(ts(13, 10, 0)))
check("週一清晨的最近收盤是上週五", C._last_stock_close_ts(ts(14, 6, 0)) == ts(11, 13, 32))
# MIS 備援：富邦有在供應就不查
def run_mis(day, fubon_ok):
    start = datetime.datetime(2026, 12, day, 0, 0, tzinfo=TW).timestamp()
    clock, hits = [start], []

    def sleep(s):
        clock[0] += s
        if fubon_ok and srv.tw_quote_window(clock[0]):   # 模擬富邦執行緒持續供應
            srv.state.update_index("txf", 1.0, 0.0, 0.0, provider="FUBON")
            if fp.FubonAPIProvider._stock_market_open(clock[0]):
                for k in ("taiex", "otc"):
                    srv.state.update_index(k, 1.0, 0.0, 0.0, provider="FUBON")
        if clock[0] >= start + 86400:
            raise Stop

    srv.time = types.SimpleNamespace(time=lambda: clock[0], sleep=sleep)
    real_time, fp.time.time = fp.time.time, lambda: clock[0]
    srv.state.indices.clear()

    def urlopen(req, *a, **k):
        url = req.full_url
        hits.append(("twse" if "twse" in url else "taifex", datetime.datetime.fromtimestamp(clock[0], TW)))
        raise OSError("offline")

    srv.urllib.request.urlopen, srv.api_notify = urlopen, lambda t: None
    srv.Breaker = lambda name, **kw: Breaker(name, notify_fn=lambda t: None, clock=lambda: clock[0], **kw)   # 斷路器也用虛擬時鐘
    try:
        srv.mis_polling_worker()
    except Stop:
        pass
    finally:
        fp.time.time = real_time
    return hits


up = run_mis(8, True)
check(f"富邦正常：整天 MIS 只有零星幾次（期 {sum(h[0] == 'taifex' for h in up)}、現 {sum(h[0] == 'twse' for h in up)}）", len(up) <= 15)
down = run_mis(8, False)
check(f"富邦斷線：MIS 接手（{len(down)} 次）", sum(h[0] == "taifex" for h in down) > 100 and any(h[0] == "twse" for h in down))
night = [h for h in down if h[0] == "twse" and (h[1].hour >= 15 or h[1].hour < 8)]
check(f"夜盤與清晨不查證交所（只有啟動補抓 {len(night)} 次）", len(night) <= 3)
sys.exit(0 if ok else 1)
