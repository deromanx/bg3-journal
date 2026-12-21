#!/usr/bin/env python3
"""
為每集生成靜態分享 stub 頁（s/{id}.html）：
含該集專屬 og:title / og:description（本集亮點）/ og:image，供 LINE/FB/Discord 抓預覽卡片，
載入後立即導回 SPA 的 #s{id}。純本地生成，不呼叫 Gemini。

用法：python3 gen_share_pages.py
"""

import html
import json
from pathlib import Path

try:
    from PIL import Image
except ImportError:  # pragma: no cover
    Image = None

BASE_DIR = Path(__file__).parent
OUT_DIR = BASE_DIR / "s"
SITE = "https://deromanx.github.io/bg3-journal"

TEMPLATE = """<!DOCTYPE html>
<html lang="zh-TW">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="theme-color" content="#0f0c09">
  <title>{title}</title>
  <meta name="description" content="{desc}">
  <meta property="og:type" content="article">
  <meta property="og:title" content="{title}">
  <meta property="og:description" content="{desc}">
  <meta property="og:url" content="{site}/s/{id}.html">
  <meta property="og:image" content="{image}">
  {img_dims}
  <meta property="og:locale" content="zh_TW">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="robots" content="noindex">
  <link rel="canonical" href="{site}/#s{id}">
  <style>html,body{{background:#0f0c09;color:#e6dcc8;font-family:system-ui,-apple-system,sans-serif;margin:0;padding:2rem;}}a{{color:#c9a84c;}}</style>
  <meta http-equiv="refresh" content="0;url=../#s{id}">
  <script>location.replace('../#s{id}');</script>
</head>
<body>
  <p>正在前往 <a href="../#s{id}">{title}</a>…</p>
</body>
</html>
"""


def _image_dims_meta(path: Path) -> str:
    if Image is None or not path.exists():
        return ""
    try:
        with Image.open(path) as im:
            w, h = im.size
        return (
            f'<meta property="og:image:width" content="{w}">\n'
            f'  <meta property="og:image:height" content="{h}">'
        )
    except Exception:
        return ""


def first_image(sid: int) -> tuple[str, str]:
    """該集第一張插圖（與寬高 meta）；無插圖則用全站封面。"""
    img_dir = BASE_DIR / "data" / "images" / str(sid)
    if img_dir.is_dir():
        imgs = sorted(img_dir.glob("img_*.webp"))
        if imgs:
            return f"{SITE}/data/images/{sid}/{imgs[0].name}", _image_dims_meta(imgs[0])
    cover = BASE_DIR / "data" / "images" / "cover.webp"
    return f"{SITE}/data/images/cover.webp", _image_dims_meta(cover)


DESC_MAX = 150


def describe(s: dict, awards: dict) -> str:
    """og:description：日期＋本集亮點（awards.json highlight）；無亮點時退回通用描述。"""
    date = s.get("dateDisplay", "")
    hl = (awards.get(str(s["id"])) or {}).get("highlight", "").strip()
    if not hl:
        return f"{date} — 《柏德之門3》TRPG 跑團冒險日誌".strip(" —")
    desc = f"{date}｜{hl}" if date else hl
    return desc if len(desc) <= DESC_MAX else desc[:DESC_MAX - 1] + "…"


# ── 週測分享頁 q/{key}.html ─────────────────────────────────
# 分享成績的連結指向該輪專屬頁，LINE 預覽卡才會顯示「第 N 輪」而非網站首頁。
# 每次更新日誌開新一輪（2026-10-15 起，原為每週一輪）；key 與前端 quizRoundOf() 一致：
# 第 1 輪（S35）沿用 2026-W42，其後為 S{集數}。
QUIZ_DIR = BASE_DIR / "q"
QUIZ_FIRST_SID = 35
QUIZ_LEGACY_KEY = {35: "2026-W42"}
QUIZ_DESC = "每次更新日誌開新一輪，10 題考劇情和隊友互坑的名場面。限時作答、越快越高分，來比比看誰最懂這團。"
QUIZ_TEMPLATE = """<!DOCTYPE html>
<html lang="zh-TW">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="theme-color" content="#0f0c09">
  <title>{title}</title>
  <meta name="description" content="{desc}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="{title}">
  <meta property="og:description" content="{desc}">
  <meta property="og:url" content="{site}/q/{key}.html">
  <meta property="og:image" content="{site}/data/images/quiz-og.jpg">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:locale" content="zh_TW">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="robots" content="noindex">
  <link rel="canonical" href="{site}/#quiz">
  <style>html,body{{background:#0f0c09;color:#e6dcc8;font-family:system-ui,-apple-system,sans-serif;margin:0;padding:2rem;}}a{{color:#c9a84c;}}</style>
  <meta http-equiv="refresh" content="0;url=../#quiz">
  <script>location.replace('../#quiz');</script>
</head>
<body>
  <p>正在前往 <a href="../#quiz">{title}</a>…</p>
</body>
</html>
"""


def quiz_pages(latest_sid):
    QUIZ_DIR.mkdir(exist_ok=True)
    keep, count = set(), 0
    for sid in range(QUIZ_FIRST_SID, latest_sid + 1):
        key = QUIZ_LEGACY_KEY.get(sid, f"S{sid}")
        title = html.escape(f"柏德之門週測｜第 {sid - QUIZ_FIRST_SID + 1} 輪・S{sid}")
        page = QUIZ_TEMPLATE.format(title=title, desc=html.escape(QUIZ_DESC), site=SITE, key=key)
        out = QUIZ_DIR / f"{key}.html"
        keep.add(out.name)
        if not out.exists() or out.read_text() != page:
            out.write_text(page)
            count += 1
    stale = [f for f in QUIZ_DIR.glob("*.html") if f.name not in keep]
    for f in stale:            # 週制時期預產的 2026-W43… 頁，改制後用不到
        f.unlink()
    print(f"週測分享頁：共 {len(keep)} 輪，更新 {count} 頁、移除 {len(stale)} 頁 → q/")


def main():
    meta = json.loads((BASE_DIR / "data" / "sessions-meta.json").read_text())
    awards_f = BASE_DIR / "data" / "awards.json"
    awards = json.loads(awards_f.read_text()) if awards_f.exists() else {}
    OUT_DIR.mkdir(exist_ok=True)
    count = 0
    for s in meta:
        if s.get("placeholder"):
            continue
        title = html.escape(f"{s['chapter']}・{s['title']}｜前進柏德之門")
        desc = html.escape(describe(s, awards))
        image, img_dims = first_image(s["id"])
        page = TEMPLATE.format(
            title=title, desc=desc, site=SITE, id=s["id"], image=image, img_dims=img_dims
        )
        out = OUT_DIR / f"{s['id']}.html"
        if not out.exists() or out.read_text() != page:
            out.write_text(page)
            count += 1
    print(f"分享頁：共 {sum(1 for s in meta if not s.get('placeholder'))} 集，更新 {count} 頁 → s/")
    quiz_pages(max(s["id"] for s in meta if not s.get("placeholder")))


if __name__ == "__main__":
    main()
