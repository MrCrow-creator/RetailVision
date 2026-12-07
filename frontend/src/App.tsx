import { Link } from "react-router-dom";
import { AnswerPanel } from "./components/AnswerPanel";

const pipeline = [
  { label: "Observe", detail: "Shelf image + query", active: false },
  { label: "Retrieve", detail: "Vector + graph + SQL", active: true },
  { label: "Fuse", detail: "Source-aware evidence", active: true },
  { label: "Explain", detail: "Grounded response", active: true },
];

const futureCapabilities = [
  ["Visual identification", "Recognize products from shelf photos"],
  ["Hybrid retrieval", "Vector, graph, and SQL evidence together"],
  ["Retail reasoning", "Rules-based analytics with grounded answers"],
] as const;

function App() {
  return (
    <main className="min-h-screen overflow-hidden bg-slate-50 text-slate-800">
      <div className="grid-overlay pointer-events-none fixed inset-0 opacity-60" />
      <div className="pointer-events-none fixed left-1/2 top-[-22rem] h-[42rem] w-[42rem] -translate-x-1/2 rounded-full bg-cyan-400/20 blur-[120px]" />

      <div className="relative mx-auto flex min-h-screen max-w-7xl flex-col px-5 py-6 sm:px-8 lg:px-12">
        <header className="flex items-center justify-between border-b border-slate-200 pb-5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-cyan-600 text-sm font-bold text-white shadow-sm">
              RV
            </div>
            <div>
              <p className="text-sm font-semibold tracking-wide text-slate-900">RetailVision</p>
              <p className="text-[0.65rem] uppercase tracking-[0.2em] text-slate-400">
                Knowledge intelligence
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Link
              to="/workspace"
              className="rounded-xl bg-cyan-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-cyan-700"
            >
              Open Workspace
            </Link>
          </div>
        </header>

        <section className="grid flex-1 items-center gap-14 py-16 lg:grid-cols-[1.25fr_0.75fr] lg:py-20">
          <div>
            <p className="mb-5 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.26em] text-cyan-700">
              <span className="h-px w-8 bg-cyan-500/50" />
              Multimodal retail evidence
            </p>
            <h1 className="max-w-4xl text-4xl font-semibold leading-[1.08] tracking-[-0.045em] text-slate-900 sm:text-6xl lg:text-[4.25rem]">
              From shelf pixels to
              <span className="text-gradient block">grounded decisions.</span>
            </h1>
            <p className="mt-6 max-w-2xl text-base leading-7 text-slate-500 sm:text-lg sm:leading-8">
              Visual evidence, semantic search, and exact records — fused into answers you can
              trace.
            </p>

            <div className="mt-10 grid gap-px overflow-hidden rounded-2xl border border-slate-200 bg-slate-200 sm:grid-cols-4">
              {pipeline.map((stage, index) => (
                <div key={stage.label} className="relative bg-white px-4 py-5">
                  <div className="flex items-center justify-between">
                    <span
                      className={`font-mono text-[0.65rem] ${stage.active ? "text-cyan-600" : "text-slate-300"}`}
                    >
                      0{index + 1}
                    </span>
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${stage.active ? "bg-cyan-500 shadow-[0_0_10px_rgba(6,182,212,0.5)]" : "bg-slate-200"}`}
                    />
                  </div>
                  <p className="mt-5 text-sm font-semibold text-slate-800">{stage.label}</p>
                  <p className="mt-1 text-xs leading-5 text-slate-400">{stage.detail}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-4 lg:pl-6">
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-800">Coming next</h2>
              </div>
              <div className="mt-4 divide-y divide-slate-100">
                {futureCapabilities.map(([name, detail]) => (
                  <div key={name} className="py-4 first:pt-1 last:pb-1">
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <p className="text-sm font-medium text-slate-700">{name}</p>
                        <p className="mt-1 text-xs leading-5 text-slate-400">{detail}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </section>

        <section className="pb-10">
          <AnswerPanel />
        </section>

        <footer className="flex flex-col gap-2 border-t border-slate-200 pt-5 text-xs text-slate-400 sm:flex-row sm:items-center sm:justify-between">
          <p>Inspired by mKG-RAG</p>
        </footer>
      </div>
    </main>
  );
}

export default App;
