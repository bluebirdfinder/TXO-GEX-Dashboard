"""對外 API 的共用規則（2026-12-08 使用者指定，富邦、群益及之後任何券商都一樣）：
1. 休市和收盤時段不排程查詢、不訂閱。
2. 休市時要補資料，只做一次性請求。
3. 連續失敗達上限就暫停、報錯並通知使用者，不一直重試。

通知：一律寫進 ALERT 檔並跳 Windows 訊息；有設定 bot 設定檔（環境變數 API_ALERT_TG_CONFIG 或 tg_alert.json；內含 token、allowed_user_id）時，
另外私訊使用者本人。時間一律台灣時區（UTC+8）。"""
import datetime
import json
import os
import subprocess
import threading
import time
import urllib.parse
import urllib.request

TW = datetime.timezone(datetime.timedelta(hours=8))
ALERT_FILE = os.environ.get("API_ALERT_FILE") or os.path.join(os.path.expanduser("~"), "txo-private", "alerts", "API_ALERT.txt")


def _tg_pointer():
    """ALERT 檔同資料夾的 tg_alert.json：{"use": "<bot 設定檔路徑>"}，只指路、不複製 token。"""
    try:
        with open(os.path.join(os.path.dirname(ALERT_FILE) or ".", "tg_alert.json"), encoding="utf-8-sig") as f:
            return json.load(f).get("use")
    except (OSError, ValueError):
        return None


def notify(text):
    line = f"{datetime.datetime.now(TW):%Y-%m-%d %H:%M:%S} {text}"
    print(f"[API 警示] {line}", flush=True)
    try:
        os.makedirs(os.path.dirname(ALERT_FILE) or ".", exist_ok=True)
        with open(ALERT_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError as e:
        print(f"[API 警示] 寫檔失敗: {e}")
    if os.environ.get("API_ALERT_SILENT"):
        return
    if os.name == "nt":
        try:
            subprocess.Popen(["msg", "*", "/TIME:0", line], creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except OSError:
            pass
    cfg_path = os.environ.get("API_ALERT_TG_CONFIG") or _tg_pointer()
    if cfg_path:
        try:
            with open(cfg_path, encoding="utf-8-sig") as f:
                cfg = json.load(f)
            data = urllib.parse.urlencode({"chat_id": cfg["allowed_user_id"], "text": "API 警示 " + line}).encode()
            urllib.request.urlopen(f"https://api.telegram.org/bot{cfg['token']}/sendMessage", data=data, timeout=15).close()
        except Exception as e:  # noqa: BLE001  通知失敗不能拖垮主程式；不印網址（含 token）
            print(f"[API 警示] TG 通知失敗: {type(e).__name__}")


class Breaker:
    """連續失敗 max_fail 次就暫停 pause_sec 秒並通知一次；暫停結束只放行一次試探，再失敗就再暫停。"""

    def __init__(self, name, max_fail=5, pause_sec=3600, notify_fn=None, clock=time.time):
        self.name, self.max_fail, self.pause_sec = name, max_fail, pause_sec
        self._notify, self._clock = notify_fn or notify, clock
        self.fails, self.until, self.tripped = 0, 0.0, False
        self._lock = threading.Lock()

    def allow(self):
        return self._clock() >= self.until

    def ok(self):
        with self._lock:
            if self.tripped:
                self._notify(f"{self.name} 已恢復")
            self.fails, self.until, self.tripped = 0, 0.0, False

    def fail(self, why=""):
        with self._lock:
            self.fails += 1
            if self.fails < self.max_fail:
                return
            self.until = self._clock() + self.pause_sec
            if not self.tripped:
                self.tripped = True
                self._notify(f"{self.name} 連續失敗 {self.fails} 次，已暫停 {self.pause_sec // 60} 分鐘。{why}".strip())
