import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { answerQuery, type AnswerRequest, type AnswerResponse } from "../services/api";
import { AnswerResult } from "./AnswerResult";
import { answerErrorMessage } from "../lib/answerError";
import { ANSWER_IMAGE_ACCEPT, prepareAnswerImage } from "../lib/answerImage";

type Phase =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "done"; result: AnswerResponse }
  | { kind: "error"; code: string; message: string };

interface SelectedImage {
  name: string;
  previewUrl: string;
  mimeType: "image/jpeg" | "image/png";
  dataBase64: string;
}

export function AnswerPanel() {
  const [query, setQuery] = useState("");
  const [image, setImage] = useState<SelectedImage | null>(null);
  const [converting, setConverting] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const fileInputRef = useRef<HTMLInputElement>(null);

  function clearImage() {
    setImage((current) => {
      if (current) URL.revokeObjectURL(current.previewUrl);
      return null;
    });
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setConverting(true);
    setPhase({ kind: "idle" });
    try {
      const prepared = await prepareAnswerImage(file);
      setImage((current) => {
        if (current) URL.revokeObjectURL(current.previewUrl);
        return {
          name: file.name,
          previewUrl: URL.createObjectURL(prepared.blob),
          mimeType: prepared.mimeType,
          dataBase64: prepared.dataBase64,
        };
      });
    } catch (error) {
      const unsupported = error instanceof Error && error.message === "unsupported_type";
      setPhase({
        kind: "error",
        code: "INVALID_IMAGE",
        message: unsupported
          ? "Unsupported image type. Use JPG, JPEG, PNG or WEBP."
          : "Could not process the image. Use a readable JPG, PNG or WEBP up to 5 MiB.",
      });
    } finally {
      setConverting(false);
    }
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const text = query.trim();
    if ((!text && !image) || phase.kind === "loading" || converting) return;
    setPhase({ kind: "loading" });
    const body: AnswerRequest = { top_k: 5 };
    if (text) body.text = text;
    if (image) body.image = { mime_type: image.mimeType, data_base64: image.dataBase64 };
    try {
      const result = await answerQuery(body);
      setPhase({ kind: "done", result });
    } catch (error) {
      setPhase({ kind: "error", ...answerErrorMessage(error) });
    }
  }

  const loading = phase.kind === "loading" || converting;

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[0.68rem] font-semibold uppercase tracking-[0.24em] text-cyan-700">
            Grounded answer
          </p>
          <h2 className="mt-1 text-lg font-semibold text-slate-900">Ask a retail question</h2>
        </div>
      </div>

      <form onSubmit={onSubmit} className="mt-4 space-y-3">
        <div className="flex flex-col gap-3 sm:flex-row">
          <input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="e.g. Is the bison product in stock, and what does it cost?"
            aria-label="Retail question"
            className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 focus:border-cyan-500 focus:outline-none"
          />
          <div className="flex gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept={ANSWER_IMAGE_ACCEPT}
              onChange={onFileChange}
              className="hidden"
              aria-label="Product image"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={loading}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {image ? "Replace image" : "Upload image"}
            </button>
            <button
              type="submit"
              disabled={loading || (!query.trim() && !image)}
              className="rounded-xl bg-cyan-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-cyan-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {phase.kind === "loading" ? "Generating…" : "Ask"}
            </button>
          </div>
        </div>

        {image && (
          <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
            <img
              src={image.previewUrl}
              alt={`Selected product image: ${image.name}`}
              className="h-12 w-12 rounded-lg border border-slate-200 object-cover"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs text-slate-600">{image.name}</p>
              <p className="text-[0.65rem] text-slate-400">
                {image.mimeType} · image +{query.trim() ? " text" : " only"} query
              </p>
            </div>
            <button
              type="button"
              onClick={clearImage}
              disabled={loading}
              aria-label="Remove image"
              className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs text-slate-500 transition hover:bg-slate-100 disabled:opacity-40"
            >
              Remove
            </button>
          </div>
        )}
      </form>

      {phase.kind === "loading" && (
        <p className="mt-4 flex items-center gap-2 text-sm text-slate-500" role="status">
          <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-500" />
          Retrieving evidence and generating a grounded answer…
        </p>
      )}

      {phase.kind === "error" && (
        <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
          <p className="text-sm font-medium text-rose-700">{phase.message}</p>
          <p className="mt-1 text-xs text-rose-400">{phase.code}</p>
        </div>
      )}

      {phase.kind === "done" && <AnswerResult result={phase.result} theme="light" />}
    </section>
  );
}
