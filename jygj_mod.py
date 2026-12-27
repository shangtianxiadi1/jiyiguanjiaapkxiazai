#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
记忆管家 · 社区审核助手（命令行版）

跟「管理员后台」APP 干同一件事，只是放在命令行里，方便用定时任务跑。

用法：
  python3 jygj_mod.py report            看一遍待审核（不动数据）
  python3 jygj_mod.py auto              按规则自动审：命中黑名单判违规，超时自动通过
  python3 jygj_mod.py auto --dry        只打印将要做什么，不真动
  python3 jygj_mod.py approve <id>      手动通过某条
  python3 jygj_mod.py reject <id>       手动判违规（会记一次违规）
  python3 jygj_mod.py requeue <id>      把已审核的退回待审核

评论（跟动态一样要过审）：
  python3 jygj_mod.py approve c:<评论id>   通过某条评论
  python3 jygj_mod.py reject  c:<评论id>   判评论违规（记一次违规）
  report / auto 会把待审评论一并列出来

规则（auto 时）：
  1. 正文或附日志命中 words.txt 里的词  → 判违规（下架 + 记 1 次违规）
  2. 其它                                → 一律不动，等人工审

没有任何"超时自动放行"：通过与否只由人来决定。

云端结构（跟 APP 一致）：
  community/Not reviewed/<id>/  post.json + 1.jpg…5.jpg
  community/Reviewed/<id>/
  community/Violations/<id>/
  community/comments/Not reviewed/<动态id>/<评论id>.json
  community/comments/Reviewed/<动态id>/<评论id>.json
  community/comments/Violations/<动态id>/<评论id>.json
  community/history/<账号编号>.json  {num,count,items:[{id,ts,by}]}
