"""Detached POSIX lock owner. stdin is the decision channel until approval."""
import fcntl
import hashlib
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys


ROOT = Path(sys.argv[1])
MANUAL = sys.argv[2] == 'manual'
DIRECTORY = ROOT / '.codegraph'
DATABASE = DIRECTORY / 'codegraph.db'
STATE = Path.home() / '.pi/agent/codegraph-init'
KEY = hashlib.sha256(os.fsencode(ROOT)).hexdigest()
DECISION = STATE / KEY


def save(value):
    pending = STATE / (KEY + '.tmp')
    pending.write_text(value + '\n')
    pending.replace(DECISION)


def existing():
    if DIRECTORY.is_symlink() or (DIRECTORY.exists() and not DIRECTORY.is_dir()):
        return 15
    if DATABASE.exists() or DATABASE.is_symlink():
        return 14
    return 0


def run(lock):
    status = existing()
    if status:
        return status
    if not MANUAL and DECISION.exists():
        return 0
    cli = shutil.which('codegraph')
    if not cli:
        return 13
    sys.stdout.write('?')
    sys.stdout.flush()
    choice = sys.stdin.readline()
    if choice == 'decline\n':
        save('declined')
        return 0
    if choice != 'index\n':
        return 0

    # The prompt can stay open indefinitely. Do not act on a replaced checkout.
    if not ROOT.samefile('.') or subprocess.check_output(
        ['git', 'rev-parse', '--show-toplevel'], timeout=4
    ) != os.fsencode(ROOT) + b'\n':
        return 11
    status = existing()
    if status:
        return status
    save('interrupted')  # crash-safe default; a manual retry still needs the lock
    os.environ['CODEGRAPH_NO_DOWNLOAD'] = '1'
    os.environ['CODEGRAPH_TELEMETRY'] = '0'
    try:
        # stdin is an empty read-only file. Inherit its locked open description
        # through CLI launchers (including npm's stdio: inherit), even on SIGKILL
        # of this supervisor. Never unlink the lock inode or guess PID liveness.
        result = subprocess.run(['codegraph', 'init', '--local-only', '--yes', str(ROOT)],
                                executable=cli, cwd=ROOT, stdin=lock,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if (result.returncode == 0 and not DIRECTORY.is_symlink()
                and not DATABASE.is_symlink() and DATABASE.is_file()):
            save('indexed')
            return 10
    except OSError:
        pass
    save('failed')
    return 11


def main():
    if not ROOT.is_absolute() or not ROOT.samefile('.'):
        return 11
    os.umask(0o077)
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = STATE.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise PermissionError('unsafe state directory')
    fd = os.open(STATE / (KEY + '.lock'), os.O_RDONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'rb') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return 12
        return run(lock)


if __name__ == '__main__':
    sys.exit(main())
