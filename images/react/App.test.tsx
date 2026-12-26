import "@testing-library/jest-dom/vitest";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "./App";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("changes the requested period and sums the returned values", async () => {
  const send = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ values: [1, 2, 3, 4, 5, 6, 7] }))
    .mockResolvedValueOnce(Response.json({ values: [3, 3, 3, 3, 3, 3, 3] }));
  vi.stubGlobal("fetch", send);
  const user = userEvent.setup();
  render(<App />);
  expect(await screen.findByText("28")).toBeVisible();
  expect(screen.getAllByRole("listitem")).toHaveLength(7);
  await user.click(screen.getByRole("button", { name: "Прошлая" }));
  expect(await screen.findByText("21")).toBeVisible();
  expect(send).toHaveBeenLastCalledWith(
    "/api/orders",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ period: "previous" }),
    }),
  );
});

it("shows a failed request", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(null, { status: 503 })),
  );
  render(<App />);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Не удалось загрузить заказы",
  );
});
