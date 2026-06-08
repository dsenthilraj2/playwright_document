import "dotenv/config";
import { randomUUID } from "node:crypto";
import { createServer, type Server as HttpServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { PlaywrightRecorder } from "./recorder.js";
import type {
  CapturedEvent,
  RecordingSession,
  RecordingSummary,
  StartRecordingArgs,
  StartRecordingResult
} from "./types.js";

const capturedEventSchema = z.object({
  id: z.string().min(1),
  type: z.enum(["click", "input", "note"]),
  timestamp: z.number().int().nonnegative(),
  selector: z.string().min(1),
  frameUrl: z.string().min(1),
  pageUrl: z.string().min(1),
  text: z.string().optional(),
  value: z.string().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  tagName: z.string().optional(),
  label: z.string().optional(),
  nearbyLabel: z.string().optional(),
  rowContext: z.array(z.string()).optional(),
  actionSummary: z.string().optional(),
  noteText: z.string().optional(),
  screenshotId: z.string().optional()
});

const startRecordingSchema = {
  url: z.string().url(),
  headless: z.boolean().optional(),
  viewportWidth: z.number().int().positive().optional(),
  viewportHeight: z.number().int().positive().optional(),
  browserChannel: z.string().min(1).optional(),
  userDataDir: z.string().min(1).optional()
};

function asTextContent(payload: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2)
      }
    ]
  };
}

function parseBooleanEnvironmentValue(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) {
    return fallback;
  }

  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function parseNumberEnvironmentValue(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }

  const parsedValue = Number(value);
  return Number.isFinite(parsedValue) ? parsedValue : undefined;
}

function getStandaloneRecordingArgs(): StartRecordingArgs | undefined {
  const shouldAutoStart = parseBooleanEnvironmentValue(process.env.AUTO_START, false);
  const configuredUrl = process.env.RECORDING_URL?.trim();

  if (!shouldAutoStart || !configuredUrl) {
    return undefined;
  }

  return {
    url: configuredUrl,
    headless: parseBooleanEnvironmentValue(process.env.RECORDING_HEADLESS, false),
    viewportWidth: parseNumberEnvironmentValue(process.env.RECORDING_VIEWPORT_WIDTH),
    viewportHeight: parseNumberEnvironmentValue(process.env.RECORDING_VIEWPORT_HEIGHT),
    browserChannel: process.env.PLAYWRIGHT_CHANNEL?.trim() || "msedge",
    userDataDir: process.env.PLAYWRIGHT_USER_DATA_DIR?.trim()
  };
}

export class DocumentationRecorderService {
  private readonly recorder = new PlaywrightRecorder();
  private readonly app = express();
  private httpServer?: HttpServer;
  private eventEndpoint?: string;

  public constructor() {
    this.app.use((request: Request, response: Response, next: NextFunction) => {
      response.header("Access-Control-Allow-Origin", "*");
      response.header("Access-Control-Allow-Headers", "Content-Type");
      response.header("Access-Control-Allow-Methods", "POST,OPTIONS");
      if (request.method === "OPTIONS") {
        response.sendStatus(204);
        return;
      }

      next();
    });
    this.app.use(express.json({ limit: "1mb" }));
    this.app.post("/events", (request: Request, response: Response) => {
      void this.handleEventRequest(request, response);
    });
  }

  public async startIngestionServer(port = 0): Promise<string> {
    if (this.httpServer?.listening && this.eventEndpoint) {
      return this.eventEndpoint;
    }

    this.httpServer = createServer(this.app);

    await new Promise<void>((resolve, reject) => {
      const server = this.httpServer;
      if (!server) {
        reject(new Error("HTTP server failed to initialize."));
        return;
      }

      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });

    const addressInfo = this.httpServer.address();
    if (!addressInfo || typeof addressInfo === "string") {
      throw new Error("Unable to resolve event server address.");
    }

    this.eventEndpoint = `http://127.0.0.1:${addressInfo.port}/events`;
    return this.eventEndpoint;
  }

