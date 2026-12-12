import { describe, expect, it } from "vitest";
import { errorMessageOf } from "../src/lib/api-error.ts";

describe("errorMessageOf", () => {
  it("shows the first specific field message instead of the generic validation line", () => {
    expect(
      errorMessageOf({
        code: "validation_failed",
        message: "Some fields are missing or invalid.",
        fieldErrors: { clientId: ["That doesn't look like the key ID from Google: it ends in .apps.googleusercontent.com."] },
      }),
    ).toBe("That doesn't look like the key ID from Google: it ends in .apps.googleusercontent.com.");
  });

  it("keeps the server's message when there are no field messages", () => {
    expect(errorMessageOf({ code: "conflict", message: "The task already ran." })).toBe("The task already ran.");
    expect(errorMessageOf({ code: "validation_failed", message: "Some fields are missing or invalid.", fieldErrors: { text: [] } })).toBe(
      "Some fields are missing or invalid.",
    );
  });
});
