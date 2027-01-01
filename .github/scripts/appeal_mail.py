#!/usr/bin/env python3
"""记忆管家：申诉信箱读取器。

读 jiyiguanjiagfyx@163.com 的收件箱，挑出带「申诉」的信，交给云中转 appeal_mail 处理
（云中转负责验账号、扣申诉次数、删限制标记、回信）。同一封信靠 Message-ID 去重。
"""
import email
import imaplib
import json
import os
import sys
import urllib.request
from email.header import decode_header

USER = os.environ["MAIL_USER"]
PWD = os.environ["MAIL_PASS"]
TOKEN = os.environ["APP_TOKEN"]
EP = os.environ.get(
    "ENDPOINT",
    "https://iiybspwrelzhitqhqnzz.supabase.co/functions/v1/ai-proxy",
)

imaplib.Commands["ID"] = ("AUTH",)


def dec(v):
    if not v:
        return ""
    out = ""
    for part, enc in decode_header(v):
        if isinstance(part, bytes):
            try:
                out += part.decode(enc or "utf-8", "replace")
            except (LookupError, TypeError):
                out += part.decode("utf-8", "replace")
        else:
            out += part
    return out


def plain_text(msg):
    if msg.is_multipart():
        for p in msg.walk():
            if p.get_content_type() == "text/plain":
                raw = p.get_payload(decode=True) or b""
                cs = p.get_content_charset() or "utf-8"
                try:
                    return raw.decode(cs, "replace")
                except LookupError:
                    return raw.decode("utf-8", "replace")
        return ""
    raw = msg.get_payload(decode=True) or b""
    cs = msg.get_content_charset() or "utf-8"
    try:
        return raw.decode(cs, "replace")
    except LookupError:
        return raw.decode("utf-8", "replace")


def post(payload):
    req = urllib.request.Request(
        EP,
        data=json.dumps(payload).encode(),
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + TOKEN,
        },
    )
    with urllib.request.urlopen(req, timeout=100) as r:
        return json.loads(r.read().decode())


def main():
    m = imaplib.IMAP4_SSL("imap.163.com", 993, timeout=60)
    m.login(USER, PWD)
    m._simple_command("ID", '("name" "jygj-appeal" "version" "1.0" "vendor" "python")')
    m.select("INBOX")
    typ, data = m.search(None, "ALL")
    ids = data[0].split()[-40:] if data and data[0] else []
    done = 0
    for i in reversed(ids):
        typ, d = m.fetch(i, "(RFC822)")
        if typ != "OK" or not d or not isinstance(d[0], tuple):
            continue
        msg = email.message_from_bytes(d[0][1])
        subject = dec(msg.get("Subject"))
        body = plain_text(msg)
        if "申诉" not in subject and "申诉" not in body:
            continue
        payload = {
            "action": "appeal_mail",
            "from": dec(msg.get("From")),
            "subject": subject,
            "body": body[:4000],
            "msgid": (msg.get("Message-ID") or f"no-id-{i.decode()}").strip(),
        }
        try:
            r = post(payload)
        except Exception as e:  # 云中转挂了，下次再来
            print("post failed:", e)
            continue
        print("->", json.dumps(r, ensure_ascii=False)[:200])
        if r.get("ok") == 1 or r.get("skip") == "dup":
            m.store(i, "+FLAGS", "\\Seen")
            done += 1
    m.logout()
    print("done, handled", done)


if __name__ == "__main__":
    sys.exit(main())
