import { NavLink } from "react-router";
import { activeProfile } from "@/lib/lang";
import { cn } from "@/lib/utils";

/** 单词：单词秘境（背单词）、词书、生词本几页共用的顶部切换（侧边栏只有一个"单词"入口） */
export const WORD_PAGES = [
  { to: "/review", label: "单词秘境" },
  { to: "/vocab", label: "生词本" },
  { to: "/roots", label: "记忆树" },
  { to: "/books", label: "词书" },
] as const;

/** 错题本、思路库共用的顶部切换 */
export const MISTAKE_PAGES = [
  { to: "/mistakes", label: "错题本" },
  { to: "/methods", label: "思路库" },
] as const;

export function WordsTabs({ pages = WORD_PAGES, label = "单词" }: { pages?: readonly { to: string; label: string }[]; label?: string }) {
  // 日语能力考没有词根语料：记忆树页不出现（直接访问 /roots 也会被引导回词书）
  const hasRoots = activeProfile().hasRoots;
  const visible = hasRoots ? pages : pages.filter((p) => p.to !== "/roots");
  return (
    <nav className="mb-5 inline-flex max-w-full overflow-x-auto rounded-[11px] bg-[var(--fill-quiet)] p-1" aria-label={label}>
      {visible.map((p) => (
        <NavLink
          key={p.to}
          to={p.to}
          end={p.to === "/review"}
          className={({ isActive }) =>
            cn(
              "h-9 whitespace-nowrap rounded-[8px] px-3 text-[14px] leading-9 font-medium transition-colors sm:px-4",
              isActive ? "bg-white text-[var(--ink)] shadow-[var(--elev-1)]" : "text-[var(--ink-500)] hover:text-[var(--ink)]",
            )
          }
        >
          {p.label}
        </NavLink>
      ))}
    </nav>
  );
}
