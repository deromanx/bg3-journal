#!/usr/bin/env python3
"""
verify_data.py — 資料一致性驗證器（pipeline 最後關卡）

四類檢查：
  A. 結構一致性：個人統計 vs 衍生來源（matchup 矩陣、awards、by_session 合計）
  B. 文案脫鉤：AI 生成的 prose（ai_intro / death_narrative / achievements）
     內嵌的累計數字，是否與真實統計一致。
  C. 集數同步：最新集數的衍生資料是否都已生成、各 _note 集數字串是否過時。
  D. 部署產物：每集分享 stub（s/{id}.html）與 sessions 同步；
     app.js/style.css 有變更時 index.html 的 ?v= 是否已遞增。

設計動機：achievements、死亡敘述等由 Gemini 生成的文字會把「9次MVP」「14次陣亡」
這類累計數字寫死在句子裡。每次全量 rebuild 改變統計後，這些數字就過時；Gemini
重生成時也可能憑 context 幻覺出錯誤數字。本腳本同時攔截這兩種情況。

用法：
  python3 verify_data.py            # 印報告，有問題 exit 1
  python3 verify_data.py --warn     # 只警告，永遠 exit 0（pipeline 用，不阻斷）
"""

import json, re, sys, argparse, subprocess
from pathlib import Path
from collections import defaultdict

BASE = Path(__file__).parent
DATA = Path(__file__).parent / "data"
CHARS = ["影心", "阿斯代倫", "曹", "卡拉克", "貓咕咕"]


def load(name, default):
    p = DATA / name
    try:
        return json.loads(p.read_text("utf-8"))
    except Exception:
        return default


def as_list(v):
    return v if isinstance(v, list) else [v]


def ground_truth():
    """從各資料檔算出每位角色的權威統計數字。"""
    cs = load("character-stats.json", {"characters": []})
    aw = load("awards.json", {})
    roast = load("roast-stats.json", {})
    ff = load("ff-stats.json", {})

    gt = {c["char"]: {} for c in cs["characters"]}

    # MVP：以 awards.json 為準（gen_awards.py 的權威來源）
    mvp = defaultdict(int)
    for e in aw.values():
        if e.get("mvp") in gt:
            mvp[e["mvp"]] += 1

    # 靠北：pairwise 與 from/to 合計
    rfrom = defaultdict(int)
    rto = defaultdict(int)
    rpairs = defaultdict(set)   # 每位角色涉及的所有配對數字（from 或 to 任一方）
    for m in roast.get("matrix", []):
        rfrom[m["from"]] += m["count"]
        rto[m["to"]] += m["count"]
        rpairs[m["from"]].add(m["count"])
        rpairs[m["to"]].add(m["count"])

    # 友軍傷害
    ff_perp = defaultdict(int)
    ff_victim = defaultdict(int)
    for i in ff.get("incidents", []):
        ff_perp[i.get("perp")] += 1
        ff_victim[i.get("victim")] += 1

    for c in cs["characters"]:
        n = c["char"]
        d = c.get("duels", {})
        gt[n] = {
            "deaths": c.get("deaths", 0),
            "downed": c.get("downed", 0),
            "wins": d.get("wins", 0),
            "losses": d.get("losses", 0),
            "draws": d.get("draws", 0),
            "mvp": mvp[n],
            "ff_perp": ff_perp[n],
            "ff_victim": ff_victim[n],
            "roast_from": rfrom[n],
            "roast_to": rto[n],
            # 靠北合法集合：主動/被動合計 + 所有相關配對值（容許 total 或 pairwise 措辭）
            "roast_ok": {rfrom[n], rto[n]} | rpairs[n],
        }
    return cs, gt


