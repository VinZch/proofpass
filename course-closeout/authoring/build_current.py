"""Build a course candidate from a pinned commit, preserving earlier deliveries."""

import argparse
from datetime import datetime
import hashlib
from html.parser import HTMLParser
import io
import json
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import unquote, urlsplit
from xml.etree import ElementTree
from zipfile import ZIP_DEFLATED, ZipFile
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
ENTRY = "course-closeout/index.html"
OFFLINE = "ProofPass_跨校证书核验实验室.html"
REPORT = "course-closeout/ProofPass_课程结项报告.docx"
STATEMENT = "course-closeout/ProofPass_成员分工与AI使用说明.docx"
SAMPLES = "course-closeout/samples/index.json"
MANIFEST = "course-closeout/current-manifest.json"
STATIC_DIR = (
    "chain", "shared", "upgrade", "contracts", "deployment/sepolia-registry",
    "deployment/upgrade-sepolia",
)
FILES = (
    ENTRY, OFFLINE, REPORT, STATEMENT, "README.md", "STATUS.md",
    "package.json", "package-lock.json", "LICENSE", "deployment/DEPLOYMENTS.md",
    "scripts/upgrade-fixture.mjs", "scripts/evm.mjs", "scripts/evidence.mjs",
    "scripts/upgrade-demo.mjs",
    "artifacts/compiler-input.json", "artifacts/governed-compiler-input.json",
    "artifacts/ProofPassRegistry.json", "artifacts/ProofPassGoverned.json",
    "evidence/sepolia-deployment.json", "evidence/upgrade-sepolia-deployment.json",
    "evidence/sepolia-v3-business-acceptance.json",
    "evidence/sepolia-v3-governed-control-package.json",
    "evidence/sepolia-v3-four-case-2026-12-12.json",
    "evidence/sepolia-v3-finality-confirmed.json",
    "evidence/sepolia-v3-cross-check.json",
    "evidence/sepolia-deployment-recheck-2026-12-03T09-50-24-685Z.json",
    "evidence/upgrade-sepolia-deployment-recheck-2026-12-03T09-50-26-271Z.json",
    "evidence/upgrade-sepolia-emergency-revoke-audit.json",
    "evidence/upgrade-sepolia-independent-browser-acceptance.json",
    "evidence/upgrade-sepolia-independent-original-replaced-report.json",
    "evidence/upgrade-sepolia-independent-corrected-revoked-report.json",
    "evidence/upgrade-sepolia-independent-key2-valid-report.json",
    "evidence/upgrade-sepolia-independent-original.jpg",
    "evidence/upgrade-sepolia-independent-revoked.jpg",
    "evidence/upgrade-sepolia-independent-key2.jpg",
    "evidence/upgrade-sepolia-original-package.json",
    "evidence/upgrade-sepolia-corrected-package.json",
    "evidence/upgrade-sepolia-key2-package.json",
    "course-closeout/demo-script.txt", "course-closeout/打开与提交说明.txt",
    "course-closeout/team-checklist.txt", "course-closeout/exhibition.html", "course-closeout/history.html",
    "course-closeout/evidence-matrix.json", "course-closeout/实验覆盖与证据.csv",
    "course-closeout/authoring/build_samples.mjs", "course-closeout/authoring/build_report.py",
    "学期项目指导书-区块链与智慧校园.docx", "选题申报书.docx",
)
HTML_CHECK = (ENTRY, OFFLINE, "course-closeout/exhibition.html", "course-closeout/history.html",
              "upgrade/index.html", "chain/index.html")


def git(*arguments):
    return subprocess.check_output(["git", *arguments], cwd=ROOT)


def sha(data):
    return hashlib.sha256(data).hexdigest()


class References(HTMLParser):
    def __init__(self):
        super().__init__()
        self.references = set()
        self.slides = 0

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        self.references.update(value for key, value in attrs if key in {"href", "src"} and value)
        if tag == "section" and re.fullmatch(r"slide-[1-6]", attributes.get("id", "")):
            self.slides += 1


def check_link(bundle, source, link):
    url = urlsplit(link)
    if url.scheme or url.netloc or not url.path:
        return
    target = (source.parent / unquote(url.path)).resolve()
    if not target.is_relative_to(bundle):
        raise ValueError(f"{source.name} references a path outside the bundle: {link}")
    if not target.exists():
        raise ValueError(f"{source.name} references a missing path: {link}")


def check_documents(bundle, page_evidence):
    for relpath, expected_pages in ((REPORT, 8), (STATEMENT, 1)):
        path = bundle / relpath
        record = page_evidence[path.name]
        if record != {"sha256": sha(path.read_bytes()), "pages": expected_pages}:
            raise ValueError(f"Rendered page evidence does not match {path.name}")
        with ZipFile(path) as document:
            rels = ElementTree.fromstring(document.read("word/_rels/document.xml.rels"))
            for relation in rels:
                if relation.get("Type", "").endswith("/hyperlink"):
                    check_link(bundle, path, relation.attrib["Target"])


