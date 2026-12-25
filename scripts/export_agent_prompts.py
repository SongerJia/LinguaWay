"""预览版（纯静态，没有后台）用：把 Agent 后台的系统提示词和工具定义导出到 public/agent-prompts.json，浏览器直接拿去调模型"""
import json
import pathlib
import sys

# Windows CI runner 的 stdout 默认是 cp1252，直接 print 中文会 UnicodeEncodeError
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

root = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(root / "server"))
import agent_server as a  # noqa: E402

out = {
    "system": a.SYSTEM,
    "longGuide": a.LONG_GUIDE,
    "cetGuides": a.CET_GUIDES,
    "cetWords": a._CET_WORDS,
    "ieltsGuides": a.IELTS_GUIDES,
    "ieltsWords": a._IELTS_WORDS,
    "kaoyanGuides": a.KAOYAN_GUIDES,
    "kaoyanWords": a._KAOYAN_WORDS,
    # 日语（JLPT）提示词：前端按请求 lang 选这套
    "jaSystem": a.JA_SYSTEM,
    "jaLongGuide": a.JA_LONG_GUIDE,
    "jaGuides": a.JA_GUIDES,
    "jaWords": a._JA_WORDS,
    "jaRemember": a.JA_REMEMBER,
    "remember": a.REMEMBER,
    "tools": a.TOOLS,
}
p = root / "public" / "agent-prompts.json"
p.write_text(json.dumps(out, ensure_ascii=False), "utf-8")
print("写好", p.relative_to(root))
