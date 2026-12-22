import { describe, expect, it } from "vitest";
import { loadSettled } from "../src/lib/settled-thread.ts";
import { decodeTextFile, putBack } from "../src/lib/typed-text.ts";

describe("a message that couldn't be sent", () => {
  it("returns to the box without replacing what was typed since", () => {
    expect(putBack("", "first")).toBe("first");
    expect(putBack("  \n", "first")).toBe("first");
    expect(putBack("second", "first")).toBe("first\n\nsecond");
  });
});

describe("text files", () => {
  const bytes = (s: string, encoding: BufferEncoding) => new Uint8Array(Buffer.from(s, encoding));

  it("keep their letters in the encodings Windows programs use", () => {
    expect(decodeTextFile(bytes("Kjære Åse", "utf8"))).toBe("Kjære Åse");
    expect(decodeTextFile(bytes("\ufeffKjære Åse", "utf8"))).toBe("Kjære Åse");
    expect(decodeTextFile(bytes("Kjære Åse £5", "latin1"))).toBe("Kjære Åse £5");
    expect(decodeTextFile(bytes("\ufeffKjære Åse", "utf16le"))).toBe("Kjære Åse");
  });

  it("are still UTF-8 when the part that was read ends inside a letter", () => {
    expect(decodeTextFile(bytes("Kjære Å", "utf8").slice(0, -1))).toBe("Kjære ");
  });
});

describe("loading a chat whose reply was just stopped", () => {
  const thread = (status: string) => ({ messages: [{ status: "complete" }, { status }] });

  it("asks again until the server has saved the reply", async () => {
    const answers = [thread("streaming"), thread("streaming"), thread("aborted")];
    let waits = 0;
    expect(await loadSettled(async () => answers.shift()!, async () => void waits++)).toEqual(thread("aborted"));
    expect(waits).toBe(2);
  });

  it("gives up after a while and shows what there is", async () => {
    let loads = 0;
    expect(await loadSettled(async () => (loads++, thread("streaming")), async () => undefined)).toEqual(thread("streaming"));
    expect(loads).toBe(12);
    expect(await loadSettled(async () => ({ messages: [] }))).toEqual({ messages: [] });
  });
});
