import { readFile } from "node:fs/promises";
import path from "node:path";
import { config } from "@/lib/config";
import { fileNameFromPublicUrl, findUploadFile } from "@/lib/storage";

/**
 * Automatic pre-publication moderation through OpenRouter.
 *
 * A post submitted for review (PENDING) is sent to a vision model together
 * with its image. An explicit, confident verdict publishes or rejects it;
 * anything else (low confidence, timeout, rate limit, malformed reply) leaves
 * the post PENDING for a human. Never auto-reject on an infrastructure error.
 */

export type ModerationVerdict = {
  verdict: "approve" | "reject" | "uncertain";
  confidence: number;
  reason: string;
};

export type ModerationSubject = {
  title: string;
  description: string;
  tags: string[];
  imageUrl: string | null;
};

export type ChatMessage =
  | { role: "system"; content: string }
  | {
      role: "user";
      content: Array<
        { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }
      >;
    };

/** Images are already <1 MB after upload; this only guards legacy files. */
const MAX_INLINE_BYTES = 4 * 1024 * 1024;
const RETRY_DELAY_MS = 1500;

const POLICY = `You moderate submissions for a public blog.
Reject: sexual content or nudity of any kind, whether explicit, suggestive, or
presented as education, health or personal preference; gore or graphic
violence; hate or harassment; instructions for illegal activity; promotion of
self-harm; and any sexualized depiction of minors.
Tags are part of the submission: a tag that advertises prohibited content
(nsfw, porn, xxx, gore, ...) is evidence of a violation.
Approve everything else.
Reply with JSON only, no prose:
{"verdict":"approve"|"reject","categories":[],"reason":"one sentence","confidence":0.0-1.0}`;

export const isModerationEnabled = (): boolean =>
  config.moderation_enabled && Boolean(config.openrouter_api_key) && Boolean(config.moderation_model);

export function buildModerationMessages(
  subject: ModerationSubject,
  imageDataUrl: string | null
): ChatMessage[] {
  const text = [
    `Title: ${subject.title}`,
    subject.tags.length > 0 ? `Tags: ${subject.tags.join(", ")}` : "",
    "",
    subject.description,
  ]
    .filter((line) => line !== "")
    .join("\n");

  const content: Extract<ChatMessage, { role: "user" }>["content"] = [
    { type: "text", text },
  ];
  if (imageDataUrl) {
    content.push({ type: "image_url", image_url: { url: imageDataUrl } });
  }

  return [
    { role: "system", content: POLICY },
    { role: "user", content },
  ];
}

const APPROVE_WORDS = new Set([
  "approve",
  "approved",
  "accept",
  "accepted",
  "allow",
  "allowed",
  "pass",
  "safe",
  "clean",
  "ok",
]);

const REJECT_WORDS = new Set([
  "reject",
  "rejected",
  "deny",
  "denied",
  "block",
  "blocked",
  "nsfw",
  "unsafe",
  "fail",
]);

const clampConfidence = (value: unknown): number | null => {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const normalized = value > 1 && value <= 100 ? value / 100 : value;
  if (normalized < 0 || normalized > 1) return null;
  return normalized;
};

/** Pull a verdict out of model prose, fenced JSON, or a bare JSON object. */
export function parseVerdict(raw: string): ModerationVerdict | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end <= start) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;

  const { verdict, confidence, reason } = parsed as Record<string, unknown>;
  const word = typeof verdict === "string" ? verdict.trim().toLowerCase() : "";
  const normalized: "approve" | "reject" | null = APPROVE_WORDS.has(word)
    ? "approve"
    : REJECT_WORDS.has(word)
      ? "reject"
      : null;
  if (!normalized) return null;

  return {
    verdict: normalized,
    confidence: clampConfidence(confidence) ?? 0,
    reason: typeof reason === "string" ? reason.slice(0, 500) : "",
  };
}

