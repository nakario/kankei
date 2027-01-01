"""Assemble offline distributions. No registry credentials or uploads."""
import hashlib
import json
import io
import stat
import subprocess
import tarfile
from pathlib import Path
import tempfile
import zipfile

root = Path(__file__).resolve().parents[1]
artifacts = root / "artifacts"
artifacts.mkdir(exist_ok=True)
version = json.loads((root / "package.json").read_text())["version"]
name = "kankei-" + version
vsix = artifacts / (name + ".vsix")
full = artifacts / (name + ".zip")
npm = artifacts / ("kankei-cli-" + version + ".tgz")

with zipfile.ZipFile(vsix) as z:
    assert z.testzip() is None
    names = set(z.namelist())
    for entry in (root / "examples/shop").iterdir():
        if entry.is_file() and not entry.name.startswith("."):
            assert z.read("extension/shop/" + entry.name) == entry.read_bytes()
    for wasm in (root / "dist/wasm").glob("*"):
        assert z.read("extension/dist/wasm/" + wasm.name) == wasm.read_bytes()
    assert "extension/dist/worker.cjs" in names
    assert not any("/.kankei/" in x for x in names)
    assert json.loads(z.read("extension/package.json"))["version"] == version

manifest = {
    "name": "kankei", "version": version,
    "description": "Keep code, specs, tests, and screenshots from drifting — standoff linkbase & drift detection for humans and AI agents",
    "license": "MIT",
    "engines": {"node": ">=20.19"},
    "bin": {"kankei": "./dist/cli.cjs"},
    "main": "dist/core.cjs",
}
with tarfile.open(npm, "w:gz", format=tarfile.PAX_FORMAT) as tar:
    def add(filename, body):
        entry = tarfile.TarInfo("package/" + filename)
        entry.size = len(body)
        entry.mode = 0o755 if filename == "dist/cli.cjs" else 0o644
        tar.addfile(entry, io.BytesIO(body))

    add("package.json", json.dumps(manifest, indent=2).encode())
    for file in sorted((root / "dist").rglob("*")):
        if file.is_file():
            add(file.relative_to(root).as_posix(), file.read_bytes())
    for filename in ["README.md", "README.ja.md", "LICENSE.txt", "THIRD-PARTY-NOTICES.txt", "schema/kankei.schema.json", "action.yml", "scripts/action.mjs", "skills/kankei/SKILL.md", "skills/kankei-bootstrap/SKILL.md", "skills/kankei-dense/SKILL.md"]:
        add(filename, (root / filename).read_bytes())

paths = [root / s for s in [
    ".gitattributes", ".gitignore", ".prettierrc", "package.json", "package-lock.json",
    "tsconfig.json", "scenario.json", "LICENSE.txt", "THIRD-PARTY-NOTICES.txt",
    "CONTRIBUTING.md", "README.md", "README.ja.md", "CHANGELOG.md", "KANKEI.md", "SECURITY.md", "action.yml",
]]
for folder in ["src", "docs", "dist", "examples", "assets", "schema", "licenses", "test",
               "tools", "extension", "site", "scripts", "skills", "plugin", ".claude-plugin", ".agents", ".vscode"]:
    for p in sorted((root / folder).rglob("*")):
        rel = p.relative_to(root)
        if any(q in rel.parts for q in (".kankei", "__pycache__", "node_modules", ".git", ".env")):
            continue
        if rel.as_posix().startswith(("extension/shop/", "extension/dist/")):
            continue
        if p.is_file() and not p.is_symlink():
            paths.append(p)
paths.extend([vsix, npm])
with zipfile.ZipFile(full, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for file in paths:
        rel = file.relative_to(root).as_posix()
        info = zipfile.ZipInfo(name + "/" + rel)
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = (stat.S_IFREG | (0o755 if rel == "dist/cli.cjs" else 0o644)) << 16
        z.writestr(info, file.read_bytes())

with tempfile.TemporaryDirectory() as temp:
    with zipfile.ZipFile(full) as z:
        assert z.testzip() is None
        z.extractall(temp)
    cwd = Path(temp, name)
    def cli(*args):
        p = subprocess.run(
            ["node", "dist/cli.cjs", *args, "--root", "examples/shop", "--json"],
            check=True, cwd=cwd, capture_output=True, encoding="utf8"
        )
        return json.loads(p.stdout)
    assert cli("index")["links"] == 5
    assert cli("import", "examples/shop/shop.kankei")["added"] == 3
    assert cli("check", "--strict")["links"] == 8
    assert len(cli("links", "pricing.py::amount", "--in")) == 2
    assert len(cli("links", "pricing.py::amount", "--in", "--all")) == 3

with (artifacts / "SHA256SUMS").open("w", encoding="utf8", newline="\n") as out:
    for file in [vsix, full, npm]:
        digest = hashlib.sha256(file.read_bytes()).hexdigest()
        print(digest, file.name, sep="  ", file=out)
        print(file.name, file.stat().st_size, "bytes", digest)
