"""期貨資料中斷的復原與停滯標記（2026-12-05）。離線測試，不連富邦。 python scripts/test_feed_recovery.py"""
import os
import sys
import tempfile
import threading
import time
from collections import deque

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.stdout.reconfigure(encoding="utf-8")

import fubon_api_provider as m  # noqa: E402

ok = True


def check(name, cond):
    global ok
    print(("PASS " if cond else "FAIL ") + name)
    ok = ok and bool(cond)


Cls = m.FubonAPIProvider
Cls._in_taifex_trading_window = staticmethod(lambda now_ts=None: True)   # 登入重試只在開盤中做，測試固定當作開盤


def provider(active, ever=True):
    p = Cls.__new__(Cls)
    p.is_active, p._ever_active, p._last_login_retry = active, ever, 0.0
    p.books_cache = {}
    return p


# 1) 登入失敗後要重試
p = provider(False)
called = threading.Event()
p.relogin = called.set
check("lost login -> retry started", p.retry_login_if_lost() is True and called.wait(2))
check("no second retry within cooldown", p.retry_login_if_lost() is False)
p._last_login_retry -= 301
check("retries again after cooldown", p.retry_login_if_lost() is True)
check("never logged in -> not hammered", provider(False, ever=False).retry_login_if_lost() is False)
check("healthy -> no retry", provider(True).retry_login_if_lost() is False)

# 2) 停滯判斷
p = provider(True)
check("no books yet -> stale", p.books_stale())
p.books_cache = {"A": {"updated_ts": time.time() - 500}, "B": {"updated_ts": time.time()}}
check("any fresh book -> live", not p.books_stale())
p.books_cache["B"]["updated_ts"] = time.time() - 500
check("all books old -> stale", p.books_stale())
p.books_cache["B"]["updated_ts"] = time.time()
p.is_active = False
check("logged out -> stale", p.books_stale())

# 3) 停滯時不寫原始快照、分鐘紀錄加 stale；紅黃線照記
for label, age, expect_stale in (("frozen", 500, True), ("live", 0, False)):
    p = provider(True)
    p._books_subscribed = {"TXF1!"}
    p.books_cache = {"TXF1!": {"bids": [{"price": 1, "size": 5}], "asks": [{"price": 2, "size": 3}], "updated_ts": time.time() - age}}
    p._mom_hist, p._mom_hist_dirty, p._mom_hist_lock = {}, set(), threading.Lock()
    p._mom_hist_dir = tempfile.mkdtemp()
    p.trades_log = {"TXF1!": deque()}
    p._jj_lines = lambda alias: {"red": 1, "yellow": 2, "green": None}
    raws = []
    p._append_raw_snapshot = lambda *a: raws.append(a)
    p.record_momentum_bars()
    rec = list(p._mom_hist["TXF1!"].values())[-1]
    check("%s: stale flag" % label, ("stale" in rec) is expect_stale)
    check("%s: raw snapshot" % label, bool(raws) is not expect_stale)
    check("%s: TAIFEX lines still recorded" % label, rec.get("jr") == 1 and rec.get("jy") == 2 and "jg" not in rec)

print("ALL PASS" if ok else "SOME FAILED")
sys.exit(0 if ok else 1)
