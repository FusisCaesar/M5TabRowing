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
    # 2: clubs, their boats and members, and what a session says about them
    """
    CREATE TABLE clubs (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        join_code TEXT NOT NULL UNIQUE,
        created_by INTEGER NOT NULL REFERENCES users(id),
        created REAL NOT NULL
    );
    CREATE TABLE club_members (
        club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'member',
        joined REAL NOT NULL,
        PRIMARY KEY (club_id, user_id)
    );
    CREATE INDEX club_members_user ON club_members(user_id);
    CREATE TABLE invites (
        club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        invited_by INTEGER NOT NULL REFERENCES users(id),
        created REAL NOT NULL,
        PRIMARY KEY (club_id, email)
    );
    CREATE INDEX invites_email ON invites(email);
    CREATE TABLE boats (
        id INTEGER PRIMARY KEY,
        club_id INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
        name TEXT NOT NULL COLLATE NOCASE,
        class TEXT NOT NULL DEFAULT 'other',
        archived INTEGER NOT NULL DEFAULT 0,
        UNIQUE (club_id, name)
    );
    ALTER TABLE sessions ADD COLUMN club_id INTEGER REFERENCES clubs(id) ON DELETE SET NULL;
    ALTER TABLE sessions ADD COLUMN boat_id INTEGER REFERENCES boats(id) ON DELETE SET NULL;
    ALTER TABLE sessions ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private';
    CREATE INDEX sessions_club ON sessions(club_id);
    CREATE TABLE session_crew (
        sid TEXT NOT NULL REFERENCES sessions(sid) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (sid, user_id)
    );
    CREATE INDEX session_crew_user ON session_crew(user_id);
    """,
]

BOAT_CLASSES = ("1x", "2x", "2-", "4x", "4-", "4+", "8+", "other")
VISIBILITY = ("private", "club")
CLUB_NAME_MAX = 60
BOAT_NAME_MAX = 40
MAX_CLUBS = 10            # clubs one user can be in
MAX_INVITES = 100         # open invitations of one club
MAX_BOATS = 100           # boats of one club, archived ones included
JOIN_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no 0/O or 1/I
JOIN_LENGTH = 8
LIMIT_JOIN = (10, 15 * 60)  # join codes tried by one user


