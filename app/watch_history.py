"""Three non-overlapping 52-week highs and point-in-time KOSPI comparisons."""
from datetime import date, timedelta
from statistics import median

from app.analysis import market_trend
from app.models import DataError


def relative_20(stock, index, day, trading):
    sessions = [d for d in trading if d <= day][-21:]
    if len(sessions) != 21:
        raise DataError("20거래일 비교 이력 부족")
    stocks = {b.day: b for b in stock if b.day <= day}
    indices = {b.day: b for b in index if b.day <= day}
    if any(d not in stocks or d not in indices for d in sessions):
        raise DataError("20거래일 비교 데이터 누락")
    first, last = sessions[0], sessions[-1]
    stock_return = stocks[last].close / stocks[first].close - 1
    index_return = indices[last].close / indices[first].close - 1
    return {"stock_return": stock_return, "index_return": index_return,
            "excess": stock_return - index_return}


def history_context(stock, index, expected: date, trading, current_market):
    stock = sorted((b for b in stock if b.day <= expected), key=lambda b: b.day)
    index = sorted((b for b in index if b.day <= expected), key=lambda b: b.day)
    observed = {b.day for b in stock}
    periods = []
    result = {"periods": periods, "signal": 0, "reason": "3년 비교 이력 부족·판단 제외"}
    for offset in range(3):
        end = expected - timedelta(weeks=52 * offset)
        boundary = end - timedelta(weeks=52)
        start = boundary + timedelta(days=1)
        row = {"start": start.isoformat(), "end": end.isoformat()}
        periods.append(row)
        sessions = [d for d in trading if start <= d <= end]
        if (not sessions or not trading or trading[0] > boundary
                or not stock or stock[0].day > sessions[0]
                or not set(sessions).issubset(observed)):
            row["missing"] = "해당 52주 전체 이력 부족 또는 거래일 누락"
            continue
        bars = [b for b in stock if start <= b.day <= end]
        # Most recent date on ties; no future prices/index observations at the peak date.
        peak = max(bars, key=lambda b: (b.high, b.day))
        row.update(high=peak.high, day=peak.day.isoformat(),
                   distance=stock[-1].close / peak.high - 1)
        try:
            row["market"] = market_trend(index, peak.day, trading)
            row["relative"] = relative_20(stock, index, peak.day, trading)
            row["market_signal_change"] = current_market["signal"] - row["market"]["signal"]
        except DataError as exc:
            row["missing"] = str(exc)
    try:
        current = relative_20(stock, index, expected, trading)
        result["current_relative"] = current
    except DataError as exc:
        result["reason"] = str(exc) + "·판단 제외"
        return result
    if any("missing" in row for row in periods):
        return result
    historical_excess = median(row["relative"]["excess"] for row in periods)
    historical_market = median(row["market"]["signal"] for row in periods)
    high = max(row["high"] for row in periods)
    close = stock[-1].close
    signal = 0
    reason = "고점 가격·당시 코스피 대비 뚜렷한 추가 신호 없음"
    if (close >= high * 0.95 and current["excess"] > max(0, historical_excess)
            and current_market["signal"] >= max(0, historical_market)):
        signal, reason = 1, "3년 최고가 5% 이내·과거 고점 당시보다 시장 대비 강세·코스피 동조"
    elif (close <= high * 0.85 and current["excess"] < min(0, historical_excess)
          and current_market["signal"] < min(0, historical_market)):
        signal, reason = -1, "3년 최고가 대비 15% 이상 하락·과거보다 시장 대비 약세·코스피 악화"
    result.update(signal=signal, reason=reason, historical_excess_median=historical_excess,
                  historical_market_median=historical_market)
    return result


def apply_history(values, action, score, strategy, context):
    values["history_3y"] = context
    score += context["signal"]
    result = "매수" if score >= strategy.buy_score else "매도" if score <= strategy.sell_score else "관망"

    close = values.get("close")
    high_20, low_20 = values.get("high_20"), values.get("low_20")
    relative = context.get("current_relative", {})
    market = values.get("market", {})
    drawdown = values.get("drawdown_20")
    early_entry = (
        drawdown is not None and drawdown <= -0.08
        and low_20 is not None and close >= low_20 * 1.02
        and values.get("return_3", 0) > 0
        and values.get("higher_low", False)
        and values.get("volume_ratio", 0) >= 1.1
        and relative.get("excess", -1) >= 0
        and market.get("signal", -1) >= 0
    )
    rebound_watch = (
        drawdown is not None and drawdown <= -0.08
        and low_20 is not None and low_20 <= close <= low_20 * 1.08
        and values.get("momentum_improving", False)
        and values.get("daily_return", 0) > 0
    )
    trend_confirmed = (
        values.get("short_ma", 0) > values.get("long_ma", float("inf"))
        and close > values.get("long_ma", float("inf"))
    ) or (high_20 is not None and close > high_20)
    if action == "의견 보류":
        result = action
    elif early_entry and score > strategy.sell_score:
        result = "매수"
    elif result == "매수" and not trend_confirmed:
        # Trend-only scores arrive after a move. Keep them visible as a wait state
        # until either an early reversal setup or an established uptrend exists.
        result = "관망"

    if early_entry:
        stage = "초기 진입 검토"
        reason = "20일 고점 대비 조정 후 저점 높임·3일 반등·거래량·코스피 대비 강세"
    elif result == "매수":
        stage = "상승 확인"
        reason = "단기·장기 흐름 회복 또는 20일 고점 돌파"
    elif rebound_watch:
        stage = "반등 관찰"
        reason = "20일 고점 대비 8% 이상 조정·하락 둔화·전일 종가 회복"
    elif low_20 is not None and close < low_20:
        stage = "저점 이탈 주의"
        reason = "직전 20거래일 저점을 하향 이탈"
    else:
        stage = "신호 대기"
        reason = "초기 반등 조건이나 상승 추세 확인 조건이 아직 부족"
    values["entry_timing"] = {"stage": stage, "reason": reason}
    return result, score


def format_history(context):
    lines = ["• 3년 고점 비교: 최근부터 서로 겹치지 않는 52주 3구간 (장중 고가 기준)"]
    current = context.get("current_relative")
    if current:
        lines.append(f"  현재 20거래일: 종목 {current['stock_return']:+.1%} / 코스피 {current['index_return']:+.1%} / 초과수익 {current['excess'] * 100:+.1f}%p")
    for number, row in enumerate(context["periods"], 1):
        lines.append(f"  {number}. {row['start']}~{row['end']}")
        if "high" in row:
            lines.append(f"     최고가 {row['high']:,}원 ({row['day']}) / 현재가의 고점 대비 {row['distance']:+.1%}")
        if "market" in row:
            market = row["market"]
            lines.append(f"     당시 코스피 {market['close']:,.2f} · {market['phase']} / 현재와 추세 점수 차이 {row['market_signal_change']:+d}")
        if "relative" in row:
            r = row["relative"]
            lines.append(f"     당시 20거래일: 종목 {r['stock_return']:+.1%} / 코스피 {r['index_return']:+.1%} / 초과수익 {r['excess'] * 100:+.1f}%p")
        if "missing" in row:
            lines.append(f"     비교 제외: {row['missing']}")
    lines.append(f"  3년 비교 점수 {context['signal']:+d}: {context['reason']}")
    return "\n".join(lines)