  public async stopIngestionServer(): Promise<void> {
    if (!this.httpServer) {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      this.httpServer?.close((error?: Error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
    });

    this.httpServer = undefined;
    this.eventEndpoint = undefined;
  }

  public get currentPage() {
    return this.recorder.currentPage;
  }

  public async startRecording(args: StartRecordingArgs): Promise<StartRecordingResult> {
    const eventEndpoint = await this.startIngestionServer();
    return this.recorder.startRecording({ ...args, eventEndpoint });
  }

  public async stopRecording(): Promise<RecordingSession | undefined> {
    const recording = await this.recorder.stopRecording();
    return recording;
  }

  public async getRecording(): Promise<RecordingSession | undefined> {
    return this.recorder.getRecording();
  }

  public async getInstructions() {
    const recording = await this.getRecording();
    return recording?.instructions;
  }

  public async captureScreenshot(label?: string) {
    return this.recorder.captureManualScreenshot(label);
  }

  public getSummary(recording: RecordingSession | undefined): RecordingSummary | undefined {
    if (!recording) {
      return undefined;
    }

    return {
      sessionId: recording.sessionId,
      status: recording.status,
      stepCount: recording.steps.length,
      eventCount: recording.events.length,
      screenshotCount: recording.screenshots.length,
      instructionsAvailable: Boolean(recording.instructions),
      instructionsProvider: recording.instructions?.provider,
      outputPath: recording.outputPath
    };
  }

  public async runMcpServer(): Promise<void> {
    const eventEndpoint = await this.startIngestionServer();
    const server = new McpServer({
      name: "playwright-doc-recorder",
      version: "0.1.0"
    });

    server.tool("start-recording", "Launch a Playwright browser and begin recording click/input events for documentation.", startRecordingSchema, async (args: StartRecordingArgs) => {
      const result = await this.recorder.startRecording({
        ...args,
        eventEndpoint
      });
      return asTextContent(result);
    });

    server.tool("stop-recording", "Stop the active recording session and persist the JSON output.", {}, async () => {
      const recording = await this.stopRecording();
      return asTextContent(this.getSummary(recording));
    });

    server.tool("get-recording", "Return the full in-memory recording payload for the active or last session.", {}, async () => {
      const recording = await this.getRecording();
      return asTextContent(recording);
    });

    server.tool("get-instructions", "Return the generated business-friendly instructions for the current or last session.", {}, async () => {
      const instructions = await this.getInstructions();
      return asTextContent(instructions);
    });

    server.tool("capture-screenshot", "Capture an extra manual screenshot for the current session.", {
      label: z.string().optional()
    }, async ({ label }: { label?: string }) => {
      const screenshot = await this.captureScreenshot(label);
      return asTextContent(screenshot);
    });

    server.tool("add-note", "Add a manual workflow note to the current session.", {
      note: z.string().min(1)
    }, async ({ note }: { note: string }) => {
      const currentUrl = this.currentPage?.url() ?? "manual-note";
      const manualEvent: CapturedEvent = {
        id: randomUUID(),
        type: "note",
        timestamp: Date.now(),
        selector: "manual-note",
        frameUrl: currentUrl,
        pageUrl: currentUrl,
        text: note,
        tagName: "note",
        label: "Manual note",
        noteText: note,
        actionSummary: note
      };

      await this.recorder.recordEvent(manualEvent);
      return asTextContent({ accepted: true, note });
    });

    const transport = new StdioServerTransport();
    await server.connect(transport);
  }

  public async dispose(): Promise<void> {
    await this.recorder.dispose();
    await this.stopIngestionServer();
  }

  private async handleEventRequest(request: Request, response: Response): Promise<void> {
    try {
      const parsedResult = capturedEventSchema.safeParse(request.body);
      if (!parsedResult.success) {
        response.status(400).json({
          error: "Invalid event payload.",
          details: parsedResult.error.flatten()
        });
        return;
      }

      await this.recorder.recordEvent(parsedResult.data as CapturedEvent);
      response.status(202).json({ accepted: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const isClosedTarget = /Target page, context or browser has been closed|Browser has been closed|Target closed/i.test(message);

      if (isClosedTarget) {
        response.status(202).json({ accepted: true, ignored: true, reason: "browser-closed" });
        return;
      }

      console.error("Failed to process captured event.", error);
      response.status(500).json({ accepted: false, error: "Failed to process captured event." });
    }
  }
}

async function main(): Promise<void> {
  const service = new DocumentationRecorderService();
  const standaloneRecordingArgs = getStandaloneRecordingArgs();
  let shutdownPromise: Promise<never> | undefined;
  let shutdownSignalCount = 0;

  const disposeAndExit = async (exitCode = 0) => {
    try {
      await service.dispose();
    } finally {
      process.exit(exitCode);
    }
  };

  const handleShutdownSignal = (signal: NodeJS.Signals, exitCode = 0) => {
    shutdownSignalCount += 1;

    if (shutdownPromise) {
      console.warn(`[${signal}] shutdown is already in progress. Press Ctrl+C again to force exit.`);
      if (shutdownSignalCount >= 2) {
        console.warn(`[${signal}] force exiting before graceful shutdown completes.`);
        process.exit(130);
      }

      return;
    }

    console.log(`[${signal}] received. Finalizing recording session and writing instructions.md...`);
    shutdownPromise = disposeAndExit(exitCode) as Promise<never>;
    void shutdownPromise.catch((error) => {
      console.error(`Graceful shutdown failed after ${signal}.`, error);
      process.exit(1);
    });
  };

  process.once("SIGINT", () => {
    handleShutdownSignal("SIGINT", 0);
  });
  process.once("SIGTERM", () => {
    handleShutdownSignal("SIGTERM", 0);
  });

  try {
    if (standaloneRecordingArgs) {
      const result = await service.startRecording(standaloneRecordingArgs);
      console.log(`Auto-started recording for ${result.url}`);
      console.log(`Events endpoint: ${result.eventEndpoint}`);
      console.log(`Session ID: ${result.sessionId}`);
      return;
    }

    await service.runMcpServer();
  } catch (error) {
    console.error("Failed to start documentation recorder server.", error);
    await disposeAndExit(1);
  }
}

const currentModulePath = fileURLToPath(import.meta.url);
const invokedScriptPath = process.argv[1] ? path.resolve(process.argv[1]) : undefined;

if (invokedScriptPath && currentModulePath === invokedScriptPath) {
  void main();
}
