import { beforeEach, describe, expect, it, vi } from "vitest";

import { getAuthProvider } from "./authProvider";

const { signOut } = vi.hoisted(() => ({ signOut: vi.fn() }));

vi.mock("./supabase", () => ({
  getSupabaseClient: () => ({
    auth: { signOut },
  }),
}));

describe("Supabase session isolation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.removeItem("RaStore.auth.current_sale");
    signOut.mockResolvedValue({ error: null });
  });

  it("logs out only the browser session and clears the identity cache", async () => {
    localStorage.setItem("RaStore.auth.current_sale", '{"id":1}');

    await getAuthProvider().logout({});

    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
    expect(localStorage.getItem("RaStore.auth.current_sale")).toBeNull();
  });

  it("propagates logout errors", async () => {
    const error = new Error("Sign-out failed");
    signOut.mockResolvedValue({ error });

    await expect(getAuthProvider().logout({})).rejects.toBe(error);
    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
  });
});
