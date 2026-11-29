import "@testing-library/jest-dom/vitest";
import React from "react";
import { AxiosError, AxiosHeaders } from "axios";
import { fireEvent, render, screen } from "@testing-library/react";
import Login from "./login";
import { StockAppAPI } from "../shared/utilities/stock-app-api";
import type { Mocked } from "vitest";

vi.mock("../shared/utilities/stock-app-api");

const api = StockAppAPI as Mocked<typeof StockAppAPI>;

/** The error axios rejects with for an HTTP error answer. */
const httpError = (status: number, message: string) => {
  const config = { headers: new AxiosHeaders() };
  return new AxiosError(`Request failed with status code ${status}`, "ERR_BAD_REQUEST", config, null, {
    status,
    statusText: "",
    headers: {},
    config,
    data: { statusCode: status, message },
  });
};

const register = (username: string, password: string) => {
  const form = document.querySelector(".register-form") as HTMLFormElement;
  const [user, pass] = Array.from(form.querySelectorAll("input"));
  fireEvent.change(user, { target: { value: username } });
  fireEvent.change(pass, { target: { value: password } });
  fireEvent.submit(form);
};

beforeEach(() => vi.clearAllMocks());

describe("Login page, sign-up form", () => {
  it("shows the server's reason when sign-up is closed (403)", async () => {
    api.register.mockRejectedValue(
      httpError(403, "This install already has its user, so sign-up is closed. Log in instead."),
    );
    render(<Login setToken={vi.fn()} />);
    register("mallory", "Passw0rd9");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This install already has its user, so sign-up is closed. Log in instead.",
    );
    expect(api.register).toHaveBeenCalledWith({ username: "mallory", password: "Passw0rd9" });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("says the user was created", async () => {
    // StockAppAPI.request resolves with the body, not the axios response
    api.register.mockResolvedValue({ message: "Successfully created user alice", id: 1 } as never);
    render(<Login setToken={vi.fn()} />);
    register("alice", "Passw0rd9");
    expect(await screen.findByRole("status")).toHaveTextContent("User alice created. Log in above.");
    expect(screen.getByRole("alert")).toHaveTextContent("");
  });

  it("asks for both fields instead of sending nothing", async () => {
    render(<Login setToken={vi.fn()} />);
    register("alice", "");
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a username and a password");
    expect(api.register).not.toHaveBeenCalled();
  });
});
