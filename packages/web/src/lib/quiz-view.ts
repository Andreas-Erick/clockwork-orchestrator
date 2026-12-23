import { daysBetween, type Day, type QuizDeck, type QuizItem, type QuizMark, type QuizOverview } from "@co/core";

/** The answers to choose from, in random order. Models tend to put the right one first, so code does the mixing. */
export function shuffledChoices(item: Pick<QuizItem, "answer" | "wrong">, random: () => number = Math.random): string[] {
  const out = [item.answer, ...item.wrong];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const questions = (n: number) => `${n} question${n === 1 ? "" : "s"}`;

export function deckLine(deck: QuizDeck, today: Day): string {
  const parts = [questions(deck.questions)];
  if (deck.due > 0) parts.push(`${deck.due} to answer now`);
  else if (deck.nextDue === null) parts.push("finished");
  else {
    const days = daysBetween(today, deck.nextDue);
    parts.push(days <= 1 ? "next one tomorrow" : `next one in ${days} days`);
  }
  if (deck.until) parts.push(`until ${new Date(`${deck.until}T12:00:00`).toLocaleDateString()}`);
  return parts.join(" · ");
}

/** What the user still knew after a week or more: the number that shows whether repeating works. */
export function rememberedLine(o: QuizOverview): string | null {
  const { knew, total } = o.afterAWeek;
  return total === 0 ? null : `After a week or more, you still knew ${knew} of ${total}.`;
}

export function sessionLine(marks: readonly QuizMark[]): string {
  const of = (m: QuizMark) => marks.filter((x) => x === m).length;
  return `You knew ${of("knew")}, partly knew ${of("partly")} and missed ${of("missed")}.`;
}
