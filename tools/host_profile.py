"""Keep machine identifiers, SSH aliases and native project links off Git."""
from pathlib import Path
import json,re

def extract(side):
    rules=(side/'server/manage.ts').read_text('utf8')
    peers=re.findall(r'hostname\(\) === "([^"]+)" && hostId === "([^"]+)"\) return "ssh://([^"]+)";',rules)
    links=(side/'shared/project-links.ts').read_text('utf8')
    if len(peers)!=2 or not links.startswith("export const projectLinks = "):
        raise ValueError('Expected an existing two-host sidebar')
    names=['LAPTOP-EXAMPLE','DESKTOP-EXAMPLE']
    pairs={}
    for i,(host,remote,alias) in enumerate(peers):
        pairs[names[i]]=host
        pairs['host-example-'+str(1-i)]=remote
        pairs['ssh://peer-'+str(i)]='ssh://'+alias
    return {'values':pairs,'projects':links}

def render(rel,b,profile):
    if rel=='shared/project-links.ts':
        return profile['projects'].encode()
    if rel in ('client/grouping.ts','tests/grouping.test.mjs','server/manage.ts'):
        for key,val in profile['values'].items():
            a,z=key,val
            b=b.replace(json.dumps(a,ensure_ascii=False).encode(),json.dumps(z,ensure_ascii=False).encode())
    return b
