import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CapturedEvent, InstructionDocument, RecordingSession, RecordingStep } from "./types.js";

const DEFAULT_INSTRUCTION_PROMPT = "Convert captured UI steps into business-friendly instructions.";
const DEFAULT_INSTRUCTION_TITLE = "LLM-Ready UI Instruction Package";

function toLabel(event: CapturedEvent): string {
  if (event.label?.trim()) {
    return event.label.trim();
  }

  if (event.nearbyLabel?.trim()) {
    return event.nearbyLabel.trim();
  }

  const text = event.text?.trim();
  if (text) {
    return text;
  }

  if (event.tagName === "input" && event.value) {
    return event.selector;
  }

  return event.selector;
}

function toHeuristicInstruction(step: RecordingStep): string {
  if (step.event.actionSummary?.trim()) {
    return step.event.actionSummary.trim();
  }

  if (step.event.type === "note") {
    return step.event.noteText?.trim() || step.event.text?.trim() || "Manual note added.";
  }

  const label = toLabel(step.event);

  if (step.event.type === "input") {
    const valueText = step.event.value ? ` \"${step.event.value}\"` : " the requested information";
    return `Enter${valueText} in ${label}.`;
  }

  return `Select ${label}.`;
}

function buildFallbackInstructions(session: RecordingSession): string[] {
  return session.steps.map((step) => toHeuristicInstruction(step));
}

function renderWorkflowAuthoringTemplate(instructions: string[]): string {
  return [
    "## Workflow authoring template",
    "",
    "- Workflow name: [Enter workflow name]",
    "",
    ...instructions.flatMap((instruction, index) => ([
      `### Step ${index + 1}`,
      `- Action: ${instruction}`,
      "- Workflow narrative: [Add business-friendly narrative for this step.]",
      ""
    ]))
  ].join("\n");
}

function buildInstructionPayload(session: RecordingSession) {
  return {
    url: session.url,
    sessionId: session.sessionId,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    steps: session.steps.map((step) => ({
      index: step.index,
      createdAt: step.createdAt,
      eventType: step.event.type,
      selector: step.event.selector,
      label: toLabel(step.event),
      nearbyLabel: step.event.nearbyLabel,
      rowContext: step.event.rowContext,
      actionSummary: step.event.actionSummary,
      noteText: step.event.noteText,
      text: step.event.text,
      value: step.event.value,
      pageUrl: step.event.pageUrl,
      screenshotPath: step.screenshot?.path
    }))
  };
}

function toMarkdownPath(filePath: string, fromDirectory: string): string {
  return path.relative(fromDirectory, filePath).split(path.sep).join("/");
}

function renderStepSection(step: RecordingStep, baseDirectory: string): string {
  const screenshotMarkdown = step.screenshot
    ? `**Screenshot**\n\n![Step ${step.index}](${toMarkdownPath(step.screenshot.path, baseDirectory)})\n`
    : "**Screenshot**\n\n_No screenshot captured for this step._\n";

  const enteredValueLine = step.event.value ? `- Entered value: \`${step.event.value}\`` : "";
  const nearbyLabelLine = step.event.nearbyLabel ? `- Nearby label: ${step.event.nearbyLabel}` : "";
  const rowContextLine = step.event.rowContext?.length ? `- Row context: ${step.event.rowContext.join(" | ")}` : "";
  const actionSummaryLine = step.event.actionSummary ? `- Action summary: ${step.event.actionSummary}` : "";
  const noteLine = step.event.noteText ? `- Note: ${step.event.noteText}` : "";

  return [
    `### Step ${step.index}`,
    "",
    `- Event type: ${step.event.type}`,
    `- Label: ${toLabel(step.event)}`,
    `- Selector: \`${step.event.selector}\``,
    `- Page URL: ${step.event.pageUrl}`,
    actionSummaryLine,
    nearbyLabelLine,
    rowContextLine,
    noteLine,
    enteredValueLine,
    "",
    screenshotMarkdown.trimEnd(),
    ""
  ]
    .filter(Boolean)
    .join("\n");
}

