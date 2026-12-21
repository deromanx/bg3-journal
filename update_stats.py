#!/usr/bin/env python3
"""
update_stats.py — 分析新集數，同步更新統計 JSON

架構：
  sessions-raw/{id}.json  每集的 Gemini 原始萃取結果（單一事實來源）
  character-stats.json    由 sessions-raw/ 全量重算，任何時候都可重建

用法：
  python3 update_stats.py              # 萃取新集數 → 全量重建
  python3 update_stats.py --reprocess 19  # 重新萃取第19集 → 全量重建
  python3 update_stats.py --rebuild    # 從現有 sessions-raw/ 全量重建（不呼叫 Gemini）
"""

import json, subprocess, sys, re, argparse
from pathlib import Path

from common import BASE, DATA, load_json, save_json, content_fingerprint
import llm
from placeholders import PRONOUN_RULE
SESSIONS_RAW_DIR = DATA / "sessions-raw"

CHAR_NAMES = ["影心", "阿斯代倫", "曹", "卡拉克", "貓咕咕"]

# ── 工具函式 ────────────────────────────────────────────────────

def raw_path(sid):
    return SESSIONS_RAW_DIR / f"{sid}.json"

def save_raw(sid, result, fp=None):
    SESSIONS_RAW_DIR.mkdir(exist_ok=True)
    if fp is not None:
        result = {**result, "_fp": fp}   # 嵌入內容指紋，供下次偵測舊集是否被改動
    save_json(raw_path(sid), result)

def load_raw(sid):
    p = raw_path(sid)
    return load_json(p, None) if p.exists() else None

def raw_exists(sid):
    return raw_path(sid).exists()

def raw_fp(sid):
    r = load_raw(sid)
    return r.get("_fp") if isinstance(r, dict) else None

def needs_extract(session):
    """缺 sessions-raw，或內容指紋與既存 raw 不符（舊集被回頭修改）→ 需重新萃取。"""
    sid = session["id"]
    if not raw_exists(sid):
        return True
    return raw_fp(sid) != content_fingerprint(session.get("content", []))

def session_to_text(session):
    lines = [f"集數：{session['chapter']} 《{session['title']}》"]
    for item in session.get("content", []):
        if item["t"] != "img":
            lines.append(item["v"])
    return "\n".join(lines)

