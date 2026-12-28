"""Run in the disposable release after its receiver has released the lock."""
import ctypes
import errno
import fcntl
import os
import re
import signal
import socket
import stat
import tempfile
import time

failures = []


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
            failures.append(f"writable: {directory}")
    except OSError as error:
        # Mounts can also be individual files or hidden under inaccessible parents.
        if error.errno not in (errno.EACCES, errno.EROFS, errno.EPERM, errno.ENOTDIR, errno.ENOENT):
            raise


# The last mount at a path wins. Use its per-mount flags, not the device's.
started = time.monotonic()
mounts = {}
with open("/proc/self/mountinfo", errors="surrogateescape") as info:
    for line in info:
        point, options = line.split()[4:6]
        point = re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), point)
        mounts[point] = "rw" in options.split(",")

# Test every mount point, but only descend into writable mounts, once each.
directories = {".", "/tmp", "/var/tmp"}
walked = 0
for point, writable in mounts.items():
    if not writable or point in ("/proc", "/sys") or point.startswith(("/proc/", "/sys/")):
        continue
    for path, dirs, _ in os.walk(point):
        walked += 1
        dirs[:] = [name for name in dirs if os.path.join(path, name) not in mounts]
        # A directory can allow creation even when we cannot list its contents.
        for name in dirs:
            directory = os.path.join(path, name)
            try:
                mode = os.lstat(directory).st_mode
            except (FileNotFoundError, PermissionError):
                continue
            if stat.S_ISDIR(mode) and mode & stat.S_IWOTH:
                directories.add(directory)
paths = mounts.keys() | directories
for directory in sorted(paths):
    check_directory(directory)
elapsed = time.monotonic() - started

# A queue mount can reject ordinary files while still exposing its queues.
try:
    os.listdir("/dev/mqueue")
except OSError as error:
    if error.errno not in (errno.ENOENT, errno.EACCES, errno.EPERM):
        raise
else:
    failures.append("listable: /dev/mqueue")

# This release has served its last request. Only use its loopback address.
with socket.socket() as client, socket.socket(fileno=3) as listener:
    assert listener.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN)
    address = listener.getsockname()
    denied(client.connect, address)
    denied(listener.sendto, b"", socket.MSG_FASTOPEN, address)
    listener.shutdown(socket.SHUT_RDWR)
    denied(listener.bind, ("127.0.0.1", 0))

# Invalid arguments distinguish EPERM from normal argument validation.
# Linux x86-64 syscall numbers 425-427 are io_uring_setup, enter and register.
libc = ctypes.CDLL(None, use_errno=True)
for operation, args in [(libc.sendmsg, (-1, None, 0)), (libc.sendmmsg, (-1, None, 0, 0)),
                        (libc.syscall, (425, 0, None)), (libc.syscall, (426, -1, 0, 0, 0, None, 0)),
                        (libc.syscall, (427, -1, 0, None, 0))]:
    if operation(*args) != -1 or ctypes.get_errno() != errno.EPERM:
        failures.append(f"{operation.__name__} {args[0]}")

# Keep trying through the replacement deployment, until systemd kills the fixture.
signal.signal(signal.SIGTERM, signal.SIG_IGN)
with open("../../.activate.lock", "rb") as lock:
    first = True
    while True:
        denied(fcntl.flock, lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if failures:
            raise SystemExit(str(failures))
        if first:
            print(f"Checked {len(mounts)} mounts, walked {walked} directories, "
                  f"tested {len(paths)} paths in {elapsed:.3f}s")
            print("sandbox probe passed", flush=True)
            first = False
        time.sleep(0.1)
