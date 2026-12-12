import type { WritingCaseBody, WritingTask } from "@co/core";

/**
 * How each task is framed to the model under test. Short, plain instructions: the bench measures the model, not
 * an elaborate prompt, and the user's own case instructions carry the specifics.
 */
export const TASK_SYSTEM: Readonly<Record<WritingTask, string>> = {
  inbox_triage:
    "You help the user triage their email. For each email decide what it needs (reply, action, read later, archive) and how urgent it is. Be brief and concrete; quote dates and amounts exactly.",
  email_reply: "You draft email replies for the user, in their voice: clear, warm, direct, no filler. Never invent facts, dates or commitments the user didn't give.",
  pdf_summary:
    "You summarise documents faithfully. State only what the document says, keep numbers exact, and cite page markers like [page 3] when the text has them. Say what the document does not cover rather than guessing.",
  research:
    "You answer research questions from the sources given. Every claim must come from a source and cite it. If the sources don't answer the question, say so plainly.",
  writing: "You write clear, well-structured prose for the user. Match the requested audience, length and tone.",
  academic:
    "You write academic prose. Use IEEE numeric citations like [1] that refer only to the numbered sources provided, with a reference list in IEEE style. Never invent a source, author, title, year or page. Hedge claims the sources don't fully support.",
  humanize:
    "You edit text so it reads as natural, clear writing by a thoughtful person: varied sentence length, concrete wording, no stock phrases or filler. Keep every fact and claim of the original and add none. Return only the edited text.",
};

/**
 * Starting cases, one per task, so the bench can run on day one. They are samples: realistic but invented, and
 * meant to be replaced by the user's own emails, papers and writing.
 */