# ── A. 結構一致性 ──────────────────────────────────────────────
def check_structural(cs, gt):
    issues = []
    aw = load("awards.json", {})
    matchups = cs.get("matchups", [])

    # mvp_count vs awards.json
    for c in cs["characters"]:
        n = c["char"]
        if c.get("mvp_count", 0) != gt[n]["mvp"]:
            issues.append(f"{n}: mvp_count={c.get('mvp_count')} 但 awards.json 實際為 {gt[n]['mvp']}")

    # 決鬥個人 vs matchup 推算
    dw = defaultdict(int); dl = defaultdict(int); dd = defaultdict(int)
    for m in matchups:
        c0, c1 = m["chars"]; w0, w1 = m["wins"]; dr = m.get("draws", 0)
        dw[c0] += w0; dl[c0] += w1; dd[c0] += dr
        dw[c1] += w1; dl[c1] += w0; dd[c1] += dr
    for c in cs["characters"]:
        n = c["char"]; d = c.get("duels", {})
        if (dw[n], dl[n], dd[n]) != (d.get("wins",0), d.get("losses",0), d.get("draws",0)):
            issues.append(f"{n}: 決鬥個人 W{d.get('wins',0)}/L{d.get('losses',0)}/D{d.get('draws',0)} "
                          f"≠ matchup 推算 W{dw[n]}/L{dl[n]}/D{dd[n]}")

    # deaths vs death_notes 長度
    for c in cs["characters"]:
        n = c["char"]
        if c.get("deaths", 0) != len(c.get("death_notes", [])):
            issues.append(f"{n}: deaths={c.get('deaths')} 但 death_notes 有 {len(c.get('death_notes',[]))} 條")

    # praised / combat_contrib total vs by_session 合計
    for c in cs["characters"]:
        n = c["char"]
        for tot, by in [("praised", "praised_by_session"),
                        ("combat_contrib", "combat_contrib_by_session")]:
            s = sum(c.get(by, {}).values())
            if c.get(tot, 0) != s:
                issues.append(f"{n}: {tot}={c.get(tot,0)} ≠ {by} 合計 {s}")
    return issues


# ── B. 文案佔位符檢查 ──────────────────────────────────────────
# 資料已改用佔位符（{deaths} 等），由 app.js 渲染時注入真實值，數字永遠同步。
# 驗證器的職責因此轉為：偵測「該用佔位符卻寫死的裸數字」——Gemini 漏用佔位符
# 時會留下裸數字，未來統計變動就脫鉤。各 pattern 命中即代表應改佔位符。
# 例外（合法的裸數字，不攔截）：集數編號 S20/第10集、單次傷害值、對特定人的配對靠北。

# (正則, 應改用的佔位符, 說明)。命中即視為該佔位符化。
BARE_PATTERNS = [
    (r"\d+\s*次(?:陣亡|死亡)", "deaths", "陣亡次數"),
    (r"(?:陣亡|死亡)\s*\d+\s*次", "deaths", "陣亡次數"),
    (r"\d+\s*[次場]\s*MVP", "mvp", "MVP次數"),
    (r"MVP\s*\d+\s*[次場]", "mvp", "MVP次數"),
    (r"\d+\s*次倒地", "downed", "倒地次數"),
    (r"倒地\s*\d+\s*次", "downed", "倒地次數"),
    (r"\d+\s*勝\s*\d+\s*敗(?:\s*\d+\s*平)?", "wins/losses/draws", "決鬥戰績"),
    (r"\d+\s*次友(?:軍|傷)", "ff_perp/ff_victim", "友軍傷害次數"),
]

# 靠北裸數字（須排除「對X」配對語境，配對是合法裸數字）。
ROAST_BARE = [
    r"(?:靠北|吐槽|嘲諷|開噴|回敬)(?:達|了)?\s*\d+\s*次",
    r"\d+\s*次(?:靠北|吐槽|嘲諷)",
]