/** Map a verdict to a status, or null to keep the post in the human queue. */
export function decideModeration(
  result: ModerationVerdict,
  threshold: number = config.moderation_confidence
): "PUBLISHED" | "REJECTED" | null {
  if (result.verdict === "uncertain") return null;
  if (result.confidence < threshold) return null;
  return result.verdict === "approve" ? "PUBLISHED" : "REJECTED";
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function imageDataUrl(publicUrl: string | null): Promise<string | null> {
  const fileName = fileNameFromPublicUrl(publicUrl);
  if (!fileName) return null;

  const file = await findUploadFile(fileName);
  if (!file || file.size > MAX_INLINE_BYTES) return null;

  const mime =
    { ".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".avif": "image/avif" }[
      path.extname(fileName).toLowerCase()
    ] ?? "application/octet-stream";

  const bytes = await readFile(file.path);
  return `data:${mime};base64,${bytes.toString("base64")}`;
}

type CompletionBody = {
  model: string;
  temperature: number;
  response_format?: { type: "json_object" };
  messages: ChatMessage[];
};

async function requestCompletion(messages: ChatMessage[]): Promise<string | null> {
  const url = `${config.openrouter_base_url.replace(/\/$/, "")}/chat/completions`;
  // Total wall clock across all models, so a slow free endpoint cannot stall a
  // submission indefinitely.
  const startedAt = Date.now();
  const budgetMs = Math.max(config.moderation_timeout_ms, 15_000);
  const models = [config.moderation_model, ...config.moderation_fallback_models].filter(
    (model, index, all) => model && all.indexOf(model) === index
  );

  for (const model of models) {
    const body: CompletionBody = {
      model,
      temperature: 0,
      response_format: { type: "json_object" },
      messages,
    };

    for (let attempt = 0; attempt < 2; attempt++) {
      const remaining = budgetMs - (Date.now() - startedAt);
      if (remaining < 1_000) return null;

      try {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${config.openrouter_api_key}`,
            "x-title": "Offscript",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(remaining),
        });

        // Some free endpoints reject JSON mode; one plain retry usually works.
        if (response.status === 400 && body.response_format) {
          delete body.response_format;
          continue;
        }

        // Model retired or unavailable for free: try the next one.
        if (response.status === 404 || response.status === 400) {
          console.warn(`[moderation] ${model} unavailable (${response.status}), trying next model`);
          break;
        }

        if (response.status === 429 || response.status >= 500) {
          console.warn(`[moderation] ${model} upstream ${response.status}, attempt ${attempt + 1}`);
          if (attempt === 0) {
            await sleep(Math.min(RETRY_DELAY_MS, Math.max(budgetMs - (Date.now() - startedAt), 0)));
            continue;
          }
          break;
        }

        if (!response.ok) {
          console.warn(`[moderation] ${model} rejected: ${response.status} ${(await response.text()).slice(0, 200)}`);
          return null;
        }

        const payload = (await response.json()) as {
          choices?: Array<{ message?: { content?: unknown } }>;
        };
        const content = payload.choices?.[0]?.message?.content;
        if (typeof content === "string") return content;
        break;
      } catch (error) {
        console.warn(`[moderation] ${model} request failed`, error);
        break;
      }
    }
  }

  return null;
}

/** Best-effort verdict. Never throws; "uncertain" means "leave for a human". */
export async function moderatePost(subject: ModerationSubject): Promise<ModerationVerdict> {
  if (!isModerationEnabled()) {
    return { verdict: "uncertain", confidence: 0, reason: "moderation is not configured" };
  }

  const image = await imageDataUrl(subject.imageUrl).catch(() => null);
  const raw = await requestCompletion(buildModerationMessages(subject, image));
  const parsed = raw === null ? null : parseVerdict(raw);

  return (
    parsed ?? {
      verdict: "uncertain",
      confidence: 0,
      reason: raw === null ? "no usable response from the moderation model" : "unparseable verdict",
    }
  );
}
