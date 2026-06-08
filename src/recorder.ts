import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { generateInstructionDocument } from "./instructions.js";
import type {
  CapturedEvent,
  CapturedEventType,
  RecordingSession,
  RecordingStep,
  ScreenshotArtifact,
  StartRecordingArgs,
  StartRecordingResult
} from "./types.js";

const SCREENSHOT_EVENT_TYPES = new Set<CapturedEventType>(["click", "input", "note"]);
const DEFAULT_VIEWPORT = { width: 1440, height: 900 };
const SCREENSHOT_DELAY_MS = 75;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface RecorderRuntimeOptions {
  artifactsRoot?: string;
}

export function shouldCaptureScreenshot(eventType: CapturedEventType): boolean {
  return SCREENSHOT_EVENT_TYPES.has(eventType);
}

export function buildEventFingerprint(event: Pick<CapturedEvent, "type" | "selector" | "value" | "x" | "y">): string {
  return [
    event.type,
    event.selector,
    event.value ?? "",
    event.x ?? "",
    event.y ?? "",
    "label" in event ? (event as CapturedEvent).label ?? "" : "",
    "actionSummary" in event ? (event as CapturedEvent).actionSummary ?? "" : "",
    "noteText" in event ? (event as CapturedEvent).noteText ?? "" : ""
  ].join("|");
}

export function sanitizeFileSegment(value: string): string {
  return value.replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "event";
}

function delay(durationMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, durationMs);
  });
}

function isClosedTargetError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  return /Target page, context or browser has been closed|Browser has been closed|Target closed/i.test(error.message);
}

export class PlaywrightRecorder {
  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;
  private session?: RecordingSession;
  private clientScriptSource?: string;
  private artifactsDir?: string;
  private screenshotsDir?: string;
  private eventProcessingChain: Promise<void> = Promise.resolve();
  private lastEventByFingerprint = new Map<string, number>();
  private finalizeSessionPromise?: Promise<void>;
  private isDisposingBrowser = false;

  public constructor(private readonly runtimeOptions: RecorderRuntimeOptions = {}) {}

  public get currentPage(): Page | undefined {
    return this.page;
  }

  public get currentSession(): RecordingSession | undefined {
    return this.session;
  }

  public async startRecording(args: StartRecordingArgs & { eventEndpoint: string }): Promise<StartRecordingResult> {
    if (this.session?.status === "recording") {
      throw new Error("A recording session is already active.");
    }

    const sessionId = randomUUID();
    this.artifactsDir = path.resolve(this.runtimeOptions.artifactsRoot ?? process.cwd(), "artifacts", sessionId);
    this.screenshotsDir = path.join(this.artifactsDir, "screenshots");
    await mkdir(this.screenshotsDir, { recursive: true });

    const viewport = {
      width: args.viewportWidth ?? DEFAULT_VIEWPORT.width,
      height: args.viewportHeight ?? DEFAULT_VIEWPORT.height
    };

    if (args.userDataDir) {
      const userDataDir = path.resolve(args.userDataDir);
      this.context = await chromium.launchPersistentContext(userDataDir, {
        headless: args.headless ?? false,
        channel: args.browserChannel,
        viewport
      });
      this.browser = this.context.browser() ?? undefined;
    } else {
      this.browser = await chromium.launch({
        headless: args.headless ?? false,
        channel: args.browserChannel
      });
      this.context = await this.browser.newContext({ viewport });
    }

    this.browser?.on("disconnected", () => {
      this.browser = undefined;
      if (!this.isDisposingBrowser) {
        void this.finalizeSession("browser-disconnected");
      }
    });

    this.context.on("close", () => {
      this.context = undefined;
      this.page = undefined;
      if (!this.isDisposingBrowser) {
        void this.finalizeSession("context-closed");
      }
    });

    this.context.on("page", (page: Page) => {
      this.page = page;
      page.on("close", () => {
        if (this.page === page) {
          this.page = undefined;
        }
      });
    });

    await this.context.addInitScript({
      content: await this.buildClientInitScript({
        endpoint: args.eventEndpoint,
        dedupeWindowMs: 120
      })
    });

    this.page = this.context.pages().find((page: Page) => !page.isClosed()) ?? await this.context.newPage();
    await this.page.goto(args.url, { waitUntil: "load" });

    this.session = {
      sessionId,
      url: args.url,
      startedAt: new Date().toISOString(),
      status: "recording",
      steps: [],
      events: [],
      screenshots: [],
      outputPath: path.join(this.artifactsDir, "recording.json")
    };
    this.lastEventByFingerprint.clear();
    this.finalizeSessionPromise = undefined;
    await this.exportRecording();

    return {
      sessionId,
      url: args.url,
      eventEndpoint: args.eventEndpoint,
      status: "recording"
    };
  }