def check_prose(cs, gt, warn):
    """偵測 prose 內該用佔位符卻寫死的裸統計數字。"""
    issues = []
    for c in cs["characters"]:
        n = c["char"]

        fields = [("ai_intro", c.get("ai_intro", "")),
                  ("death_narrative", c.get("death_narrative", ""))]
        for i, a in enumerate(c.get("achievements", [])):
            fields.append((f"achievements[{i}].name", a.get("name", "")))
            fields.append((f"achievements[{i}].desc", a.get("desc", "")))

        for fname, text in fields:
            for pat, ph, label in BARE_PATTERNS:
                for m in re.finditer(pat, text):
                    issues.append(
                        f"{n}.{fname}: {label}「{m.group(0).strip()}」是寫死的裸數字，"
                        f"應改用佔位符 {{{ph}}}"
                    )
            # 靠北：排除「對X」配對
            for pat in ROAST_BARE:
                for m in re.finditer(pat, text):
                    prefix = text[max(0, m.start() - 5):m.start()]
                    if "對" in prefix and any(ch in prefix for ch in CHARS):
                        continue  # 配對靠北，合法裸數字
                    issues.append(
                        f"{n}.{fname}: 靠北「{m.group(0).strip()}」是寫死的裸數字，"
                        f"應改用佔位符 {{roast_from}} 或 {{roast_to}}"
                    )
    return issues


# ── C. 集數同步檢查 ─────────────────────────────────────────────
def check_session_sync():
    """確認最新集數的衍生資料都已生成，且 _note 集數字串未過時。"""
    issues = []
    sessions = load("sessions.json", [])
    real_ids = [s["id"] for s in sessions
                if not s.get("placeholder") and s.get("content")]
    if not real_ids:
        return issues
    n_sessions = len(real_ids)
    latest = max(real_ids)

    # C1. 最新集覆蓋：roast / awards 每集必有衍生資料；缺即代表對應腳本漏跑。
    #     （praise / ff 某集可能合法零事件，故不檢查其最新集覆蓋）
    roast = load("roast-stats.json", {})
    roast_sessions = {h.get("session") for h in roast.get("highlights", [])}
    if latest not in roast_sessions:
        issues.append(f"靠北統計缺最新第 {latest} 集（roast-stats highlights 未含），"
                      f"regen_roast_quotes.py 可能漏跑")

    aw = load("awards.json", {})
    if str(latest) not in aw and latest not in aw:
        issues.append(f"獎項缺最新第 {latest} 集（awards.json 無此 key），gen_awards.py 可能漏跑")

    # 核心萃取：update_stats.py 單集 Gemini 失敗只印「分析失敗，跳過」，
    # 該集陣亡/決鬥/里程碑全缺而其他檢查照樣通過（S35 實例）
    if not (DATA / "sessions-raw" / f"{latest}.json").exists():
        issues.append(f"第 {latest} 集未萃取（sessions-raw/{latest}.json 不存在），重跑 update_stats.py")

    # 日誌頁戰報數字列
    if str(latest) not in load("session-stats.json", {}):
        issues.append(f"每集數據摘要缺第 {latest} 集，重跑 gen_session_stats.py")

    # 故事章節：gen_story.py 單集 JSON 解析失敗只印警告不中斷（S35 實例）
    story = load("story.json", {"chapters": []})
    if latest not in {c.get("session_id") for c in story.get("chapters", [])}:
        issues.append(f"故事集缺最新第 {latest} 集（story.json 無此章），重跑 gen_story.py")

    # C2. 角色逐集處理進度 marker
    for marker, script in [(".praised_processed.json", "count_praised.py"),
                           (".combat_contrib_processed.json", "count_combat_contrib.py")]:
        done = load(marker, [])
        if isinstance(done, list) and latest not in done:
            issues.append(f"{marker} 未含第 {latest} 集，{script} 未處理最新集")

    # C3. 過時集數字串：掃描各 JSON 的 _note，比對「分析 N 集 / 共 N 集」
    pat = re.compile(r"(?:分析|共)\s*(\d+)\s*集")
    for fname in ["roast-stats.json", "praise-stats.json", "ff-stats.json",
                  "milestones.json", "story.json"]:
        d = load(fname, None)
        note = d.get("_note", "") if isinstance(d, dict) else ""
        for m in pat.finditer(note):
            if int(m.group(1)) != n_sessions:
                issues.append(f"{fname} _note 集數過時：「{m.group(0)}」應為 {n_sessions} 集")
    return issues


