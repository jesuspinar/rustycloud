import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Login } from "@/pages/Login";
import { Setup } from "@/pages/Setup";
import { ME, mockFetch, renderAt } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const unauthenticated = { status: 401, body: { code: "unauthenticated", message: "Sign in to continue." } };

describe("Login", () => {
  it("signs in and goes to the files page", async () => {
    const fetch = mockFetch((url, init) => {
      if (url.endsWith("/me")) return unauthenticated;
      if (url.endsWith("/setup")) return { status: 200, body: { required: false } };
      if (url.endsWith("/session") && init.method === "POST") return { status: 200, body: ME };
    });
    renderAt("/login", "/login", <Login />);
    await userEvent.type(await screen.findByLabelText("Username"), "alice");
    await userEvent.type(screen.getByLabelText("Password"), "alice-password-1");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Files page")).toBeInTheDocument();
    const call = fetch.mock.calls.find(([u, i]) => String(u).endsWith("/session") && i?.method === "POST");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ username: "alice", password: "alice-password-1" });
  });

  it.each([
    [{ status: 401, body: { code: "invalid_credentials", message: "Wrong username or password." } }, "Wrong username or password."],
    [
      { status: 429, body: { code: "rate_limited", message: "Too many failed attempts. Try again in 90 seconds." } },
      "Too many failed sign-ins. Try again in 90 seconds.",
    ],
  ])("shows the error for %j", async (response, text) => {
    mockFetch((url, init) => {
      if (url.endsWith("/me")) return unauthenticated;
      if (url.endsWith("/setup")) return { status: 200, body: { required: false } };
      if (url.endsWith("/session") && init.method === "POST") return response;
    });
    renderAt("/login", "/login", <Login />);
    await userEvent.type(await screen.findByLabelText("Username"), "alice");
    await userEvent.type(screen.getByLabelText("Password"), "nope-nope-nope");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });

  it("sends visitors to setup while it is required", async () => {
    mockFetch((url) => {
      if (url.endsWith("/me")) return unauthenticated;
      if (url.endsWith("/setup")) return { status: 200, body: { required: true } };
    });
    renderAt("/login", "/login", <Login />);
    expect(await screen.findByText("Setup page")).toBeInTheDocument();
  });
});

describe("Setup", () => {
  function setupFetch(post: { status: number; body?: unknown }) {
    return mockFetch((url, init) => {
      if (url.endsWith("/me")) return unauthenticated;
      if (url.endsWith("/setup") && init.method === "GET") return { status: 200, body: { required: true } };
      if (url.endsWith("/setup") && init.method === "POST") return post;
    });
  }

  async function fill() {
    await userEvent.type(await screen.findByLabelText("Setup token"), "  tok-123  ");
    await userEvent.type(screen.getByLabelText("Administrator username"), "alice");
    await userEvent.type(screen.getByLabelText("Password"), "alice-password-1");
    await userEvent.type(screen.getByLabelText("Repeat password"), "alice-password-1");
    await userEvent.click(screen.getByRole("button", { name: "Create administrator" }));
  }

  it("explains where the token is and never reads it from the URL", async () => {
    const fetch = setupFetch({ status: 201, body: ME });
    renderAt("/setup?token=from-url", "/setup", <Setup />);
    expect(await screen.findByText("setup-token", { selector: "code" })).toBeInTheDocument();
    expect(screen.getByLabelText("Setup token")).toHaveValue("");
    await fill();
    expect(await screen.findByText("Files page")).toBeInTheDocument();
    const call = fetch.mock.calls.find(([u, i]) => String(u).endsWith("/setup") && i?.method === "POST");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ token: "tok-123", username: "alice", password: "alice-password-1" });
  });

  it("shows setup_token_invalid", async () => {
    setupFetch({ status: 403, body: { code: "setup_token_invalid", message: "bad" } });
    renderAt("/setup", "/setup", <Setup />);
    await fill();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/setup token is not valid/));
  });

  it("checks that both passwords match before sending", async () => {
    const fetch = setupFetch({ status: 201, body: ME });
    renderAt("/setup", "/setup", <Setup />);
    await userEvent.type(await screen.findByLabelText("Setup token"), "tok");
    await userEvent.type(screen.getByLabelText("Administrator username"), "alice");
    await userEvent.type(screen.getByLabelText("Password"), "alice-password-1");
    await userEvent.type(screen.getByLabelText("Repeat password"), "alice-password-2");
    await userEvent.click(screen.getByRole("button", { name: "Create administrator" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The passwords do not match.");
    expect(fetch.mock.calls.some(([, i]) => i?.method === "POST")).toBe(false);
  });
});
