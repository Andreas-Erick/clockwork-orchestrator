import { describe, expect, it } from "vitest";
import { readSignInLink } from "../src/lib/session-link.ts";

describe("readSignInLink", () => {
  it("takes the token out of the fragment and keeps anything else", () => {
    expect(readSignInLink("#co_token=abc_DEF-123")).toEqual({ token: "abc_DEF-123", rest: "" });
    expect(readSignInLink("#view=floor&co_token=t0k")).toEqual({ token: "t0k", rest: "#view=floor" });
  });
  it("returns no token when the link has none", () => {
    expect(readSignInLink("")).toEqual({ token: null, rest: "" });
    expect(readSignInLink("#co_token=")).toEqual({ token: null, rest: "" });
  });
});
