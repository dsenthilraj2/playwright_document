export type CapturedEventType = "click" | "input" | "note";

export interface CapturedEvent {
  id: string;
  type: CapturedEventType;
  timestamp: number;
  selector: string;
  frameUrl: string;
  pageUrl: string;
  text?: string;
  value?: string;
  x?: number;
  y?: number;
  tagName?: string;
  label?: string;
  nearbyLabel?: string;
  rowContext?: string[];
  actionSummary?: string;
  noteText?: string;
  screenshotId?: string;
}

export interface ScreenshotArtifact {
  id: string;
  eventId: string;
  createdAt: string;
  path: string;
  type: "viewport";
}

export interface RecordingStep {
  id: string;
  index: number;
  createdAt: string;
  event: CapturedEvent;
  screenshot?: ScreenshotArtifact;
}

export interface InstructionArtifactPaths {
  markdown: string;
  html?: string;
}

export interface InstructionDocument {
  title: string;
  prompt: string;
  generatedAt: string;
  provider: "llm-ready" | "heuristic";
  instructions: string[];
  rawText: string;
  notes?: string[];
  paths?: InstructionArtifactPaths;
}

export interface RecordingSession {
  sessionId: string;
  url: string;
  startedAt: string;
  endedAt?: string;
  status: "idle" | "recording" | "stopped";
  steps: RecordingStep[];
  events: CapturedEvent[];
  screenshots: ScreenshotArtifact[];
  instructions?: InstructionDocument;
  outputPath?: string;
}

export interface StartRecordingArgs {
  url: string;
  headless?: boolean;
  viewportWidth?: number;
  viewportHeight?: number;
  browserChannel?: string;
  userDataDir?: string;
}

export interface StartRecordingResult {
  sessionId: string;
  url: string;
  eventEndpoint: string;
  status: "recording";
}

export interface RecordingSummary {
  sessionId: string;
  status: RecordingSession["status"];
  stepCount: number;
  eventCount: number;
  screenshotCount: number;
  instructionsAvailable?: boolean;
  instructionsProvider?: InstructionDocument["provider"];
  outputPath?: string;
}
