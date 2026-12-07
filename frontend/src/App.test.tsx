import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import App from "./App";

describe("App", () => {
  it("renders the landing page with workspace link and pipeline", () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );

    expect(screen.getByText("RetailVision")).toBeInTheDocument();
    expect(screen.getByText(/grounded decisions/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /open workspace/i })).toBeInTheDocument();
    expect(screen.getByText("Coming next")).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});
