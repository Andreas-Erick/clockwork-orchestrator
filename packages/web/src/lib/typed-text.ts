/** Puts a message that couldn't be sent back in the box, ahead of anything typed since, so neither is lost. */
export function putBack(typed: string, unsent: string): string {
  return typed.trim() ? `${unsent}\n\n${typed}` : unsent;
}

/**
 * A text file's contents. Older Windows programs save in windows-1252 or UTF-16 rather than UTF-8, which would turn
 * every æ or é into "�". `bytes` may stop in the middle of a character, as when only the start of a file is read.
 */
export function decodeTextFile(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}