# ── Gemini 分析 ─────────────────────────────────────────────────
def gemini_analyze(text, sid=None):
    prompt = f"""你是柏德之門3跑團日誌的數據分析員。分析以下日誌並以純JSON格式回傳（不加任何說明文字或markdown）。

日誌內容：
{text}

回傳格式（所有欄位必填，無資料則用空陣列）：
{{
  "awards": {{
    "mvp": "角色名（只能是：影心/阿斯代倫/曹/卡拉克/貓咕咕）或空字串",
    "mvp_reason": "一句話說明原因",
    "best_quote": "本集最佳金句原文（不含引號符號）",
    "worst_moment": "最慘時刻描述"
  }},
  "deaths": [
    {{"char": "角色名", "note": "死亡簡述（10字內）", "is_downed": false}}
  ],
  "duels": [
    {{"winner": "角色名", "loser": "角色名", "draw": false}}
  ],
  "duel_highlights": [
    "本集決鬥摘要（例：S19 曹以沉默戒指廢掉影心後爆擊獲勝）；只描述本集發生的事，禁止出現跨集累積戰績的宣告句，例如「全場未嘗敗績」、「決鬥霸主」等"
  ],
  "roasts": [
    {{"from": "角色名或角色名陣列（多人靠北同一人時用陣列）", "to": "角色名或角色名陣列（靠北對象多人時用陣列）", "count": 1, "desc": "事件描述（50-80字，含前因後果）"}}
  ],
  "milestones": [
    {{"type": "boss或location或achievement或death或item或custom", "icon": "單一emoji", "title": "里程碑標題（10字內）", "desc": "描述（30字內）"}}
  ]
}}

規則：
- 角色名只能是：影心、阿斯代倫、曹、卡拉克、貓咕咕
- deaths 中 is_downed=true 表示倒地後被救起；false 表示真正陣亡（需要復活捲軸或在營地復活）
- deaths **只排除正式決鬥**（雙方約好的營地對決、單挑、訓練模式PK）中的陣亡/倒地，這類戰績只反映在 duels 欄位。
  其餘全部列入 deaths：死於 NPC、怪物、環境傷害（陷阱、墜落、自己的法術反彈等），
  以及隊友造成的死亡——惡作劇（手賤偷電、舞風術推落懸崖）、報復性反擊、誤傷（範圍法術波及、丟藥砸死、附傷反噬）都算；
  note 要寫出真正的兇手（例：被影心手賤電死），不要歸給同場的 NPC
- 戰鬥中「被打個半死」但沒倒地的不算
- duels 只記錄玩家角色之間**真正的 PvP 戰鬥**（雙方互相攻擊、直到一方倒地或認輸），不含對 NPC 或怪物的戰鬥；
  也不含任何「用擲骰決定某件事」的非戰鬥場合——例如決定隊長、決定誰去買東西、猜拳、比大小、
  骰點數高低決勝負等。這類「A 骰出 X 點打敗/贏過 B」的敘述若沒有實際攻防過程，禁止列入 duels
- duels 只算正式決鬥（雙方約好、宣告開打的對決）；惡作劇、偷襲、亂入搗亂、報復性互打都不算決鬥勝負，
  其中造成的陣亡/倒地改記在 deaths
- 平局時 draw=true，winner 和 loser 填任一方即可
{PRONOUN_RULE}
- milestones 只記錄本集最重要的 1-3 件大事"""

    result = llm.run(prompt, task="analyze", ident=sid, text=text, timeout=600)

    if result.returncode != 0:
        print(f"  ⚠ Gemini 錯誤：{result.stderr[:300]}")
        return None

    output = result.stdout.strip()
    json_match = re.search(r'\{[\s\S]*\}', output)
    if json_match:
        try:
            return json.loads(json_match.group(), strict=False)
        except json.JSONDecodeError as e:
            print(f"  ⚠ JSON 解析失敗：{e}")
            print(f"  Gemini 原始回應：{output[:400]}")
    else:
        print(f"  ⚠ 找不到 JSON 結構，Gemini 原始回應：{output[:400]}")
    return None

# ── 更新各 JSON ─────────────────────────────────────────────────
def update_character_stats(char_stats, result, sid):
    chars = char_stats.get("characters", [])
    char_map = {c["char"]: c for c in chars}

    # 陣亡 / 倒地
    for death in result.get("deaths", []):
        name = death.get("char", "")
        if name not in char_map:
            continue
        c = char_map[name]
        note = f"第{sid}集 {death.get('note', '')}"
        if death.get("is_downed"):
            c["downed"] = c.get("downed", 0) + 1
        else:
            c["deaths"] = c.get("deaths", 0) + 1
            c.setdefault("death_notes", []).append(note)

    # 決鬥個人統計
    matchups = char_stats.get("matchups", [])
    for duel in result.get("duels", []):
        winner = duel.get("winner", "")
        loser  = duel.get("loser", "")
        draw   = duel.get("draw", False)
        if winner not in char_map or loser not in char_map:
            continue

        if draw:
            char_map[winner]["duels"]["draws"] = char_map[winner]["duels"].get("draws", 0) + 1
            char_map[loser]["duels"]["draws"]  = char_map[loser]["duels"].get("draws", 0) + 1
        else:
            char_map[winner]["duels"]["wins"]   = char_map[winner]["duels"].get("wins", 0) + 1
            char_map[loser]["duels"]["losses"]  = char_map[loser]["duels"].get("losses", 0) + 1

        pair_key = tuple(sorted([winner, loser]))
        existing = next(
            (m for m in matchups if tuple(sorted(m["chars"])) == pair_key), None
        )
        if existing is None:
            existing = {"chars": [winner, loser], "wins": [0, 0], "draws": 0}
            matchups.append(existing)

        if draw:
            existing["draws"] = existing.get("draws", 0) + 1
        else:
            idx = 0 if existing["chars"][0] == winner else 1
            existing["wins"][idx] += 1

    # 決鬥亮點：每集一條 {session_id, text}，存入每位參與角色的 highlights 陣列
    hl_texts = result.get("duel_highlights", [])
    if hl_texts:
        entry_text = "；".join(hl_texts)
        involved = set()
        for duel in result.get("duels", []):
            for name in [duel.get("winner"), duel.get("loser")]:
                if name and name in char_map:
                    involved.add(name)
        for name in involved:
            c = char_map[name]
            c["duels"].setdefault("highlights", []).append(
                {"session_id": sid, "text": entry_text}
            )

    char_stats["matchups"] = matchups
    return char_stats

