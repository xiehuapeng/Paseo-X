import base64
import json
from pathlib import Path
import struct
import subprocess
import unittest
from unittest.mock import patch

import doubao_projects as reader


def varint(n):
    out = bytearray()
    while n >= 128:
        out.append(128 | (n & 127))
        n >>= 7
    out.append(n)
    return bytes(out)


def string(v):
    return varint(len(v))+v


def encode(obj):
    script = """const input=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
                process.stdout.write(require('node:v8').serialize(input));"""
    body = subprocess.check_output(["node","-e",script],input=json.dumps(obj).encode())
    raw = b"\xff\x15\xfe"+bytes(12)+body
    return b"\1\xff\x11\2"+varint(len(raw))+b"\xf4"+struct.pack("<H",len(raw)-1)+raw


def write(seq, key, value):
    data = struct.pack("<QI",seq,1)+bytes([int(value is not None)])+string(key)
    if value is not None:
        data += string(value)
    return struct.pack("<IHB",0,len(data),1)+data


def block(key, value):
    return b"\0"+varint(len(key))+varint(len(value))+key+value+struct.pack("<II",0,1)


class ProjectCache(unittest.TestCase):
    def test_notice_and_scheduled_job_are_account_scoped(self):
        chat=dict(name="服务通知",conversation_id="1",conversation_status=1,conversation_type=3)
        notice=dict(chat,conversation_id="2",conversation_status=6,conversation_type=6)
        c=encode(dict(uid="U",schema="conversation-list-data-non-project-v2",
                      data=dict(hasMore=False,conversations=[chat,notice])))
        def job(uid):
            return encode(dict(userId=uid,jobType=1,jobId="J",job=dict(job_id="J",conversation_id="1",
                               content=dict(cron_job=dict(id="J",prompt="定时指令")))))
        key=b"\0\10\1\1\4\3\1\1\0U\3"+struct.pack("<d",1)+b"\1\1\0J"
        wal=write(1,b"\0\4\2\1\1\x0b"+"non_project".encode("utf-16be"),c)
        with patch.object(Path,"is_file",return_value=True), patch.object(reader,"_files",return_value=[Path("x.log")]), \
             patch.object(Path,"read_bytes",return_value=wal+write(2,key,job("U"))) as read:
            self.assertEqual(reader.desktop_for("U"),dict(projects={},notices=["2"],tasks={"1":["定时指令"]}))
            self.assertFalse(reader.desktop_for("other")["notices"])
            read.return_value=wal+write(3,key,job("other"))
            self.assertFalse(reader.desktop_for("U")["tasks"])
            read.return_value=wal+write(4,key,job("U"))+write(5,key,None)
            self.assertFalse(reader.desktop_for("U")["tasks"])

    def test_snappy_back_reference_and_bad_data(self):
        self.assertEqual(reader._snappy(b"\x08\x04ab\x16\x02\x00"), b"abababab")
        with self.assertRaises(ValueError):
            reader._snappy(b"\x08\x04ab\x16\x05\x00")

    def test_latest_sequence_and_tombstone_across_table_and_log(self):
        key = b"\0\4\2\1\1\7"+"project".encode("utf-16be")
        old, new = b"\1\xff\x15\xfe"+bytes(12)+b"old", b"\1\xff\x15\xfe"+bytes(12)+b"new"
        table = block(key+struct.pack("<Q",5*256+1),old)
        index = block(key,b"\0"+varint(len(table)))
        body = table+bytes(5)+index+bytes(5)
        sst = body+(b"\0\0"+varint(len(table)+5)+varint(len(index))).ljust(40,b"\0")+bytes(8)
        files = [Path("x.ldb"),Path("y.log")]
        with patch.object(Path,"read_bytes",side_effect=[sst,write(3,key,None)+write(6,key,new)]):
            self.assertEqual(reader._latest(files),{"project":base64.b64encode(b"new").decode()})
        with patch.object(Path,"read_bytes",side_effect=[write(7,key,None),sst]):
            self.assertEqual(reader._latest(files[::-1]),{})

    def test_project_and_all_chat_index_must_agree(self):
        def chat(cid, pid):
            return dict(conversation_id=cid,project_reference=dict(project_id=pid))
        known = chat("1","P")
        project = dict(projectId="P",name="样例",conversations=[known,chat("3","P"),chat("4","P")])
        chats = [known,chat("2",""),chat("3","Q"),chat("4",""),chat("5","P")]
        p = encode(dict(uid="U",schema="conversation-list-data-project-v4",
                        data=dict(hasMore=False,projects=[project])))
        c = encode(dict(uid="U",schema="conversation-list-data-non-project-v2",
                        data=dict(hasMore=False,conversations=chats)))
        wal = write(1,b"\0\4\2\1\1\7"+"project".encode("utf-16be"),p)
        wal += write(2,b"\0\4\2\1\1\x0b"+"non_project".encode("utf-16be"),c)
        with patch.object(Path,"is_file",return_value=True), patch.object(reader,"_files",return_value=[Path("x.log")]), \
             patch.object(Path,"read_bytes",return_value=wal):
            self.assertEqual(reader.projects_for("U"),{"1":"样例","2":None})
            self.assertEqual(reader.projects_for("other"),{})

    def test_no_client_or_account(self):
        with patch.object(Path,"is_file",return_value=False):
            self.assertEqual(reader.projects_for("U"),{})
        self.assertEqual(reader.projects_for(""),{})
