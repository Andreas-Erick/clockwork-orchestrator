import type { OutsideContent } from "@co/core";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What the Approval Gate says about text other people wrote that the run read before this action. */
export function outsideSummary(c: OutsideContent): { readonly headline: string; readonly items: readonly string[] } {
  const parts: string[] = [];
  if (c.emails.length) parts.push(plural(c.emails.length, "email"));
  else if (c.mailSearches) parts.push("mail search results");
  if (c.pages.length) parts.push(plural(c.pages.length, "web page"));
  else if (c.webSearches) parts.push("web search results");
  if (c.mcpTools.length) parts.push(`output from ${plural(c.mcpTools.length, "MCP tool")}`);
  const what = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "outside text");
  const items = [
    ...c.emails.map((e) => `Email from ${e.from}: ${e.subject || "(no subject)"}`),
    ...c.pages.map((p) => `Page ${p}`),
    ...c.mcpTools.map((t) => `MCP ${t}`),
  ];
  return {
    headline: `Before this, the run read ${what} that other people wrote. Check that this action is what you asked for, not something that text asked for.`,
    items,
  };
}
