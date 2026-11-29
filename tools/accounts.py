"""Accounts for the analysis site: e-mail sign-in with a one-time code, no passwords.

The store is one SQLite file on the same disk as the recordings (see stroke_view.py), so it needs no
service of its own. It holds:

  users           one row per e-mail address, made the first time its code is entered
  login_codes     the code that was last e-mailed to an address (only a keyed hash of it)
  auth_sessions   the cookie of a signed-in browser (only a hash of the token)
  sessions        which user owns which stored recording

Run `python tools/accounts.py --selftest` to check the rules.
"""
import hashlib
import hmac
import os
import re
import secrets
import sqlite3
import sys
import tempfile
import threading
import time
from collections import deque
from contextlib import contextmanager

CODE_DIGITS = 6
CODE_TTL = 10 * 60            # a code works for ten minutes
CODE_TRIES = 5                # wrong guesses before the code is thrown away
SESSION_TTL = 60 * 24 * 3600  # a signed-in browser stays signed in for 60 days of use
NAME_MAX = 60
EMAIL_MAX = 254
EMAIL_RE = re.compile(r"^[^@\s,;<>\"']{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$")

# Limits, as (hits, seconds). They are kept in memory: a restart forgets them, which is fine for one instance.
LIMIT_EMAIL = (3, 15 * 60)      # codes sent to one address
LIMIT_IP = (10, 60 * 60)        # codes asked for from one address on the internet
LIMIT_GLOBAL = (300, 60 * 60)   # codes sent in all, so a flood cannot burn the mail quota
LIMIT_VERIFY_IP = (30, 15 * 60)  # codes tried from one address on the internet


class AuthError(Exception):
    """Something the person should be told. `status` is the HTTP status to answer with."""

    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def clean_email(value):
    email = str(value or "").strip().lower()
    if len(email) > EMAIL_MAX or not EMAIL_RE.match(email):
        raise AuthError(400, "enter a valid e-mail address")
    return email


def clean_name(value):
    return " ".join("".join(c for c in str(value or "") if c.isprintable() or c.isspace()).split())[:NAME_MAX]