"""

import argparse
import base64
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
import urllib.error

DAV_ROOT = os.environ.get("JYGJ_DAV", "https://dav.jianguoyun.com/dav/jygj/")
USER = os.environ.get("JYGJ_USER", "3988565968@qq.com")
PASS = os.environ.get("JYGJ_PASS", "af3e2tpurkqzriux")

NOT = "community/Not reviewed/"
REVIEWED = "community/Reviewed/"
VIOL = "community/Violations/"
HIST = "community/history/"
CMT_NOT = "community/comments/Not reviewed/"
CMT_RV = "community/comments/Reviewed/"
CMT_VIOL = "community/comments/Violations/"
INTERACT = "community/interact/"

AUTH = "Basic " + base64.b64encode((USER + ":" + PASS).encode()).decode()


def url_of(path):
    return DAV_ROOT + urllib.parse.quote(path.lstrip("/"), safe="/-_.~")


def req(method, path, body=None, headers=None):
    h = {"Authorization": AUTH, "User-Agent": "JYGJ-Mod/1.0"}
    if headers:
        h.update(headers)
    r = urllib.request.Request(url_of(path), data=body, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=60) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except Exception as e:
        return -1, str(e).encode()


def get(path):
    code, body = req("GET", path)
    if 200 <= code < 300:
        return body.decode("utf-8", "replace")
    return None


def get_bytes(path):
    code, body = req("GET", path)
    return body if 200 <= code < 300 else None


def put(path, data):
    if isinstance(data, str):
        data = data.encode("utf-8")
    code, _ = req("PUT", path, body=data,
                  headers={"Content-Type": "application/octet-stream"})
    return 200 <= code < 300


def mkcol(path):
    code, _ = req("MKCOL", path)
    return code in (200, 201, 204, 405)


def delete(path):
    code, _ = req("DELETE", path)
    return 200 <= code < 300 or code == 404


def list_dir(path):
    code, body = req("PROPFIND", path, headers={"Depth": "1"})
    if not 200 <= code < 300:
        return []
    names = re.findall(rb"<[^>]*href>([^<]*)</[^>]*href>", body)
    out = []
    for raw in names:
        href = urllib.parse.unquote(raw.decode("utf-8", "replace")).rstrip("/")
        name = href.split("/")[-1]
        if name and name != path.rstrip("/").split("/")[-1]:
            out.append(name)
    return out


def move(src, dst, verify_name="post.json"):
    """MOVE 不可全信：返回 2xx 也要回头确认目标里真有文件，没有再手动搬。"""
    code, _ = req("MOVE", src, headers={
        "Destination": url_of(dst),
        "Overwrite": "T",
    })
    if 200 <= code < 300 and get(dst.rstrip("/") + "/" + verify_name) is not None:
        return True, "move"
    # 兜底：读 → 写 → 删
    files = [n for n in list_dir(src) if n == "post.json" or re.match(r"^\d+\.jpg$", n)]
    if not files:
        return False, "源目录没东西（MOVE HTTP %s）" % code
    mkcol(dst)
    ok = True
    for n in files:
        b = get_bytes(src.rstrip("/") + "/" + n)
        if b is None or not put(dst.rstrip("/") + "/" + n, b):
            ok = False
    if not ok or get(dst.rstrip("/") + "/" + verify_name) is None:
        return False, "手动搬运失败（MOVE HTTP %s）" % code
    for n in files:
        delete(src.rstrip("/") + "/" + n)
    delete(src)
    return True, "copy+delete"


def move_file(src, dst):
    """挪单个文件：MOVE 返回 2xx 也可能没动，必须回头确认目标读得到。"""
    mkcol(dst.rsplit("/", 1)[0])
    code, _ = req("MOVE", src, headers={"Destination": url_of(dst), "Overwrite": "T"})
    if 200 <= code < 300 and get(dst) is not None:
        return True, "move"
    b = get_bytes(src)
    if b is None:
        return False, "源文件读不到（MOVE HTTP %s）" % code
    if not put(dst, b):
        return False, "写入目标失败（MOVE HTTP %s）" % code
    delete(src)
    return (get(dst) is not None), "copy+delete"


def notify_comment(c):
    """评论通过时，给被评论的动态作者留一条互动通知（跟 APP 端一致）"""
    owner = c["to"] or (c["post"].split("_")[-1] if "_" in c["post"] else "")
    if not re.match(r"^\d{6}$", owner or ""):
        return
    if owner == c["from"]:
        return
    path = INTERACT + owner + ".json"
    try:
        old = json.loads(get(path) or "[]")
        if not isinstance(old, list):
            old = []
    except Exception:
        old = []
    item = {"id": c["id"], "post": c["post"], "from": c["from"], "to": owner,
            "text": c["text"], "ts": c["ts"], "kind": "comment"}
    if c["replyTo"]:
        item["replyTo"] = c["replyTo"]
    mkcol(INTERACT)
    put(path, json.dumps([item] + old[:79], ensure_ascii=False))


# ---------------- 数据 ----------------

def scan_cmts():
    """待审核评论：comments/Not reviewed/<动态id>/<评论id>.json"""
    out = []
    for pid in list_dir(CMT_NOT):
        if not re.match(r"^\d+_\d{6}$", pid):
            continue
        d = CMT_NOT + pid + "/"
        for n in list_dir(d):
            if not n.endswith(".json"):
                continue
            t = get(d + n)
            if t is None:
                continue
            try:
                o = json.loads(t)
            except Exception:
                continue
            out.append({
                "id": str(o.get("id") or n[:-5]),
                "post": pid,
                "from": str(o.get("from", "")),
                "to": str(o.get("to", "")),
                "text": o.get("text", ""),
                "ts": int(o.get("ts", 0)),
                "replyTo": str(o.get("replyTo", "")),
                "path": d + n,
            })
    out.sort(key=lambda c: c["ts"], reverse=True)
    return out


def decide_cmt(c, words):
    body = (c["text"] or "").lower()
    for w in words:
        if w and w in body:
            return "violation", "命中词「%s」" % w
    return "wait", "等人工"


def do_approve_cmt(c):
    ok, how = move_file(c["path"], CMT_RV + c["post"] + "/" + c["id"] + ".json")
    if ok:
        notify_comment(c)
    return ok, ("评论通过（%s）" % how if ok else "评论通过失败：" + how)


def do_reject_cmt(c, by="auto"):
    ok, how = move_file(c["path"], CMT_VIOL + c["post"] + "/" + c["id"] + ".json")
    if ok:
        add_violation(c["from"], "c:" + c["id"], by)
    return ok, ("评论判违规（%s）" % how if ok else "评论判违规失败：" + how)


def find_cmt(arg):
    key = arg.strip()
    if key.startswith("c:"):
        key = key[2:]
    for c in scan_cmts():
        if c["id"] == key:
            return c
    return None


def load_words():
    here = os.path.dirname(os.path.abspath(__file__))
    for p in (os.path.join(here, "words.txt"), "words.txt"):
        if os.path.exists(p):
            ws = []
            for line in open(p, encoding="utf-8"):
                s = line.strip()
                if s and not s.startswith("#"):
                    ws.append(s.lower())
            return ws
    return []


def scan():
    _HIST_ID_CACHE.clear()
    posts = []
    for n in list_dir(NOT):
        if not re.match(r"^\d+_\d{6}$", n):
            continue
        t = get(NOT + n + "/post.json")
        if t is None:
            continue
        try:
            o = json.loads(t)
        except Exception:
            continue
        log = o.get("log") or {}
        num = str(o.get("num", ""))
        posts.append({
            "id": n,
            "num": num,
            "text": o.get("text", ""),
            "images": o.get("images") or [],
            "log": (log.get("title", "") + "\n" + log.get("body", "")).strip(),
            "ts": int(o.get("ts", 0)),
            "dir": NOT + n + "/",
            "appealed": n in appealed_ids(num),
        })
    posts.sort(key=lambda p: p["ts"], reverse=True)
    return posts


def viol_count(num):
    if not num:
        return 0
    t = get(HIST + num + ".json")
    if not t:
        return 0
    try:
        return int(json.loads(t).get("count", 0))
    except Exception:
        return 0


_HIST_ID_CACHE = {}


def appealed_ids(num):
    """该编号在 history 里被判过违规的动态 id。
    某个 id 同时出现在「待审核」和这份记录里，说明作者点了申诉，退回来等人工复审。"""
    if not num:
        return set()
    if num in _HIST_ID_CACHE:
        return _HIST_ID_CACHE[num]
    ids = set()
    t = get(HIST + num + ".json")
    if t:
        try:
            for it in (json.loads(t).get("items") or []):
                pid = str(it.get("id") or "")
                if pid:
                    ids.add(pid)
        except Exception:
            pass
    _HIST_ID_CACHE[num] = ids
    return ids


def add_violation(num, pid, by="auto"):
    if not num:
        return
    path = HIST + num + ".json"
    try:
        o = json.loads(get(path) or "{}")
    except Exception:
        o = {}
    o.setdefault("num", num)
    o["count"] = int(o.get("count", 0)) + 1
    o.setdefault("items", []).append({"id": pid, "ts": int(time.time() * 1000), "by": by})
    mkcol(HIST)
    put(path, json.dumps(o, ensure_ascii=False))


def decide(p, words):
    body = (p["text"] + "\n" + p["log"]).lower()
    for w in words:
        if w and w in body:
            return "violation", "命中词「%s」" % w
    age = (time.time() * 1000 - p["ts"]) / 3600000.0
    return "wait", "等人工（已放 %.1f 小时）" % age


def do_approve(p):
    mkcol(REVIEWED)
    ok, how = move(p["dir"], REVIEWED + p["id"])
    return ok, ("通过（%s）" % how if ok else "通过失败：" + how)


def do_reject(p, by="auto"):
    mkcol(VIOL)
    ok, how = move(p["dir"], VIOL + p["id"])
    if ok:
        add_violation(p["num"], p["id"], by)
    return ok, ("判违规（%s）" % how if ok else "判违规失败：" + how)


def do_requeue(p):
    mkcol(NOT)
    ok, how = move(p["dir"], NOT + p["id"])
    return ok, ("退回待审核（%s）" % how if ok else "退回失败：" + how)


def shot(s, n=34):
    s = re.sub(r"\s+", " ", s or "").strip()
    return s[:n] + ("…" if len(s) > n else "")


# ---------------- 命令 ----------------

def cmd_report(args):
    posts = scan()
    cmts = scan_cmts()
    if not posts and not cmts:
        print("待审核：0 条动态、0 条评论")
        return 0
    print("待审核：%d 条（%s）" % (len(posts), time.strftime("%Y-%m-%d %H:%M")))
    words = load_words()
    for p in posts:
        act, why = decide(p, words)
        t = time.strftime("%Y-%m-%d %H:%M", time.localtime(p["ts"] / 1000)) if p["ts"] else "-"
        mark = "  【申诉 · 等人工审核】" if p["appealed"] else ""
        print("- %s  编号 %s  %s  图 %d  %s%s" % (p["id"], p["num"], t, len(p["images"]), "| " + shot(p["text"]), mark))
        vc = viol_count(p["num"])
        if p["appealed"]:
            note = "（该账号违规 %d 次）" % vc if vc else ""
            hit = "；正文命中黑名单词，但申诉条目不自动处置" if act == "violation" else ""
            print("    → 等人工复审：作者已申诉，这条以前被判过违规%s%s" % (note, hit))
        else:
            flag = "该判违规" if act == "violation" else "等人工"
            print("    → %s：%s%s" % (flag, why, ("（该账号违规 %d 次）" % vc) if vc else ""))
    n = sum(1 for p in posts if p["appealed"])
    if n:
        print("其中申诉待人工复审：%d 条" % n)

    if cmts:
        print("")
        print("评论待审：%d 条" % len(cmts))
        for c in cmts:
            act, why = decide_cmt(c, words)
            t = time.strftime("%Y-%m-%d %H:%M", time.localtime(c["ts"] / 1000)) if c["ts"] else "-"
            print("- c:%s  #%s 在 %s 下  %s  | %s" % (c["id"], c["from"], c["post"], t, shot(c["text"])))
            print("    → %s：%s" % ("该判违规" if act == "violation" else "等人工", why))
        print("通过某条：python3 jygj_mod.py approve c:<评论id>")
    return 0


def cmd_auto(args):
    posts = scan()
    cmts = scan_cmts()
    words = load_words()
    if not posts and not cmts:
        print("待审核：0 条，不用动")
        return 0
    if not words:
        print("提醒：没读到 words.txt，自动判违规这一条会失效")
    done = 0
    skipped = 0
    for p in posts:
        if p["appealed"]:
            skipped += 1
            print("- %s 申诉待复审，留给人工" % p["id"])
            continue
        act, why = decide(p, words)
        if act != "violation":
            continue
        if args.dry:
            print("- %s 将判违规：%s" % (p["id"], why))
            done += 1
            continue
        ok, msg = do_reject(p)
        print("- %s %s" % (p["id"], msg))
        if ok:
            done += 1
    # 评论：只自动判违规，绝不自动放行
    cdone = 0
    for c in cmts:
        act, why = decide_cmt(c, words)
        if act != "violation":
            continue
        if args.dry:
            print("- 评论 c:%s 将判违规：%s" % (c["id"], why))
            cdone += 1
            continue
        ok, msg = do_reject_cmt(c)
        print("- 评论 c:%s %s" % (c["id"], msg))
        if ok:
            cdone += 1
    if cmts:
        print("评论：本次处理 %d 条，其余 %d 条等人工" % (cdone, len(cmts) - cdone))

    print("本次处理 %d 条（%s）" % (done + cdone, "演练，未动数据" if args.dry else "已写云端"))
    if skipped:
        print("申诉待人工复审：%d 条，一律不动" % skipped)
    return 0


def find_id(arg):
    pat = arg.strip()
    for p in scan():
        if p["id"] == pat:
            return p
    # 也允许只给后 6 位编号
    for p in scan():
        if p["num"] == pat:
            return p
    return None


def cmd_single(action, arg, args):
    if arg.strip().startswith("c:"):
        c = find_cmt(arg)
        if c is None:
            print("找不到这条评论：%s（评论只认待审核里的 c:<评论id>）" % arg)
            return 1
        if args.dry:
            print("将处理评论 c:%s %s" % (c["id"], action))
            return 0
        if action == "approve":
            ok, msg = do_approve_cmt(c)
        elif action == "reject":
            ok, msg = do_reject_cmt(c, by="manual-cli")
        else:
            print("评论不支持 requeue（它已经在待审核里了）")
            return 1
        print("%s c:%s → %s" % (action, c["id"], msg))
        return 0 if ok else 1

    p = find_id(arg)
    if p is None:
        # 可能这条已经在已审核：允许对已审核执行 reject / requeue
        if action in ("reject", "requeue"):
            for n in list_dir(REVIEWED):
                if n == arg.strip() or n.endswith("_" + arg.strip()):
                    t = get(REVIEWED + n + "/post.json")
                    o = json.loads(t) if t else {}
                    p = {"id": n, "num": str(o.get("num", "")), "dir": REVIEWED + n + "/",
                         "text": o.get("text", ""), "log": "", "images": o.get("images") or [], "ts": 0}
                    break
    if p is None:
        print("找不到这条：%s" % arg)
        return 1
    if args.dry:
        print("将处理 %s %s" % (p["id"], action))
        return 0
    if action == "approve":
        ok, msg = do_approve(p)
    elif action == "reject":
        ok, msg = do_reject(p, by="manual-cli")
    else:
        ok, msg = do_requeue(p)
    print("%s %s → %s" % (action, p["id"], msg))
    return 0 if ok else 1


def main():
    ap = argparse.ArgumentParser(description="记忆管家社区审核助手")
    ap.add_argument("--dry", action="store_true", help="只打印，不改云端")
    sub = ap.add_subparsers(dest="cmd")
    sub.add_parser("report", help="查看待审核（动态 + 评论）")
    aut = sub.add_parser("auto", help="按规则自动审核")
    aut.add_argument("--dry", dest="dry2", action="store_true", help="只打印，不改云端")
    for name, h in (("approve", "通过某条"), ("reject", "判违规"), ("requeue", "退回待审核")):
        sp = sub.add_parser(name, help=h)
        sp.add_argument("id", help="动态：目录 id 或 6 位编号；评论：c:<评论id>")
        sp.set_defaults(one=name)
    a = ap.parse_args()
    if getattr(a, "dry2", False):
        a.dry = True

    cmd = a.cmd or "report"
    if cmd == "report":
        return cmd_report(a)
    if cmd == "auto":
        return cmd_auto(a)
    return cmd_single(a.one, a.id, a)


if __name__ == "__main__":
    sys.exit(main())