function renderMarkdown(
  session: RecordingSession,
  prompt: string,
  instructions: string[],
  notes: string[],
  baseDirectory: string
): string {
  const payload = buildInstructionPayload(session);
  const summaryRows = session.steps
    .map((step) => {
      const safeLabel = toLabel(step.event).replace(/\|/g, "\\|");
      const safeSummary = (step.event.actionSummary || "").replace(/\|/g, "\\|");
      const safeSelector = step.event.selector.replace(/`/g, "\\`");
      const imageRef = step.screenshot ? `[image](${toMarkdownPath(step.screenshot.path, baseDirectory)})` : "none";
      return `| ${step.index} | ${step.event.type} | ${safeLabel} | ${safeSummary} | \`${safeSelector}\` | ${imageRef} |`;
    })
    .join("\n");

  const stepSections = session.steps.map((step) => renderStepSection(step, baseDirectory)).join("\n");
  const notesSection = notes.length
    ? `## Notes for the operator\n\n${notes.map((note) => `- ${note}`).join("\n")}\n`
    : "";
  const workflowTemplate = renderWorkflowAuthoringTemplate(instructions);

  return [
    `# ${DEFAULT_INSTRUCTION_TITLE}`,
    "",
    "Use this markdown as the full handoff package for an LLM. It contains the prompt, suggested starter instructions, structured JSON, and linked screenshots.",
    "",
    "## Prompt to use with your LLM",
    "",
    prompt,
    "",
    "## Expected output style",
    "",
    "- Write concise, business-friendly instructions.",
    "- Prefer user-facing labels over technical selectors.",
    "- Keep the output as a numbered list.",
    "- Mention entered values only when useful for the business process.",
    "- Preserve manual verification notes from the user.",
    "- Use row context when a table or list row was selected.",
    "- Ignore duplicate or purely technical details unless needed for clarity.",
    "",
    workflowTemplate,
    "",
    "## Suggested starter instructions",
    "",
    ...instructions.map((instruction, index) => `${index + 1}. ${instruction}`),
    "",
    "## Session metadata",
    "",
    `- Session ID: ${session.sessionId}`,
    `- Source URL: ${session.url}`,
    `- Started: ${session.startedAt}`,
    `- Ended: ${session.endedAt ?? "In progress"}`,
    "",
    "## Captured steps summary",
    "",
    "| Step | Event | Label | Action summary | Selector | Screenshot |",
    "| --- | --- | --- | --- | --- | --- |",
    summaryRows,
    "",
    "## Step-by-step detail",
    "",
    stepSections,
    "",
    "## Structured JSON for the LLM",
    "",
    "```json",
    JSON.stringify(payload, null, 2),
    "```",
    "",
    notesSection.trimEnd()
  ]
    .filter(Boolean)
    .join("\n");
}

export async function generateInstructionDocument(session: RecordingSession): Promise<InstructionDocument> {
  const prompt = process.env.INSTRUCTION_PROMPT?.trim() || DEFAULT_INSTRUCTION_PROMPT;
  const generatedAt = new Date().toISOString();
  const notes = [
    "This artifact is intentionally LLM-ready markdown so you can paste it into GitHub Copilot Chat or another model manually.",
    "Screenshot links are relative to this markdown file; keep the artifact folder intact when sharing it."
  ];
  const instructions = buildFallbackInstructions(session);

  const baseDirectory = session.outputPath ? path.dirname(session.outputPath) : path.resolve(process.cwd(), "artifacts", session.sessionId);
  await mkdir(baseDirectory, { recursive: true });

  const rawText = renderMarkdown(session, prompt, instructions, notes, baseDirectory);
  const markdownPath = path.join(baseDirectory, "instructions.md");
  await writeFile(markdownPath, rawText, "utf8");

  return {
    title: DEFAULT_INSTRUCTION_TITLE,
    prompt,
    generatedAt,
    provider: "llm-ready",
    instructions,
    rawText,
    notes,
    paths: {
      markdown: markdownPath
    }
  };
}