def _sha(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


MIGRATIONS = [
    # 1: accounts and who owns which recording
    """
    CREATE TABLE users (
        id INTEGER PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL DEFAULT '',
        created REAL NOT NULL,
        last_login REAL
    );
    CREATE TABLE login_codes (
        email TEXT PRIMARY KEY,
        code_hash TEXT NOT NULL,
        expires REAL NOT NULL,
        tries INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE auth_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created REAL NOT NULL,
        expires REAL NOT NULL
    );
    CREATE TABLE sessions (
        sid TEXT PRIMARY KEY,
        owner_id INTEGER NOT NULL REFERENCES users(id),
        title TEXT NOT NULL DEFAULT '',
        uploaded REAL NOT NULL
    );
    CREATE INDEX sessions_owner ON sessions(owner_id);
    """,
]


class Accounts:
    def __init__(self, path, site_admins=(), legacy_owner=""):
        self.path = path
        self.site_admins = {str(e).strip().lower() for e in site_admins if str(e).strip()}
        self.legacy_owner = str(legacy_owner or "").strip().lower()
        self._lock = threading.Lock()
        self._hits = {}
        folder = os.path.dirname(os.path.abspath(path))
        os.makedirs(folder, exist_ok=True)
        self._migrate()
        with self._db(write=False) as c:
            row = c.execute("SELECT value FROM meta WHERE key='secret'").fetchone()
        self._secret = bytes.fromhex(row["value"])

    # --- database ---------------------------------------------------------------------------------

    @contextmanager
    def _db(self, write=True):
        c = sqlite3.connect(self.path, timeout=15, isolation_level=None)
        c.row_factory = sqlite3.Row
        try:
            c.execute("PRAGMA foreign_keys=ON")
            if write:
                c.execute("BEGIN IMMEDIATE")
            try:
                yield c
            except BaseException:
                if write:
                    c.execute("ROLLBACK")
                raise
            else:
                if write:
                    c.execute("COMMIT")
        finally:
            c.close()

    def _migrate(self):
        c = sqlite3.connect(self.path, timeout=15, isolation_level=None)
        try:
            try:
                c.execute("PRAGMA journal_mode=WAL")
            except sqlite3.DatabaseError:
                pass
            c.execute("BEGIN IMMEDIATE")
            c.execute("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            have = c.execute("PRAGMA user_version").fetchone()[0]
            for n, script in enumerate(MIGRATIONS, start=1):
                if n > have:
                    for statement in script.split(";"):
                        if statement.strip():
                            c.execute(statement)
                    c.execute("PRAGMA user_version=%d" % n)
            if c.execute("SELECT 1 FROM meta WHERE key='secret'").fetchone() is None:
                c.execute("INSERT INTO meta(key, value) VALUES('secret', ?)", (secrets.token_hex(32),))
            c.execute("COMMIT")
        except BaseException:
            try:
                c.execute("ROLLBACK")
            except sqlite3.Error:
                pass
            raise
        finally:
            c.close()

    # --- limits -----------------------------------------------------------------------------------

    def _allow(self, key, limit):
        """True and counts a hit while `key` is under its limit."""
        hits, window = limit
        now = time.time()
        with self._lock:
            q = self._hits.setdefault(key, deque())
            while q and q[0] <= now - window:
                q.popleft()
            if len(q) >= hits:
                return False
            q.append(now)
            if len(self._hits) > 5000:
                for k in [k for k, v in self._hits.items() if not v or v[-1] <= now - 3600]:
                    del self._hits[k]
            return True

    # --- sign in ----------------------------------------------------------------------------------

    def _hash_code(self, email, code):
        return hmac.new(self._secret, (email + ":" + code).encode("utf-8"), hashlib.sha256).hexdigest()

    def request_code(self, email, ip=""):
        """Makes a new code for this address and returns (email, code); the caller sends it. Any earlier
        code for the address stops working."""
        email = clean_email(email)
        if not (self._allow(("ip", ip), LIMIT_IP) and self._allow(("mail", email), LIMIT_EMAIL)
                and self._allow(("all",), LIMIT_GLOBAL)):
            raise AuthError(429, "too many codes asked for, try again in a little while")
        code = "%0*d" % (CODE_DIGITS, secrets.randbelow(10 ** CODE_DIGITS))
        with self._db() as c:
            c.execute("INSERT OR REPLACE INTO login_codes(email, code_hash, expires, tries) VALUES(?,?,?,0)",
                      (email, self._hash_code(email, code), time.time() + CODE_TTL))
        return email, code

    def verify_code(self, email, code, ip=""):
        """The user for a right code (made on first use), or AuthError."""
        email = clean_email(email)
        code = re.sub(r"\s+", "", str(code or ""))
        wrong = AuthError(400, "that code is not right or has expired")
        if not self._allow(("verify", ip), LIMIT_VERIFY_IP):
            raise AuthError(429, "too many tries, wait a little while")
        now = time.time()
        failed = False
        with self._db() as c:
            row = c.execute("SELECT * FROM login_codes WHERE email=?", (email,)).fetchone()
            if row is None or row["expires"] <= now:
                if row is not None:
                    c.execute("DELETE FROM login_codes WHERE email=?", (email,))
                failed = True
            elif not code.isdigit() or not hmac.compare_digest(row["code_hash"], self._hash_code(email, code)):
                if row["tries"] + 1 >= CODE_TRIES:
                    c.execute("DELETE FROM login_codes WHERE email=?", (email,))
                else:
                    c.execute("UPDATE login_codes SET tries=tries+1 WHERE email=?", (email,))
                failed = True
            else:
                c.execute("DELETE FROM login_codes WHERE email=?", (email,))
                c.execute("INSERT OR IGNORE INTO users(email, created) VALUES(?, ?)", (email, now))
                c.execute("UPDATE users SET last_login=? WHERE email=?", (now, email))
                user = self._user(c, email=email)
        if failed:
            raise wrong
        return user

    def _user(self, c, email=None, uid=None):
        row = (c.execute("SELECT * FROM users WHERE email=?", (email,)) if email is not None
               else c.execute("SELECT * FROM users WHERE id=?", (uid,))).fetchone()
        return None if row is None else {"id": row["id"], "email": row["email"], "name": row["name"]}

    def user(self, uid):
        with self._db(write=False) as c:
            return self._user(c, uid=uid)

    def set_name(self, uid, name):
        name = clean_name(name)
        if not name:
            raise AuthError(400, "enter your name")
        with self._db() as c:
            c.execute("UPDATE users SET name=? WHERE id=?", (name, uid))
            return self._user(c, uid=uid)

    # --- the cookie -------------------------------------------------------------------------------

    def start_session(self, uid):
        token = secrets.token_urlsafe(32)
        now = time.time()
        with self._db() as c:
            c.execute("DELETE FROM auth_sessions WHERE expires<=?", (now,))
            c.execute("INSERT INTO auth_sessions(token_hash, user_id, created, expires) VALUES(?,?,?,?)",
                      (_sha(token), uid, now, now + SESSION_TTL))
        return token

    def user_for_token(self, token):
        """(user, renewed) for a cookie that is still good, else (None, False). A cookie that is past half
        its life is extended, and renewed says the browser should be sent the new end date."""
        if not token:
            return None, False
        now = time.time()
        with self._db(write=False) as c:
            row = c.execute("SELECT user_id, expires FROM auth_sessions WHERE token_hash=?", (_sha(token),)).fetchone()
            if row is None or row["expires"] <= now:
                return None, False
            user = self._user(c, uid=row["user_id"])
        renewed = row["expires"] - now < SESSION_TTL / 2
        if renewed:
            with self._db() as c:
                c.execute("UPDATE auth_sessions SET expires=? WHERE token_hash=?", (now + SESSION_TTL, _sha(token)))
        return user, renewed

    def end_session(self, token):
        if token:
            with self._db() as c:
                c.execute("DELETE FROM auth_sessions WHERE token_hash=?", (_sha(token),))

    def is_admin(self, user):
        return bool(user) and user["email"] in self.site_admins

    def is_legacy_owner(self, user):
        return bool(user) and bool(self.legacy_owner) and user["email"] == self.legacy_owner

    # --- who owns which recording -----------------------------------------------------------------

    def _session_row(self, row):
        return None if row is None else {"sid": row["sid"], "owner_id": row["owner_id"], "title": row["title"],
                                         "uploaded": row["uploaded"], "owner_name": row["owner_name"],
                                         "owner_email": row["owner_email"]}

    _SESSION_SQL = ("SELECT s.*, u.name AS owner_name, u.email AS owner_email "
                    "FROM sessions s JOIN users u ON u.id = s.owner_id")

    def session(self, sid):
        with self._db(write=False) as c:
            return self._session_row(c.execute(self._SESSION_SQL + " WHERE s.sid=?", (sid,)).fetchone())

    def sessions(self):
        """sid -> row, for every stored recording that has an owner."""
        with self._db(write=False) as c:
            return {r["sid"]: self._session_row(r) for r in c.execute(self._SESSION_SQL)}

    def claim(self, sid, owner_id, title):
        """Records that this user stored the recording. Storing it again keeps its title."""
        with self._db() as c:
            c.execute("INSERT INTO sessions(sid, owner_id, title, uploaded) VALUES(?,?,?,?) "
                      "ON CONFLICT(sid) DO UPDATE SET uploaded=excluded.uploaded",
                      (sid, owner_id, clean_name(title), time.time()))

    def claim_orphans(self, owner_id, sids, title_of):
        """Gives recordings that nobody owns yet to this user. Returns how many."""
        n = 0
        with self._db() as c:
            for sid in sids:
                cur = c.execute("INSERT OR IGNORE INTO sessions(sid, owner_id, title, uploaded) VALUES(?,?,?,?)",
                                (sid, owner_id, clean_name(title_of(sid)), time.time()))
                n += cur.rowcount
        return n

    def set_title(self, sid, title):
        with self._db() as c:
            c.execute("UPDATE sessions SET title=? WHERE sid=?", (clean_name(title), sid))

    def drop(self, sid):
        with self._db() as c:
            c.execute("DELETE FROM sessions WHERE sid=?", (sid,))

    def can_view(self, user, row):
        """May this user open the recording that `row` describes? (The demo recording has no row.)"""
        return bool(user) and row is not None and row["owner_id"] == user["id"]

    def can_change(self, user, row):
        """Rename or delete: the owner, and a site admin."""
        return bool(user) and row is not None and (row["owner_id"] == user["id"] or self.is_admin(user))


# --- self test -----------------------------------------------------------------------------------

def _selftest():
    failures = []

    def check(name, ok):
        print(("ok   " if ok else "FAIL ") + name)
        if not ok:
            failures.append(name)

    def raises(fn, status=None):
        try:
            fn()
        except AuthError as exc:
            return status is None or exc.status == status
        return False

    with tempfile.TemporaryDirectory() as folder:
        a = Accounts(os.path.join(folder, "accounts.db"), site_admins=["Boss@Club.nl"], legacy_owner="old@club.nl")
        check("bad e-mail refused", raises(lambda: a.request_code("nope"), 400))
        check("e-mail with a comma refused", raises(lambda: a.request_code("a@b.nl,c@d.nl"), 400))

        email, code = a.request_code("  Anna@Club.NL ", "1.1.1.1")
        check("e-mail is lowercased", email == "anna@club.nl")
        check("code has six digits", len(code) == CODE_DIGITS and code.isdigit())
        with a._db(write=False) as c:
            stored = c.execute("SELECT code_hash FROM login_codes").fetchone()["code_hash"]
        check("code is not stored in the clear", code not in stored)
        check("wrong code refused", raises(lambda: a.verify_code("anna@club.nl", "000000" if code != "000000" else "111111"), 400))
        user = a.verify_code("anna@club.nl", " %s %s" % (code[:3], code[3:]))
        check("right code signs in, spaces ignored", user["email"] == "anna@club.nl" and user["name"] == "")
        check("code works once", raises(lambda: a.verify_code("anna@club.nl", code), 400))

        # a wrong code five times throws the code away, even the right one after that
        email, code = a.request_code("bob@club.nl", "2.2.2.2")
        bad = "999999" if code != "999999" else "888888"
        for _ in range(CODE_TRIES):
            raises(lambda: a.verify_code("bob@club.nl", bad))
        check("code is gone after too many wrong tries", raises(lambda: a.verify_code("bob@club.nl", code), 400))

        # a code that ran out
        email, code = a.request_code("cy@club.nl", "3.3.3.3")
        with a._db() as c:
            c.execute("UPDATE login_codes SET expires=? WHERE email='cy@club.nl'", (time.time() - 1,))
        check("expired code refused", raises(lambda: a.verify_code("cy@club.nl", code), 400))

        # a new code replaces the old one
        a.request_code("di@club.nl", "4.4.4.4")
        email, newer = a.request_code("di@club.nl", "4.4.4.4")
        check("new code works", a.verify_code("di@club.nl", newer)["email"] == "di@club.nl")

        # limits
        a.request_code("ed@club.nl", "5.5.5.5")
        a.request_code("ed@club.nl", "5.5.5.5")
        a.request_code("ed@club.nl", "5.5.5.5")
        check("fourth code to one address is limited", raises(lambda: a.request_code("ed@club.nl", "5.5.5.5"), 429))
        for n in range(LIMIT_IP[0]):
            try:
                a.request_code("x%d@club.nl" % n, "6.6.6.6")
            except AuthError:
                pass
        check("many codes from one IP are limited", raises(lambda: a.request_code("y@club.nl", "6.6.6.6"), 429))

        # cookie
        token = a.start_session(user["id"])
        got, renewed = a.user_for_token(token)
        check("cookie finds the user", got["id"] == user["id"] and not renewed)
        check("unknown cookie finds nobody", a.user_for_token("nope") == (None, False))
        with a._db() as c:
            c.execute("UPDATE auth_sessions SET expires=?", (time.time() + 10,))
        got, renewed = a.user_for_token(token)
        check("cookie past half its life is renewed", renewed and a.user_for_token(token)[1] is False)
        with a._db() as c:
            c.execute("UPDATE auth_sessions SET expires=?", (time.time() - 1,))
        check("expired cookie finds nobody", a.user_for_token(token)[0] is None)
        token = a.start_session(user["id"])
        a.end_session(token)
        check("signed-out cookie finds nobody", a.user_for_token(token)[0] is None)

        # recordings and who may see them
        other = a.verify_code(*(lambda e: (e[0], e[1]))(a.request_code("zoe@club.nl", "7.7.7.7")))
        a.claim("S0001_a-u%d" % user["id"], user["id"], "First")
        row = a.session("S0001_a-u%d" % user["id"])
        check("owner sees the recording", a.can_view(user, row))
        check("someone else does not", not a.can_view(other, row))
        check("nobody signed in does not", not a.can_view(None, row))
        check("owner may change it", a.can_change(user, row) and not a.can_change(other, row))
        a.claim("S0001_a-u%d" % user["id"], user["id"], "Other title")
        check("storing again keeps the title", a.session("S0001_a-u%d" % user["id"])["title"] == "First")
        a.set_title("S0001_a-u%d" % user["id"], "Renamed")
        check("title can change", a.session("S0001_a-u%d" % user["id"])["title"] == "Renamed")
        check("orphans are claimed once", a.claim_orphans(other["id"], ["old1", "old2", "S0001_a-u%d" % user["id"]], str) == 2)
        a.drop("old1")
        check("a dropped recording has no row", a.session("old1") is None)

        # site admin
        boss = a.verify_code(*a.request_code("boss@club.nl", "8.8.8.8"))
        check("site admin by e-mail, any case", a.is_admin(boss) and not a.is_admin(user) and not a.is_admin(None))
        check("site admin may change any recording", a.can_change(boss, row) and not a.can_view(boss, row))

        # the secret and the data survive a restart
        again = Accounts(os.path.join(folder, "accounts.db"))
        email, code = a.request_code("fay@club.nl", "9.9.9.9")
        check("a restart keeps the secret", again.verify_code("fay@club.nl", code)["email"] == "fay@club.nl")
        check("name is kept", again.set_name(user["id"], "  Anna   de  Vries ")["name"] == "Anna de Vries")

    print("%d failed" % len(failures) if failures else "all good")
    return 1 if failures else 0


if __name__ == "__main__":
    if "--selftest" in sys.argv:
        sys.exit(_selftest())
    print(__doc__)
