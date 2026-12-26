"""Install the app's production packages into a new folder that holds no links.

The release and the recovery rehearsal copy this `node_modules` elsewhere, where pnpm's usual links
would lead nowhere. Use: python3 -B production_install.py <new folder>
"""
from pathlib import Path
import shutil
import subprocess
import sys

WORKSPACE = Path(__file__).resolve().parents[4]


def install(folder):
    subprocess.run(["corepack", "pnpm", "--filter", "./apps/scenaria", "deploy", "--prod",
                    "--node-linker", "hoisted", "--ignore-scripts", "--frozen-lockfile",
                    str(folder)], cwd=WORKSPACE, check=True)
    modules = folder / "node_modules"
    for commands in list(modules.rglob(".bin")):
        shutil.rmtree(commands)
    # pnpm's own notes, which nothing in a release reads. A new one makes `rmdir` or the
    # comparison of releases fail, so that a person looks at it.
    for note in (".modules.yaml", ".pnpm-workspace-state-v1.json", ".pnpm/lock.yaml"):
        (modules / note).unlink()
    (modules / ".pnpm").rmdir()
    links = [str(path) for path in modules.rglob("*") if path.is_symlink()]
    if links:
        raise ValueError(f"unexpected links: {links[:5]}")
    return modules


if __name__ == "__main__":
    print(install(Path(sys.argv[1]).resolve()))
