"""Bounded filesystem operations carried to the selected machine over hc stdin."""
import hashlib, json, os, stat, sys, tempfile

LIMIT = 1024 * 1024
request = json.load(sys.stdin)
path = os.path.abspath(request['path'])
op = request['op']

def read(path):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK), 'rb') as source:
        if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
            raise ValueError('只能打开普通文件')
        data = source.read(LIMIT + 1)
    if len(data) > LIMIT: raise ValueError('文件超过 1 MiB，无法在 Files 打开')
    if b'\0' in data: raise ValueError('无法编辑二进制文件')
    return data, data.decode('utf-8')

try:
    if op == 'list':
        entries, limited = [], False
        with os.scandir(path) as iterator:
            for entry in iterator:
                if entry.name == '.git' or (not request.get('hidden') and entry.name.startswith('.')): continue
                if len(entries) == 1500:
                    limited = True
                    break
                try:
                    entries.append({'name': entry.name, 'path': entry.path, 'directory': entry.is_dir(), 'symlink': entry.is_symlink()})
                except OSError: continue
        entries.sort(key=lambda e: (not e['directory'], e['name'].casefold()))
        result = {'path': path, 'parent': os.path.dirname(path), 'entries': entries, 'limited': limited}
    elif op == 'read':
        data, text = read(path)
        result = {'path': path, 'text': text, 'sha': hashlib.sha256(data).hexdigest()}
    elif op == 'save':
        data = request['text'].encode('utf-8')
        if len(data) > LIMIT: raise ValueError('保存内容超过 1 MiB')
        target = os.path.realpath(path)
        original, _ = read(target)
        if not request.get('force') and hashlib.sha256(original).hexdigest() != request.get('expected'):
            raise ValueError('CONFLICT:文件已被外部修改，请重新加载或强制覆盖')
        fd, tmp = tempfile.mkstemp(prefix='.herdr-web-save-', dir=os.path.dirname(target))
        try:
            with os.fdopen(fd, 'wb') as out:
                out.write(data)
                out.flush()
                os.fsync(out.fileno())
            os.chmod(tmp, stat.S_IMODE(os.stat(target).st_mode))
            # Recheck immediately before replacement, including during slow writes.
            latest, _ = read(target)
            if not request.get('force') and hashlib.sha256(latest).hexdigest() != request.get('expected'):
                raise ValueError('CONFLICT:文件已被外部修改，请重新加载或强制覆盖')
            os.replace(tmp, target)
        finally:
            if os.path.exists(tmp): os.unlink(tmp)
        result = {'sha': hashlib.sha256(data).hexdigest()}
    else: raise ValueError('Unknown file operation')
    print(json.dumps(result, ensure_ascii=True))
except Exception as error:
    print(json.dumps({'error': str(error), 'code': 'CONFLICT' if str(error).startswith('CONFLICT:') else 'FILE_ERROR'}))
    sys.exit(2)
