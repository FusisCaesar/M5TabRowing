"""Sends the sign-in code by e-mail.

With RESEND_API_KEY set the mail goes through the Resend HTTPS API (https://resend.com): an HTTPS call
works on every Render plan, where outbound SMTP is restricted on some. MAIL_FROM is the sender, for
example "OpenRowCoach <login@openrowcoach.com>"; its domain has to be verified at Resend.

With no key the code is printed in the server's console, so the site can be tried on a computer. That
is only done when the server is not hosted (no PORT), or when MAIL_CONSOLE=1 says so.
"""
import json
import os
import sys
import urllib.error
import urllib.request

API = "https://api.resend.com/emails"
DEFAULT_FROM = "OpenRowCoach <login@openrowcoach.com>"

COPY = {
    "en": {
        "subject": "Your OpenRowCoach code: %s",
        "text": "Your sign-in code for OpenRowCoach is %s.\n\nIt works for 10 minutes. If you did not ask for it, you can ignore this e-mail.",
        "html": "<p>Your sign-in code for OpenRowCoach is</p><p style=\"font-size:28px;letter-spacing:6px;font-weight:700\">%s</p>"
                "<p>It works for 10 minutes. If you did not ask for it, you can ignore this e-mail.</p>",
    },
    "nl": {
        "subject": "Je OpenRowCoach-code: %s",
        "text": "Je inlogcode voor OpenRowCoach is %s.\n\nHij werkt 10 minuten. Heb je hem niet aangevraagd, dan kun je deze e-mail negeren.",
        "html": "<p>Je inlogcode voor OpenRowCoach is</p><p style=\"font-size:28px;letter-spacing:6px;font-weight:700\">%s</p>"
                "<p>Hij werkt 10 minuten. Heb je hem niet aangevraagd, dan kun je deze e-mail negeren.</p>",
    },
}


class MailError(Exception):
    """The e-mail could not be sent; the message is safe to show."""


def hosted():
    return "PORT" in os.environ


def configured():
    return bool(os.environ.get("RESEND_API_KEY"))


def console_ok():
    return os.environ.get("MAIL_CONSOLE") == "1" or not hosted()


def can_send():
    return configured() or console_ok()


def send_code(to, code, lang="en"):
    copy = COPY.get(lang) or COPY["en"]
    key = os.environ.get("RESEND_API_KEY")
    if not key:
        if not console_ok():
            raise MailError("e-mail is not set up on this server")
        sys.stderr.write("[mail] sign-in code for %s: %s\n" % (to, code))
        sys.stderr.flush()
        return
    body = json.dumps({
        "from": os.environ.get("MAIL_FROM") or DEFAULT_FROM,
        "to": [to],
        "subject": copy["subject"] % code,
        "text": copy["text"] % code,
        "html": copy["html"] % code,
    }).encode("utf-8")
    request = urllib.request.Request(API, data=body, method="POST", headers={
        "Authorization": "Bearer " + key,
        "Content-Type": "application/json",
        "User-Agent": "OpenRowCoach/1.0",
    })
    try:
        with urllib.request.urlopen(request, timeout=15) as res:
            res.read()
    except urllib.error.HTTPError as exc:
        detail = exc.read()[:300].decode("utf-8", "replace")
        sys.stderr.write("[mail] Resend refused (%s): %s\n" % (exc.code, detail))
        raise MailError("the e-mail could not be sent, try again in a moment")
    except (urllib.error.URLError, OSError) as exc:
        sys.stderr.write("[mail] Resend not reachable: %s\n" % exc)
        raise MailError("the e-mail could not be sent, try again in a moment")