def shown_name(name, email):
    """What others see for a user: the name, else the start of the address."""
    return name or email.split("@")[0]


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
        self.accept_invites(user)  # clubs that invited this address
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

    _SESSION_SQL = (
        "SELECT s.*, u.name AS owner_name, u.email AS owner_email, c.name AS club_name, "
        "b.name AS boat_name, b.class AS boat_class "
        "FROM sessions s JOIN users u ON u.id = s.owner_id "
        "LEFT JOIN clubs c ON c.id = s.club_id LEFT JOIN boats b ON b.id = s.boat_id")

    @staticmethod
    def _session_row(row, crew):
        if row is None:
            return None
        return {"sid": row["sid"], "owner_id": row["owner_id"], "title": row["title"], "uploaded": row["uploaded"],
                "owner_name": row["owner_name"], "owner_email": row["owner_email"],
                "club_id": row["club_id"], "club_name": row["club_name"],
                "boat_id": row["boat_id"], "boat_name": row["boat_name"], "boat_class": row["boat_class"],
                "visibility": row["visibility"], "crew": crew}

    @staticmethod
    def _crew_of(c, sid=None):
        """sid -> [{id, name}] of who was on the session (one session, or all)."""
        sql = ("SELECT sc.sid, u.id, u.name, u.email FROM session_crew sc JOIN users u ON u.id = sc.user_id")
        rows = c.execute(sql + (" WHERE sc.sid=?" if sid is not None else ""), (sid,) if sid is not None else ())
        out = {}
        for r in rows:
            out.setdefault(r["sid"], []).append({"id": r["id"], "name": shown_name(r["name"], r["email"])})
        for crew in out.values():
            crew.sort(key=lambda m: m["name"].lower())
        return out

    def session(self, sid):
        with self._db(write=False) as c:
            row = c.execute(self._SESSION_SQL + " WHERE s.sid=?", (sid,)).fetchone()
            return self._session_row(row, self._crew_of(c, sid).get(sid, []))

    def sessions(self):
        """sid -> row, for every stored recording that has an owner."""
        with self._db(write=False) as c:
            crews = self._crew_of(c)
            return {r["sid"]: self._session_row(r, crews.get(r["sid"], [])) for r in c.execute(self._SESSION_SQL)}

    def claim(self, sid, owner_id, title):
        """Records that this user stored the recording. Storing it again keeps its title and details."""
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

    def user_clubs(self, uid):
        """The ids of the clubs this user is in."""
        with self._db(write=False) as c:
            return self._clubs_of(c, uid)

    @staticmethod
    def _clubs_of(c, uid):
        return {r["club_id"] for r in c.execute("SELECT club_id FROM club_members WHERE user_id=?", (uid,))}

    def can_view(self, user, row, clubs=None):
        """May this user open the recording that `row` describes? The owner, whoever was on it, and (when
        it is shared) the members of its club. `clubs` is the user's club ids, when the caller has them.
        The demo recording has no row."""
        if not user or row is None:
            return False
        if row["owner_id"] == user["id"] or any(m["id"] == user["id"] for m in row["crew"]):
            return True
        if row["visibility"] == "club" and row["club_id"] is not None:
            return row["club_id"] in (clubs if clubs is not None else self.user_clubs(user["id"]))
        return False

    def can_change(self, user, row):
        """Rename or delete: the owner, and a site admin."""
        return bool(user) and row is not None and (row["owner_id"] == user["id"] or self.is_admin(user))

    def set_session_meta(self, user, sid, title=None, club_id=None, boat_id=None, crew=(), visibility="private"):
        """What the owner says about a session: which club and boat, who rowed, and who may see it. The
        club has to be one the owner is in, and the boat and the crew have to belong to that club."""
        crew = sorted({int(i) for i in crew})
        if visibility not in VISIBILITY:
            raise AuthError(400, "visibility is private or club")
        with self._db() as c:
            row = c.execute("SELECT owner_id FROM sessions WHERE sid=?", (sid,)).fetchone()
            if row is None or row["owner_id"] != user["id"]:
                raise AuthError(404, "session not found")
            if club_id is None:
                if boat_id is not None or crew or visibility != "private":
                    raise AuthError(400, "pick a club first to add a boat or crew, or to share the session")
            else:
                if self._role(c, club_id, user["id"]) is None:
                    raise AuthError(400, "you are not in that club")
                if boat_id is not None:
                    boat = c.execute("SELECT 1 FROM boats WHERE id=? AND club_id=?", (boat_id, club_id)).fetchone()
                    if boat is None:
                        raise AuthError(400, "that boat is not in this club")
                for uid in crew:
                    if self._role(c, club_id, uid) is None:
                        raise AuthError(400, "the crew has to be members of the club")
            c.execute("UPDATE sessions SET club_id=?, boat_id=?, visibility=? WHERE sid=?",
                      (club_id, boat_id, visibility, sid))
            if title is not None and clean_name(title):
                c.execute("UPDATE sessions SET title=? WHERE sid=?", (clean_name(title), sid))
            c.execute("DELETE FROM session_crew WHERE sid=?", (sid,))
            c.executemany("INSERT INTO session_crew(sid, user_id) VALUES(?,?)", [(sid, uid) for uid in crew])
        return self.session(sid)

    # --- clubs ------------------------------------------------------------------------------------

    @staticmethod
    def _role(c, club_id, uid):
        row = c.execute("SELECT role FROM club_members WHERE club_id=? AND user_id=?", (club_id, uid)).fetchone()
        return None if row is None else row["role"]

    def _admin_of(self, c, club_id, user):
        """The user's role in the club. A stranger gets a 404: the club is not theirs to know about."""
        role = self._role(c, club_id, user["id"])
        if role is None:
            raise AuthError(404, "club not found")
        return role

    def _need_admin(self, c, club_id, user):
        if self._admin_of(c, club_id, user) != "admin":
            raise AuthError(403, "only the club's admins can do this")

    def accept_invites(self, user):
        """Makes the user a member of every club that invited their address."""
        with self._db(write=False) as c:
            pending = c.execute("SELECT club_id FROM invites WHERE email=?", (user["email"],)).fetchall()
        if not pending:
            return 0
        now = time.time()
        with self._db() as c:
            for row in c.execute("SELECT club_id FROM invites WHERE email=?", (user["email"],)).fetchall():
                c.execute("INSERT OR IGNORE INTO club_members(club_id, user_id, role, joined) VALUES(?,?,'member',?)",
                          (row["club_id"], user["id"], now))
            c.execute("DELETE FROM invites WHERE email=?", (user["email"],))
        return len(pending)

    def my_clubs(self, user):
        """Every club the user is in, with its boats and members. The join code, the members' addresses
        and the open invitations are only for the club's admins."""
        self.accept_invites(user)
        out = []
        with self._db(write=False) as c:
            for club in c.execute("SELECT c.*, m.role FROM clubs c JOIN club_members m ON m.club_id = c.id "
                                  "WHERE m.user_id=? ORDER BY c.name COLLATE NOCASE", (user["id"],)).fetchall():
                admin = club["role"] == "admin"
                item = {"id": club["id"], "name": club["name"], "role": club["role"], "members": [], "boats": []}
                for m in c.execute("SELECT u.id, u.name, u.email, m.role FROM club_members m JOIN users u ON u.id = m.user_id "
                                   "WHERE m.club_id=? ORDER BY lower(CASE WHEN u.name='' THEN u.email ELSE u.name END)",
                                   (club["id"],)):
                    member = {"id": m["id"], "name": shown_name(m["name"], m["email"]), "role": m["role"]}
                    if admin:
                        member["email"] = m["email"]
                    item["members"].append(member)
                for b in c.execute("SELECT id, name, class, archived FROM boats WHERE club_id=? "
                                   "ORDER BY archived, lower(name)", (club["id"],)):
                    item["boats"].append({"id": b["id"], "name": b["name"], "class": b["class"],
                                          "archived": bool(b["archived"])})
                if admin:
                    item["join_code"] = club["join_code"]
                    item["invites"] = [r["email"] for r in c.execute(
                        "SELECT email FROM invites WHERE club_id=? ORDER BY email", (club["id"],))]
                out.append(item)
        return out

    @staticmethod
    def _new_join_code(c):
        while True:
            code = "".join(secrets.choice(JOIN_ALPHABET) for _ in range(JOIN_LENGTH))
            if c.execute("SELECT 1 FROM clubs WHERE join_code=?", (code,)).fetchone() is None:
                return code

    def create_club(self, user, name):
        name = clean_name(name)[:CLUB_NAME_MAX]
        if len(name) < 2:
            raise AuthError(400, "give the club a name")
        with self._db() as c:
            if len(self._clubs_of(c, user["id"])) >= MAX_CLUBS:
                raise AuthError(400, "you are in the most clubs one account can be in")
            now = time.time()
            cur = c.execute("INSERT INTO clubs(name, join_code, created_by, created) VALUES(?,?,?,?)",
                            (name, self._new_join_code(c), user["id"], now))
            club_id = cur.lastrowid
            c.execute("INSERT INTO club_members(club_id, user_id, role, joined) VALUES(?,?,'admin',?)",
                      (club_id, user["id"], now))
        return club_id

    def join_club(self, user, code):
        code = re.sub(r"[^A-Za-z0-9]", "", str(code or "")).upper()
        if not self._allow(("join", user["id"]), LIMIT_JOIN):
            raise AuthError(429, "too many tries, wait a little while")
        with self._db() as c:
            club = c.execute("SELECT id FROM clubs WHERE join_code=?", (code,)).fetchone() if code else None
            if club is None:
                raise AuthError(404, "no club has that code")
            if len(self._clubs_of(c, user["id"])) >= MAX_CLUBS and self._role(c, club["id"], user["id"]) is None:
                raise AuthError(400, "you are in the most clubs one account can be in")
            c.execute("INSERT OR IGNORE INTO club_members(club_id, user_id, role, joined) VALUES(?,?,'member',?)",
                      (club["id"], user["id"], time.time()))
            c.execute("DELETE FROM invites WHERE club_id=? AND email=?", (club["id"], user["email"]))
        return club["id"]

    def rotate_code(self, user, club_id):
        with self._db() as c:
            self._need_admin(c, club_id, user)
            code = self._new_join_code(c)
            c.execute("UPDATE clubs SET join_code=? WHERE id=?", (code, club_id))
        return code

    def invite(self, user, club_id, email):
        email = clean_email(email)
        with self._db() as c:
            self._need_admin(c, club_id, user)
            if c.execute("SELECT 1 FROM club_members m JOIN users u ON u.id = m.user_id WHERE m.club_id=? AND u.email=?",
                         (club_id, email)).fetchone():
                raise AuthError(409, "that person is already in the club")
            if c.execute("SELECT COUNT(*) FROM invites WHERE club_id=?", (club_id,)).fetchone()[0] >= MAX_INVITES:
                raise AuthError(400, "too many open invitations, remove some first")
            c.execute("INSERT OR IGNORE INTO invites(club_id, email, invited_by, created) VALUES(?,?,?,?)",
                      (club_id, email, user["id"], time.time()))

    def uninvite(self, user, club_id, email):
        with self._db() as c:
            self._need_admin(c, club_id, user)
            c.execute("DELETE FROM invites WHERE club_id=? AND email=?", (club_id, str(email).strip().lower()))

    @staticmethod
    def _admin_count(c, club_id):
        return c.execute("SELECT COUNT(*) FROM club_members WHERE club_id=? AND role='admin'", (club_id,)).fetchone()[0]

    def set_role(self, user, club_id, target_id, role):
        if role not in ("admin", "member"):
            raise AuthError(400, "the role is admin or member")
        with self._db() as c:
            self._need_admin(c, club_id, user)
            current = self._role(c, club_id, target_id)
            if current is None:
                raise AuthError(404, "that person is not in the club")
            if current == "admin" and role == "member" and self._admin_count(c, club_id) <= 1:
                raise AuthError(409, "a club needs an admin: make someone else admin first")
            c.execute("UPDATE club_members SET role=? WHERE club_id=? AND user_id=?", (role, club_id, target_id))

    def remove_member(self, user, club_id, target_id):
        """An admin removes a member, or anyone leaves. The last admin cannot leave while others are in the
        club; the last member leaving takes the club with it. The leaver's sessions come out of the club
        (private again), since nobody there can see them any more. The crew stays: whoever rowed a
        private session keeps seeing it."""
        with self._db() as c:
            if target_id == user["id"]:
                self._admin_of(c, club_id, user)
            else:
                self._need_admin(c, club_id, user)
            role = self._role(c, club_id, target_id)
            if role is None:
                raise AuthError(404, "that person is not in the club")
            members = c.execute("SELECT COUNT(*) FROM club_members WHERE club_id=?", (club_id,)).fetchone()[0]
            if role == "admin" and self._admin_count(c, club_id) <= 1 and members > 1:
                raise AuthError(409, "a club needs an admin: make someone else admin first")
            c.execute("UPDATE sessions SET club_id=NULL, boat_id=NULL, visibility='private' "
                      "WHERE club_id=? AND owner_id=?", (club_id, target_id))
            c.execute("DELETE FROM club_members WHERE club_id=? AND user_id=?", (club_id, target_id))
            if members <= 1:
                c.execute("UPDATE sessions SET club_id=NULL, boat_id=NULL, visibility='private' WHERE club_id=?", (club_id,))
                c.execute("DELETE FROM clubs WHERE id=?", (club_id,))

    def save_boat(self, user, club_id, boat_id=None, name=None, boat_class=None, archived=None):
        """Adds a boat (no boat_id), which any member of the club may do while saying which boat a session
        was rowed in, or changes one (rename, class, archive), which only the admins may."""
        with self._db() as c:
            if boat_id is None:
                self._admin_of(c, club_id, user)
                if c.execute("SELECT COUNT(*) FROM boats WHERE club_id=?", (club_id,)).fetchone()[0] >= MAX_BOATS:
                    raise AuthError(400, "the club has the most boats it can have")
            else:
                self._need_admin(c, club_id, user)
            if boat_class is not None and boat_class not in BOAT_CLASSES:
                raise AuthError(400, "the boat class is one of " + ", ".join(BOAT_CLASSES))
            try:
                if boat_id is None:
                    name = clean_name(name)[:BOAT_NAME_MAX]
                    if not name:
                        raise AuthError(400, "give the boat a name")
                    cur = c.execute("INSERT INTO boats(club_id, name, class) VALUES(?,?,?)",
                                    (club_id, name, boat_class or "other"))
                    return cur.lastrowid
                boat = c.execute("SELECT * FROM boats WHERE id=? AND club_id=?", (boat_id, club_id)).fetchone()
                if boat is None:
                    raise AuthError(404, "boat not found")
                new_name = clean_name(name)[:BOAT_NAME_MAX] if name is not None else boat["name"]
                if not new_name:
                    raise AuthError(400, "give the boat a name")
                c.execute("UPDATE boats SET name=?, class=?, archived=? WHERE id=?",
                          (new_name, boat_class or boat["class"],
                           boat["archived"] if archived is None else int(bool(archived)), boat_id))
                return boat_id
            except sqlite3.IntegrityError:
                raise AuthError(409, "the club already has a boat with that name")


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

        # clubs, boats, crews and who may see what
        n_ip = [0]

        def person(email):
            n_ip[0] += 1
            return a.verify_code(*a.request_code(email, "10.1.%d.1" % n_ip[0]))

        anna = user
        zoe = other
        club = a.create_club(anna, "  Skadi   Roeivereniging ")
        check("club is made, name tidied", a.my_clubs(anna)[0]["name"] == "Skadi Roeivereniging")
        check("creator is admin and sees the code", a.my_clubs(anna)[0]["role"] == "admin" and "join_code" in a.my_clubs(anna)[0])
        check("club needs a name", raises(lambda: a.create_club(anna, " "), 400))
        code = a.my_clubs(anna)[0]["join_code"]
        check("join code is 8 letters or digits", len(code) == JOIN_LENGTH and set(code) <= set(JOIN_ALPHABET))
        check("wrong join code refused", raises(lambda: a.join_club(zoe, "ZZZZZZZZ"), 404))
        a.join_club(zoe, code[:4].lower() + "-" + code[4:].lower())
        mine = a.my_clubs(zoe)[0]
        check("join by code, any case and dash", mine["role"] == "member" and len(mine["members"]) == 2)
        check("a member sees no code, invites or addresses",
              "join_code" not in mine and "invites" not in mine and all("email" not in m for m in mine["members"]))
        check("a stranger has no clubs", a.my_clubs(boss) == [])

        # invitations: accepted when that address signs in
        check("a member cannot invite", raises(lambda: a.invite(zoe, club, "new@club.nl"), 403))
        check("a stranger cannot invite", raises(lambda: a.invite(boss, club, "new@club.nl"), 404))
        a.invite(anna, club, "New@Club.nl")
        check("open invitation is listed to admins", a.my_clubs(anna)[0]["invites"] == ["new@club.nl"])
        check("inviting a member is refused", raises(lambda: a.invite(anna, club, "zoe@club.nl"), 409))
        newbie = person("new@club.nl")
        check("signing in takes the invitation", [c["id"] for c in a.my_clubs(newbie)] == [club]
              and a.my_clubs(anna)[0]["invites"] == [])
        a.invite(anna, club, "later@club.nl")
        a.uninvite(anna, club, "later@club.nl")
        check("an invitation can be withdrawn", a.my_clubs(anna)[0]["invites"] == [])

        # boats
        check("a stranger cannot add a boat", raises(lambda: a.save_boat(boss, club, name="X"), 404))
        member_boat = a.save_boat(zoe, club, name="Zoe's pick", boat_class="1x")
        check("a member can add a boat", any(b["id"] == member_boat for b in a.my_clubs(zoe)[0]["boats"]))
        check("a member cannot change a boat", raises(lambda: a.save_boat(zoe, club, boat_id=member_boat, name="Renamed"), 403))
        a.save_boat(anna, club, boat_id=member_boat, archived=True)
        boat = a.save_boat(anna, club, name=" Stern ", boat_class="4x")
        check("admin adds a boat", {"id": boat, "name": "Stern", "class": "4x", "archived": False} in a.my_clubs(zoe)[0]["boats"])
        check("same boat name refused", raises(lambda: a.save_boat(anna, club, name="stern") and a.save_boat(anna, club, name="Stern"), 409))
        check("bad class refused", raises(lambda: a.save_boat(anna, club, name="Y", boat_class="9x"), 400))
        a.save_boat(anna, club, boat_id=boat, name="Stern II", archived=False)
        check("boat can be renamed", a.my_clubs(anna)[0]["boats"][0]["name"] == "Stern II" and a.my_clubs(anna)[0]["boats"][0]["class"] == "4x")

        # roles
        check("last admin cannot step down", raises(lambda: a.set_role(anna, club, anna["id"], "member"), 409))
        check("last admin cannot leave while others are in", raises(lambda: a.remove_member(anna, club, anna["id"]), 409))
        check("a member cannot make admins", raises(lambda: a.set_role(zoe, club, zoe["id"], "admin"), 403))
        a.set_role(anna, club, zoe["id"], "admin")
        check("another admin can be made", a.my_clubs(zoe)[0]["role"] == "admin")

        # session details and visibility
        other_club = a.create_club(boss, "Other club")
        foreign_boat = a.save_boat(boss, other_club, name="Their boat", boat_class="8+")
        s1, s2 = "S0002_a-u%d" % anna["id"], "S0003_n-u%d" % newbie["id"]
        a.claim(s1, anna["id"], "Anna's piece")
        a.claim(s2, newbie["id"], "Newbie's piece")
        check("details of someone else's session refused", raises(lambda: a.set_session_meta(zoe, s1, club_id=club), 404))
        check("a club you are not in is refused", raises(lambda: a.set_session_meta(anna, s1, club_id=other_club), 400))
        check("a boat of another club is refused", raises(lambda: a.set_session_meta(anna, s1, club_id=club, boat_id=foreign_boat), 400))
        check("crew from outside the club refused", raises(lambda: a.set_session_meta(anna, s1, club_id=club, crew=[boss["id"]]), 400))
        check("sharing without a club refused", raises(lambda: a.set_session_meta(anna, s1, visibility="club"), 400))
        check("unknown visibility refused", raises(lambda: a.set_session_meta(anna, s1, club_id=club, visibility="world"), 400))

        row = a.set_session_meta(anna, s1, title="Race 1", club_id=club, boat_id=boat, crew=[anna["id"], zoe["id"]], visibility="private")
        check("details are kept", row["club_name"] == "Skadi Roeivereniging" and row["boat_name"] == "Stern II"
              and row["boat_class"] == "4x" and [m["id"] for m in row["crew"]] == sorted([anna["id"], zoe["id"]], key=lambda i: {anna["id"]: "Anna", zoe["id"]: "zoe"}[i].lower())
              and row["title"] == "Race 1")
        check("private: owner sees it", a.can_view(anna, row))
        check("private: crew sees it", a.can_view(zoe, row))
        check("private: club mate who was not on it does not", not a.can_view(newbie, row))
        check("private: stranger does not", not a.can_view(boss, row))
        row = a.set_session_meta(anna, s1, club_id=club, boat_id=boat, crew=[anna["id"], zoe["id"]], visibility="club")
        check("club: club mate sees it", a.can_view(newbie, row))
        check("club: stranger from another club does not", not a.can_view(boss, row))
        check("club: nobody signed in does not", not a.can_view(None, row))
        check("title stays when not given", row["title"] == "Race 1")
        a.set_session_meta(anna, s1, club_id=club, visibility="club")
        check("crew is replaced", a.session(s1)["crew"] == [] and a.session(s1)["boat_id"] is None)

        # leaving takes your sessions out of the club
        a.set_session_meta(newbie, s2, club_id=club, boat_id=boat, crew=[newbie["id"]], visibility="club")
        check("club mate sees the shared session", a.can_view(zoe, a.session(s2)))
        a.remove_member(newbie, club, newbie["id"])
        row = a.session(s2)
        check("leaving makes your sessions private and loose", row["club_id"] is None and row["visibility"] == "private")
        check("the leaver still owns it", a.can_view(newbie, row) and not a.can_view(zoe, row))
        check("a club mate that left sees no club sessions", not a.can_view(newbie, a.session(s1)))
        check("an admin can remove a member", (a.remove_member(anna, club, zoe["id"]) or True) and a.my_clubs(zoe) == [])
        a.remove_member(anna, club, anna["id"])
        check("the last member leaving ends the club", a.my_clubs(anna) == [] and a.session(s1)["club_id"] is None
              and a.session(s1)["visibility"] == "private")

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
