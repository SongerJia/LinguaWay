import { Card } from "@/components/ui";
import { isDictMissing } from "@/lib/dict";
import { activeProfile } from "@/lib/lang";

/**
 * 当前学习语言的离线词典还没构建时给一行明确提示。
 * 之前词典缺失是静默的：loadBookMeta 吞掉异常返回空列表、查词返回 undefined，界面只是「空」，
 * 用户和开发者都看不出是数据没构建。
 */
export function DictMissingNote({ className }: { className?: string }) {
  if (!isDictMissing()) return null;
  const p = activeProfile();
  const cmd = p.code === "ja" ? "npm run build:dict:ja" : "npm run build:dict";
  return (
    <Card role="status" className={`bg-[var(--paper-50)] p-4 shadow-[inset_0_0_0_1px_var(--line),var(--elev-1)] ${className ?? ""}`}>
      <div className="text-[15px] font-semibold text-[var(--ink)]">「{p.name}」离线词典还没有构建</div>
      <p className="mt-1 text-[13px] leading-5 text-[var(--ink-700)]">
        查词、词书、背词现在都用不了。请在项目根目录运行 <code className="rounded bg-white/70 px-1.5 py-0.5 font-[family-name:var(--font-mono)] text-[12.5px]">{cmd}</code>{" "}
        生成 <code className="font-[family-name:var(--font-mono)] text-[12.5px]">{p.dictBase}</code> 下的词典数据；安装版请使用已内置词典的正式安装包。
      </p>
    </Card>
  );
}