# ── C2. 靠北／稱讚重複檢查（最新集）────────────────────────────
def check_social_dups():
    """同一事件只能呈現一次：最新集的 roast／praise 不得有相同原句。

    只抓可確定的情形（正規化後原句相同或互相包含）：
      - 同一句同時被列為靠北與稱讚
      - 同一份清單內同一句列兩次
    「同一事件被拆成多句多筆」無法可靠自動判斷，由作答時依 prompt 規則合併。
    只檢查最新集：歷史資料另行清理，避免每次更新都被舊帳卡住。
    """
    meta = load("sessions-meta.json", [])
    ids = [m["id"] for m in meta if not m.get("placeholder")]
    if not ids:
        return []
    sid = max(ids)
    norm = lambda t: re.sub(r"[^\w]", "", t or "")
    def pick(name):
        return [q for q in load(name, {}).get("quotes", []) if q.get("session") == sid]
    def same(a, b):
        x, y = norm(a.get("quote")), norm(b.get("quote"))
        return len(x) >= 4 and len(y) >= 4 and (x in y or y in x)
    roast, praise = pick("roast-stats.json"), pick("praise-stats.json")
    issues = []
    for a in roast:
        for b in praise:
            if same(a, b):
                issues.append(f"S{sid} 同一句同時列為靠北與稱讚：「{a.get('quote')}」，依語氣只留一邊")
    for label, qs in (("靠北", roast), ("稱讚", praise)):
        for i, a in enumerate(qs):
            for b in qs[i + 1:]:
                if same(a, b):
                    issues.append(f"S{sid} {label}重複列同一句：「{a.get('quote')}」／「{b.get('quote')}」，合併為一筆")
    return issues


# ── D. 部署產物檢查 ─────────────────────────────────────────────
def check_pronouns():
    """AI 文案欄位不得用「她／妳」（使用者定案：所有角色一律用「他」）。

    只掃 AI 產生的 prose；逐字台詞（quote / quotes[].text）照錄不檢查。
    """
    pat = re.compile("[她妳]")
    hits = []

    def scan(fname, label, s):
        if isinstance(s, str) and pat.search(s):
            hits.append(f"{fname} {label}")

    for ch in load("story.json", {"chapters": []}).get("chapters", []):
        scan("story.json", f"S{ch.get('session_id')}", ch.get("text", "") + ch.get("title", ""))
    for c in load("character-stats.json", {}).get("characters", []):
        for k in ("ai_intro", "death_narrative"):
            scan("character-stats.json", f"{c.get('char')}.{k}", c.get(k))
        for n in c.get("death_notes", []):
            scan("character-stats.json", f"{c.get('char')}.death_notes", n)
        for a in c.get("achievements", []) or []:
            scan("character-stats.json", f"{c.get('char')}.achievements", (a.get("name") or "") + (a.get("desc") or ""))
    for sid, a in load("awards.json", {}).items():
        for k in ("highlight", "mvp_reason", "worst_moment"):
            scan("awards.json", f"S{sid}.{k}", a.get(k) if isinstance(a, dict) else None)
    for m in load("milestones.json", []):
        scan("milestones.json", f"S{m.get('session_id')}", (m.get("title") or "") + (m.get("desc") or ""))
    for i in load("ff-stats.json", {}).get("incidents", []):
        scan("ff-stats.json", f"S{i.get('session')}", i.get("desc"))
    for fname in ("roast-stats.json", "praise-stats.json"):
        d = load(fname, {})
        for k in ("highlights", "quotes"):
            for e in d.get(k, []):
                scan(fname, f"S{e.get('session')}.{k}.desc", e.get("desc"))
    if not hits:
        return []
    return [f"AI 文案用了「她／妳」{len(hits)} 處（一律改「他」）：{hits[:6]}"]


