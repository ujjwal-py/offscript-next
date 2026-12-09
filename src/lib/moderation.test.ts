import assert from "node:assert/strict";
import test from "node:test";
import {
  buildModerationMessages,
  decideModeration,
  parseVerdict,
  type ModerationSubject,
} from "@/lib/moderation";

const subject: ModerationSubject = {
  title: "A quiet morning",
  description: "Notes on coffee and rain.",
  tags: ["travel", "food"],
  imageUrl: null,
};

test("parseVerdict accepts a bare JSON object", () => {
  const verdict = parseVerdict('{"verdict":"approve","reason":"fine","confidence":0.9}');
  assert.deepEqual(verdict, { verdict: "approve", confidence: 0.9, reason: "fine" });
});

test("parseVerdict strips markdown fences and surrounding prose", () => {
  const raw = 'Here you go:\n```json\n{"verdict":"REJECT","confidence":0.8}\n```\nThanks.';
  assert.deepEqual(parseVerdict(raw), { verdict: "reject", confidence: 0.8, reason: "" });
});

test("parseVerdict normalizes percentage confidence and long reasons", () => {
  const verdict = parseVerdict(
    JSON.stringify({ verdict: "reject", confidence: 85, reason: "x".repeat(800) })
  );
  assert.equal(verdict?.confidence, 0.85);
  assert.equal(verdict?.reason.length, 500);
});

test("parseVerdict defaults a missing confidence to zero", () => {
  assert.equal(parseVerdict('{"verdict":"approve"}')?.confidence, 0);
});

test("parseVerdict rejects unknown verdicts and junk", () => {
  assert.equal(parseVerdict('{"verdict":"maybe","confidence":0.9}'), null);
  assert.equal(parseVerdict("not json at all"), null);
  assert.equal(parseVerdict("{broken"), null);
  assert.equal(parseVerdict('{"confidence":0.9}'), null);
});

test("decideModeration maps confident verdicts and keeps the rest pending", () => {
  assert.equal(decideModeration({ verdict: "approve", confidence: 0.9, reason: "" }), "PUBLISHED");
  assert.equal(decideModeration({ verdict: "reject", confidence: 0.7, reason: "" }), "REJECTED");
  assert.equal(decideModeration({ verdict: "approve", confidence: 0.69, reason: "" }), null);
  assert.equal(decideModeration({ verdict: "reject", confidence: 0.1, reason: "" }), null);
  assert.equal(decideModeration({ verdict: "uncertain", confidence: 1, reason: "" }), null);
});

test("decideModeration honours a custom threshold", () => {
  assert.equal(decideModeration({ verdict: "approve", confidence: 0.5, reason: "" }, 0.5), "PUBLISHED");
  assert.equal(decideModeration({ verdict: "approve", confidence: 0.5, reason: "" }, 0.6), null);
});

test("buildModerationMessages states the policy for tags and explicit content", () => {
  const [system] = buildModerationMessages(subject, null);
  assert.equal(system.role, "system");
  assert.match(system.content, /Tags are part of the submission/);
  assert.match(system.content, /sexual content or nudity of any kind/);
  assert.match(system.content, /JSON only/);
});

test("buildModerationMessages sends text only when there is no image", () => {
  const messages = buildModerationMessages(subject, null);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, "system");

  const user = messages[1];
  assert.equal(user.role, "user");
  if (user.role !== "user") return;
  assert.equal(user.content.length, 1);
  const text = user.content[0];
  assert.equal(text.type, "text");
  if (text.type !== "text") return;
  assert.match(text.text, /A quiet morning/);
  assert.match(text.text, /travel, food/);
  assert.match(text.text, /coffee and rain/);
});

test("buildModerationMessages appends the image as a data URL", () => {
  const messages = buildModerationMessages(subject, "data:image/webp;base64,AAAA");
  const user = messages[1];
  if (user.role !== "user") throw new Error("expected a user message");
  assert.equal(user.content.length, 2);
  const image = user.content[1];
  assert.equal(image.type, "image_url");
  if (image.type !== "image_url") return;
  assert.equal(image.image_url.url, "data:image/webp;base64,AAAA");
});

test("buildModerationMessages omits the tags line when there are none", () => {
  const messages = buildModerationMessages({ ...subject, tags: [] }, null);
  const user = messages[1];
  if (user.role !== "user") throw new Error("expected a user message");
  const text = user.content[0];
  if (text.type !== "text") return;
  assert.doesNotMatch(text.text, /^Tags:/m);
});
