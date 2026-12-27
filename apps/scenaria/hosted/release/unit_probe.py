"""Verify the Scenaria API unit limits from inside the service."""
import ctypes
import errno
import fcntl
import os
import re
import socket
import stat
import sys
import tempfile
import time

ALLOWED_WRITABLE = ("/var/lib/scenaria-dev", "/tmp", "/var/tmp")
failures = []
writable_roots = set()


def is_allowed_writable(path):
    norm = os.path.normpath(path)
    return any(norm == root or norm.startswith(root + "/") for root in ALLOWED_WRITABLE)


def denied(operation, *args):
    try:
        operation(*args)
    except OSError as error:
        if error.errno == errno.EPERM:
            return
        failures.append(f"{operation.__name__}: {error}")
    else:
        failures.append(f"{operation.__name__} succeeded")


def check_directory(directory):
    try:
        with tempfile.NamedTemporaryFile(dir=directory):
            if directory in ALLOWED_WRITABLE:
                writable_roots.add(directory)
            elif not is_allowed_writable(directory):
                failures.append(f"writable: {directory}")
    except OSError as error:
        if error.errno not in (errno.EACCES, errno.EROFS, errno.EPERM, errno.ENOTDIR, errno.ENOENT):
            raise


for marker in sys.argv[1:]:
    if os.path.exists(marker):
        failures.append(f"shared temp marker visible: {marker}")

started = time.monotonic()
mounts = {}
with open("/proc/self/mountinfo", errors="surrogateescape") as info:
    for line in info:
        point, options = line.split()[4:6]
        point = re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), point)
        mounts[point] = "rw" in options.split(",")

directories = {".", *ALLOWED_WRITABLE}
walked = 0
for point, is_rw in mounts.items():
    if not is_rw or point in ("/proc", "/sys") or point.startswith(("/proc/", "/sys/")):
        continue
    for path, dirs, _ in os.walk(point):
        walked += 1
        directories.add(path)
        dirs[:] = [name for name in dirs if os.path.join(path, name) not in mounts]
        for name in dirs:
            directory = os.path.join(path, name)
            try:
                if stat.S_ISDIR(os.lstat(directory).st_mode):
                    directories.add(directory)
            except (FileNotFoundError, PermissionError):
                continue

paths = mounts.keys() | directories
for directory in sorted(paths):
    check_directory(directory)
elapsed = time.monotonic() - started

for required in sorted(set(ALLOWED_WRITABLE) - writable_roots):
    failures.append(f"not writable: {required}")

try:
    os.listdir("/dev/mqueue")
except OSError as error:
    if error.errno not in (errno.ENOENT, errno.EACCES, errno.EPERM):
        raise
else:
    failures.append("listable: /dev/mqueue")

with socket.socket() as client, socket.socket(fileno=3) as listener:
    assert listener.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN)
    address = listener.getsockname()
    denied(client.connect, address)
    denied(listener.sendto, b"", socket.MSG_FASTOPEN, address)
    listener.shutdown(socket.SHUT_RDWR)
    denied(listener.bind, ("127.0.0.1", 0))

libc = ctypes.CDLL(None, use_errno=True)
for operation, args in [
    (libc.sendmsg, (-1, None, 0)),
    (libc.sendmmsg, (-1, None, 0, 0)),
    (libc.syscall, (425, 0, None)),
    (libc.syscall, (426, -1, 0, 0, 0, None, 0)),
    (libc.syscall, (427, -1, 0, None, 0)),
]:
    if operation(*args) != -1 or ctypes.get_errno() != errno.EPERM:
        failures.append(f"{operation.__name__} {args[0]}")

with open("/opt/scenaria-dev/current/REVISION", "rb") as lock_file:
    denied(fcntl.flock, lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)

if failures:
    raise SystemExit(str(failures))

print(
    f"Checked {len(mounts)} mounts, walked {walked} directories, "
    f"tested {len(paths)} paths in {elapsed:.3f}s"
)
print("sandbox probe passed", flush=True)