def check_death_refs():
    """death_narrative 提到的集數必須出自該角色的 death_notes（擋把倒地／決鬥寫成陣亡）。"""
    issues = []
    for c in load("character-stats.json", {}).get("characters", []):
        noted = {int(x) for n in c.get("death_notes", []) for x in re.findall(r"第(\d+)集", str(n))}
        narr = c.get("death_narrative") or ""
        cited = {int(x) for x in re.findall(r"(?:S|第)(\d+)集?", narr)}
        bad = sorted(cited - noted)
        if bad:
            issues.append(f"{c.get('char')}: death_narrative 提到 S{bad} 但陣亡紀錄沒有這集的死亡，"
                          f"重跑 gen_char_summaries.py")
    return issues


def check_milestone_types():
    """里程碑 type 必須是網站有樣式的類型（update_stats.MILESTONE_TYPES）。"""
    ok = {"start", "boss", "location", "achievement", "death", "item", "custom"}
    bad = [f"S{m.get('session_id')}「{m.get('title')}」={m.get('type')}"
           for m in load("milestones.json", []) if m.get("type", "custom") not in ok]
    return [f"里程碑類型網站不支援（改 custom）：{bad}"] if bad else []


def check_deploy_artifacts():
    """分享 stub 與 sessions 同步；asset 有變更時 ?v= 應已遞增。"""
    issues = []

    # D1. 每個非 placeholder 集數都要有 s/{id}.html；多出來的 stub 視為孤兒
    meta = load("sessions-meta.json", [])
    want = {s["id"] for s in meta if not s.get("placeholder")}
    have = {int(p.stem) for p in (BASE / "s").glob("*.html") if p.stem.isdigit()} \
        if (BASE / "s").is_dir() else set()
    for sid in sorted(want - have):
        issues.append(f"缺第 {sid} 集分享頁 s/{sid}.html，gen_share_pages.py 可能漏跑")
    for sid in sorted(have - want):
        issues.append(f"s/{sid}.html 是孤兒 stub（無對應集數），可刪除")

    # D1b. 故事拆檔（data/story/）須與 story.json 同步：目錄、章數、全文一致
    story = load("story.json", {"chapters": []})
    want_story = {c["session_id"]: c.get("text", "") for c in story.get("chapters", [])}
    index = load("story/index.json", {"chapters": []})
    if {c["session_id"] for c in index.get("chapters", [])} != set(want_story):
        issues.append("data/story/index.json 與 story.json 章節不同步，gen_story_split.py 可能漏跑")
    else:
        for sid, text in want_story.items():
            if load(f"story/{sid}.json", {}).get("text") != text:
                issues.append(f"data/story/{sid}.json 與 story.json 內容不同步，重跑 gen_story_split.py")
                break

    # D3. 週測題庫：題目結構合法、不含本名；最新集要有題目（情節題缺 = 還沒用 Claude 出題）
    bank = load("quiz/bank.json", {}).get("questions", [])
    real_names = ['游尚傑', '林昱宇', '曹祐誠', '丁丁', '昱如']
    bad = [q.get("id") for q in bank
           if not (2 <= len(q.get("options", [])) <= 4)
           or len(set(q["options"])) != len(q["options"])
           or not (0 <= q.get("answer", -1) < len(q["options"]))
           or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", q.get("added", ""))
           or not isinstance(q.get("round"), int)]
    if bad:
        issues.append(f"週測題庫有 {len(bad)} 題結構錯誤（選項/answer/added/round）：{bad[:5]}，重跑 gen_quiz.py")
    if bank:   # 本輪（最大 round）要有分享頁，key 規則同 gen_share_pages／前端 quizRoundOf
        cur = max(q.get("round", 0) for q in bank)
        page = BASE / "q" / f"{ {35: '2026-W42'}.get(cur, f'S{cur}') }.html"
        if not page.exists():
            issues.append(f"缺本輪週測分享頁 {page.name}，重跑 gen_share_pages.py")
    leaked = [q["id"] for q in bank if any(n in json.dumps(q, ensure_ascii=False) for n in real_names)]
    if leaked:
        issues.append(f"週測題庫有 {len(leaked)} 題含玩家本名：{leaked[:5]}")
    ids = [m["id"] for m in meta if not m.get("placeholder")]
    if bank and ids:
        latest_kinds = {q["kind"] for q in bank if q["sid"] == max(ids)}
        if not latest_kinds:
            issues.append(f"週測題庫沒有第 {max(ids)} 集的題目，重跑 gen_quiz.py")
        elif "plot" not in latest_kinds:
            issues.append(f"週測題庫缺第 {max(ids)} 集情節題：依 /bg3-update 步驟由 Claude 出題（import_quiz.py --dump {max(ids)}）")
    elif ids:
        issues.append("缺週測題庫 data/quiz/bank.json，重跑 gen_quiz.py")

    # D2. 前端資源（app.js / style.css / data JSON）相對 HEAD 有變更時，
    #     index.html 對應版本號須已遞增（逐一比對版本號，不只看 index.html 有沒有改）
    try:
        from bump_versions import stale_tokens
        for name, why in stale_tokens():
            issues.append(f"{name} {why}，部署後瀏覽器會吃到舊快取（跑 bump_versions.py）")
    except Exception:
        pass  # 非 git 環境時跳過此檢查
    return issues


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--warn", action="store_true", help="只警告不阻斷（exit 0）")
    args = ap.parse_args()

    cs, gt = ground_truth()
    structural = check_structural(cs, gt)
    prose = check_prose(cs, gt, args.warn)
    sync = check_session_sync() + check_social_dups() + check_pronouns() + check_death_refs() + check_milestone_types()
    deploy = check_deploy_artifacts()

    print("═" * 56)
    print("資料一致性驗證")
    print("═" * 56)

    if structural:
        print(f"\n⚠ 結構一致性問題（{len(structural)}）：")
        for s in structural:
            print(f"  • {s}")
    else:
        print("\n✓ 結構一致性：個人統計 / matchup / awards / by_session 全部對齊")

    if prose:
        print(f"\n⚠ 文案寫死裸數字（{len(prose)}）：")
        for s in prose:
            print(f"  • {s}")
        print("\n  → 這些數字未來統計變動就會脫鉤；應改用佔位符（見 placeholders.py），"
              "\n    手動改或重跑 gen_char_*.py（prompt 已要求輸出佔位符）")
    else:
        print("✓ 文案佔位符：ai_intro / death_narrative / achievements 無寫死的統計裸數字")

    if sync:
        print(f"\n⚠ 集數同步問題（{len(sync)}）：")
        for s in sync:
            print(f"  • {s}")
        print("\n  → 最新集衍生資料漏生成時重跑對應腳本；_note 集數過時則手動更新字串")
    else:
        print("✓ 集數同步：最新集衍生資料齊全，各 _note 集數字串無過時")

    if deploy:
        print(f"\n⚠ 部署產物問題（{len(deploy)}）：")
        for s in deploy:
            print(f"  • {s}")
        print("\n  → 缺 stub 重跑 gen_share_pages.py；故事不同步重跑 gen_story_split.py；?v= 未遞增則重跑 update_all.sh 尾段或手動遞增")
    else:
        print("✓ 部署產物：分享 stub、故事拆檔與集數同步，asset 版本號無過時")

    total = len(structural) + len(prose) + len(sync) + len(deploy)
    print()
    if total == 0:
        print("✅ 全部通過")
        return 0
    print(f"❌ 共 {total} 項不一致")
    return 0 if args.warn else 1


if __name__ == "__main__":
    sys.exit(main())
