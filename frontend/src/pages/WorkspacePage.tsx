import { useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import { answerQuery, type AnswerRequest, type AnswerResponse } from "../services/api";
import { AnswerResult } from "../components/AnswerResult";
import { answerErrorMessage } from "../lib/answerError";
import { ANSWER_IMAGE_ACCEPT, prepareAnswerImage } from "../lib/answerImage";

type ChatMessage =
  | {
      id: number;
      role: "user";
      text?: string;
      imageName?: string;
      imagePreviewUrl?: string;
    }
  | { id: number; role: "assistant"; result: AnswerResponse }
  | { id: number; role: "error"; code: string; message: string };

interface Session {
  id: number;
  label: string;
  messages: ChatMessage[];
}

const SUGGESTED_PROMPTS: { label: string; requiresImage: boolean }[] = [
  { label: "Is this product in stock, and what does it cost?", requiresImage: false },
  { label: "Find products similar to this image", requiresImage: true },
  { label: "Compare prices of available products", requiresImage: false },
  { label: "What are this product's ingredients and nutrition facts?", requiresImage: false },
];

let nextId = 1;

export function WorkspacePage() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeSession, setActiveSession] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  function scrollToBottom() {
    requestAnimationFrame(() => {
      scrollRef.current?.scrollTo?.({ top: scrollRef.current.scrollHeight });
    });
  }

  function archiveCurrent() {
    if (messages.length === 0) return;
    const firstUser = messages.find((m) => m.role === "user");
    const label =
      firstUser?.role === "user"
        ? (firstUser.text ?? firstUser.imageName ?? "Image query").slice(0, 48)
        : "Conversation";
    setSessions((current) => [{ id: nextId++, label, messages }, ...current]);
  }

  function newChat() {
    archiveCurrent();
    setMessages([]);
    setActiveSession(null);
  }

  function openSession(session: Session) {
    archiveCurrent();
    setMessages(session.messages);
    setActiveSession(session.id);
  }

  async function send(
    body: AnswerRequest,
    display: { text?: string; imageName?: string; imagePreviewUrl?: string },
  ) {
    if (sending) return;
    const userMessage: ChatMessage = { id: nextId++, role: "user", ...display };
    setMessages((current) => [...current, userMessage]);
    setSending(true);
    scrollToBottom();
    try {
      const result = await answerQuery(body);
      setMessages((current) => [...current, { id: nextId++, role: "assistant", result }]);
    } catch (error) {
      const failure = answerErrorMessage(error);
      setMessages((current) => [
        ...current,
        { id: nextId++, role: "error", code: failure.code, message: failure.message },
      ]);
    } finally {
      setSending(false);
      scrollToBottom();
    }
  }

  return (
    <div className="flex h-screen bg-slate-50 text-slate-800">
      {/* Sidebar — desktop */}
      <aside className="hidden w-60 shrink-0 flex-col border-r border-slate-200 bg-white md:flex">
        <div className="flex items-center gap-2.5 px-4 py-5">
          <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-cyan-600 text-sm font-bold text-white shadow-sm">
            RV
          </div>
          <div>
            <p className="text-sm font-semibold text-slate-900">RetailVision</p>
            <p className="text-[0.65rem] text-slate-400">Ask anything</p>
          </div>
        </div>
        <div className="space-y-1.5 px-3">
          <button
            type="button"
            onClick={newChat}
            className="flex w-full items-center rounded-xl bg-cyan-600 px-3 py-2.5 text-left text-sm font-medium text-white transition hover:bg-cyan-700"
          >
            New chat
          </button>
          <Link
            to="/"
            className="block rounded-xl px-3 py-2.5 text-sm text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
          >
            Home
          </Link>
        </div>
        {sessions.length > 0 && (
          <div className="mt-4 flex-1 overflow-y-auto border-t border-slate-100 px-3 py-3">
            <p className="px-1 pb-2 text-[0.65rem] font-medium text-slate-400">Recent chats</p>
            <ul className="space-y-1">
              {sessions.map((session) => (
                <li key={session.id}>
                  <button
                    type="button"
                    onClick={() => openSession(session)}
                    className={`w-full truncate rounded-xl px-3 py-2 text-left text-xs transition ${
                      activeSession === session.id
                        ? "bg-cyan-50 text-cyan-800"
                        : "text-slate-500 hover:bg-slate-100 hover:text-slate-700"
                    }`}
                  >
                    {session.label}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </aside>

      {/* Main column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile top bar */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 md:hidden">
          <Link to="/" className="text-sm font-medium text-cyan-700">
            Home
          </Link>
          <button
            type="button"
            onClick={newChat}
            className="rounded-xl bg-cyan-600 px-3 py-1.5 text-xs font-medium text-white"
          >
            + New chat
          </button>
        </div>

        {/* Conversation */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto">
          <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-4 py-8 sm:px-6">
            {messages.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-3xl bg-cyan-600 text-lg font-bold text-white shadow-lg shadow-cyan-600/20">
                  RV
                </div>
                <h1 className="mt-5 max-w-xl text-2xl font-semibold leading-tight text-slate-900 sm:text-3xl">
                  Hi! Ask me anything about our products.
                </h1>
                <p className="mt-3 max-w-md text-sm leading-6 text-slate-500">
                  Stock, prices, ingredients, promotions — I only answer from real catalog data, and
                  every claim shows where it came from.
                </p>
              </div>
            ) : (
              <ol className="space-y-6 pb-4">
                {messages.map((message) => (
                  <li key={message.id}>
                    {message.role === "user" && (
                      <div className="flex justify-end">
                        <div className="max-w-[85%] rounded-3xl rounded-br-lg bg-cyan-600 px-4 py-3 text-white shadow-sm">
                          {message.imagePreviewUrl && (
                            <img
                              src={message.imagePreviewUrl}
                              alt={message.imageName ?? "Uploaded product"}
                              className="mb-2 max-h-40 rounded-lg border border-white/20 object-contain"
                            />
                          )}
                          {message.text && (
                            <p className="whitespace-pre-wrap text-sm leading-6">{message.text}</p>
                          )}
                          {message.imageName && !message.text && (
                            <p className="text-xs text-cyan-100">{message.imageName}</p>
                          )}
                        </div>
                      </div>
                    )}
                    {message.role === "assistant" && (
                      <div className="flex gap-3">
                        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-2xl bg-cyan-100 text-[0.65rem] font-bold text-cyan-700">
                          RV
                        </div>
                        <div className="min-w-0 flex-1 pt-1">
                          <AnswerResult result={message.result} theme="light" />
                        </div>
                      </div>
                    )}
                    {message.role === "error" && (
                      <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3">
                        <p className="text-sm font-medium text-rose-700">{message.message}</p>
                        <p className="mt-1 text-xs text-rose-400">{message.code}</p>
                      </div>
                    )}
                  </li>
                ))}
                {sending && (
                  <li className="flex items-center gap-2 text-sm text-slate-500" role="status">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-500" />
                    Looking that up…
                  </li>
                )}
              </ol>
            )}
          </div>
        </div>

        {/* Composer */}
        <div className="border-t border-slate-200 bg-white/80 px-4 py-4 backdrop-blur sm:px-6">
          <div className="mx-auto w-full max-w-3xl">
            <WorkspaceComposer
              sending={sending}
              onSend={send}
              showPrompts={messages.length === 0}
            />
            <p className="mt-2 text-center text-xs text-slate-400">
              Press Enter to send · Shift+Enter for a new line · Photos: JPG, PNG or WEBP up to 5 MB
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

interface WorkspaceComposerProps {
  sending: boolean;
  showPrompts: boolean;
  onSend: (
    body: AnswerRequest,
    display: { text?: string; imageName?: string; imagePreviewUrl?: string },
  ) => void;
}

function WorkspaceComposer({ sending, showPrompts, onSend }: WorkspaceComposerProps) {
  const [text, setText] = useState("");
  const [image, setImage] = useState<{
    name: string;
    previewUrl: string;
    mimeType: "image/jpeg" | "image/png";
    dataBase64: string;
  } | null>(null);
  const [converting, setConverting] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [promptNotice, setPromptNotice] = useState<string | null>(null);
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
    setFileError(null);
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
      setFileError(
        unsupported
          ? "Unsupported image type. Use JPG, JPEG, PNG or WEBP."
          : "Could not process the image. Use a readable JPG, PNG or WEBP up to 5 MiB.",
      );
    } finally {
      setConverting(false);
    }
  }

  function submit() {
    const trimmed = text.trim();
    if ((!trimmed && !image) || sending || converting) return;
    const body: AnswerRequest = { top_k: 5 };
    if (trimmed) body.text = trimmed;
    if (image) body.image = { mime_type: image.mimeType, data_base64: image.dataBase64 };
    onSend(body, {
      text: trimmed || undefined,
      imageName: image?.name,
      imagePreviewUrl: image?.previewUrl,
    });
    setText("");
    clearImage();
  }

  function applyPrompt(label: string, requiresImage: boolean) {
    setPromptNotice(null);
    if (requiresImage && !image) {
      setPromptNotice("Upload a product image first.");
      return;
    }
    if (sending || converting) return;
    const body: AnswerRequest = { text: label, top_k: 5 };
    if (image) body.image = { mime_type: image.mimeType, data_base64: image.dataBase64 };
    onSend(body, {
      text: label,
      imageName: image?.name,
      imagePreviewUrl: image?.previewUrl,
    });
    setText("");
    clearImage();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    submit();
  }

  const busy = sending || converting;

  return (
    <div>
      {showPrompts && (
        <div className="mb-3 flex flex-wrap gap-2">
          {SUGGESTED_PROMPTS.map((prompt) => (
            <button
              key={prompt.label}
              type="button"
              onClick={() => applyPrompt(prompt.label, prompt.requiresImage)}
              disabled={busy}
              className="rounded-full border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-600 shadow-sm transition hover:border-cyan-300 hover:text-cyan-700 disabled:opacity-40"
            >
              {prompt.label}
            </button>
          ))}
        </div>
      )}
      {promptNotice && (
        <p className="mb-2 px-1 text-xs text-amber-600" role="alert">
          {promptNotice}
        </p>
      )}
      <form
        onSubmit={onSubmit}
        className="rounded-[1.75rem] border border-slate-200 bg-white p-2.5 shadow-[0_12px_40px_rgba(15,23,42,0.12)]"
      >
        {image && (
          <div className="mb-2 flex items-center gap-3 px-2 pt-1">
            <img
              src={image.previewUrl}
              alt={`Attachment: ${image.name}`}
              className="h-14 w-14 rounded-xl border border-slate-200 object-cover"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs text-slate-600">{image.name}</p>
              <p className="text-[0.65rem] text-slate-400">{image.mimeType}</p>
            </div>
            <button
              type="button"
              onClick={clearImage}
              disabled={busy}
              aria-label="Remove image"
              className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-500 transition hover:bg-slate-100 disabled:opacity-40"
            >
              Remove
            </button>
          </div>
        )}
        {fileError && <p className="px-2 pb-1 text-xs text-rose-600">{fileError}</p>}
        <div className="flex items-end gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept={ANSWER_IMAGE_ACCEPT}
            onChange={onFileChange}
            className="hidden"
            aria-label="Attach product image"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={busy}
            aria-label="Attach image"
            title="Attach a photo"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 disabled:opacity-40"
          >
            <svg
              viewBox="0 0 24 24"
              className="h-5 w-5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"
              />
            </svg>
          </button>
          <textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Ask a question, or attach a product photo…"
            aria-label="Message"
            rows={1}
            className="max-h-40 min-h-[2.5rem] flex-1 resize-none bg-transparent px-2 py-2.5 text-sm leading-6 text-slate-800 placeholder:text-slate-400 focus:outline-none"
          />
          <button
            type="submit"
            disabled={busy || (!text.trim() && !image)}
            aria-label="Send message"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-cyan-600 text-white shadow-md shadow-cyan-600/25 transition hover:bg-cyan-700 disabled:cursor-not-allowed disabled:opacity-30"
          >
            {sending ? (
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
            ) : (
              <svg
                viewBox="0 0 24 24"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 19V5m-7 7l7-7 7 7" />
              </svg>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