  public async recordEvent(event: CapturedEvent): Promise<void> {
    this.eventProcessingChain = this.eventProcessingChain.then(async () => {
      const session = this.ensureSession();
      if (session.status !== "recording") {
        return;
      }

      const fingerprint = buildEventFingerprint(event);
      const lastTimestamp = this.lastEventByFingerprint.get(fingerprint) ?? 0;
      if (event.timestamp - lastTimestamp < 120) {
        return;
      }

      this.lastEventByFingerprint.set(fingerprint, event.timestamp);

      const eventToPersist: CapturedEvent = {
        ...event,
        id: event.id || randomUUID()
      };

      try {
        if (shouldCaptureScreenshot(eventToPersist.type)) {
          const screenshot = await this.captureScreenshotForEvent(eventToPersist);
          if (screenshot) {
            eventToPersist.screenshotId = screenshot.id;
            session.screenshots.push(screenshot);
          }
        }
      } catch (error) {
        if (!isClosedTargetError(error)) {
          throw error;
        }
      }

      session.events.push(eventToPersist);

      const step: RecordingStep = {
        id: randomUUID(),
        index: session.steps.length + 1,
        createdAt: new Date().toISOString(),
        event: eventToPersist,
        screenshot: session.screenshots.find((artifact) => artifact.id === eventToPersist.screenshotId)
      };

      session.steps.push(step);
      await this.exportRecording();
    });

    await this.eventProcessingChain;
  }

  public async captureManualScreenshot(label = "manual"): Promise<ScreenshotArtifact | undefined> {
    const session = this.ensureSession();
    const page = this.ensurePage();
    if (page.isClosed()) {
      return undefined;
    }

    await delay(SCREENSHOT_DELAY_MS);
    if (page.isClosed()) {
      return undefined;
    }

    const artifactId = randomUUID();
    const safeLabel = sanitizeFileSegment(label);
    const fileName = `${Date.now()}-${safeLabel}.png`;
    const filePath = path.join(this.ensureScreenshotsDir(), fileName);

    try {
      await page.screenshot({ path: filePath, fullPage: false });
    } catch (error) {
      if (isClosedTargetError(error)) {
        return undefined;
      }

      throw error;
    }

    const artifact: ScreenshotArtifact = {
      id: artifactId,
      eventId: "manual",
      createdAt: new Date().toISOString(),
      path: filePath,
      type: "viewport"
    };

    session.screenshots.push(artifact);
    return artifact;
  }

  public async exportRecording(): Promise<RecordingSession> {
    const session = this.ensureSession();
    if (!session.outputPath) {
      throw new Error("Recording output path is not configured.");
    }

    await writeFile(session.outputPath, JSON.stringify(session, null, 2), "utf8");
    return session;
  }

  public async getRecording(): Promise<RecordingSession | undefined> {
    if (!this.session) {
      return undefined;
    }

    return JSON.parse(JSON.stringify(this.session)) as RecordingSession;
  }

  public async stopRecording(): Promise<RecordingSession | undefined> {
    if (!this.session) {
      return undefined;
    }

    await this.finalizeSession("explicit-stop");
    await this.disposeBrowser();
    return this.getRecording();
  }

