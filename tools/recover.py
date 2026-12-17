"""Prepare a machine-local restore outside the live installation. No live writes."""
from contextlib import closing
from pathlib import Path
import json, shutil, socket, sqlite3, sys, datetime
from snapshot import L, digest

def stage(name):
    if not name.isdecimal() and not (len(name)==15 and name[8]=='-' and name.replace('-','').isdecimal()):
        raise ValueError('Local snapshot name expected')
    parent=L/'PaseoX-Recovery'
    b=parent/name
    meta=json.loads((b/'inventory.json').read_text('utf8'))
    if meta['host']!=socket.gethostname():raise ValueError('Wrong host')
    out=b/('restore-'+datetime.datetime.now().strftime('%Y%m%d-%H%M%S'))
    out.mkdir()
    files=meta['files'].copy()
    if (b/'pre-deploy/sha256.json').is_file():
        files.update({'pre-deploy/'+n:h for n,h in json.loads((b/'pre-deploy/sha256.json').read_text('utf8')).items()})
    for n,h in files.items():
        if not n.startswith(('home/','setup/','pre-deploy/','quota/','sidebar/','muse/','links/')) and not n.endswith('.xml'):continue
        if any(x in Path(n).parts for x in ('node_modules','.venv')):continue
        f=out/n
        if not f.resolve().is_relative_to(out):raise ValueError('Invalid inventory')
        f.parent.mkdir(exist_ok=True,parents=True)
        shutil.copyfile(b/n,f)
        if digest(f)!=h:raise ValueError(n)
    with closing(sqlite3.connect((out/'home/paseo.db').as_uri()+'?mode=ro',uri=True)) as db:
        if db.execute("pragma integrity_check").fetchone()!=('ok',):raise ValueError('Invalid database')
        rows=db.execute('select count(*) from timeline_rows').fetchone()[0]
    print(out.name,'verified',rows,'timeline rows; no live changes')

if __name__=='__main__':stage(sys.argv[1])