def update_awards(awards, result, sid):
    a = result.get("awards", {})
    entry = {k: v for k, v in a.items() if v}
    if entry:
        # 保留已存在的 best_quote_by / highlight，sessions-raw 欄位優先覆蓋其餘
        existing = awards.get(str(sid), {})
        awards[str(sid)] = {**existing, **entry}
    return awards

# 網站 renderMilestones() 有樣式與標籤的類型；LLM 回其他值（曾出現 "story"）一律歸 custom
MILESTONE_TYPES = {"start", "boss", "location", "achievement", "death", "item", "custom"}

def update_milestones(milestones, result, sid, session):
    for m in result.get("milestones", []):
        mtype = m.get("type", "custom")
        milestones.append({
            "type":       mtype if mtype in MILESTONE_TYPES else "custom",
            "icon":       m.get("icon", "✦"),
            "title":      m.get("title", ""),
            "desc":       m.get("desc", ""),
            "date":       session.get("date", ""),
            "session_id": sid,
        })
    return milestones

def as_list(v):
    return v if isinstance(v, list) else [v]

# 註：原 update_roast_stats() 已移除——roast-stats.json 改由 regen_roast_quotes.py
# 獨家管理（單一事實來源），避免與本檔重複寫入同一檔案互相覆蓋。

# ── 故事生成 ────────────────────────────────────────────────
def gemini_story(session, prev_chapters):
    text = session_to_text(session)
    sid  = session["id"]

    prev_ctx = ""
    if prev_chapters:
        summaries = "\n".join(
            f"- {ch['title']}（第{ch['session_id']}集）"
            for ch in prev_chapters[-3:]
        )
        prev_ctx = f"\n\n前幾章已發生：\n{summaries}\n請在行文中保持與前章的連貫感。"

    prompt = f"""你是一位以喬治·馬丁（George R.R. Martin）風格著稱的奇幻小說家。
請將以下柏德之門3跑團記錄，改寫成一章奇幻小說（繁體中文，約1000-1500字）。

要求：
- 第三人稱敘事；史詩氣氛；豐富的環境描寫與感官細節
- 角色名保留：影心、阿斯代倫、曹、卡拉克、貓咕咕
- 徹底移除遊戲術語（HP、AC、法術欄、擲骰、命中率、技能等），改用敘事語言
- 保留真實發生的事件，但以散文奇幻風格呈現
- 章節開頭一句強烈的環境或氛圍描寫
- 包含角色的內心戲與奇幻化後的對話
- 結尾留有餘韻，帶出下一步的懸念{prev_ctx}

跑團記錄（第{sid}集 《{session['title']}》）：
{text}

請以純 JSON 格式回傳（不加說明文字或 markdown）：
{PRONOUN_RULE}
{{"title": "本章標題（10字內，文學風格）", "text": "小說正文（純文字，段落以空行分隔）"}}"""

    for attempt in range(1, 3):
        try:
            result = llm.run(prompt, task="story_us", ident=sid, text=text, timeout=600)
        except subprocess.TimeoutExpired:
            print(f"  ⚠ 故事生成超時（第 {attempt}/2 次）")
            continue
        if result.returncode != 0:
            print(f"  ⚠ Gemini 錯誤：{result.stderr[:200]}")
            return None
        output = result.stdout.strip()
        json_match = re.search(r'\{[\s\S]*\}', output)
        if json_match:
            try:
                return json.loads(json_match.group(), strict=False)
            except json.JSONDecodeError:
                pass
        print(f"  ⚠ 故事 JSON 解析失敗（第 {attempt}/2 次），原始回應：{output[:200]}")
    return None

