# -*- coding: utf-8 -*-
"""从 package.json 的 version 同步 Android 的 tauri.properties（versionCode / versionName）。

versionCode = major*10000 + minor*100 + patch，保证每次升版严格递增；
versionName = 原版本号（如 0.4.0）。Android CI 在构建前调用本脚本。
"""
import json
import re
from pathlib import Path

root = Path(__file__).resolve().parent.parent
ver = json.loads((root / "package.json").read_text("utf-8"))["version"]
m = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)", ver)
if not m:
    raise SystemExit(f"不支持的版本号格式：{ver}")
major, minor, patch = (int(x) for x in m.groups())
code = major * 10000 + minor * 100 + patch
out = root / "src-tauri/gen/android/app/tauri.properties"
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(f"tauri.android.versionCode={code}\ntauri.android.versionName={ver}\n", "utf-8")
print(f"tauri.properties: versionCode={code}, versionName={ver}")