def build(options, diagnostics):
    revision = git("rev-parse", "--verify", f"{options.commit}^{{commit}}").decode().strip()
    tree = set(git("ls-tree", "-r", "-z", "--name-only", revision).decode().strip("\0").split("\0"))
    required = set(FILES) | {SAMPLES}
    missing = required - tree
    if missing:
        raise ValueError("Missing files at pinned commit: " + ", ".join(sorted(missing)))
    paths = required | {
        name for name in tree if name.startswith(tuple(directory + "/" for directory in STATIC_DIR))
        or name.startswith(("course-closeout/samples/", "course-closeout/experiments/"))
    }
    bundle = diagnostics / "ProofPass_课程结项"
    bundle.mkdir()
    for name in sorted(paths):
        target = bundle / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(git("show", f"{revision}:{name}"))

    page_evidence = json.loads(options.page_evidence.read_text())
    check_documents(bundle, page_evidence)
    for relpath in HTML_CHECK:
        parser = References()
        source = bundle / relpath
        parser.feed(source.read_text())
        if source.name == "exhibition.html" and parser.slides != 6:
            raise ValueError(f"Expected six exhibition slides, found {parser.slides}")
        for link in sorted(parser.references):
            check_link(bundle, source, link)

    for name in (ENTRY, "course-closeout/demo-script.txt", "course-closeout/打开与提交说明.txt",
                 "course-closeout/exhibition.html"):
        text = (bundle / name).read_text()
        if "06 · 实测证据" in text or re.search(r"当前基础合约\s*29\s*行", text):
            raise ValueError(f"Outdated delivery guidance: {name}")

    sample_index = json.loads((bundle / SAMPLES).read_text())
    for item in sample_index["samples"]:
        sample_file = (bundle / SAMPLES).parent / item["filename"]
        if sha(sample_file.read_bytes()) != item["sha256"]:
            raise ValueError(f"Sample content changed: {sample_file.name}")
    config = json.loads((bundle / "upgrade/config.json").read_text())
    now = datetime.now(ZoneInfo("Asia/Shanghai"))
    (bundle / MANIFEST).write_text(json.dumps({
        "sourceCommit": revision,
        "generatedAt": now.isoformat(),
        "entry": ENTRY,
        "offlineEntry": OFFLINE + "#hashlab",
        "workbench": "upgrade/",
        "network": "Sepolia",
        "chainId": config["chainId"],
        "registryAddress": config["registryAddress"],
        "governanceVersion": config["governanceVersion"],
        "supportedCredentialFormats": {"base": 2, "governance": [3, 4]},
        "sampleValidation": sample_index["evidenceDate"],
        "sampleBrowserRecheck": "evidence/sepolia-v3-four-case-2026-12-12.json",
        "fieldEvidence": "真实访谈、人测和团队现场取证待提交",
        "pageEvidence": page_evidence,
        "files": {name: sha((bundle / name).read_bytes()) for name in sorted(paths)},
    }, ensure_ascii=False, indent=2) + "\n")

    zip_buffer = io.BytesIO()
    with ZipFile(zip_buffer, "w", ZIP_DEFLATED, compresslevel=9) as archive:
        for name in sorted(paths | {MANIFEST}):
            archive.write(bundle / name, f"{bundle.name}/{name}")
    with ZipFile(zip_buffer) as archive:
        if archive.testzip() is not None:
            raise ValueError("ZIP CRC check failed")
        with tempfile.TemporaryDirectory(prefix="proofpass-course-unpack-") as folder:
            archive.extractall(folder)
            checked = Path(folder) / bundle.name
            for name in paths | {MANIFEST}:
                if sha((checked / name).read_bytes()) != sha((bundle / name).read_bytes()):
                    raise ValueError(f"Extracted file changed: {name}")
    target = options.output_dir / f"ProofPass_课程候选_{now.date()}_{revision[:7]}.zip"
    target.parent.mkdir(parents=True, exist_ok=True)
    digest_path = target.with_suffix(".zip.sha256")
    if target.exists() or digest_path.exists():
        raise FileExistsError(f"Candidate already exists: {target}")
    data = zip_buffer.getvalue()
    digest = sha(data)
    with target.open("xb") as output:
        output.write(data)
    with digest_path.open("x") as output:
        output.write(f"{digest}  {target.name}\n")
    print(json.dumps({"zip": str(target), "sha256": digest, "snapshot": str(bundle), "files": len(paths) + 1},
                     ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--commit", required=True)
    parser.add_argument("--page-evidence", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, default=ROOT / "artifacts/test-output")
    options = parser.parse_args()
    candidate_root = ROOT / "artifacts/test-output"
    candidate_root.mkdir(exist_ok=True, parents=True)
    diagnostics = Path(tempfile.mkdtemp(prefix="course-candidate-", dir=candidate_root))
    try:
        build(options, diagnostics)
    except Exception as error:
        (diagnostics / "error.txt").write_text(str(error) + "\n")
        raise
