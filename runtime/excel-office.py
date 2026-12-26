#!/usr/bin/env python3
import argparse
from contextlib import contextmanager
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import subprocess
import sys
import tempfile
import uuid


BASE = PurePosixPath("/work")
WORKSPACE = PurePosixPath(os.environ.get("HARNESS_WORK_DIR", "/work"))
if WORKSPACE != BASE and (WORKSPACE.parent != BASE / "spaces" or WORKSPACE.name == ".."):
    raise ValueError("invalid active workspace")
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
PROFILE = """<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
  <item oor:path="/org.openoffice.Office.Common/Security/Scripting">
    <prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>
    <prop oor:name="DisableActiveContent" oor:op="fuse"><value>true</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Calc/Formula/Load">
    <prop oor:name="OOXMLRecalcMode" oor:op="fuse"><value>0</value></prop>
  </item>
</oor:items>
"""
FORMATS = {
    "recalc": (".xlsx", "xlsx:Calc MS Excel 2007 XML"),
    "pdf": (".pdf", "pdf:calc_pdf_Export"),
}


def workspace_path(value):
    if not value or any(ord(char) < 32 for char in value):
        raise ValueError("invalid workspace path")
    path = PurePosixPath(value)
    if path.is_absolute():
        path = path.relative_to(WORKSPACE)
    if ".." in path.parts:
        raise ValueError("path must stay inside /work")
    return path


@contextmanager
def workspace_directory(path, *, create=False):
    current = os.open(BASE, DIRECTORY)
    try:
        for component in (*WORKSPACE.relative_to(BASE).parts, *path.parts):
            if create:
                try:
                    os.mkdir(component, 0o700, dir_fd=current)
                except FileExistsError:
                    pass
            child = os.open(component, DIRECTORY, dir_fd=current)
            os.close(current)
            current = child
        yield current
    finally:
        os.close(current)


def stage_input(source, destination):
    with workspace_directory(source.parent) as directory:
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
        descriptor = os.open(source.name, flags, dir_fd=directory)
        with os.fdopen(descriptor, "rb") as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                raise ValueError("input must be a regular .xlsx file")
            with destination.open("xb") as target:
                shutil.copyfileobj(stream, target)


def publish(item, directory, name):
    temporary = ".excel-office-" + uuid.uuid4().hex
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
    descriptor = os.open(temporary, flags, 0o600, dir_fd=directory)
    try:
        with os.fdopen(descriptor, "wb") as target, item.open("rb") as source:
            shutil.copyfileobj(source, target)
        os.link(temporary, name, src_dir_fd=directory, dst_dir_fd=directory, follow_symlinks=False)
    finally:
        os.unlink(temporary, dir_fd=directory)


def convert(action, source, outdir):
    if source.suffix.lower() != ".xlsx":
        raise ValueError("input must have the .xlsx extension")
    extension, format_spec = FORMATS[action]
    output_name = source.stem + extension
    with workspace_directory(outdir, create=True) as destination, tempfile.TemporaryDirectory(
        prefix="excel-office-", dir="/tmp"
    ) as scratch:
        try:
            os.stat(output_name, dir_fd=destination, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            raise FileExistsError(f"output already exists: {outdir / output_name}")
        temporary = Path(scratch)
        staged = temporary / source.name
        stage_input(source, staged)
        profile = temporary / "profile"
        (profile / "user").mkdir(parents=True)
        (profile / "user" / "registrymodifications.xcu").write_text(PROFILE, encoding="utf-8")
        rendered = temporary / "output"
        rendered.mkdir()
        command = [
            "/usr/bin/libreoffice", "-env:UserInstallation=" + profile.as_uri(),
            "--headless", "--norestore", "--infilter=Calc Office Open XML",
            "--convert-to", format_spec, "--outdir", str(rendered), str(staged),
        ]
        environment = dict(os.environ, HOME=scratch, XDG_CACHE_HOME=str(temporary / "cache"),
                           TMPDIR=scratch, SAL_USE_VCLPLUGIN="svp")
        result = subprocess.run(command, cwd=scratch, env=environment, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                encoding="utf-8", errors="replace", check=False)
        item = rendered / output_name
        if result.returncode or not item.is_file() or item.stat().st_size == 0:
            log = result.stdout.strip()[-2048:]
            raise RuntimeError(f"LibreOffice conversion failed ({result.returncode})" + (f"\n{log}" if log else ""))
        publish(item, destination, output_name)
    return WORKSPACE / outdir / output_name


def main():
    parser = argparse.ArgumentParser(description="Recalculate XLSX or export a Calc PDF under /work.")
    parser.add_argument("action", choices=FORMATS)
    parser.add_argument("input", metavar="INPUT.xlsx")
    parser.add_argument("--outdir", required=True, metavar="WORKSPACE_DIR")
    args = parser.parse_args()
    try:
        print(convert(args.action, workspace_path(args.input), workspace_path(args.outdir)))
    except (OSError, ValueError, RuntimeError) as error:
        parser.exit(1, f"excel-office: {error}\n")


if __name__ == "__main__":
    main()
