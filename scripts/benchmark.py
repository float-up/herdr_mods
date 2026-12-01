"""Run one bounded read-only search via the real remote transport; report RSS."""
import json
from pathlib import Path
import subprocess
import sys

base = Path(__file__).resolve().parents[1]
worker = (base / 'mods/code-search/worker.py').read_text()
rpc = (base / 'mods/code-search/rpc.py').read_text()
machine, root = sys.argv[1:3]
query = sys.argv[3] if len(sys.argv) > 3 else 'include'
mode = sys.argv[4] if len(sys.argv) > 4 else 'content'
driver = '''
import json, os, resource, subprocess, sys, time, uuid
worker, rpc, root, query, mode = json.loads(sys.argv[1])
token = uuid.uuid4().hex
started = time.monotonic()
proc = subprocess.Popen(['python3', '-c', worker, 'run', token, json.dumps({'root':root,'query':query,'mode':mode})], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
first = None
count = total = 0
peak_worker = peak_rg = 0
try:
 for _ in range(300):
  time.sleep(.18)
  snapshot = subprocess.check_output(['ps','-eo','pid,ppid,rss'], text=True)
  for line in snapshot.splitlines()[1:]:
   pid, parent, rss = map(int,line.split())
   if pid == proc.pid: peak_worker = max(peak_worker, rss)
   if parent == proc.pid: peak_rg = max(peak_rg, rss)
  reply = subprocess.check_output(['python3', '-c', rpc, token, 'poll'], text=True)
  data = json.loads(reply)
  if data.get('pending'):
   if proc.poll() is not None: raise RuntimeError(proc.communicate())
   continue
  total += len(reply.encode())
  count = len(data['rows']) if data.get('replace') else count + len(data['rows'])
  if data['rows'] and first is None: first = time.monotonic()-started
  if data['done']: break
 else: raise RuntimeError('benchmark timeout')
 out,err=proc.communicate(timeout=3)
 print(json.dumps({'query':query,'matches':count,'first_batch_s':round(first,3) if first else None,'total_s':round(time.monotonic()-started,3),'worker_peak_rss_kib_sampled':peak_worker,'rg_peak_rss_kib_sampled':peak_rg,'child_peak_rss_kib':resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss,'transfer_bytes':total,'reason':data['reason'],'error':data['error'],'exit':proc.returncode},indent=2))
finally:
 if proc.poll() is None:
  subprocess.run(['python3','-c',rpc,token,'stop'],stdout=subprocess.DEVNULL)
  proc.wait(timeout=3)
'''
result = subprocess.run(['hc','exec','--on',machine,'--timeout','45','python3','-c',driver,
                         json.dumps([worker,rpc,root,query,mode])], capture_output=True, text=True)
print(result.stdout, end='')
if result.returncode:
    print(result.stderr, file=sys.stderr)
    sys.exit(result.returncode)
