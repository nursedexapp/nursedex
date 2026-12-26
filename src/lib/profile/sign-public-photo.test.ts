// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  createSignedUrl: vi.fn(),
  captureMessage: vi.fn(),
  captureException: vi.fn(),
  contains: vi.fn(),
  listedBy: vi.fn(),
}));

vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: () => ({
    storage: { from: () => ({ createSignedUrl: h.createSignedUrl }) },
    from: (table: string) => ({
      select: () => ({
        contains: (column: string, value: string[]) => {
          h.contains(table, column, value);
          return { limit: () => h.listedBy() };
        },
      }),
    }),
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({
  captureMessage: h.captureMessage,
  captureException: h.captureException,
}));

import { signPublicPhoto } from "./photos";

const PATH = "8c1f2b3a-0000-4000-8000-000000000001/1785351572329.jpg";
const SIGNED = "https://storage.example/signed?token=abc";
const signed = { data: { signedUrl: SIGNED }, error: null };

const refusal = (status: number, statusCode: string, message: string) => ({
  data: null,
  error: { name: "StorageApiError", message, status, statusCode },
});
const NOT_FOUND_AS_PRODUCTION_SENT_IT = refusal(400, "404", "Object not found");

describe("signPublicPhoto", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    for (const mock of Object.values(h)) mock.mockReset();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  it("signs a photo that is there without asking the database anything", async () => {
    h.createSignedUrl.mockResolvedValue(signed);
    await expect(signPublicPhoto(PATH)).resolves.toEqual({
      kind: "signed",
      url: SIGNED,
    });
    expect(h.contains).not.toHaveBeenCalled();
  });

  it("says a deleted photo is missing, and reports nothing", async () => {
    h.createSignedUrl.mockResolvedValue(NOT_FOUND_AS_PRODUCTION_SENT_IT);
    h.listedBy.mockResolvedValue({ data: [], error: null });

    await expect(signPublicPhoto(PATH)).resolves.toEqual({ kind: "missing" });

    expect(h.contains).toHaveBeenCalledExactlyOnceWith(
      "nurse_profiles",
      "photos",
      [PATH],
    );
    expect(h.captureException).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("reports a missing file a profile still lists", async () => {
    h.createSignedUrl.mockResolvedValue(NOT_FOUND_AS_PRODUCTION_SENT_IT);
    h.listedBy.mockResolvedValue({ data: [{ user_id: "u" }], error: null });

    await expect(signPublicPhoto(PATH)).resolves.toEqual({ kind: "missing" });

    expect(h.captureException).toHaveBeenCalledOnce();
    expect(String(h.captureException.mock.calls[0][0])).toMatch(
      /photo a profile still lists.*Object not found/,
    );
  });

  it("does not excuse a missing file when it could not check who lists it", async () => {
    h.createSignedUrl.mockResolvedValue(NOT_FOUND_AS_PRODUCTION_SENT_IT);
    h.listedBy.mockResolvedValue({
      data: null,
      error: { message: "connection reset" },
    });

    await expect(signPublicPhoto(PATH)).resolves.toEqual({
      kind: "refused",
      by: "the profile lookup",
    });

    expect(h.captureException).toHaveBeenCalledOnce();
    expect(String(h.captureException.mock.calls[0][0])).toContain(
      "connection reset",
    );
  });

  it("reports any other refusal, without the lookup", async () => {
    h.createSignedUrl.mockResolvedValue(
      refusal(403, "403", "new row violates row-level security policy"),
    );
    await expect(signPublicPhoto(PATH)).resolves.toEqual({
      kind: "refused",
      by: "Storage",
    });
    expect(h.captureException).toHaveBeenCalledOnce();
    expect(h.contains).not.toHaveBeenCalled();
  });

  it("asks Storage once more after a refusal the next call can survive", async () => {
    h.createSignedUrl
      .mockResolvedValueOnce(
        refusal(544, "544", "The connection to the database timed out"),
      )
      .mockResolvedValueOnce(signed);
    await expect(
      signPublicPhoto(PATH, { sleep: async () => {} }),
    ).resolves.toEqual({ kind: "signed", url: SIGNED });
  });
});
