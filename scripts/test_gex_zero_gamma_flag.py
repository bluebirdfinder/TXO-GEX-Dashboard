"""Self-test: Zero Gamma / GEX+ 找不到轉折時是「現價退算值」，引擎必須用 *_is_estimate 旗標標示，前端才不會把它當真防線。
Run: python scripts/test_gex_zero_gamma_flag.py"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fetch_and_calc_vision as v  # noqa: E402

ok = True


def check(name, cond):
    global ok
    print(("PASS " if cond else "FAIL ") + name)
    ok = ok and cond


# 空選擇權鏈（真實抓取失敗）：一定找不到轉折 → 退算值＋旗標
p = v.calculate_true_gex_profile(47100.0, {}, 3, 3, 12, fixed_base_strike=47100)
check("empty chain: zero_gamma_is_estimate is True", p.get("zero_gamma_is_estimate") is True)
check("empty chain: fallback value is spot-150", p["zero_gamma_level"] == round(47100.0 - 150.0, 1))
check("empty chain: gex_plus_flip_is_estimate is True", p.get("gex_plus_flip_is_estimate") is True)

# 旗標與數值一致：旗標為 False 時數值不可是退算值
def chain(spec):
    out = {}
    for k, (c, pu) in spec.items():
        out[float(k)] = {"call_oi_w1": 0, "put_oi_w1": 0, "call_oi_w2": 0, "put_oi_w2": 0,
                         "call_oi_fri": 0, "put_oi_fri": 0, "call_oi_mth": c, "put_oi_mth": pu}
    return out


spec = {46800: (500, 30000), 47000: (1000, 20000), 47200: (8000, 2000), 47400: (25000, 1000), 47600: (30000, 500)}
q = v.calculate_true_gex_profile(47100.0, chain(spec), 3, 3, 12, fixed_base_strike=47100)
check("flag present on normal chain", isinstance(q.get("zero_gamma_is_estimate"), bool))
check("flag False => level is a real crossing, not spot-150",
      q["zero_gamma_is_estimate"] is True or q["zero_gamma_level"] != round(47100.0 - 150.0, 1))

print("ALL PASS" if ok else "SOME FAILED")
sys.exit(0 if ok else 1)
