import { useEffect, useRef, useState } from "react";
import { Check, Clock3, LoaderCircle, Sparkles } from "lucide-react";

export type PreviewStage = "connecting" | "booting" | "installing" | "starting" | "ready";

const stages: Record<Exclude<PreviewStage, "ready">, { title: string; detail: string; progress: number; step: number }> = {
  connecting: { title: "正在准备预览环境", detail: "正在连接你的工作区，请稍候", progress: 10, step: 0 },
  booting: { title: "正在初始化运行环境", detail: "配置即将完成，应用马上开始运行", progress: 24, step: 0 },
  installing: { title: "正在安装项目依赖", detail: "首次运行需要准备依赖，之后会更快", progress: 55, step: 1 },
  starting: { title: "正在启动应用", detail: "依赖已就绪，正在等待首屏出现", progress: 86, step: 2 },
};

const steps = ["准备预览环境", "安装项目依赖", "启动应用"];

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatElapsed(seconds: number): string {
  return `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
}

function formatClockTime(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function PreviewProgress({ stage }: { stage: Exclude<PreviewStage, "ready"> }) {
  const current = stages[stage];
  const startedAt = useRef(Date.now());
  const [now, setNow] = useState(startedAt.current);
  const [budgetSeconds, setBudgetSeconds] = useState(22);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    // A cold install takes about a minute; a fast boot means the deps are
    // probably cached, so keep the shorter estimate for this session.
    if (stage === "installing" && (Date.now() - startedAt.current) / 1000 < 5) setBudgetSeconds(68);
  }, [stage]);
  const elapsedSeconds = Math.max(0, Math.floor((now - startedAt.current) / 1000));
  const remainingSeconds = Math.max(1, budgetSeconds - elapsedSeconds);
  const estimatedCompletion = new Date(startedAt.current + budgetSeconds * 1000);

  return (
    <div className="absolute inset-0 z-10 isolate flex items-center justify-center overflow-hidden bg-[radial-gradient(ellipse_at_top,#f3f0ff_0%,#fbfaff_44%,#f7f8fc_100%)] px-6">
      <div aria-hidden className="pointer-events-none absolute -left-24 top-8 h-64 w-64 rounded-full bg-[#b8adff]/20 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute -right-16 bottom-0 h-72 w-72 rounded-full bg-[#c9f2e5]/30 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute inset-0 opacity-35 [background-image:radial-gradient(#9c90dd_0.8px,transparent_0.8px)] [background-size:22px_22px] [mask-image:linear-gradient(to_bottom,black,transparent_78%)]" />

      <div className="relative w-full max-w-[372px] rounded-[28px] border border-white/90 bg-white/90 p-6 shadow-[0_28px_80px_-34px_rgba(82,62,160,0.55)] backdrop-blur-xl">
        <div className="flex items-center gap-4">
          <div aria-hidden className="relative grid h-14 w-14 shrink-0 place-items-center rounded-[19px] bg-gradient-to-br from-brand to-[#9b8cff] text-white shadow-[0_12px_24px_-8px_rgba(108,92,231,0.65)]">
            <span className="absolute -inset-1 rounded-[23px] border border-brand/20 motion-safe:animate-pulse" />
            <Sparkles size={24} strokeWidth={1.7} />
          </div>
          <div className="min-w-0">
            <p className="text-[10.5px] font-semibold uppercase tracking-[0.2em] text-brand/75">Atoms 应用预览</p>
            <p className="mt-1 text-[18px] font-semibold tracking-tight text-ink">正在准备你的应用</p>
            <p role="status" aria-live="polite" className="mt-1 text-[12.5px] text-ink-2">{current.title}</p>
          </div>
        </div>

        <div className="mt-5 h-1.5 overflow-hidden rounded-full bg-brand-soft">
          <div
            role="progressbar"
            aria-label="预览准备进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={current.progress}
            aria-valuetext={current.title}
            className="relative h-full rounded-full bg-gradient-to-r from-brand to-[#9b8cff] transition-[width] duration-700 ease-out"
            style={{ width: `${current.progress}%` }}
          >
            <span className="absolute inset-y-0 right-0 w-1/2 bg-gradient-to-r from-transparent to-white/35 motion-safe:animate-pulse" />
          </div>
        </div>
        <div className="mt-2 flex items-start justify-between gap-3 text-[11px] leading-4 text-ink-3">
          <span>{current.detail}</span>
          <span className="shrink-0 tabular-nums">{current.progress}%</span>
        </div>
        <div className="mt-4 flex items-center justify-between gap-3 rounded-[14px] border border-line-soft bg-[#faf9ff] px-3 py-2.5 text-[11.5px] text-ink-2">
          <span role="timer" aria-live="off" aria-label={`预览已用时 ${elapsedSeconds} 秒`} className="flex items-center gap-1.5 tabular-nums">
            <Clock3 size={12} aria-hidden className="text-brand" />
            <span>已用时</span>
            <strong className="font-medium text-ink">{formatElapsed(elapsedSeconds)}</strong>
          </span>
          <span className="tabular-nums">预计还需约 {remainingSeconds} 秒</span>
        </div>
        <p className="mt-1.5 text-right text-[10.5px] text-ink-3">
          预计 <span className="font-medium tabular-nums text-ink-2">{formatClockTime(estimatedCompletion)}</span> 完成
        </p>

        <ol className="mt-5 space-y-2.5 border-t border-line-soft pt-4">
          {steps.map((label, index) => {
            const done = index < current.step;
            const active = index === current.step;
            return (
              <li key={label} aria-current={active ? "step" : undefined}
                className={`flex items-center gap-2.5 text-[12px] ${active ? "font-medium text-ink" : done ? "text-ink-2" : "text-ink-3"}`}>
                <span aria-hidden className={`grid h-4 w-4 shrink-0 place-items-center rounded-full ${done ? "bg-[#dff4eb] text-[#248461]" : active ? "bg-brand-soft text-brand" : "border border-line text-ink-3"}`}>
                  {done ? <Check size={11} strokeWidth={2.5} /> : active ? <LoaderCircle size={11} className="motion-safe:animate-spin" /> : <span className="text-[8px]">{index + 1}</span>}
                </span>
                {label}
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
