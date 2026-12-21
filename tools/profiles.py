"""Local settings for the portable sidebar. Never import the previous TS as code."""
import json
import platform
import re


def legacy(side, server_id):
    rules = (side / "server/manage.ts").read_text("utf-8-sig")
    entries = re.findall(r'hostname\(\)\s*===\s*"([^"]+)"\s*&&\s*hostId\s*===\s*"([^"]+)"\)\s*return\s*"ssh://([^"]+)"', rules)
    if len(entries) != 2:
        raise ValueError("Unrecognized legacy sidebar. Keep the old installation and review its routes.")
    for i, (machine, peer, alias) in enumerate(entries):
        if machine.casefold() == platform.node().casefold() and entries[1-i][1] == server_id:
            break
    else:
        raise ValueError("Legacy profile does not belong to this machine")
    labels = ["笔记本", "台式机"]
    text = (side / "shared/project-links.ts").read_text("utf-8-sig").strip()
    raw = text.removeprefix("export const projectLinks = ").rstrip(";")
    raw = re.sub(r'([{,]\s*)(hostId|projectId|provider|name)\s*:', r'\1"\2":', raw)
    links = json.loads(re.sub(r',\s*]', ']', raw))
    if not isinstance(links,list) or any(set(x) != {"hostId","projectId","provider","name"}
            or not all(isinstance(v,str) for v in x.values()) for x in links):
        raise ValueError("Invalid legacy project links")
    return dict(label=labels[i], peers=[dict(id=peer,label=labels[1-i],ssh=alias,share=True)],projects=links)


def load(home, side=None):
    path = home / "paseo-x/hosts.json"
    if path.exists():
        data = json.loads(path.read_text("utf-8-sig"))
    elif side and (side / "server/manage.ts").exists():
        data = legacy(side, (home/"server-id").read_text("utf-8-sig").strip())
    else:
        data = dict(label=platform.node(), peers=[], projects=[])
    validate(data, home)
    return data


def validate(data, home):
    sid = home/"server-id"
    ids = {sid.read_text("utf-8-sig").strip()} if sid.exists() else set()
    labels = set()
    for entry in [data, *data["peers"]]:
        name = entry["label"]
        if not name.strip() or name != name.strip() or len(name)>128 or name.casefold() in labels:
            raise ValueError("Use a distinct nonempty host label")
        labels.add(name.casefold())
    for peer in data["peers"]:
        if not peer["id"].strip() or peer["id"] in ids or len(peer["id"])>128:
            raise ValueError("Duplicate, empty or local host ID")
        ids.add(peer["id"])
        route = peer["ssh"]
        loopback = re.fullmatch(r"127\.0\.0\.1:([1-9][0-9]{0,4})",route)
        if not (re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]*",route) or
                (loopback and int(loopback[1])<=65535)) or type(peer["share"]) is not bool:
            raise ValueError("Expected an SSH alias or loopback address and a sharing preference")