def update_story(story, session):
    chapters = story.get("chapters", [])
    sid = session["id"]
    if any(ch["session_id"] == sid for ch in chapters):
        return story
    result = gemini_story(session, chapters)
    if result and result.get("text"):
        chapters.append({
            "session_id": sid,
            "title":      result.get("title", session["title"]),
            "text":       result["text"],
        })
        story["chapters"] = sorted(chapters, key=lambda c: c["session_id"])
    return story

# ── 重建邏輯 ────────────────────────────────────────────────────
def reset_accumulated_stats(char_stats, awards, milestones, roast_stats):
    """清空所有由 update_stats.py 管理的累計欄位，保留 ai_intro 等靜態欄位。"""
    for c in char_stats.get("characters", []):
        c["deaths"] = 0
        c["downed"] = 0
        c["death_notes"] = []
        c["mvp_count"] = 0
        c.setdefault("duels", {})
        c["duels"]["wins"]       = 0
        c["duels"]["losses"]     = 0
        c["duels"]["draws"]      = 0
        c["duels"]["highlights"] = []
        c["duels"].pop("detail", None)  # 移除舊格式
    char_stats["matchups"] = []
    # 保留由獨立腳本填充的欄位（best_quote_by / highlight），重建時不重跑
    PRESERVED_FIELDS = ("best_quote_by", "highlight")
    preserved = {k: {f: v[f] for f in PRESERVED_FIELDS if v.get(f)}
                 for k, v in awards.items()}
    awards.clear()
    for k, v in preserved.items():
        if v:
            awards[k] = v
    milestones.clear()
    # roast_stats 不在此重置：由 regen_roast_quotes.py 獨家管理
    return char_stats, awards, milestones, roast_stats

def rebuild_all_from_raw(sessions, char_stats, awards, milestones, roast_stats):
    """從 sessions-raw/ 全量重算所有統計（不含故事）。"""
    char_stats, awards, milestones, roast_stats = reset_accumulated_stats(
        char_stats, awards, milestones, roast_stats
    )
    count = 0
    for session in sorted(sessions, key=lambda s: s["id"]):
        sid = session["id"]
        result = load_raw(sid)
        if result is None:
            continue
        char_stats  = update_character_stats(char_stats, result, sid)
        awards      = update_awards(awards, result, sid)
        milestones  = update_milestones(milestones, result, sid, session)
        # roast 不在此重建：改由 regen_roast_quotes.py 為唯一事實來源
        count += 1
    print(f"  ✓ 從 {count} 集 sessions-raw/ 重建完成")
    return char_stats, awards, milestones, roast_stats