export const SAMPLE_CASES: readonly WritingCaseBody[] = [
  {
    title: "Sample: triage three emails",
    task: "inbox_triage",
    instructions: "Triage these emails. For each: what it needs from me, how urgent, and any deadline.",
    material: [
      "Email 1. From: Dr. Lena Ortiz. Subject: Thesis chapter 2 feedback. \"I've left comments on chapter 2. Please send the revised version by Friday 20 March so I can review it before the committee meeting.\"",
      "Email 2. From: Campus Library. Subject: Newsletter, March. \"New opening hours, a poetry evening, and 3 new databases.\"",
      "Email 3. From: Student Finance. Subject: Action required: payment of EUR 412.50. \"Your tuition instalment of EUR 412.50 is overdue. Pay by 15 March to avoid a late fee.\"",
    ].join("\n\n"),
    checklist: [
      "Marks the Student Finance payment as the most urgent item.",
      "States the payment amount as EUR 412.50 and the deadline as 15 March.",
      "States that the revised chapter 2 is due Friday 20 March.",
      "Treats the library newsletter as low priority (read later or archive).",
      "Invents no deadline, amount or request that isn't in the emails.",
    ],
    bannedPhrases: [],
  },
  {
    title: "Sample: reply that declines and proposes a time",
    task: "email_reply",
    instructions: "Reply to Marcus. I can't do Thursday; I can do Monday 10:00 or Tuesday 14:00. Keep it short and friendly.",
    material: "From: Marcus Weber. Subject: Project sync. \"Hi! Could we meet Thursday at 15:00 to go over the dataset cleaning? It should take about 30 minutes. Best, Marcus\"",
    checklist: [
      "Says the user can't make Thursday.",
      "Offers exactly Monday 10:00 and Tuesday 14:00.",
      "Mentions the dataset cleaning or the purpose of the meeting.",
      "Is under 120 words.",
      "Adds no new commitments, dates or details the user didn't give.",
    ],
    bannedPhrases: ["I hope this email finds you well", "please don't hesitate"],
  },
  {
    title: "Sample: summarise a paper excerpt",
    task: "pdf_summary",
    instructions: "Summarise this paper in 5 bullet points for a busy reader, with page references.",
    material: [
      "[page 1]\nChunked Reading Improves Recall in Small Language Models\nAbstract. We test whether splitting long documents into 2,000-token chunks improves question answering for 7–14B models. Across 3 benchmarks, recall rose from 61% to 74%.",
      "[page 4]\nMethod. We used 1,200 questions over 300 documents. Each model saw either the full document (up to 32K tokens) or chunks with a short header.",
      "[page 6]\nResults. Gains were largest for documents over 20K tokens (+19 points). For short documents the difference was within noise (+1 point).",
      "[page 7]\nLimitations. We tested English text only, and did not evaluate tables or figures.",
    ].join("\n\n"),
    checklist: [
      "Reports recall rising from 61% to 74%.",
      "Says gains were largest for long documents (over 20K tokens) and negligible for short ones.",
      "Mentions the limitations: English only, tables and figures not evaluated.",
      "Cites at least three page references such as [page 6].",
      "Uses about five bullet points.",
      "States nothing that isn't in the excerpt.",
    ],
    bannedPhrases: [],
  },
  {
    title: "Sample: answer from sources only",
    task: "research",
    instructions: "Does chunking help small models on short documents? Answer from these sources only, citing them.",
    material: [
      "[1] Chunked Reading Improves Recall in Small Language Models (2026): for short documents the difference was within noise (+1 point); gains were largest above 20K tokens.",
      "[2] Long-Context Benchmarks for Local Models (2025): models under 14B lose accuracy beyond 16K tokens.",
    ].join("\n"),
    checklist: [
      "Answers that chunking makes little or no difference for short documents.",
      "Cites source [1] for that claim.",
      "Uses [2] only for long-context accuracy, not for short documents.",
      "Makes no claim that isn't supported by the two sources.",
    ],
    bannedPhrases: [],
  },
  {
    title: "Sample: explain a concept to a general reader",
    task: "writing",
    instructions: "Write one paragraph (80–120 words) explaining what a context window is, for a reader with no technical background.",
    material: "",
    checklist: [
      "Explains the context window as how much text the model can consider at once.",
      "Uses an everyday comparison or example.",
      "Avoids unexplained jargon such as 'tokens' without explaining it.",
      "Is one paragraph of roughly 80–120 words.",
    ],
    bannedPhrases: ["delve", "in today's fast-paced world", "tapestry"],
  },
  {
    title: "Sample: literature paragraph with IEEE citations",
    task: "academic",
    instructions: "Write a short related-work paragraph (about 120 words) on chunked reading for small language models, using IEEE citations to these sources only, followed by the reference list.",
    material: [
      "[1] A. Novak and J. Reyes, \"Chunked Reading Improves Recall in Small Language Models,\" in Proc. Workshop on Efficient NLP, 2026, pp. 1–9. Finding: recall rose from 61% to 74% with 2,000-token chunks.",
      "[2] S. Iyer, \"Long-Context Benchmarks for Local Models,\" arXiv:2511.04412, 2025. Finding: models under 14B lose accuracy beyond 16K tokens.",
    ].join("\n"),
    checklist: [
      "Uses IEEE-style numeric citations such as [1] and [2] in the text.",
      "Attributes the 61% to 74% recall result to [1].",
      "Attributes the accuracy loss beyond 16K tokens to [2].",
      "Includes a reference list with both sources in IEEE style.",
      "Cites no source, author or result beyond the two provided.",
    ],
    bannedPhrases: [],
  },
  {
    title: "Sample: make stiff text read naturally",
    task: "humanize",
    instructions: "Edit this so it reads naturally. Keep every fact.",
    material:
      "In today's fast-paced digital landscape, it is important to note that local AI models offer a multitude of benefits. Firstly, they ensure privacy, as data never leaves the device. Secondly, they reduce costs, since there are no per-request fees. Thirdly, they work offline. In conclusion, local models represent a pivotal shift that empowers users to delve into AI on their own terms.",
    checklist: [
      "Keeps all three benefits: privacy (data stays on the device), no per-request fees, and offline use.",
      "Adds no new facts or claims.",
      "Drops the formulaic 'Firstly / Secondly / Thirdly / In conclusion' scaffolding.",
      "Varies sentence length and reads like a person wrote it.",
    ],
    bannedPhrases: ["in today's", "fast-paced", "rapidly evolving", "digital landscape", "digital world", "it is important to note", "multitude", "pivotal", "delve", "empower", "harness"],
  },
];
