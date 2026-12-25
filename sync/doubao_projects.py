"""Read the current account's Doubao Work lists and scheduled jobs without taking a DB lock."""
import base64
import json
import os
from pathlib import Path
import struct
import subprocess


def _varint(buf, pos):
    value = 0
    for shift in range(0, 64, 7):
        byte = buf[pos]
        pos += 1
        value |= (byte & 127) << shift
        if byte < 128:
            return value, pos
    raise ValueError("Invalid LevelDB integer")


def _string(buf, pos):
    size, pos = _varint(buf, pos)
    return buf[pos:pos+size], pos+size


def _snappy(data):
    # Both SST blocks and Chromium's IndexedDB compressed values use raw Snappy.
    length, pos = _varint(data, 0)
    out = bytearray()
    while pos < len(data):
        tag = data[pos]
        pos += 1
        kind = tag & 3
        if kind == 0:
            size = 1 + (tag >> 2)
            if size > 60:
                width = size - 60
                size = 1 + int.from_bytes(data[pos:pos+width], "little")
                pos += width
            out.extend(data[pos:pos+size])
            pos += size
            continue
        if kind == 1:
            size = 4 + ((tag >> 2) & 7)
            distance = ((tag & 224) << 3) + data[pos]
            pos += 1
        else:
            size = 1 + (tag >> 2)
            width = 2 if kind == 2 else 4
            distance = int.from_bytes(data[pos:pos+width], "little")
            pos += width
        if not 0 < distance <= len(out):
            raise ValueError("Invalid Snappy offset")
        start = len(out)-distance
        piece = out[start:start+size]
        out.extend((piece * ((size+distance-1)//distance))[:size])
    if len(out) != length:
        raise ValueError("Incomplete Snappy block")
    return bytes(out)


def _records(path):
    buf = path.read_bytes()
    for offset in range(0, len(buf), 32768):
        pos, end = offset, min(offset+32768, len(buf))
        while pos+7 <= end:
            size, kind = struct.unpack_from("<HB", buf, pos+4)
            pos += 7
            if not kind or pos+size > end:
                break
            if kind in (1, 2):
                parts = []
            parts.append(buf[pos:pos+size])
            pos += size
            if kind in (1, 4):
                yield b"".join(parts)


def _files(folder):
    # Ignore obsolete SST files left behind by compaction.
    manifest = (folder/"CURRENT").read_text("ascii").strip()
    tables = set()
    log = previous = 0
    for edit in _records(folder/manifest):
        pos = 0
        while pos < len(edit):
            tag, pos = _varint(edit, pos)
            if tag in (1, 5):
                if tag == 5:
                    _, pos = _varint(edit, pos)
                _, pos = _string(edit, pos)
            elif tag in (2, 3, 4, 9):
                number, pos = _varint(edit, pos)
                if tag == 2:
                    log = number
                elif tag == 9:
                    previous = number
            elif tag in (6, 7):
                _, pos = _varint(edit, pos)
                number, pos = _varint(edit, pos)
                if tag == 6:
                    tables.discard(number)
                else:
                    tables.add(number)
                    _, pos = _varint(edit, pos)
                    _, pos = _string(edit, pos)
                    _, pos = _string(edit, pos)
            else:
                raise ValueError("Unknown LevelDB edit")
    for n in tables:
        yield folder/f"{n:06}.ldb"
    for file in folder.glob("*.log"):
        if int(file.stem) >= log or int(file.stem) == previous:
            yield file


def _block(buf, pos):
    offset, pos = _varint(buf, pos)
    size, pos = _varint(buf, pos)
    return offset, size


def _entries(buf, handle):
    offset, size = handle
    raw = buf[offset:offset+size]
    data = _snappy(raw) if buf[offset+size] == 1 else raw
    end = len(data) - 4 - 4*struct.unpack_from("<I", data, len(data)-4)[0]
    pos, key = 0, b""
    while pos < end:
        shared, pos = _varint(data, pos)
        key_size, pos = _varint(data, pos)
        value_size, pos = _varint(data, pos)
        key = key[:shared] + data[pos:pos+key_size]
        pos += key_size
        yield key, data[pos:pos+value_size]
        pos += value_size


def _rows(file):
    if file.suffix == ".log":
        for batch in _records(file):
            seq, count = struct.unpack_from("<QI", batch)
            pos = 12
            for i in range(count):
                action = batch[pos]
                key, pos = _string(batch, pos+1)
                value, pos = _string(batch, pos) if action else (None, pos)
                yield key, seq+i, value
    else:
        buf = file.read_bytes()
        _, pos = _varint(buf, len(buf)-48)
        _, pos = _varint(buf, pos)
        for _, handle in _entries(buf, _block(buf, pos)):
            for key, value in _entries(buf, _block(handle, 0)):
                seq = int.from_bytes(key[-8:], "little")
                yield key[:-8], seq >> 8, value if seq & 255 else None


_KEYS = {bytes([1, len(name)]) + name.encode("utf-16be"): name for name in ("project", "non_project")}


def _latest(files, uid=""):
    current = {}
    # Compound IndexedDB key [userId, jobType=1, jobId]. Database numbers vary by profile.
    cron = bytes([4,3,1,len(uid)]) + uid.encode("utf-16be") + b"\3" + struct.pack("<d",1) + b"\1"
    for file in files:
        for key, seq, value in _rows(file):
            # Chromium IDB index 1 contains object-store data. Other indexes carry metadata.
            if key[:1]!=b"\0" or key[3:4]!=b"\1":
                continue
            name = _KEYS.get(key[4:])
            if uid and key.startswith(cron,4):
                name = "job/"+key.hex()
            if name and (name not in current or seq > current[name][0]):
                current[name] = seq, value
    result = {}
    for name, (_, value) in current.items():
        if value is None:
            continue
        _, pos = _varint(value, 0)
        data = value[pos:]
        if data.startswith(b"\xff\x11\x02"):
            data = _snappy(data[3:])
        if data.startswith(b"\xff\x15\xfe"):
            result[name] = base64.b64encode(data[15:]).decode("ascii")
    return result


_DECODE = """
const {deserialize}=require('node:v8');
const {uid,records}=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
function data(key,schema) {
  if(!records[key])return;
  const root=deserialize(Buffer.from(records[key],'base64'));
  if(root.uid===uid && root.schema===schema && root.data.hasMore===false)return root.data;
}
const projects=data('project','conversation-list-data-project-v4')?.projects;
const all=data('non_project','conversation-list-data-non-project-v2')?.conversations;
const names=new Map(), result=new Map(), notices=[], tasks=new Map();
if(all) {
  const ids=new Set(all.map(c=>c.conversation_id));
  for(const c of all) {
    if(c.conversation_type===6 && c.conversation_status===6 && c.name==='服务通知')
      notices.push(c.conversation_id);
  }
  for(const [key,raw] of Object.entries(records)) {
    if(!key.startsWith('job/'))continue;
    const entry=deserialize(Buffer.from(raw,'base64'));
    const job=entry.job, cron=job?.content?.cron_job, id=job?.conversation_id;
    if(!ids.has(id) || entry.userId!==uid || entry.jobType!==1 || !entry.jobId ||
       entry.jobId!==job.job_id || entry.jobId!==cron?.id || !cron.prompt)continue;
    if(!tasks.has(id))tasks.set(id,[]);
    tasks.get(id).push(cron.prompt);
  }
}
if(projects && all) {
  for(const p of projects) {
    for(const c of p.conversations) {
      if(p.name && p.projectId && c.project_reference?.project_id===p.projectId)
        names.set(c.conversation_id, names.has(c.conversation_id) ? null : p);
    }
  }
  for(const c of all) {
    const id=c.conversation_id, project=c.project_reference?.project_id;
    if(project==='' && !names.has(id))result.set(id,null);
    if(project && names.get(id)?.projectId===project)result.set(id,names.get(id).name);
  }
}
process.stdout.write(JSON.stringify({projects:Object.fromEntries(result),notices,tasks:Object.fromEntries(tasks)}));
"""


def desktop_for(uid: str) -> dict:
    folder = Path(os.environ["LOCALAPPDATA"])/"DoubaoWork/User Data/Default/IndexedDB/chrome_doubaowork-chat_0.indexeddb.leveldb"
    if not uid or not (folder/"CURRENT").is_file():
        return {}
    try:
        records = _latest(_files(folder),uid)
        if "non_project" not in records:
            return {}
        proc = subprocess.run(["node", "-e", _DECODE], input=json.dumps(dict(uid=uid,records=records)).encode(),
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10,
                              creationflags=subprocess.CREATE_NO_WINDOW)
        if proc.returncode:
            raise ValueError("Invalid project data")
        return json.loads(proc.stdout)
    except FileNotFoundError:
        return {}
    except (ValueError, IndexError, struct.error) as exc:
        raise ValueError("Doubao project index unavailable") from exc


def projects_for(uid: str) -> dict[str, str | None]:
    """Only an explicit empty project reference means unassigned. Unknown keys stay absent."""
    return desktop_for(uid).get("projects",{})