# ── 主程式 ─────────────────────────────────────────────────────
def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--reprocess", type=int, metavar="SESSION_ID",
                        help="重新萃取指定集數後全量重建")
    parser.add_argument("--rebuild", action="store_true",
                        help="從現有 sessions-raw/ 全量重建，不呼叫 Gemini")
    args = parser.parse_args()

    all_sessions = load_json(DATA / "sessions.json", [])
    sessions     = [s for s in all_sessions if not s.get("placeholder") and s.get("content")]
    char_stats   = load_json(DATA / "character-stats.json", {"characters": []})
    awards       = load_json(DATA / "awards.json", {})
    milestones   = load_json(DATA / "milestones.json", [])
    roast_stats  = load_json(DATA / "roast-stats.json",
                             {"matrix": [], "highlights": [], "total": 0})
    story        = load_json(DATA / "story.json", {"chapters": []})

    def save_all():
        save_json(DATA / "character-stats.json", char_stats)
        save_json(DATA / "awards.json",          awards)
        save_json(DATA / "milestones.json",      milestones)
        # roast-stats.json 由 regen_roast_quotes.py 獨家管理，update_stats 不再寫入
        # （避免兩套系統重複寫同一檔、互相覆蓋）

    # ── --rebuild：從現有 sessions-raw/ 重建，不呼叫 Gemini
    if args.rebuild:
        print("🔄 從 sessions-raw/ 全量重建統計...")
        char_stats, awards, milestones, roast_stats = rebuild_all_from_raw(
            sessions, char_stats, awards, milestones, roast_stats
        )
        save_all()
        print("✅ 重建完成")
        return

    # ── 決定哪些集需要萃取
    if args.reprocess:
        target = next((s for s in sessions if s["id"] == args.reprocess), None)
        if not target:
            print(f"❌ 找不到第 {args.reprocess} 集")
            sys.exit(1)
        raw_path(args.reprocess).unlink(missing_ok=True)
        # 同步清除 count_praised / count_combat_contrib 的 processed 標記
        for pf in [DATA / ".praised_processed.json", DATA / ".combat_contrib_processed.json"]:
            if pf.exists():
                ids = load_json(pf, [])
                if args.reprocess in ids:
                    save_json(pf, sorted(i for i in ids if i != args.reprocess))
        to_extract = [target]
        print(f"🔄 重新萃取第 {args.reprocess} 集\n")
    else:
        to_extract = [s for s in sessions if needs_extract(s)]

    if not to_extract:
        print("✓ 沒有新集數需要處理")
        return

    print(f"發現 {len(to_extract)} 集待萃取...\n")
    newly_extracted = []

    # ── 階段一：萃取並落盤 sessions-raw/
    for session in to_extract:
        sid = session["id"]
        print(f"📖 {session['chapter']} 《{session['title']}》")
        text   = session_to_text(session)
        result = gemini_analyze(text, sid)
        if not result:
            print("  ⚠ 分析失敗，跳過\n")
            continue
        save_raw(sid, result, content_fingerprint(session.get("content", [])))
        newly_extracted.append(session)
        deaths = result.get("deaths", [])
        duels  = result.get("duels", [])
        ms     = result.get("milestones", [])
        print(f"  陣亡/倒地：{len(deaths)} 筆  決鬥：{len(duels)} 場  里程碑：{len(ms)} 條  ✓ 已存\n")

    if not newly_extracted:
        print("✓ 無新資料")
        return

    # ── 階段二：全量重建統計（idempotent，永遠從乾淨狀態算起）
    print("🔄 重建統計...")
    char_stats, awards, milestones, roast_stats = rebuild_all_from_raw(
        sessions, char_stats, awards, milestones, roast_stats
    )
    save_all()
    print("✓ 統計 JSON 已儲存\n")

    # ── 階段三：故事生成
    # Claude 模式交給 gen_story.py 統一出題，避免同一章出現兩份不同 prompt 的待辦
    if llm.mode() == "claude":
        print("ℹ️  Claude 模式：故事章節由 gen_story.py 產生待辦")
        return
    failed = []
    for session in newly_extracted:
        if args.reprocess:
            story["chapters"] = [
                ch for ch in story.get("chapters", [])
                if ch["session_id"] != session["id"]
            ]
        if any(ch["session_id"] == session["id"] for ch in story.get("chapters", [])):
            # 已有章節（例如先前由 gen_story.py 補過）：update_story 會直接跳過，
            # 章數不變不代表失敗（S35 曾因此誤報「故事生成失敗」）
            print(f"✓ 第 {session['id']} 集故事章節已存在，略過")
            continue
        print(f"✍ 生成第 {session['id']} 集故事章節...")
        before = len(story.get("chapters", []))
        story  = update_story(story, session)
        if len(story.get("chapters", [])) > before:
            save_json(DATA / "story.json", story)
            print("  ✓ 已存")
        else:
            failed.append(session["id"])
            print("  ⚠ 故事生成失敗")

    if failed:
        print(f"\n⚠ 第 {failed} 集故事缺失——統計已存妥，稍後執行 "
              f"`python3 gen_story.py` 即可補齊（不影響其他資料）")
    else:
        print("\n✓ 所有故事章節已儲存")

if __name__ == "__main__":
    main()
