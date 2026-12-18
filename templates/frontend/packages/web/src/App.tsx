import { ArrowRight, MousePointerClick, Sparkles, Zap } from "lucide-react";

const clues = [
  { icon: MousePointerClick, label: "在左侧描述你的想法" },
  { icon: Zap, label: "Agent 会自动搭建应用" },
  { icon: ArrowRight, label: "完成后立即在这里预览" },
];

export function App() {
  return (
    <main className="relative isolate flex min-h-screen flex-col overflow-hidden bg-[#f5f5ef] text-[#17342c]">
      <div aria-hidden className="pointer-events-none absolute -left-32 top-24 h-96 w-96 rounded-full bg-[#b8d9c8]/45 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute -right-24 bottom-10 h-80 w-80 rounded-full bg-[#f1d7b6]/45 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute inset-0 opacity-35 [background-image:radial-gradient(#19594b_0.7px,transparent_0.7px)] [background-size:24px_24px] [mask-image:linear-gradient(to_bottom,black,transparent_78%)]" />

      <header className="relative mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-7 sm:px-10">
        <div className="flex items-center gap-2 text-sm font-medium">
          <span className="grid h-8 w-8 place-items-center rounded-full bg-[#19594b] text-[#f5f5ef]"><Sparkles size={16} /></span>
          <span>应用构建</span>
        </div>
        <span className="rounded-full border border-[#19594b]/15 bg-white/60 px-3 py-1 text-xs text-[#17342c]/60">纯前端模板</span>
      </header>

      <section className="relative mx-auto grid w-full max-w-6xl flex-1 items-center gap-12 px-6 py-12 sm:px-10 lg:grid-cols-[1.1fr_0.9fr] lg:gap-16 lg:py-16">
        <div>
          <p className="mb-5 text-xs font-semibold uppercase tracking-[0.24em] text-[#19594b]/70">Welcome</p>
          <h1 className="max-w-2xl text-4xl font-semibold leading-[1.1] tracking-[-0.035em] sm:text-5xl lg:text-6xl">
            欢迎，<span className="text-[#19594b]">从一个想法开始。</span>
          </h1>
          <p className="mt-6 max-w-xl text-base leading-7 text-[#17342c]/65">
            这是一个已经准备好的纯前端起始页。在左侧告诉构建 Agent 你想做什么，应用生成后会出现在这里。
          </p>
          <div className="mt-8 inline-flex items-center gap-2 rounded-full border border-[#19594b]/15 bg-white/65 px-4 py-2 text-sm text-[#17342c]/70">
            <span className="h-1.5 w-1.5 rounded-full bg-[#19594b]" aria-hidden />
            模板预览中
          </div>
        </div>

        <div className="relative mx-auto w-full max-w-[380px]">
          <div aria-hidden className="absolute -inset-8 rotate-6 rounded-[48px] bg-[#dcebe2]" />
          <div aria-hidden className="absolute -inset-4 -rotate-3 rounded-[42px] border border-[#19594b]/10 bg-white/40" />
          <div className="relative flex aspect-square flex-col justify-between rounded-[32px] border border-white/90 bg-white/80 p-7 shadow-[0_30px_70px_-30px_rgba(25,89,75,0.35)] backdrop-blur">
            <div className="flex items-center justify-between text-[11px] uppercase tracking-[0.18em] text-[#17342c]/40">
              <span>Your app</span>
              <span>Preview</span>
            </div>
            <div className="grid place-items-center">
              <div className="grid h-24 w-24 place-items-center rounded-[28px] bg-[#19594b] text-[#f5f5ef] shadow-[0_18px_35px_-18px_rgba(25,89,75,0.8)]">
                <Sparkles size={42} strokeWidth={1.4} />
              </div>
            </div>
            <div>
              <p className="text-2xl font-semibold">准备就绪</p>
              <p className="mt-1 text-sm text-[#17342c]/55">你的下一个应用，就从这里开始。</p>
            </div>
          </div>
        </div>
      </section>

      <footer className="relative mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-8 gap-y-3 border-t border-[#17342c]/10 px-6 py-7 text-sm text-[#17342c]/55 sm:px-10">
        {clues.map(({ icon: Icon, label }) => (
          <span key={label} className="inline-flex items-center gap-2"><Icon size={15} strokeWidth={1.8} />{label}</span>
        ))}
      </footer>
    </main>
  );
}
