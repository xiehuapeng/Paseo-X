"""Select independent notices from one Muse cloud thread's history."""

import hashlib

from .paseo_cloud import _root
from .transport import _is_commentary

_SUCCESS = {"completed", "complete", "success", "done"}
_TERMINAL = _SUCCESS | {"cancelled", "canceled", "failed", "error", "aborted"}


def _mid(event):
    return event["payload"].get("message_id") or event.get("message_id")


def identity(event) -> str:
    """Stable within a cloud session, even if history replays a message at a new seq."""
    key = (event["payload"].get("id") if event["event_name"] == "delta.presentation"
           else _mid(event))
    return f"{event['event_name']}:{key}" if key else f"seq:{event['seq']}"


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def scan(events, cursor, previous_requests=()):
    page = sorted(events, key=lambda e: e["seq"])
    sessions = {e["payload"].get("session_id") or e.get("session_id") for e in page}
    if len(sessions) > 1:
        raise ValueError("Expected history from a single Muse session")

    # Slow replies can point back to their own execution, just like pushes.
    # Include requests before the cursor when identifying those executions.
    requests = set(previous_requests)
    requests.update(digest(key) for e in page if e["event_name"] == "message.user"
                    for key in (_root(e), _mid(e)) if key)
    finished = {identity(e) for e in page if e["event_name"] == "message.assistant"
                and e["payload"].get("status") in _TERMINAL}
    seen, groups = set(), []
    active = group = None
    end = cursor
    for e in page:
        p, seq, kind = e["payload"], e["seq"], e["event_name"]
        root, mid = _root(e), _mid(e)
        target = e.get("reply_to_message_id") or p.get("reply_to_message_id")
        key = identity(e)
        public = (e.get("visibility") or p.get("visibility") or "public") == "public"
        if kind == "message.assistant":
            self_reply = target and target in (root, mid)
            reference = (p.get("metadata") or {}).get("proactive_reply_to_message_id")
            continuation = root and root == active and not target
            requested = any(digest(k) in requests for k in (root, target) if k)
            push = (public and not _is_commentary(p) and not requested
                    and (self_reply or reference or continuation))
            if push and seq > cursor and key not in finished:
                break  # Poll again at this same seq when the draft completes.
            execution = (root or mid or key) if push and p.get("status") in _SUCCESS else None
            if active != execution:
                active, group = execution, None
        elif kind == "delta.presentation":
            # Untagged cards belong only to the adjacent assistant execution.
            if (root and root != active) or (target and target != active):
                active = group = None
        elif kind == "message.user":
            active = group = None

        end = max(end, seq)
        if active and public and kind in ("message.assistant", "delta.presentation"):
            if seq > cursor and key not in seen:
                if group is None:
                    group = []
                    groups.append(group)
                group.append(e)
            seen.add(key)
    return groups, end, requests


def collect(events, cursor: int) -> list[list[dict]]:
    """Pass the whole page so late cards can inherit the previous poll's push."""
    return scan(events, cursor)[0]


def watermark(events, cursor: int) -> int:
    """Persist this sequence only after committing all groups from collect."""
    return scan(events, cursor)[1]