  public async dispose(): Promise<void> {
    if (this.session?.status === "recording") {
      await this.stopRecording();
      this.session = undefined;
      return;
    }

    await this.disposeBrowser();
    this.session = undefined;
  }

  private async captureScreenshotForEvent(event: CapturedEvent): Promise<ScreenshotArtifact | undefined> {
    const page = this.page;
    if (!page || page.isClosed()) {
      return undefined;
    }

    await delay(SCREENSHOT_DELAY_MS);
    if (page.isClosed()) {
      return undefined;
    }

    const artifactId = randomUUID();
    const selectorSegment = sanitizeFileSegment(event.selector);
    const fileName = `${Date.now()}-${event.type}-${selectorSegment}.png`;
    const filePath = path.join(this.ensureScreenshotsDir(), fileName);

    try {
      await page.screenshot({ path: filePath, fullPage: false });
    } catch (error) {
      if (isClosedTargetError(error)) {
        return undefined;
      }

      throw error;
    }

    return {
      id: artifactId,
      eventId: event.id,
      createdAt: new Date().toISOString(),
      path: filePath,
      type: "viewport"
    };
  }

  private async buildClientInitScript(config: { endpoint: string; dedupeWindowMs: number }): Promise<string> {
    const source = await this.loadClientScript();
    const bootstrapConfig = `window.__DOC_RECORDER_CONFIG = ${JSON.stringify(config)};`;
    return `${bootstrapConfig}\n${source}`;
  }

  private async loadClientScript(): Promise<string> {
    if (!this.clientScriptSource) {
      const clientScriptPath = path.resolve(__dirname, "client.js");
      this.clientScriptSource = await readFile(clientScriptPath, "utf8");
    }

    const clientScriptSource = this.clientScriptSource;
    if (!clientScriptSource) {
      throw new Error("Client script source failed to load.");
    }

    return clientScriptSource!;
  }

  private ensureSession(): RecordingSession {
    if (!this.session) {
      throw new Error("No active recording session.");
    }

    return this.session;
  }

  private ensurePage(): Page {
    const activePage = this.page ?? this.context?.pages().find((candidatePage: Page) => !candidatePage.isClosed());
    if (!activePage) {
      throw new Error("No active page is available for recording.");
    }

    return activePage;
  }

  private ensureScreenshotsDir(): string {
    if (!this.screenshotsDir) {
      throw new Error("Screenshot directory is not initialized.");
    }

    return this.screenshotsDir;
  }

  private async disposeBrowser(): Promise<void> {
    this.isDisposingBrowser = true;

    try {
      await this.context?.close();
      await this.browser?.close();
    } finally {
      this.isDisposingBrowser = false;
    }

    this.context = undefined;
    this.browser = undefined;
    this.page = undefined;
  }

  private async finalizeSession(reason: "explicit-stop" | "browser-disconnected" | "context-closed"): Promise<void> {
    if (!this.session) {
      return;
    }

    if (this.session.status === "stopped") {
      return;
    }

    if (!this.finalizeSessionPromise) {
      this.finalizeSessionPromise = (async () => {
        await this.eventProcessingChain;

        const session = this.session;
        if (!session || session.status === "stopped") {
          return;
        }

        const outputDirectory = session.outputPath ? path.dirname(session.outputPath) : path.resolve(process.cwd(), "artifacts", session.sessionId);
        const instructionsPath = path.join(outputDirectory, "instructions.md");
        console.log(`Finalizing recording session ${session.sessionId} after ${reason}.`);
        console.log(`Writing instructions.md to ${instructionsPath}`);

        session.status = "stopped";
        session.endedAt = new Date().toISOString();
        session.instructions = await generateInstructionDocument(session);
        await this.exportRecording();
        console.log(`Saved instructions.md and recording.json for session ${session.sessionId}.`);

        console.log(`Recording session ${session.sessionId} finalized after ${reason}.`);
      })().finally(() => {
        this.finalizeSessionPromise = undefined;
      });
    }

    await this.finalizeSessionPromise;
  }
}
